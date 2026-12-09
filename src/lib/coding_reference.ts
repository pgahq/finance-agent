import { debug } from '@pga/logger';
import { CODING_FIELDS, CODING_FIELD_LABELS, type CodingField, type CodingReferenceDetection, type CodingReferenceRequest } from './coding_reference_text.js';
import type { DatabaseConnection } from './database.js';
import { OMITTED_EVENT_FALLBACK_LABEL } from './event_worktag.js';
import { escapeWqlLiteral } from './invoice_scores.js';
import type { EmailWorktags, FinalInvoiceLine } from './invoice_lines.js';
import {
  referenceDescriptor,
  referenceIds,
  referenceWid,
  type ReferenceId,
} from './invoice_snapshots.js';
import { asArray, isLineOfBusinessReferenceId, type RelatedLob } from './related_worktags.js';
import type { EmailCompanyMatch } from './reference_ids.js';
import {
  executeWorkdayQuery,
  getSupplierInvoice,
  type AppliedFallback,
  type WorkdayConfig,
} from './workday.js';

export interface ReferenceLineCoding {
  costCenterId?: string;
  fundId?: string;
  spendCategoryId?: string;
  lineOfBusiness?: { id: string; type?: string };
  eventWid?: string;
  eventId?: string;
  memo?: string;
  /** Worktags that are none of cost center, fund, or line of business; an event is picked out of these. */
  otherWorktags: Array<{ ids: string[]; wid?: string; refId?: string }>;
}

export interface ReferenceInvoiceCoding {
  invoiceNumber: string;
  workdayId: string;
  canceled: boolean;
  company?: EmailCompanyMatch;
  lines: ReferenceLineCoding[];
}

const LINE_OF_BUSINESS_ID_TYPES = new Set(['Organization_Reference_ID', 'Custom_Organization_Reference_ID']);

function textOf(value: unknown): string | undefined {
  const raw = value && typeof value === 'object' && '$value' in (value as Record<string, unknown>)
    ? (value as Record<string, unknown>).$value
    : value;
  if (raw == null) return undefined;
  const text = String(raw).trim();
  return text || undefined;
}

function parseReferenceLine(line: Record<string, unknown>): ReferenceLineCoding {
  const coding: ReferenceLineCoding = { otherWorktags: [] };
  for (const worktag of asArray(line.Worktags_Reference)) {
    const ids = referenceIds(worktag);
    if (!ids.length) continue;
    const typed = (type: string) => ids.find((id: ReferenceId) => id.type === type)?.value;
    const lob = ids.find((id: ReferenceId) => LINE_OF_BUSINESS_ID_TYPES.has(id.type ?? '') && isLineOfBusinessReferenceId(id.value));
    const costCenter = typed('Cost_Center_Reference_ID');
    const fund = typed('Fund_ID');
    if (costCenter && !coding.costCenterId) coding.costCenterId = costCenter;
    else if (fund && !coding.fundId) coding.fundId = fund;
    else if (lob && !coding.lineOfBusiness) coding.lineOfBusiness = { id: lob.value, ...(lob.type ? { type: lob.type } : {}) };
    else {
      coding.otherWorktags.push({
        ids: ids.map((id: ReferenceId) => id.value),
        ...(referenceWid(worktag) ? { wid: referenceWid(worktag) } : {}),
        ...(ids.find((id: ReferenceId) => id.type && id.type !== 'WID')?.value
          ? { refId: ids.find((id: ReferenceId) => id.type && id.type !== 'WID')?.value }
          : {}),
      });
    }
  }
  const spendCategory = referenceIds(line.Spend_Category_Reference).find((id: ReferenceId) => id.type === 'Spend_Category_ID')?.value;
  if (spendCategory) coding.spendCategoryId = spendCategory;
  const memo = textOf(line.Memo);
  if (memo) coding.memo = memo;
  return coding;
}

function lineOrderOf(line: Record<string, unknown>): number {
  const order = Number(textOf(line.Line_Order));
  return Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER;
}

/** The coding on a Get_Supplier_Invoices Supplier_Invoice_Data object, one entry per line in line order. */
export function parseReferenceInvoice(
  invoice: unknown,
  identity: { invoiceNumber: string; workdayId: string; canceled?: boolean }
): ReferenceInvoiceCoding {
  const data = (invoice && typeof invoice === 'object' ? invoice : {}) as Record<string, unknown>;
  const lines = asArray(data.Invoice_Line_Replacement_Data)
    .filter((line): line is Record<string, unknown> => Boolean(line) && typeof line === 'object')
    .sort((a, b) => lineOrderOf(a) - lineOrderOf(b))
    .map(parseReferenceLine);
  const companyIds = referenceIds(data.Company_Reference);
  const companyWid = companyIds.find((id: ReferenceId) => id.type === 'WID')?.value;
  const companyRefId = companyIds.find((id: ReferenceId) => id.type === 'Company_Reference_ID')?.value;
  const companyName = referenceDescriptor(data.Company_Reference);
  return {
    invoiceNumber: identity.invoiceNumber,
    workdayId: identity.workdayId,
    canceled: Boolean(identity.canceled),
    ...(companyWid || companyRefId ? {
      company: {
        ...(companyWid ? { workdayId: companyWid } : {}),
        ...(companyRefId ? { referenceId: companyRefId } : {}),
        ...(companyName ? { name: companyName } : {}),
        origin: 'reference' as const,
      },
    } : {}),
    lines,
  };
}

export type CodingReferenceLookup =
  | { status: 'found'; coding: ReferenceInvoiceCoding }
  | { status: 'not_found' }
  | { status: 'ambiguous'; matches: number };

function isTrue(value: unknown): boolean {
  return value === true || value === 'true' || value === 1;
}

/**
 * Finds the earlier invoice by its Workday invoice number and reads its coding. A Workday or database error
 * propagates so the run fails instead of coding the invoice without the reference it was asked to copy.
 */
export async function lookupCodingReference(
  context: { workdayConfig: WorkdayConfig; dbConnection?: DatabaseConnection },
  request: CodingReferenceRequest,
  deps: {
    resolveOrgWorktagKinds?: (ids: string[]) => Promise<Map<string, 'lob' | 'event'>>;
    excludeWorkdayId?: string;
  } = {}
): Promise<CodingReferenceLookup> {
  const result = await executeWorkdayQuery(
    context.workdayConfig,
    `SELECT workdayID, invoiceNumber, isCanceled
     FROM supplierInvoices (dataSourceFilter = supplierInvoicesFilter)
     WHERE invoiceNumber = '${escapeWqlLiteral(request.invoiceNumber)}'`
  );
  const rows = ((result.data ?? []) as Array<Record<string, unknown>>)
    .filter((row) => typeof row.workdayID === 'string' && row.workdayID !== deps.excludeWorkdayId);
  if (rows.length === 0) return { status: 'not_found' };
  const live = rows.filter((row) => !isTrue(row.isCanceled));
  const candidates = live.length ? live : rows;
  if (candidates.length > 1) return { status: 'ambiguous', matches: candidates.length };
  const row = candidates[0];
  const workdayId = String(row.workdayID);
  const invoice: unknown = await getSupplierInvoice(context, workdayId);
  const coding = parseReferenceInvoice(invoice, {
    invoiceNumber: request.invoiceNumber,
    workdayId,
    canceled: isTrue(row.isCanceled),
  });

  const otherIds = [...new Set(coding.lines.flatMap((line) => line.otherWorktags.flatMap((worktag) => worktag.ids)))];
  if (otherIds.length && deps.resolveOrgWorktagKinds) {
    const kinds = await deps.resolveOrgWorktagKinds(otherIds);
    for (const line of coding.lines) {
      const event = line.otherWorktags.find((worktag) =>
        worktag.ids.some((id) => (kinds.get(id) ?? kinds.get(id.toLowerCase())) === 'event'));
      if (event?.wid) line.eventWid = event.wid;
      else if (event?.refId) line.eventId = event.refId;
    }
  }
  return { status: 'found', coding };
}

/** Which coding fields the note or email names itself, so the copy never overrides them. */
export interface ExplicitCoding {
  company: boolean;
  costCenter: boolean;
  spendCategory: boolean;
  lineOfBusiness: boolean;
  fund: boolean;
  event: boolean;
}

export function explicitCoding(
  emailWorktags: EmailWorktags | undefined,
  emailCompany: EmailCompanyMatch | undefined
): ExplicitCoding {
  return {
    company: Boolean(emailCompany?.workdayId || emailCompany?.referenceId),
    costCenter: Boolean(emailWorktags?.costCenterId),
    spendCategory: Boolean(emailWorktags?.spendCategoryReferenceId),
    lineOfBusiness: Boolean(emailWorktags?.lobReferenceId),
    fund: Boolean(emailWorktags?.fundReferenceId),
    event: Boolean(emailWorktags?.eventWid),
  };
}

export type CodingReferenceStatus =
  | 'applied'
  | 'line_count_mismatch'
  | 'not_found'
  | 'ambiguous_invoice'
  | 'ambiguous_references'
  | 'budget_split'
  | 'split_lines'
  | 'default_company'
  | 'not_modifying';

export interface CodingReferenceOutcome {
  status: CodingReferenceStatus;
  invoiceNumber?: string;
  invoiceNumbers?: string[];
  copied: CodingField[];
  /** Requested fields left as the note or email names them. */
  keptExplicit: CodingField[];
  lineCount?: number;
  referenceLineCount?: number;
  canceled?: boolean;
  /** The copied company was dropped again because the lines could not be copied. */
  companyDropped?: boolean;
  /** The earlier invoice's lines carry different coding from each other, so copying by line position depends on line order. */
  orderSensitive?: boolean;
}

const UNAPPLIED_STATUSES: readonly CodingReferenceStatus[] = [
  'line_count_mismatch', 'not_found', 'ambiguous_invoice', 'ambiguous_references', 'budget_split', 'split_lines', 'default_company', 'not_modifying',
];

/** The company moves on the invoice header, so the line copy cannot report it; the caller adds what it did. */
export function withCompanyOutcome(
  outcome: CodingReferenceOutcome,
  request: CodingReferenceRequest,
  company: { copied: boolean; explicit: boolean }
): CodingReferenceOutcome {
  if (outcome.status !== 'applied' || !request.fields.includes('company')) return outcome;
  const add = (fields: CodingField[]) => CODING_FIELDS.filter((field) => field === 'company' || fields.includes(field));
  if (company.copied) return { ...outcome, copied: add(outcome.copied) };
  if (company.explicit) return { ...outcome, keptExplicit: add(outcome.keptExplicit) };
  return outcome;
}

export function codingReferenceFailed(outcome: CodingReferenceOutcome | undefined): boolean {
  return Boolean(outcome && UNAPPLIED_STATUSES.includes(outcome.status));
}

export function unappliedCodingReference(
  status: Exclude<CodingReferenceStatus, 'applied'>,
  detection: CodingReferenceDetection,
  extra: Partial<CodingReferenceOutcome> = {}
): CodingReferenceOutcome {
  return {
    status,
    ...(detection.request ? { invoiceNumber: detection.request.invoiceNumber } : {}),
    ...(detection.ambiguous ? { invoiceNumbers: detection.ambiguous } : {}),
    copied: [],
    keptExplicit: [],
    ...extra,
  };
}

function setLobRelation(
  relatedLobByCostCenter: Map<string, RelatedLob>,
  costCenterId: string | null | undefined,
  lob: { id: string; type?: string }
): void {
  if (!costCenterId || !lob.type || lob.type === 'Organization_Reference_ID') return;
  const id = { type: lob.type, value: lob.id };
  const existing = relatedLobByCostCenter.get(costCenterId);
  if (existing) {
    const allowedIds = existing.allowedIds ?? [];
    if (!allowedIds.some((allowed) => allowed.type === id.type && allowed.value === id.value)) {
      relatedLobByCostCenter.set(costCenterId, {
        ...existing,
        allowedReferenceIds: existing.allowedReferenceIds.includes(lob.id) ? existing.allowedReferenceIds : [...existing.allowedReferenceIds, lob.id],
        allowedIds: [...allowedIds, id],
      });
    }
    return;
  }
  relatedLobByCostCenter.set(costCenterId, {
    requiredOnTransaction: false,
    defaultReferenceId: lob.id,
    allowedReferenceIds: [lob.id],
    defaultIds: [id],
    allowedIds: [id],
  });
}

/**
 * Copies line N of the earlier invoice onto line N of this one. Fields the note or email names itself stay as
 * named, and a cost center and its line of business always travel together, since a line of business must be one the
 * cost center allows: copying a cost center copies the earlier line's line of business with it, or clears the line's
 * own so the related-line-of-business rule picks one the new cost center allows. A line count that differs leaves
 * every line untouched. Lines are matched by position, so when the earlier lines carry different coding the outcome
 * says the result depends on line order.
 */
export function applyCodingReference(options: {
  lines: FinalInvoiceLine[];
  reference: ReferenceInvoiceCoding;
  request: CodingReferenceRequest;
  explicit: ExplicitCoding;
  relatedLobByCostCenter?: Map<string, RelatedLob>;
}): { lines: FinalInvoiceLine[]; relatedLobByCostCenter: Map<string, RelatedLob>; outcome: CodingReferenceOutcome } {
  const { lines, reference, request, explicit } = options;
  const relatedLobByCostCenter = new Map(options.relatedLobByCostCenter ?? []);
  const base = {
    invoiceNumber: reference.invoiceNumber,
    canceled: reference.canceled,
    lineCount: lines.length,
    referenceLineCount: reference.lines.length,
  };
  if (lines.length !== reference.lines.length) {
    return { lines, relatedLobByCostCenter, outcome: { status: 'line_count_mismatch', copied: [], keptExplicit: [], ...base } };
  }
  if (lines.some((line) => line.supplierInvoiceSplitLineData?.length)) {
    return { lines, relatedLobByCostCenter, outcome: { status: 'split_lines', copied: [], keptExplicit: [], ...base } };
  }

  const codingPairKept = explicit.costCenter || explicit.lineOfBusiness;
  const wants = (field: CodingField) => request.fields.includes(field);
  const keptExplicit = new Set<CodingField>();
  const keep = (field: CodingField, kept: boolean): boolean => {
    if (!wants(field)) return false;
    if (kept) keptExplicit.add(field);
    return !kept;
  };
  const copyCostCenter = keep('costCenter', codingPairKept);
  const copyLob = keep('lineOfBusiness', codingPairKept);
  const lobFollowsCostCenter = copyCostCenter;
  const copySpend = keep('spendCategory', explicit.spendCategory);
  const copyFund = keep('fund', explicit.fund);
  const copyEvent = keep('event', explicit.event);
  const copyMemo = wants('memo');

  const copied = new Set<CodingField>();
  const next = lines.map((line, index) => {
    const source = reference.lines[index];
    const updated: FinalInvoiceLine = { ...line };
    const costCenterCopied = copyCostCenter && Boolean(source.costCenterId);
    if (costCenterCopied) {
      updated.costCenterId = source.costCenterId;
      copied.add('costCenter');
    }
    if ((copyLob || (lobFollowsCostCenter && costCenterCopied)) && source.lineOfBusiness) {
      updated.lineOfBusinessId = source.lineOfBusiness.id;
      setLobRelation(relatedLobByCostCenter, updated.costCenterId, source.lineOfBusiness);
      copied.add('lineOfBusiness');
    } else if (costCenterCopied && lobFollowsCostCenter) {
      updated.lineOfBusinessId = null;
    }
    if (copySpend && source.spendCategoryId) {
      updated.spendCategoryId = source.spendCategoryId;
      copied.add('spendCategory');
    }
    if (copyFund && source.fundId) {
      updated.fundId = source.fundId;
      copied.add('fund');
    }
    if (copyEvent && (source.eventWid || source.eventId)) {
      updated.eventWid = source.eventWid ?? null;
      updated.eventId = source.eventWid ? null : source.eventId ?? null;
      copied.add('event');
    }
    if (copyMemo && source.memo) {
      updated.memo = source.memo;
      copied.add('memo');
    }
    return updated;
  });

  const signatures = new Set(reference.lines.map((source) => JSON.stringify([
    source.costCenterId ?? null, source.spendCategoryId ?? null, source.lineOfBusiness?.id ?? null, source.fundId ?? null,
    source.eventWid ?? source.eventId ?? null, copyMemo ? source.memo ?? null : null,
  ])));

  return {
    lines: next,
    relatedLobByCostCenter,
    outcome: {
      status: 'applied',
      ...(signatures.size > 1 ? { orderSensitive: true } : {}),
      copied: CODING_FIELDS.filter((field) => copied.has(field)),
      keptExplicit: CODING_FIELDS.filter((field) => keptExplicit.has(field)),
      ...base,
    },
  };
}

/** A fallback flag stays set only while some line still lacks the value the fallback would supply. */
export function reconcileLineFallbacks<T extends { fund: boolean; costCenter: boolean; spendCategory: boolean; lineOfBusiness: boolean }>(
  fallbacks: T,
  lines: FinalInvoiceLine[]
): T {
  return {
    ...fallbacks,
    fund: fallbacks.fund && lines.some((line) => !line.fundId),
    costCenter: fallbacks.costCenter && lines.some((line) => !line.costCenterId),
    spendCategory: fallbacks.spendCategory && lines.some((line) => !line.spendCategoryId),
    lineOfBusiness: fallbacks.lineOfBusiness && lines.some((line) => !line.lineOfBusinessId),
  };
}

function fieldList(fields: CodingField[]): string {
  return fields.map((field) => CODING_FIELD_LABELS[field]).join(', ');
}

const NOT_COPIED_TAIL = 'No coding was copied from it, so the lines use the usual coding rules: coding named in the note or email, the purchase order, then the default fallbacks.';

/**
 * The Workday note for a coding reference. `appliedFallbacks` is what the accepted payload carried, so a repair
 * retry that dropped a worktag never leaves the note claiming it was copied.
 */
export function formatCodingReferenceNotes(
  outcome: CodingReferenceOutcome | undefined,
  appliedFallbacks: AppliedFallback[] = []
): string {
  if (!outcome) return '';
  const number = outcome.invoiceNumber ?? 'an earlier invoice';
  switch (outcome.status) {
    case 'applied': {
      const labels = new Set(appliedFallbacks.map((fallback) => fallback.label));
      const dropped: CodingField[] = [];
      if (labels.has('omitted Line of Business worktag')) dropped.push('lineOfBusiness');
      if (labels.has(OMITTED_EVENT_FALLBACK_LABEL)) dropped.push('event');
      const copied = outcome.copied.filter((field) => !dropped.includes(field));
      const changedByRetry = appliedFallbacks.some((fallback) => fallback.field === 'duplicateWorktags' || fallback.field === 'poPassthroughWorktags');
      const parts = [
        copied.length
          ? `Coding reference: copied ${fieldList(copied)} from ${number}${outcome.canceled ? ' (that invoice is canceled)' : ''}, line by line across ${outcome.lineCount} line${outcome.lineCount === 1 ? '' : 's'}.`
          : `Coding reference: ${number} was named for coding, but it had no value to copy for the requested fields.`,
        outcome.orderSensitive ? 'The earlier invoice\'s lines have different coding and were matched to this invoice by line position; check that the lines are in the same order.' : '',
        dropped.length ? `Workday did not accept ${fieldList(dropped)}, so ${dropped.length === 1 ? 'it was' : 'they were'} left off.` : '',
        outcome.keptExplicit.length ? `Kept the coding the note or email names for ${fieldList(outcome.keptExplicit)}.` : '',
        changedByRetry ? 'A repair retry changed worktags on the submitted lines; check the coding before approving.' : '',
      ].filter(Boolean);
      return `\n\n${parts.join(' ')}`;
    }
    case 'line_count_mismatch':
      return `\n\nCoding reference: ${number} was named for coding, but it has ${outcome.referenceLineCount} line${outcome.referenceLineCount === 1 ? '' : 's'} and this invoice has ${outcome.lineCount}, so its coding could not be matched line by line. ${NOT_COPIED_TAIL}${outcome.companyDropped ? ' Its company was not used either.' : ''}`;
    case 'not_found':
      return `\n\nCoding reference: ${number} was named for coding, but no invoice with that number was found in Workday. ${NOT_COPIED_TAIL}`;
    case 'ambiguous_invoice':
      return `\n\nCoding reference: more than one invoice in Workday has the number ${number}, so it could not be used for coding. ${NOT_COPIED_TAIL}`;
    case 'ambiguous_references':
      return `\n\nCoding reference: the note or email names more than one earlier invoice for coding (${(outcome.invoiceNumbers ?? []).join(', ')}), so none was used. ${NOT_COPIED_TAIL}`;
    case 'budget_split':
      return `\n\nCoding reference: ${number} was named for coding, but the invoice is also split across budgets, which sets the line coding. ${NOT_COPIED_TAIL}${outcome.companyDropped ? ' Its company was not used either.' : ''}`;
    case 'split_lines':
      return `\n\nCoding reference: ${number} was named for coding, but this invoice has lines split across purchase order rows, which cannot be matched line by line. ${NOT_COPIED_TAIL}${outcome.companyDropped ? ' Its company was not used either.' : ''}`;
    case 'default_company':
      return `\n\nCoding reference: ${number} was named for coding, but the invoice company is the default OCR company, which takes no line coding of its own. ${NOT_COPIED_TAIL}`;
    case 'not_modifying':
      return `\n\nCoding reference: ${number} was named for coding. This run only added notes and did not change the invoice, so no coding was copied.`;
  }
}

/** One line for the Slack review list when a named coding reference could not be applied. */
export function codingReferenceReviewLine(outcome: CodingReferenceOutcome | undefined): string | undefined {
  if (!outcome) return undefined;
  const number = outcome.invoiceNumber ?? 'the earlier invoice';
  switch (outcome.status) {
    case 'applied':
      return outcome.orderSensitive
        ? `Coding copied from ${number} by line position and its lines differ from each other: check the line order.`
        : undefined;
    case 'line_count_mismatch':
      return `Coding from ${number} not copied: it has ${outcome.referenceLineCount} lines and this invoice has ${outcome.lineCount}.`;
    case 'not_found':
      return `Coding from ${number} not copied: no invoice with that number was found in Workday.`;
    case 'ambiguous_invoice':
      return `Coding from ${number} not copied: more than one invoice has that number.`;
    case 'ambiguous_references':
      return `Coding not copied: the note or email names more than one earlier invoice (${(outcome.invoiceNumbers ?? []).join(', ')}).`;
    case 'budget_split':
      return `Coding from ${number} not copied: the invoice is split across budgets.`;
    case 'split_lines':
      return `Coding from ${number} not copied: lines are split across purchase order rows.`;
    case 'default_company':
      return `Coding from ${number} not copied: the invoice company is the default OCR company.`;
    default:
      return undefined;
  }
}

export function debugCodingReference(outcome: CodingReferenceOutcome | undefined): void {
  if (outcome) debug('Coding reference outcome', outcome);
}
