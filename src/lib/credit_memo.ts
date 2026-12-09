import { chargeAmount, type FinalInvoiceLine } from './invoice_lines.js';

/**
 * A credit memo is never booked as a regular supplier invoice with a negative total. AP enters it as a Supplier
 * Invoice Adjustment (a credit) against the invoice it credits, or as an unlinked adjustment when no original is named.
 */

const CREDIT_TITLE = /(?<![a-z0-9])credit[\s_.-]*(?:memo(?:randum)?|note)s?(?![a-z0-9])/i;
const INVOICE_TITLE = /(?<![a-z0-9])invoice(?![a-z0-9])|(?<![a-z0-9])inv[\s_-]?\d/i;

export type CreditMemoBasis = 'title' | 'negative_total';

export interface CreditMemoDetection {
  isCreditMemo: boolean;
  basis?: CreditMemoBasis;
}

export interface CreditMemoSignals {
  /** Every document in the invoice's cluster, the invoice file first and its backup after it. */
  fileNames: string[];
  extractedAmountDue?: string | null;
  /** Lines as submitted, in the sign the document prints them. */
  lines: Array<Pick<FinalInvoiceLine, 'extendedAmount' | 'unitCost' | 'quantity'>>;
  /** Rows the extraction read from the document, before any line was synthesized. */
  extractedLineCount: number;
}

function netLineAmount(lines: CreditMemoSignals['lines']): number {
  return lines.reduce((sum, line) => sum + (lineAmount(line) ?? 0), 0);
}

function lineAmount(line: CreditMemoSignals['lines'][number]): number | undefined {
  if (line.extendedAmount != null) return line.extendedAmount;
  if (line.unitCost != null) return line.unitCost * (line.quantity ?? 1);
  return undefined;
}

/**
 * A document is a credit memo when its invoice file is titled "credit memo" or "credit note" and no other file in the
 * cluster is titled like an invoice (backup such as a W-9 does not count against it), or when
 * the amount due is printed negative and the lines agree (net negative, or no row was read at all). A stray minus on
 * an invoice whose lines are positive stays an invoice.
 */
export function detectCreditMemo(signals: CreditMemoSignals): CreditMemoDetection {
  const [invoiceFile, ...otherFiles] = signals.fileNames;
  if (invoiceFile !== undefined && CREDIT_TITLE.test(invoiceFile)
    && otherFiles.every(name => CREDIT_TITLE.test(name) || !INVOICE_TITLE.test(name))) {
    return { isCreditMemo: true, basis: 'title' };
  }
  const amountDue = chargeAmount(signals.extractedAmountDue);
  if (amountDue != null && amountDue < 0 && (signals.extractedLineCount === 0 || netLineAmount(signals.lines) < 0)) {
    return { isCreditMemo: true, basis: 'negative_total' };
  }
  return { isCreditMemo: false };
}

/**
 * Lines for a Supplier Invoice Adjustment. Workday takes a credit memo as positive amounts on an adjustment that
 * decreases the supplier liability, so lines the document prints as credits are flipped; lines printed positive are
 * already in that sign. Every line goes in as an amount-only credit line, never as PO quantity.
 */
export function toCreditAdjustmentLines(lines: FinalInvoiceLine[]): FinalInvoiceLine[] {
  const sign = netLineAmount(lines) < 0 ? -1 : 1;
  return lines.map(line => {
    const amount = lineAmount(line);
    return {
      ...line,
      creditAdjustmentLine: true,
      quantity: sign < 0 && line.quantity != null ? Math.abs(line.quantity) : line.quantity,
      unitCost: sign < 0 && line.unitCost != null ? Math.abs(line.unitCost) : line.unitCost,
      // An amount-only line is sent as its extended amount, so a line printed as quantity x price gets it now.
      extendedAmount: amount != null ? Math.round(sign * amount * 1000) / 1000 + 0 : line.extendedAmount,
    };
  });
}

export interface OriginalInvoiceCandidate {
  kind: 'supin' | 'supplier_number';
  value: string;
}

export interface OriginalInvoiceLink {
  workdayId: string;
  /** Workday invoice number (SUPIN). */
  invoiceNumber?: string;
  suppliersInvoiceNumber?: string;
}

// Wording that names the original: "original invoice", "against SUPIN-1", "credit for SUPIN-1", "adjusts SUPIN-1". "Apply this
// credit to SUPIN-1" is not here: the supplier may be offering a place to use the credit, not naming the original.
const NAMES_ORIGINAL = '(?:original(?:\\s+invoice)?|invoice\\s+being\\s+credited|against(?:\\s+invoice)?|credit(?:s|ed|ing)?(?:\\s+memo)?\\s+(?:(?:was|is|were)\\s+)?(?:for|on)(?:\\s+invoice)?|(?:adjust(?:s|ment|ing)?|appl(?:y|ies|ied|ying))\\s+(?:to|for|against)(?:\\s+invoice)?)';
// The id has to follow the naming wording directly, so an id the sentence rules out ("not SUPIN-2") is not read.
const SUPIN_AFTER_NAMING = new RegExp(`\\b${NAMES_ORIGINAL}\\s*(?:(?:is|was)\\s+)?(?:no\\.?|number|#)?\\s*[:#-]?\\s*SUPIN[-\\s]?(\\d{4,})\\b`, 'gi');
const SUPIN_BEFORE_NAMING = /\bSUPIN[-\s]?(\d{4,})\s+(?:is|was)\s+(?:the\s+)?(?:original(?:\s+invoice)?|invoice\s+being\s+credited)\b/gi;
const NEGATION = /\b(?:not|never|unrelated|ignore|excluding|except)\b|n't\b/i;
const OFFER_CONTEXT = /\b(?:can|could|would|may|might|offer(?:s|ed|ing)?|option|instead|alternatively|rather|happy|unless|if)\b/i;
const BARE_SUPIN = /^\W*SUPIN[-\s]?\d{4,}\W*$/i;
const CODING_CONTEXT = /\b(?:cod(?:e|ed|es|ing)|worktags?|cost\s*cent(?:er|re)|spend\s*categor(?:y|ies)|line\s*of\s*business)\b/i;
const SENTENCE_BREAK = /(?<=[.!?])\s+|\n+/;
const INVOICE_REFERENCE_PHRASE = new RegExp(
  '\\b(?:original\\s+invoice|invoice\\s+being\\s+credited|credit(?:s|ed|ing)?(?:\\s+memo)?\\s+(?:(?:was|is|were)\\s+)?(?:for\\s+|against\\s+|on\\s+)?invoice|against\\s+invoice|appl(?:y|ies|ied)\\s+to\\s+invoice|adjust(?:s|ment|ing)?\\s+(?:to\\s+|for\\s+|against\\s+)?invoice)'
  + '\\s*(?:no\\.?|number|num|#)?\\s*[:#-]?\\s*([A-Z0-9][A-Z0-9\\-_/.]{2,39})(?![A-Z0-9\\-_/.])',
  'gi'
);

function normalizeSupin(digits: string): string {
  return `SUPIN-${digits}`;
}

function sameToken(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The original invoice a credit memo says it applies to, read from the document's own text and from the AP note and
 * email. A SUPIN counts only in a sentence that names it as the original ("against SUPIN-1", "credit for SUPIN-1"), not
 * a coding request ("same coding as SUPIN-1"), an offer ("we can apply it to SUPIN-1"), or a remark about another
 * request. `exclude` holds the credit memo's own numbers. `anySupin` is for AP's internal notes: a line that is only
 * the SUPIN ("SUPIN-1") counts, because AP wrote it for that reason; a SUPIN inside other prose needs the wording above.
 */
export function findOriginalInvoiceCandidates(
  texts: Array<string | null | undefined>,
  exclude: string[] = [],
  options: { anySupin?: boolean } = {}
): OriginalInvoiceCandidate[] {
  const found: OriginalInvoiceCandidate[] = [];
  const add = (candidate: OriginalInvoiceCandidate) => {
    if (!found.some(existing => existing.kind === candidate.kind && sameToken(existing.value, candidate.value))) found.push(candidate);
  };
  for (const text of texts) {
    if (!text) continue;
    for (const sentence of text.split(SENTENCE_BREAK)) {
      if (!sentence.trim() || OFFER_CONTEXT.test(sentence)) continue;
      const addSupin = (digits: string) => {
        const value = normalizeSupin(digits);
        if (!exclude.some(own => sameToken(own, value))) add({ kind: 'supin', value });
      };
      // Only what follows the naming wording is read, and not after a negation ("this is not the original invoice SUPIN-2").
      const ruledOut = (match: RegExpMatchArray) => NEGATION.test(sentence.slice(0, match.index));
      if (!CODING_CONTEXT.test(sentence)) {
        if (options.anySupin === true) {
          const bare = sentence.match(BARE_SUPIN);
          if (bare) addSupin(bare[0].replace(/\D/g, ''));
        }
        for (const match of sentence.matchAll(SUPIN_AFTER_NAMING)) if (!ruledOut(match)) addSupin(match[1]);
        for (const match of sentence.matchAll(SUPIN_BEFORE_NAMING)) if (!ruledOut(match)) addSupin(match[1]);
      }
      for (const match of sentence.matchAll(INVOICE_REFERENCE_PHRASE)) {
        if (ruledOut(match)) continue;
        const value = match[1].replace(/[-_/.]+$/, '');
        if (!/\d/.test(value) || /^SUPIN/i.test(value)) continue;
        if (exclude.some(own => sameToken(own, value))) continue;
        add({ kind: 'supplier_number', value });
      }
    }
  }
  return found;
}

export type OriginalInvoiceResolution =
  | { status: 'linked'; original: OriginalInvoiceLink }
  | { status: 'unlinked'; reason: string };

export type OriginalInvoiceLookup =
  | { status: 'found'; original: OriginalInvoiceLink }
  | { status: 'not_found' }
  | { status: 'ambiguous' }
  | { status: 'other_supplier' }
  | { status: 'error' }
  | { status: 'incomplete' };

/**
 * Looks each named candidate up and links only when they all point at one live invoice of the same supplier.
 * Anything else leaves the adjustment unlinked, with the reason AP sees.
 */
export async function resolveOriginalInvoice(
  candidates: OriginalInvoiceCandidate[],
  lookup: (candidate: OriginalInvoiceCandidate) => Promise<OriginalInvoiceLookup>
): Promise<OriginalInvoiceResolution> {
  if (candidates.length === 0) {
    return { status: 'unlinked', reason: 'the credit memo and the conversation do not name an original invoice' };
  }
  if (candidates.length > 3) {
    return { status: 'unlinked', reason: `the credit memo and the conversation name ${candidates.length} possible original invoices` };
  }
  const found = new Map<string, OriginalInvoiceLink>();
  const problems: string[] = [];
  for (const candidate of candidates) {
    const result = await lookup(candidate);
    if (result.status === 'found') found.set(result.original.workdayId, result.original);
    else if (result.status === 'ambiguous') problems.push(`${candidate.value} matches more than one invoice in Workday`);
    else if (result.status === 'other_supplier') problems.push(`${candidate.value} is on a different supplier in Workday`);
    else if (result.status === 'error') problems.push(`the Workday lookup for ${candidate.value} failed`);
    else if (result.status === 'incomplete') problems.push(`the search of this supplier's invoices for ${candidate.value} did not finish, so a second invoice with that number could not be ruled out`);
    else problems.push(`${candidate.value} was not found in Workday for this supplier`);
  }
  if (found.size === 1 && problems.length === 0) return { status: 'linked', original: [...found.values()][0] };
  if (found.size > 1) {
    return { status: 'unlinked', reason: `the references named match more than one invoice (${[...found.values()].map(o => o.invoiceNumber ?? o.workdayId).join(', ')})` };
  }
  if (found.size === 1) {
    return { status: 'unlinked', reason: `the references named do not agree on one invoice (${problems.join('; ')})` };
  }
  return { status: 'unlinked', reason: problems.join('; ') };
}

export function originalInvoiceLabel(original: Pick<OriginalInvoiceLink, 'workdayId' | 'invoiceNumber' | 'suppliersInvoiceNumber'>): string {
  const number = original.invoiceNumber ?? original.workdayId;
  return original.suppliersInvoiceNumber && original.suppliersInvoiceNumber !== number
    ? `${number} (supplier invoice number ${original.suppliersInvoiceNumber})`
    : number;
}

export interface CreditAdjustmentOutcome {
  original?: OriginalInvoiceLink;
  unlinkedReason?: string;
}

/** The note AP reads on the Workday adjustment; it describes the payload Workday accepted. */
export function creditAdjustmentNote(outcome: CreditAdjustmentOutcome): string {
  const base = 'Credit memo: entered as a Supplier Invoice Adjustment (a credit that decreases what is owed to the supplier), not as a regular invoice. Amounts are entered as positive credit amounts.';
  if (outcome.original) {
    return `${base} Adjusts ${originalInvoiceLabel(outcome.original)}.`;
  }
  return `${base} No original invoice was linked: ${outcome.unlinkedReason ?? 'none was named'}. Link the original invoice in Workday if it is known.`;
}

/** The Slack line for the same outcome. */
export function creditAdjustmentSlackLine(outcome: CreditAdjustmentOutcome): string {
  return outcome.original
    ? `Entered as a credit adjustment against ${originalInvoiceLabel(outcome.original)}.`
    : `Entered as a credit adjustment. No original invoice was linked: ${outcome.unlinkedReason ?? 'none was named'}.`;
}
