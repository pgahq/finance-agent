import type { InvoiceEnrichmentResult } from '../prompts/enrich_invoice_prompt.js';
import { htmlToText } from './html_text.js';
import type { InvoiceData } from './types.js';

type EmailContext = NonNullable<InvoiceData['emailContext']>;

/**
 * Coding a person asks for by pointing at an earlier invoice ("use the same coding as SUPIN-123456 for Company, CC,
 * SC, LOB, Memo"). The invoice number is a reference to copy from, never a worktag value, so it is taken out of the
 * text the matching model reads and its lines are copied line by line.
 */
export const CODING_FIELDS = ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'fund', 'event', 'memo'] as const;
export type CodingField = typeof CODING_FIELDS[number];

/** What a bare "same coding as ..." copies: everything but the line memo, which carries invoice identifiers. */
const GENERIC_CODING_FIELDS: readonly CodingField[] = ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'fund', 'event'];

export const CODING_FIELD_LABELS: Record<CodingField, string> = {
  company: 'Company',
  costCenter: 'Cost Center',
  spendCategory: 'Spend Category',
  lineOfBusiness: 'Line of Business',
  fund: 'Fund',
  event: 'Event',
  memo: 'Line Memo',
};

const FIELD_CUES: Array<[CodingField, RegExp]> = [
  ['company', /\bcompany\b/i],
  ['costCenter', /\bcost\s*cent(?:er|re)s?\b|\bcc\b/i],
  ['spendCategory', /\bspend\s*categor(?:y|ies)\b|\bsc\b/i],
  ['lineOfBusiness', /\bline\s*of\s*business\b|\blob\b/i],
  ['fund', /\bfunds?\b/i],
  ['event', /\bevents?\b/i],
  ['memo', /\bmemos?\b/i],
];

const FIELD_NOUN = '(?:cost\\s*cent(?:er|re)s?|cc|spend\\s*categor(?:y|ies)|sc|line\\s*of\\s*business|lob|company|funds?|events?|memos?)';
const BARE_CODING_WORD = /\b(?:cod(?:e|ed|es|ing)|worktags?)\b/i;
const LIKENESS_PHRASE = /\bsame\s+(?:\w+\s+){0,2}?as\b|\blike\b|\b(?:copy|copied|match|mirror)\b|\b(?:use|using|apply)\s+(?:\w+\s+){0,2}?(?:cod(?:e|ing)|worktags?)\b/i;
const NEGATED_VERB = /\b(?:don'?t|do\s+not|never|not)\s+(?:\w+\s+)?(?:copy|use|using|apply|take|match|mirror)\b/i;
const COMPLAINT_WORD = /\b(?:wrong|incorrect|incorrectly|mistake|mistaken|error|fix|fixed)\b/i;
const FIELD_CUES_WITH_VERB = [
  new RegExp(`\\b(?:copy|copied|use|using|apply|take|match|mirror)\\b(?:\\W+\\w+){0,4}?\\W+${FIELD_NOUN}\\b`, 'i'),
  new RegExp(`\\b(?:same|identical|exact)\\s+(?:\\w+\\s+){0,2}?${FIELD_NOUN}\\s+(?:as|on|from|like)\\b`, 'i'),
];

/**
 * A sentence asks for coding when it pairs a copy verb with a coding field ("use the CC from ..."), says "same
 * <field> as", or says coding or worktags together with a likeness word ("same coding as", "code it like"). A bare
 * company, copy, match or event word next to an invoice number is not enough ("this replaces SUPIN-1, please match
 * the PO"), and neither is a bare "code" ("SUPIN-1 has the wrong tax code", "SUPIN-1 was coded to the wrong cost
 * center"): a complaint about an earlier invoice's coding never asks to copy it.
 */
function asksForCoding(sentence: string): boolean {
  if (NEGATED_VERB.test(sentence)) return false;
  if (FIELD_CUES_WITH_VERB.some((cue) => cue.test(sentence))) return true;
  return BARE_CODING_WORD.test(sentence) && LIKENESS_PHRASE.test(sentence) && !COMPLAINT_WORD.test(sentence);
}
const INVOICE_NUMBER_PATTERN = /\bSUPIN[-\s]?(\d{4,})\b/gi;
const INVOICE_NUMBER_REDACTION = '[earlier invoice]';

export interface CodingReferenceRequest {
  /** Normalized Workday invoice number, such as SUPIN-123456. */
  invoiceNumber: string;
  fields: CodingField[];
}

export interface CodingReferenceDetection {
  request?: CodingReferenceRequest;
  /** Distinct earlier invoices named for coding when there is more than one; no coding is copied from any of them. */
  ambiguous?: string[];
}

function normalizeInvoiceNumber(digits: string): string {
  return `SUPIN-${digits}`;
}

function emailTexts(emailContext: EmailContext | undefined): string[] {
  if (!emailContext) return [];
  return [
    emailContext.adminConversationParts,
    emailContext.conversationParts,
    emailContext.plainTextBody,
    emailContext.messageBody,
  ].filter((text): text is string => Boolean(text?.trim())).map(htmlToText);
}

function sentencesOf(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/).map((sentence) => sentence.trim()).filter(Boolean);
}

/**
 * Earlier invoices a person names for coding: a SUPIN number in a sentence that also talks about coding. The same
 * sentence lists which fields to copy; a sentence that lists none asks for the invoice's whole coding.
 */
export function detectCodingReference(
  emailContext: EmailContext | undefined,
  options: { ownInvoiceNumber?: string } = {}
): CodingReferenceDetection {
  const own = options.ownInvoiceNumber?.trim().toUpperCase();
  const found = new Map<string, Set<CodingField>>();
  for (const text of emailTexts(emailContext)) {
    for (const sentence of sentencesOf(text)) {
      const numbers = [...sentence.matchAll(INVOICE_NUMBER_PATTERN)].map((match) => normalizeInvoiceNumber(match[1]));
      if (!numbers.length || !asksForCoding(sentence)) continue;
      const named = FIELD_CUES.filter(([, cue]) => cue.test(sentence)).map(([field]) => field);
      const fields = named.length ? named : [...GENERIC_CODING_FIELDS];
      for (const number of numbers) {
        if (number === own) continue;
        const existing = found.get(number) ?? new Set<CodingField>();
        fields.forEach((field) => existing.add(field));
        found.set(number, existing);
      }
    }
  }
  const numbers = [...found.keys()];
  if (numbers.length === 0) return {};
  if (numbers.length > 1) return { ambiguous: numbers };
  const [invoiceNumber] = numbers;
  return {
    request: {
      invoiceNumber,
      fields: CODING_FIELDS.filter((field) => found.get(invoiceNumber)?.has(field)),
    },
  };
}

function redactText(text: string | undefined, numbers: Set<string>): string | undefined {
  if (!text) return text;
  return text.replace(INVOICE_NUMBER_PATTERN, (match, digits: string) =>
    numbers.has(normalizeInvoiceNumber(digits)) ? INVOICE_NUMBER_REDACTION : match);
}

/**
 * The email context with every earlier invoice named for coding replaced by a placeholder, so the matching model
 * and the code lookups never read an internal invoice number as a company, cost center, or other worktag value.
 * The same replacement runs on every field, so a body that ends with the conversation parts still does.
 */
export function redactCodingReferences(
  emailContext: EmailContext | undefined,
  detection: CodingReferenceDetection
): EmailContext | undefined {
  if (!emailContext) return emailContext;
  const numbers = new Set([...(detection.request ? [detection.request.invoiceNumber] : []), ...(detection.ambiguous ?? [])]);
  if (numbers.size === 0) return emailContext;
  return {
    ...emailContext,
    ...(emailContext.plainTextBody ? { plainTextBody: redactText(emailContext.plainTextBody, numbers) } : {}),
    ...(emailContext.conversationParts ? { conversationParts: redactText(emailContext.conversationParts, numbers) } : {}),
    ...(emailContext.adminConversationParts ? { adminConversationParts: redactText(emailContext.adminConversationParts, numbers) } : {}),
    ...(emailContext.messageBody ? { messageBody: redactText(emailContext.messageBody, numbers) } : {}),
  };
}

const INTERNAL_INVOICE_NUMBER = /\bSUPIN[-\s]?\d+\b/i;

function dropInvoiceNumberCoding<T extends Record<string, unknown>>(coding: T): T {
  const next: Record<string, unknown> = { ...coding };
  for (const [key, value] of Object.entries(next)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const extracted = (value as { extracted?: unknown }).extracted;
      if (typeof extracted === 'string' && INTERNAL_INVOICE_NUMBER.test(extracted)) next[key] = null;
    }
  }
  return next as T;
}

/** The model must not code from an invoice number even when it still reads one; this clears any it returned. */
export function dropInvoiceNumberWorktags(result: InvoiceEnrichmentResult): InvoiceEnrichmentResult {
  if (!result.emailWorktags && !result.emailBudgetSplits?.length) return result;
  return {
    ...result,
    emailWorktags: result.emailWorktags ? dropInvoiceNumberCoding(result.emailWorktags) : result.emailWorktags,
    emailBudgetSplits: result.emailBudgetSplits?.map((split) => dropInvoiceNumberCoding(split)) ?? result.emailBudgetSplits,
  };
}

