import { debug } from '@pga/logger';
import { getAiResponse } from './ai.js';
import type { PurchaseOrderLine } from './workday.js';
import { mergeInvoiceLinesPromptFor, MergeInvoiceLinesSchema, type MergeInvoiceLinesResult } from '../prompts/merge_invoice_lines_prompt.js';
import {
  extractLineOfBusinessId,
  relatedLobAllowsId,
  relatedLobHasUsableValue,
  relatedLobIdsMatch,
  resolveRelatedLobId,
  type RelatedLob,
} from './related_worktags.js';
import { dropUnverifiedEventIds } from './event_worktag.js';
import { eventReferenceIdsFromWorktags, isQuantityDistributedSplits, worktagIdentity, type PurchaseOrderLineSplit } from './po_worktags.js';
import { sharesDescriptiveWord } from './po_service_lines.js';

export interface ExtractedInvoiceLine {
  description: string;
  descriptionCells?: string[] | null;
  quantity?: number | null;
  unitCost?: string | null;
  totalPrice?: string | null;
  hasDiscount?: boolean | null;
  /** The discount printed on the row, as printed (an amount or a percentage). */
  lineDiscount?: string | null;
  tableNumber?: number | null;
  sectionLabel?: string | null;
  /** The PO service line this row was matched to in code; the row stays an invoice line on that PO line. */
  pinnedPurchaseOrderLineId?: string | null;
}

export const INVOICE_LINE_DESCRIPTION_SEPARATOR = ' - ';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compactAmount(value: string): string {
  return value.replace(/[$,\s]/g, '');
}

function isCurrencyCell(value: string): boolean {
  return /\$/.test(value) && /^\$?-?[\d,]+(?:\.\d+)?$/.test(value.replace(/\s/g, ''));
}

function cellMatchesLineAmount(
  cell: string,
  line?: Pick<ExtractedInvoiceLine, 'quantity' | 'unitCost' | 'totalPrice'>
): boolean {
  if (isCurrencyCell(cell)) return true;
  if (!line) return false;
  const compact = compactAmount(cell);
  const candidates = [
    line.quantity != null ? String(line.quantity) : null,
    line.unitCost ?? null,
    line.totalPrice ?? null,
  ];
  return candidates.some(candidate => candidate != null && compactAmount(String(candidate)) === compact);
}

function containsAsToken(haystack: string, needle: string): boolean {
  if (haystack.length <= needle.length) return false;
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(needle)}([^A-Za-z0-9]|$)`, 'i').test(haystack);
}

function identifyingCells(
  cells: Array<string | null | undefined> | null | undefined,
  line?: Pick<ExtractedInvoiceLine, 'quantity' | 'unitCost' | 'totalPrice'>
): string[] {
  const cleaned: string[] = [];
  for (const raw of cells ?? []) {
    const cell = raw?.replace(/\s+/g, ' ').trim();
    if (!cell || cellMatchesLineAmount(cell, line)) continue;
    const lower = cell.toLowerCase();
    if (cleaned.some(existing => existing.toLowerCase() === lower)) continue;
    cleaned.push(cell);
  }
  return cleaned.filter((cell, index) => (
    !cleaned.some((other, otherIndex) => (
      otherIndex !== index
      && other.length > cell.length
      && containsAsToken(other, cell)
    ))
  ));
}

export function composeInvoiceLineDescription(
  cells?: Array<string | null | undefined> | null,
  description?: string | null,
  line?: Pick<ExtractedInvoiceLine, 'quantity' | 'unitCost' | 'totalPrice'>
): string | undefined {
  const fromDescription = identifyingCells([description], line);
  const original = fromDescription.length
    ? fromDescription.join(INVOICE_LINE_DESCRIPTION_SEPARATOR)
    : undefined;
  const fromCells = identifyingCells(cells, line);
  if (!fromCells.length) return original;
  const composed = fromCells.join(INVOICE_LINE_DESCRIPTION_SEPARATOR);
  if (isFreightOrHandlingLine(composed) && !isFreightOrHandlingLine(original)) {
    return original;
  }
  return composed;
}

export function withComposedLineDescriptions<T extends ExtractedInvoiceLine>(lines: T[]): T[] {
  return lines.map(line => {
    const composed = composeInvoiceLineDescription(line.descriptionCells, line.description, line);
    if (!composed || composed === line.description) return line;
    return { ...line, description: composed };
  });
}

export function pinExtractedLineDescriptions(
  merged: FinalInvoiceLine[],
  extracted: ExtractedInvoiceLine[]
): FinalInvoiceLine[] {
  return merged.map((line, index) => {
    const extractedDescription = extracted[index]?.description;
    if (!extractedDescription || extractedDescription === line.description) return line;
    return { ...line, description: extractedDescription };
  });
}

export interface FinalInvoiceLine {
  lineOrder: number;
  description: string;
  memo?: string | null;
  quantity?: number | null;
  unitCost?: number | null;
  extendedAmount?: number | null;
  hasDiscount?: boolean | null;
  costCenterId?: string | null;
  fundId?: string | null;
  spendCategoryId?: string | null;
  lineOfBusinessId?: string | null;
  eventId?: string | null;
  eventWid?: string | null;
  shipToAddressId?: string | null;
  /** Company_Reference_ID of a company other than the invoice's, for an intercompany line. */
  intercompanyAffiliateId?: string | null;
  purchaseOrderLineId?: string | null;
  /** Ordered quantity of the matched PO line; set only for goods lines ordered by quantity. */
  purchaseOrderLineQuantity?: number | null;
  /** Unit cost of the matched PO line; set only for goods lines ordered by quantity. */
  purchaseOrderLineUnitCost?: number | null;
  /** Description of the matched PO line; the submitted Item Description when the PO line reference is sent. */
  purchaseOrderLineDescription?: string | null;
  /** Unit cost taken from the line total because it differs from the PO unit cost only by rounding. */
  unitCostFromLineTotal?: boolean;
  /** Workday rejected quantity 0 on a PO-linked line, so it must submit a positive quantity. */
  forcePositivePoQuantity?: boolean;
  /** Matched PO line is fully invoiced or closed: keep its coding, drop its reference. */
  omitPurchaseOrderLineReference?: boolean;
  poPassthroughWorktagsReference?: any[];
  supplierInvoiceSplitLineData?: PurchaseOrderLineSplit[];
  /** The PO service line code matched this row to; the line is never moved to header freight or tax. */
  pinnedPurchaseOrderLineId?: string | null;
  /** A line of a credit memo booked as a Supplier Invoice Adjustment: sent as an amount-only credit, never as PO quantity. */
  creditAdjustmentLine?: boolean;
}

// Extraction sets hasDiscount on merchandise rows that print a discounted net price.
// Only a row that credits money back is a discount line; a positive row is merchandise
// and must keep its quantity and PO line link so Workday records the PO as invoiced.
// A negative line is a credit whatever hasDiscount says: it must not invoice PO line quantity.
export function isDiscountLine(line: Pick<FinalInvoiceLine, 'hasDiscount' | 'extendedAmount' | 'unitCost' | 'creditAdjustmentLine'>): boolean {
  if (line.creditAdjustmentLine) return true;
  const amount = line.extendedAmount ?? line.unitCost;
  if (amount != null && amount < 0) return true;
  if (line.hasDiscount !== true) return false;
  return amount == null || amount <= 0;
}

// A line that submits a PO line reference takes that PO line's description; every other line, and a PO line with
// no description, keeps the supplier's. Only the submitted Item_Description changes: classification, matching and
// notes keep reading the invoice wording.
export function submittedItemDescription(
  line: Pick<FinalInvoiceLine, 'description' | 'purchaseOrderLineDescription'>,
  linksPoLine: boolean
): string {
  return (linksPoLine && line.purchaseOrderLineDescription?.trim()) || line.description;
}

// Workday rejects quantity 0 on an invoice line tied to a PO line ordered by quantity. Lines on a
// quantity-split PO line follow the split-quantity rules instead (unlinked when they carry no quantity).
export function requiresPositivePoQuantity(
  line: Pick<FinalInvoiceLine, 'hasDiscount' | 'extendedAmount' | 'unitCost' | 'purchaseOrderLineId' | 'purchaseOrderLineQuantity' | 'forcePositivePoQuantity' | 'omitPurchaseOrderLineReference' | 'supplierInvoiceSplitLineData'>
): boolean {
  if (!line.purchaseOrderLineId || isDiscountLine(line)) return false;
  if (isQuantityDistributedSplits(line.supplierInvoiceSplitLineData)) return false;
  if (line.forcePositivePoQuantity) return true;
  return !line.omitPurchaseOrderLineReference && (line.purchaseOrderLineQuantity ?? 0) > 0;
}

export interface BuiltInvoiceLines {
  lines: FinalInvoiceLine[];
  appliedFallbacks: LineFallbacks;
  relatedLobByCostCenter: Map<string, RelatedLob>;
  emailBudgetSplit?: EmailBudgetSplitOutcome;
  /** Rows the merge left without a PO line although the PO has open lines. */
  modelUnlinkedPoRows?: Array<{ lineOrder: number; description: string }>;
  /** Rows the merge linked to a PO line that does not describe them; the guard left them unlinked. */
  unlinkedPoRows?: Array<{ lineOrder: number; description: string }>;
  /** Event text the merge returned that is no worktag on any PO line; no event worktag was added for it. */
  unresolvedEventNames?: string[];
}

export interface LineFallbacks {
  fund: boolean;
  costCenter: boolean;
  spendCategory: boolean;
  lineOfBusiness: boolean;
}

export type InvoiceLineFallbackIds = {
  fundId?: string;
  costCenterId?: string;
  spendCategoryId?: string;
  lineOfBusinessId?: string;
};

export type RelatedLobLookup = (costCenterIds: string[]) => Promise<Map<string, RelatedLob>>;

// Decimal limits on Supplier_Invoice_Line_Replacement_Data in the Resource_Management WSDL.
const QUANTITY_DECIMALS = 2;
const UNIT_COST_DECIMALS = 6;
const EXTENDED_AMOUNT_DECIMALS = 3;
const AMOUNT_DECIMALS = 2;

// Shifting the exponent in the decimal string rounds 1.005 to 1.01, where Math.round(1.005 * 100)
// gives 100. Halves round away from zero so credits and charges round alike.
function roundToDecimals(value: number, decimals: number): number {
  const magnitude = Math.abs(value);
  const shifted = String(magnitude).includes('e')
    ? magnitude * 10 ** decimals
    : Number(`${magnitude}e${decimals}`);
  const rounded = Math.round(shifted) / 10 ** decimals;
  return value < 0 && rounded !== 0 ? -rounded : rounded;
}

function parseExtractedNumber(raw: string, decimals: number, signed = false): number | undefined {
  const parsed = parseFloat(raw.replace(/[^0-9.]/g, ''));
  if (isNaN(parsed)) return undefined;
  const negative = signed && (/^[^\d]*[-\u2212]/.test(raw) || /^\s*\(.*\)\s*$/.test(raw));
  return roundToDecimals(negative ? -parsed : parsed, decimals);
}

// Header totals are unsigned: Control_Amount_Total, freight, and tax parse through here.
export function parseExtractedAmount(raw: string): number | undefined {
  return parseExtractedNumber(raw, AMOUNT_DECIMALS);
}

// Line amounts keep a printed credit ("-$250.00" or "($250.00)") negative, so a discount row is not
// submitted as a charge, and keep the three decimals Extended_Amount allows.
export function parseExtractedLineAmount(raw: string): number | undefined {
  return parseExtractedNumber(raw, EXTENDED_AMOUNT_DECIMALS, true);
}

const NO_CHARGE_AMOUNTS = new Set(['nc', 'no charge', 'no cost', 'included', 'incl', 'free', 'waived', 'complimentary']);

/** A row printed with a word instead of an amount (`N/C`, `Included`, `No Charge`): it bills nothing. */
export function isNoChargeAmount(raw: string | null | undefined): boolean {
  const text = raw?.toLowerCase().replace(/[/.*]/g, '').replace(/\s+/g, ' ').trim();
  return text != null && NO_CHARGE_AMOUNTS.has(text);
}

// A unit cost keeps sub-cent precision (e.g. $224.9488753/h); rounding it to cents breaks quantity * unit cost.
export function parseExtractedUnitCost(raw: string): number | undefined {
  return parseExtractedNumber(raw, UNIT_COST_DECIMALS, true);
}

// true: printed as exactly zero or a no-charge word; false: a real or unreadable amount; undefined: nothing printed.
// Only a whole numeric token counts (`$0.00`, `(0)`), so text that merely contains a zero (`TBD 0`) and a tiny
// positive amount (`$0.0004`, which the line-amount rounding would turn into 0) are not free.
function printedAmountIsZero(raw: string | null | undefined): boolean | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  if (isNoChargeAmount(text)) return true;
  const digits = text.replace(/^\(\s*(.*?)\s*\)$/, '$1').replace(/^[-\u2212]?\s*\$?\s*/, '').replace(/\s*-$/, '');
  return /^(?:\d{1,3}(?:,\d{3})+|\d*)(?:\.\d+)?$/.test(digits) && /\d/.test(digits) && Number(digits.replace(/,/g, '')) === 0;
}

/**
 * A printed row that bills nothing (`Business Approved Free Diagnostics $0.00`, `N/C`, `Included`): every price it
 * prints is zero or a no-charge word. Freight and tax rows keep their own handling, a discount marker keeps a row,
 * and a row that prints a positive unit cost is a comped charge, not a free row.
 */
export function isFreeRow(row: ExtractedInvoiceLine): boolean {
  if (!row.description?.trim() || row.hasDiscount === true) return false;
  if (isFreightOrHandlingLine(row.description) || isTaxChargeDescription(row.description)) return false;
  const printed = [printedAmountIsZero(row.totalPrice), printedAmountIsZero(row.unitCost)].filter(zero => zero !== undefined);
  return printed.length > 0 && printed.every(Boolean);
}

const FREE_ROWS_LISTED = 5;

function listedDescriptions(rows: Array<{ description: string }>): string {
  const listed = rows.slice(0, FREE_ROWS_LISTED).map(row => `"${row.description.replace(/\s+/g, ' ').trim()}"`);
  const unlisted = rows.length - listed.length;
  if (unlisted > 0) listed.push(`${unlisted} more`);
  return listed.join(', ');
}

/** The AP note for rows left off the invoice because they bill nothing. */
export function freeRowsNote(rows: Array<{ description: string }>): string | undefined {
  if (rows.length === 0) return undefined;
  return `${rows.length === 1 ? 'Row' : 'Rows'} ${listedDescriptions(rows)} ${rows.length === 1 ? 'was' : 'were'} left off the invoice lines because`
    + ` ${rows.length === 1 ? 'it prints' : 'they print'} no charge. ${rows.length === 1 ? 'It adds' : 'They add'} nothing to the total,`
    + ` and a zero-quantity line cannot be invoiced against a PO line ordered by quantity.`;
}

/** The AP note for merged lines left off because they bill $0.00 although the document may print a price for them. */
export function zeroAmountLinesNote(lines: Array<{ description: string }>): string | undefined {
  if (lines.length === 0) return undefined;
  const many = lines.length > 1;
  return `${many ? 'Lines' : 'Line'} ${listedDescriptions(lines)} bill${many ? '' : 's'} $0.00 as read, so ${many ? 'they were' : 'it was'} left off the invoice lines.`
    + ` ${many ? 'They add' : 'It adds'} nothing to the total, and a zero-quantity line cannot be invoiced against a PO line ordered by quantity.`;
}

/**
 * Takes the free rows out of the printed rows so they never reach the PO line match. When every row is free the
 * rows are left alone, so an all-$0 invoice still submits what it printed.
 */
export function removeFreeRows<T extends ExtractedInvoiceLine>(rows: T[]): { rows: T[]; removed: T[] } {
  const removed = rows.filter(isFreeRow);
  if (removed.length === 0 || removed.length === rows.length) return { rows, removed: [] };
  const printsAPrice = (row: T) => Boolean(row.totalPrice?.trim() || row.unitCost?.trim());
  if (!rows.some(row => !isFreeRow(row) && printsAPrice(row))) return { rows, removed: [] };
  return { rows: rows.filter(row => !isFreeRow(row)), removed };
}

const RATE_ONLY_MIN_EXTENDED_ROWS = 3;
const RATE_ONLY_MIN_EXTENDED_SHARE = 0.8;

function printsPositiveUnitCost(row: ExtractedInvoiceLine): boolean {
  return (row.unitCost ? parseExtractedUnitCost(row.unitCost) ?? 0 : 0) > 0;
}

/**
 * A rate printed on its own: the row has a unit cost but no extended amount in a table where nearly every other
 * priced row prints one (`Project Coordinator $500.00/day` with the days and amount cells blank). Quantity
 * times rate would invent an amount the supplier did not bill, so the row stays off the invoice, unless the row prints a
 * quantity, which makes quantity times rate the amount the supplier billed.
 */
export function removeRateOnlyRows<T extends ExtractedInvoiceLine>(rows: T[]): { rows: T[]; removed: T[] } {
  const tableOf = (row: T) => row.tableNumber;
  // A row with no table number cannot be judged against a table, so it stays.
  // A printed quantity makes quantity times rate the supplier's amount, so only a row with no quantity can be rate-only.
  const rateOnlyCandidates = rows.filter(row => row.tableNumber != null
    && row.quantity == null
    && row.description?.trim()
    && !row.totalPrice?.trim()
    && row.hasDiscount !== true
    && printsPositiveUnitCost(row)
    && !isFreightOrHandlingLine(row.description)
    && !isTaxChargeDescription(row.description));
  if (rateOnlyCandidates.length === 0) return { rows, removed: [] };
  const removed = rateOnlyCandidates.filter(candidate => {
    const priced = rows.filter(row => row !== candidate && tableOf(row) === tableOf(candidate) && printsPositiveUnitCost(row));
    const extended = priced.filter(row => row.totalPrice?.trim());
    return extended.length >= RATE_ONLY_MIN_EXTENDED_ROWS && extended.length / priced.length >= RATE_ONLY_MIN_EXTENDED_SHARE;
  });
  if (removed.length === 0 || removed.length === rows.length) return { rows, removed: [] };
  return { rows: rows.filter(row => !removed.includes(row)), removed };
}

/** The AP note for rows left off because the supplier printed a rate and no amount for them. */
export function rateOnlyRowsNote(rows: Array<{ description: string; unitCost?: string | null }>): string | undefined {
  if (rows.length === 0) return undefined;
  const many = rows.length > 1;
  const described = rows.slice(0, FREE_ROWS_LISTED).map(row => `"${row.description.replace(/\s+/g, ' ').trim()}"${row.unitCost ? ` (${row.unitCost.trim()})` : ''}`);
  if (rows.length > described.length) described.push(`${rows.length - described.length} more`);
  return `${many ? 'Rows' : 'Row'} ${described.join(', ')} ${many ? 'print' : 'prints'} a rate but no amount while the other rows in the table print an amount, so ${many ? 'they were' : 'it was'} left off the invoice lines and ${many ? 'add' : 'adds'} nothing to the total. Confirm with the supplier whether ${many ? 'they are' : 'it is'} billed before approving.`;
}

const FREIGHT_CORE_WORDS = new Set(['freight', 'shipping', 'handling', 'delivery', 'deliveries', 'postage']);
const FREIGHT_CARRIER_WORDS = new Set(['ups', 'fedex', 'usps', 'dhl']);
const FREIGHT_ALLOWED_WORDS = new Set([
  ...FREIGHT_CORE_WORDS,
  ...FREIGHT_CARRIER_WORDS,
  'charge', 'charges', 'fee', 'fees', 'cost', 'costs', 'and', 'inbound', 'outbound', 's', 'h',
  'ground', 'overnight', 'express',
  'standard', 'priority', 'next', 'day', 'free', 'in', 'out',
  'air', 'ocean', 'parcel', 'home', 'local', 'rush', 'misc', 'surcharge',
  // Hazmat and environmental fees are freight only beside a freight word (`Hazmat/Environmental Delivery Fee`);
  // the anchor check keeps a bare `Hazmat Fee` or `Environmental Surcharge` a line.
  'hazmat', 'hazardous', 'environmental',
]);

const FREIGHT_WEIGHT_WORDS = new Set(['pound', 'pounds', 'lb', 'lbs', 'kg', 'kgs']);

function isAllowedFreightToken(token: string): boolean {
  return FREIGHT_ALLOWED_WORDS.has(token) || /^\d+$/.test(token);
}

function isFreightAnchorToken(token: string): boolean {
  return FREIGHT_CORE_WORDS.has(token) || FREIGHT_CARRIER_WORDS.has(token);
}

// Carrier rows lead with a pro or shipment number and print the billed weight,
// e.g. `FRN52118A - Freight Charge - 42,000.00 Pounds`. A pro number is up to four letters,
// at least five digits, then up to two letters; short item codes (`SKU123`) do not match.
function isShipmentReferenceToken(token: string): boolean {
  return /^[a-z]{0,4}\d{5,}[a-z]{0,2}$/.test(token) && /[a-z]/.test(token);
}

function normalizeLineDescription(description: string): string {
  return description
    .toLowerCase()
    .replace(/s\s*[&/]\s*h\b/g, 's and h')
    .replace(/&/g, ' and ')
    .replace(/[/_,-]+/g, ' ')
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A supplier's own charge code in front of a delivery row (`ODC - Delivery Charge`): two to four letters and a
// spaced dash. A code with digits (`SKU123`) names an item, so it is never stripped.
const SUPPLIER_CHARGE_CODE_PREFIX = /^\s*[A-Za-z]{2,4}\s+[-\u2013\u2014]\s+/;

function isFreightOrHandlingText(description: string): boolean {
  const normalized = normalizeLineDescription(description);
  if (!normalized) return false;
  if (normalized === 's and h') return true;
  const tokens = normalized.split(' ');
  // A leading pro/shipment number is only skipped on a row that prints a billed weight, so an
  // item code in front of freight words (`SKU123 Freight Charge`) stays merchandise.
  const printsWeight = tokens.some(token => FREIGHT_WEIGHT_WORDS.has(token));
  const body = printsWeight && tokens.length > 1 && isShipmentReferenceToken(tokens[0]) ? tokens.slice(1) : tokens;
  return body.some(isFreightAnchorToken)
    && body.every(token => isAllowedFreightToken(token) || FREIGHT_WEIGHT_WORDS.has(token));
}

export function isFreightOrHandlingLine(description: string | null | undefined): boolean {
  if (!description) return false;
  if (isFreightOrHandlingText(description)) return true;
  const code = description.match(SUPPLIER_CHARGE_CODE_PREFIX)?.[0];
  // A tax word in front of the row (`Tax - Delivery Charge`) is a tax label, which the tax handling must see.
  if (!code || TAX_LINE_CORE_WORDS.has(code.replace(/[^A-Za-z]/g, '').toLowerCase())) return false;
  return isFreightOrHandlingText(description.replace(SUPPLIER_CHARGE_CODE_PREFIX, ''));
}

function lineDescription(line: { description?: string | null; Item_Description?: string | null }): string | undefined {
  return line.description ?? line.Item_Description ?? undefined;
}

// A row billed against a PO line is not moved to header freight or tax: the pin names it on a new line, and a saved
// Workday line shows it by its Purchase_Order_Line_Reference. A saved line's Item_Description can be the PO line's wording,
// which says nothing about the supplier's row.
function billedAgainstPoLine(line: { pinnedPurchaseOrderLineId?: string | null; Purchase_Order_Line_Reference?: unknown }): boolean {
  return Boolean(line.pinnedPurchaseOrderLineId) || Boolean(line.Purchase_Order_Line_Reference);
}

function lineAmount(line: {
  totalPrice?: string | null;
  unitCost?: string | number | null;
  Unit_Cost?: string | number | null;
  extendedAmount?: number | null;
  Extended_Amount?: number | string | null;
  quantity?: number | null;
  Quantity?: number | string | null;
}): number | undefined {
  if (typeof line.extendedAmount === 'number') return line.extendedAmount;
  if (line.totalPrice) return parseExtractedAmount(line.totalPrice);
  if (typeof line.Extended_Amount === 'number') return line.Extended_Amount;
  if (typeof line.Extended_Amount === 'string') return parseExtractedAmount(line.Extended_Amount);
  const rawUnitCost = line.unitCost ?? line.Unit_Cost;
  const unitCost = typeof rawUnitCost === 'number'
    ? rawUnitCost
    : (typeof rawUnitCost === 'string' ? parseExtractedAmount(rawUnitCost) : undefined);
  if (unitCost == null) return undefined;
  const rawQuantity = line.quantity ?? line.Quantity;
  const quantity = typeof rawQuantity === 'number'
    ? rawQuantity
    : (typeof rawQuantity === 'string' ? parseExtractedAmount(rawQuantity) : undefined);
  const multiplier = quantity != null && Number.isFinite(quantity) ? quantity : 1;
  return Math.round(unitCost * multiplier * 100) / 100;
}

/**
 * The freight an update carries over from the saved invoice when the new payload names none: its header
 * Freight_Amount, else the freight rows among its saved lines (the fallback `resolveSubmittedCharges` applies).
 */
export function savedInvoiceFreightAmount(currentInvoice: unknown): number {
  const saved = (currentInvoice as { Freight_Amount?: unknown; Invoice_Line_Replacement_Data?: unknown } | undefined) ?? {};
  const raw = saved.Freight_Amount;
  const header = typeof raw === 'string' || typeof raw === 'number' ? chargeAmount(raw) : undefined;
  if (header != null) return header;
  const rows = ([] as any[]).concat(saved.Invoice_Line_Replacement_Data ?? []);
  return rows.length ? splitFreightLines(rows).freightAmountFromLines ?? 0 : 0;
}

export function splitFreightLines<T extends {
  description?: string | null;
  Item_Description?: string | null;
  totalPrice?: string | null;
  unitCost?: string | number | null;
  Unit_Cost?: string | number | null;
  extendedAmount?: number | null;
  Extended_Amount?: number | string | null;
  quantity?: number | null;
  Quantity?: number | string | null;
  pinnedPurchaseOrderLineId?: string | null;
  Purchase_Order_Line_Reference?: unknown;
}>(lines: T[]): { merchandiseLines: T[]; freightLines: T[]; freightAmountFromLines?: number } {
  const merchandiseLines: T[] = [];
  const freightLines: T[] = [];
  for (const line of lines) {
    // A row matched to a PO service line is billed against that line, not moved to header freight.
    if (!billedAgainstPoLine(line) && isFreightOrHandlingLine(lineDescription(line))) {
      freightLines.push(line);
    } else {
      merchandiseLines.push(line);
    }
  }
  let freightAmountFromLines: number | undefined;
  for (const line of freightLines) {
    const amount = signedChargeLineAmount(line);
    if (amount != null) {
      freightAmountFromLines = Math.round(((freightAmountFromLines ?? 0) + amount) * 100) / 100;
    }
  }
  return { merchandiseLines, freightLines, freightAmountFromLines };
}

const TAX_LINE_CORE_WORDS = new Set(['tax', 'taxes', 'vat', 'gst', 'hst', 'pst', 'qst']);
const TAX_LINE_ALLOWED_WORDS = new Set([
  ...TAX_LINE_CORE_WORDS,
  'sales', 'use', 'state', 'county', 'city', 'local', 'excise', 'and', 'amount', 'total',
]);

function descriptionTokens(description: string | undefined): string[] {
  const normalized = description ? normalizeLineDescription(description) : '';
  return normalized ? normalized.split(' ') : [];
}

function isTaxChargeLine(description: string | undefined): boolean {
  const tokens = descriptionTokens(description);
  return tokens.some(token => TAX_LINE_CORE_WORDS.has(token))
    && tokens.every(token => TAX_LINE_ALLOWED_WORDS.has(token) || /^\d+$/.test(token));
}

// Tax rows often print the rate (`Sales Tax 6%`, `VAT 20.00%`, `Tax 0.0825`); the rate is not a goods word.
export function isTaxChargeDescription(description: string | undefined): boolean {
  return isTaxChargeLine(description?.replace(/\d+(?:\.\d+)?\s*%?/g, ' '));
}

type ChargeLine = Parameters<typeof lineAmount>[0] & {
  description?: string | null;
  Item_Description?: string | null;
  pinnedPurchaseOrderLineId?: string | null;
  Purchase_Order_Line_Reference?: unknown;
};

type ChargeAmount = string | number | null | undefined;

// parseExtractedAmount drops the sign, so a printed credit (`-$10.00`, `($10.00)`) is negated here.
function isPrintedCredit(printed: string): boolean {
  return /^\s*(?:\$\s*)?[-\u2212(]/.test(printed) || /[-\u2212]\s*$/.test(printed);
}

/** Parses an amount the way reconciliation does, keeping a printed credit negative. */
export function chargeAmount(value: ChargeAmount): number | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined;
  const amount = parseExtractedAmount(value);
  return amount != null && isPrintedCredit(value) ? -amount : amount;
}

// Reads the sign from the same field lineAmount took the amount from.
export function signedChargeLineAmount(line: ChargeLine): number | undefined {
  const amount = lineAmount(line);
  if (amount == null) return undefined;
  const credit = (printed: string) => (isPrintedCredit(printed) ? -Math.abs(amount) : amount);
  if (typeof line.extendedAmount === 'number') return amount;
  if (line.totalPrice) return credit(line.totalPrice);
  if (typeof line.Extended_Amount === 'number') return amount;
  if (typeof line.Extended_Amount === 'string') return credit(line.Extended_Amount);
  const rawUnitCost = line.unitCost ?? line.Unit_Cost;
  return typeof rawUnitCost === 'string' ? credit(rawUnitCost) : amount;
}

export interface ChargeTotals {
  lineTotal: number;
  freight: number;
  tax: number;
  amountDue: number;
}

export interface SubmittedChargeReconciliation<T> {
  lines: T[];
  /** Lines removed because header Freight_Amount already counts them. */
  duplicateFreightLines: T[];
  /** Lines removed because header Tax_Amount already counts them. */
  duplicateTaxLines: T[];
  /** Set when lines + freight + tax still differ from the amount due. */
  unreconciled?: ChargeTotals;
  /** All-freight invoice: freight submitted as invoice lines instead of header Freight_Amount. */
  freightLineTotal?: number;
  /** The kept line is not a freight row: the header freight was probably the invoice total misread. */
  freightLineIsGoods?: boolean;
}

interface CentsLine<T> {
  index: number;
  line: T;
  cents: number;
}

function sumCents<T>(entries: CentsLine<T>[]): number {
  return entries.reduce((total, entry) => total + entry.cents, 0);
}

function linesMatchingCharge<T>(
  entries: CentsLine<T>[],
  chargeCents: number,
  isChargeLine: (entry: CentsLine<T>) => boolean,
  allowSingleLine: boolean
): CentsLine<T>[] | undefined {
  const labeled = entries.filter(isChargeLine);
  if (labeled.length && sumCents(labeled) === chargeCents) return labeled;
  const single = labeled.find(entry => entry.cents === chargeCents);
  if (single) return [single];
  // An all-freight carrier invoice can describe its only row with a pro number and weight the
  // freight matcher does not recognize. Only prepareInvoiceCharges allows this, because it puts
  // the row back as the invoice line and drops the header freight instead.
  if (allowSingleLine && entries.length === 1 && entries[0].cents === chargeCents) return entries;
  return undefined;
}

/**
 * Header Freight_Amount and Tax_Amount are added to the line total in Workday, so a charge that
 * is also an invoice line is counted twice. When lines + freight + tax exceed the amount due by
 * exactly the header freight and/or tax, drop the lines that repeat it. Otherwise leave every
 * amount as extracted and report the totals that do not reconcile.
 */
export function reconcileSubmittedCharges<T extends ChargeLine>(
  lines: T[],
  charges: { amountDue?: ChargeAmount; freight?: ChargeAmount; tax?: ChargeAmount },
  options: { allowSingleLineFreight?: boolean; checkWithoutLines?: boolean; removeDuplicates?: boolean } = {}
): SubmittedChargeReconciliation<T> {
  const unchanged: SubmittedChargeReconciliation<T> = { lines, duplicateFreightLines: [], duplicateTaxLines: [] };
  const amountDue = chargeAmount(charges.amountDue);
  if (amountDue == null || (lines.length === 0 && !options.checkWithoutLines)) return unchanged;

  const freight = chargeAmount(charges.freight) ?? 0;
  const tax = chargeAmount(charges.tax) ?? 0;
  // A row printed as "Included" or "N/C" has no parseable amount and adds nothing to the total.
  const entries: CentsLine<T>[] = lines.map((line, index) => ({
    index,
    line,
    cents: toCents(signedChargeLineAmount(line) ?? 0),
  }));
  const freightCents = toCents(freight);
  const taxCents = toCents(tax);
  const excessCents = sumCents(entries) + freightCents + taxCents - toCents(amountDue);
  if (excessCents === 0) return unchanged;
  if (options.removeDuplicates === false) {
    return { ...unchanged, unreconciled: { lineTotal: sumCents(entries) / 100, freight, tax, amountDue } };
  }

  const isFreightEntry = (entry: CentsLine<T>) => !billedAgainstPoLine(entry.line) && isFreightOrHandlingLine(lineDescription(entry.line));
  const isTaxEntry = (entry: CentsLine<T>) => !billedAgainstPoLine(entry.line) && isTaxChargeDescription(lineDescription(entry.line));
  let freightDuplicates: CentsLine<T>[] | undefined;
  let taxDuplicates: CentsLine<T>[] | undefined;
  if (freightCents > 0 && excessCents === freightCents) {
    freightDuplicates = linesMatchingCharge(entries, freightCents, isFreightEntry, Boolean(options.allowSingleLineFreight));
  } else if (taxCents > 0 && excessCents === taxCents) {
    taxDuplicates = linesMatchingCharge(entries, taxCents, isTaxEntry, false);
  } else if (freightCents > 0 && taxCents > 0 && excessCents === freightCents + taxCents) {
    const freightMatch = linesMatchingCharge(entries, freightCents, isFreightEntry, false);
    const remaining = freightMatch ? entries.filter(entry => !freightMatch.includes(entry)) : [];
    const taxMatch = freightMatch ? linesMatchingCharge(remaining, taxCents, isTaxEntry, false) : undefined;
    if (freightMatch && taxMatch) {
      freightDuplicates = freightMatch;
      taxDuplicates = taxMatch;
    }
  }

  if (!freightDuplicates && !taxDuplicates) {
    return {
      ...unchanged,
      unreconciled: { lineTotal: sumCents(entries) / 100, freight, tax, amountDue },
    };
  }

  const removed = new Set([...(freightDuplicates ?? []), ...(taxDuplicates ?? [])].map(entry => entry.index));
  return {
    lines: lines.filter((_, index) => !removed.has(index)),
    duplicateFreightLines: (freightDuplicates ?? []).map(entry => entry.line),
    duplicateTaxLines: (taxDuplicates ?? []).map(entry => entry.line),
  };
}

export function formatChargeDollars(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${Math.abs(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const REMOVED_LINE_DESCRIPTION_LIMIT = 120;
const REMOVED_LINES_LISTED = 5;

// Descriptions are supplier-controlled; cap their length and count so the Workday note stays bounded.
function describeRemovedLines(lines: ChargeLine[]): string {
  const listed = lines
    .slice(0, REMOVED_LINES_LISTED)
    .map(line => {
      const description = lineDescription(line) ?? 'Invoice line';
      const shown = description.length > REMOVED_LINE_DESCRIPTION_LIMIT
        ? `${description.slice(0, REMOVED_LINE_DESCRIPTION_LIMIT - 1)}…`
        : description;
      return `"${shown}" (${formatChargeDollars(signedChargeLineAmount(line) ?? 0)})`;
    })
    .join(', ');
  const more = lines.length - REMOVED_LINES_LISTED;
  return more > 0 ? `${listed} and ${more} more` : listed;
}

/** Plain sentences for the Workday note and Slack; empty when nothing was removed or flagged. */
export function chargeReconciliationMessages(
  reconciliation: SubmittedChargeReconciliation<ChargeLine>,
  options: { unitemizedSummaryCents?: number } = {}
): string[] {
  const messages: string[] = [];
  if (reconciliation.freightLineTotal != null) {
    messages.push(reconciliation.freightLineIsGoods
      ? `${FREIGHT_EQUALS_ONLY_LINE_PREFIX} (${formatChargeDollars(reconciliation.freightLineTotal)}), so header Freight_Amount is not set. Check the extracted freight.`
      : `${ALL_FREIGHT_LINES_PREFIX} freight ${formatChargeDollars(reconciliation.freightLineTotal)} submitted as an invoice line so it carries the line coding; header Freight_Amount is not set.`);
  }
  if (reconciliation.duplicateFreightLines.length) {
    messages.push(`Removed invoice line ${describeRemovedLines(reconciliation.duplicateFreightLines)}: that amount is already on the header Freight_Amount.`);
  }
  if (reconciliation.duplicateTaxLines.length) {
    messages.push(`Removed invoice line ${describeRemovedLines(reconciliation.duplicateTaxLines)}: that amount is already on the header Tax_Amount.`);
  }
  const totals = reconciliation.unreconciled;
  if (totals) {
    const submitted = (toCents(totals.lineTotal) + toCents(totals.freight) + toCents(totals.tax)) / 100;
    const unitemized = options.unitemizedSummaryCents;
    const differenceIsUnitemized = unitemized != null && unitemized > 0
      && toCents(totals.amountDue) - toCents(submitted) === unitemized;
    messages.push(
      `Lines ${formatChargeDollars(totals.lineTotal)} + freight ${formatChargeDollars(totals.freight)} + tax ${formatChargeDollars(totals.tax)} = ${formatChargeDollars(submitted)}, `
      + `${AMOUNT_MISMATCH_MARKER} ${formatChargeDollars(totals.amountDue)}. `
      + (differenceIsUnitemized
        ? `The ${formatChargeDollars(unitemized / 100)} difference is the unitemized amount in the supplier's summary (see Supplier summary review); confirm it with the supplier before approving.`
        : 'Review lines and header charges.')
    );
  }
  return messages;
}

export function formatChargeReconciliationNotes(reconciliation: SubmittedChargeReconciliation<ChargeLine>): string {
  return formatAmountCheckNotes(chargeReconciliationMessages(reconciliation));
}

/** Reconciliation of the extracted totals, for runs that annotate the invoice without submitting lines. */
export function extractedChargeReconciliation(
  extractedLines: ExtractedInvoiceLine[],
  charges: { amountDue?: string; freight?: string; tax?: string }
): SubmittedChargeReconciliation<ExtractedInvoiceLine> {
  const { merchandiseLines } = splitFreightLines(extractedLines);
  const { freight } = charges;
  return reconcileSubmittedCharges(merchandiseLines, {
    amountDue: charges.amountDue,
    freight,
    tax: charges.tax,
  }, { checkWithoutLines: Boolean(freight || charges.tax) });
}

/** Only the mismatch: nothing is submitted, so there is no removal to report. */
export function extractedChargeCheck(
  extractedLines: ExtractedInvoiceLine[],
  charges: { amountDue?: string; freight?: string; tax?: string }
): string[] {
  const { unreconciled } = extractedChargeReconciliation(extractedLines, charges);
  return unreconciled
    ? chargeReconciliationMessages({ lines: [], duplicateFreightLines: [], duplicateTaxLines: [], unreconciled })
    : [];
}

/** Counts only, so line descriptions and amounts stay out of logs. */
export function chargeReconciliationLogSummary(reconciliation: SubmittedChargeReconciliation<unknown>) {
  return {
    freightAsLines: reconciliation.freightLineTotal != null,
    removedFreightLines: reconciliation.duplicateFreightLines.length,
    removedTaxLines: reconciliation.duplicateTaxLines.length,
    unreconciled: Boolean(reconciliation.unreconciled),
  };
}

export interface PreparedInvoiceCharges {
  /** Lines to merge and submit, before description composition. */
  lines: ExtractedInvoiceLine[];
  /** Document freight. With freightAsLines, submit omits it from the header unless no line survives merge. */
  freightAmount?: string;
  freightAsLines: boolean;
  /** Removals and freight-as-lines decisions made here; never `unreconciled`. */
  reconciliation: SubmittedChargeReconciliation<ExtractedInvoiceLine>;
}

export const CHARGE_RECONCILIATION_FALLBACK_FIELD = 'chargeReconciliation';
const AMOUNT_MISMATCH_MARKER = 'but the amount due is';

/** True for the sentence reporting lines + freight + tax that still miss the amount due. */
export function isAmountMismatchMessage(message: string): boolean {
  return message.includes(AMOUNT_MISMATCH_MARKER);
}
export const ALL_FREIGHT_LINES_PREFIX = 'All-freight invoice:';
const FREIGHT_EQUALS_ONLY_LINE_PREFIX = 'Header freight equals the only line';
export const FREIGHT_HEADER_FALLBACK_MESSAGE = 'Freight could not be submitted as the invoice line after merge, so it was submitted as header Freight_Amount.';

/**
 * Amount-check sentences from extraction plus those from submit. When submit fell back to header
 * freight, the extraction sentences that said freight went out as a line are no longer true.
 */
export function mergeAmountCheckMessages(extractionMessages: string[], submitMessages: string[]): string[] {
  const headerFallback = submitMessages.includes(FREIGHT_HEADER_FALLBACK_MESSAGE);
  const kept = headerFallback
    ? extractionMessages.filter(message => !message.startsWith(ALL_FREIGHT_LINES_PREFIX) && !message.startsWith(FREIGHT_EQUALS_ONLY_LINE_PREFIX))
    : extractionMessages;
  return [...kept, ...submitMessages];
}

/** Workday note text for amount-check sentences from extraction and from submit. */
export function formatAmountCheckNotes(messages: string[]): string {
  return messages.length ? `\n\nAmount check: ${messages.join(' ')}` : '';
}

// Freight rows (plus duplicates the reconciliation removed), in document order, that make up
// the whole invoice. Falls back to one line for the header freight when the rows do not add up
// to it, or when the document's freight row was only extracted as the header amount.
function allFreightInvoiceLines(
  extractedLines: ExtractedInvoiceLine[],
  freightRows: Set<ExtractedInvoiceLine>,
  charges: { amountDue?: ChargeAmount; freight?: ChargeAmount; tax?: ChargeAmount }
): ExtractedInvoiceLine[] | undefined {
  const freight = chargeAmount(charges.freight);
  const amountDue = chargeAmount(charges.amountDue);
  if (freight == null || freight <= 0 || amountDue == null) return undefined;
  if (toCents(freight) + toCents(chargeAmount(charges.tax) ?? 0) !== toCents(amountDue)) return undefined;

  const rows = extractedLines.filter(line => freightRows.has(line));
  const amounts = rows.map(signedChargeLineAmount);
  if (rows.length && amounts.every(amount => amount != null)
    && amounts.reduce<number>((total, amount) => total + toCents(amount ?? 0), 0) === toCents(freight)) {
    return rows;
  }
  return [{
    description: rows[0]?.description ?? 'Freight',
    quantity: null,
    unitCost: null,
    totalPrice: String(freight),
    hasDiscount: null,
  }];
}

/**
 * Splits freight from merchandise and reconciles header charges for create and enrich.
 * Mixed invoices submit freight on header Freight_Amount. When no merchandise remains and
 * freight + tax is the whole amount due, freight is submitted as invoice lines instead, so it
 * carries the line coding (spend category, cost center) and Workday has a line to post.
 */
export function prepareInvoiceCharges(
  extractedLines: ExtractedInvoiceLine[],
  // Header amounts as resolveHeaderChargeAmounts returns them (labels applied, withheld or cleared
  // values left out, blank freight filled from freight rows); they are not re-derived here.
  charges: { amountDue?: string; freight?: string; tax?: string },
  // Annotate-only enrichment turns both off; callers pass them explicitly.
  options: { allowFreightAsLines: boolean; removeDuplicates: boolean }
): PreparedInvoiceCharges {
  const { merchandiseLines, freightLines } = splitFreightLines(extractedLines);
  const freightAmount = charges.freight;
  const reconciliation = reconcileSubmittedCharges(merchandiseLines, {
    amountDue: charges.amountDue,
    freight: freightAmount,
    tax: charges.tax,
  }, { allowSingleLineFreight: options.allowFreightAsLines, removeDuplicates: options.removeDuplicates });

  if (options.allowFreightAsLines && reconciliation.lines.length === 0) {
    const freightRows = new Set([...freightLines, ...reconciliation.duplicateFreightLines]);
    const lines = allFreightInvoiceLines(extractedLines, freightRows, {
      amountDue: charges.amountDue,
      freight: freightAmount,
      tax: charges.tax,
    });
    if (lines) {
      return {
        lines,
        freightAmount,
        freightAsLines: true,
        reconciliation: {
          lines,
          duplicateFreightLines: [],
          duplicateTaxLines: reconciliation.duplicateTaxLines,
          freightLineTotal: chargeAmount(freightAmount),
          freightLineIsGoods: lines.some(line => !isFreightOrHandlingLine(line.description)) && !freightLines.length,
        },
      };
    }
  }

  // A mismatch is reported once, by buildSubmitInvoiceData, against the lines actually submitted.
  return {
    lines: reconciliation.lines,
    freightAmount,
    freightAsLines: false,
    reconciliation: { ...reconciliation, unreconciled: undefined },
  };
}

export const TAX_CORE_WORDS = new Set(['tax', 'taxes', 'vat', 'vats', 'gst', 'hst']);
const TAX_COMPOUND_ANCHORS = new Set([
  'sales tax', 'sales taxes', 'use tax', 'use taxes', 'state tax', 'state taxes',
  'local tax', 'local taxes', 'county tax', 'county taxes', 'city tax', 'city taxes',
  'total tax', 'total taxes', 'provincial tax', 'provincial taxes', 'municipal tax',
  'municipal taxes', 'tax on sales', 'taxes on sales', 'sales and use tax', 'sales and use taxes',
]);
export const TAX_METADATA_WORDS = new Set([
  'rate', 'id', 'number', 'exempt', 'registration', 'code', 'inclusion',
  'basis', 'subtotal', 'table', 'schedule', 'jurisdiction', 'percentage', 'percent',
  'taxable', 'taxability', 'withholding', 'recoverable', 'deductible', 'reclaimable',
  'receivable', 'balance',
]);
const TAX_QUALIFIERS = new Set([
  'sales', 'use', 'state', 'local', 'county', 'city', 'total', 'vat', 'gst', 'hst',
  'provincial', 'municipal', 'amount', 'due', 'charged', 'charge', 'paid', 'collectible',
  'line', 'item', 'included', 'inclusive', 'incl', 'payable', 'on', 'and', 'for', 'of',
  'estimated', 'estimate', 'est', 'approx', 'approximate',
  'new', 'york', 'california', 'texas', 'florida', 'illinois', 'pennsylvania', 'ohio',
  'georgia', 'north', 'carolina', 'michigan', 'jersey', 'virginia', 'washington', 'arizona',
  'massachusetts', 'tennessee', 'indiana', 'missouri', 'maryland', 'wisconsin', 'colorado',
  'minnesota', 'south', 'alabama', 'louisiana', 'kentucky', 'oregon', 'oklahoma',
  'connecticut', 'utah', 'iowa', 'nevada', 'arkansas', 'mississippi', 'kansas', 'mexico',
  'nebraska', 'west', 'idaho', 'hawaii', 'hampshire', 'maine', 'montana', 'rhode',
  'island', 'delaware', 'south', 'dakota', 'north', 'dakota', 'alaska', 'vermont', 'wyoming',
  'ca', 'ny', 'tx', 'fl', 'il', 'pa', 'oh', 'ga', 'nc', 'mi', 'nj', 'va', 'wa', 'az',
  'ma', 'tn', 'in', 'mo', 'md', 'wi', 'co', 'mn', 'sc', 'al', 'la', 'ky', 'or', 'ok',
  'ct', 'ut', 'ia', 'nv', 'ar', 'ms', 'ks', 'nm', 'ne', 'wv', 'id', 'hi', 'nh', 'me',
  'mt', 'ri', 'de', 'sd', 'nd', 'ak', 'vt', 'wy',
]);

export function normalizeLabel(label: string | null | undefined): string | undefined {
  if (!label) return undefined;
  const normalized = label
    .toLowerCase()
    .replace(/[/_,-]+/g, ' ')
    .replace(/\b(\d+(?:\.\d+)?)\s*%\b/g, '$1%')
    .replace(/[^\w\s%]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || undefined;
}

/**
 * Whether a printed charge repeats the header tax rather than adding a second one: same amount and either the tax's
 * own label or a total row. Two different taxes with the same amount (State Tax and County Tax) both count.
 */
export function restatesHeaderTax(label: string | null | undefined, cents: number, taxLabel: string | null | undefined, taxCents: number): boolean {
  if (cents !== taxCents) return false;
  const normalized = normalizeLabel(label) ?? '';
  return normalized === normalizeLabel(taxLabel) || /\btotal\b/.test(normalized);
}

const FREIGHT_LABEL_QUALIFIERS = new Set(['amount', 'total', 'due']);

export function labelMatchesFreight(label: string | null | undefined): boolean {
  const normalized = normalizeLabel(label);
  if (!normalized) return false;
  return isFreightOrHandlingLine(normalized.split(' ').filter(token => !FREIGHT_LABEL_QUALIFIERS.has(token)).join(' '));
}

export function labelMatchesTax(label: string | null | undefined): boolean {
  const normalized = normalizeLabel(label);
  if (!normalized) return false;
  if (TAX_METADATA_WORDS.has(normalized)) return false;
  if (TAX_COMPOUND_ANCHORS.has(normalized)) return true;
  if (TAX_CORE_WORDS.has(normalized)) return true;
  const tokens = normalized.split(' ').filter(Boolean);
  if (tokens.some(token => TAX_METADATA_WORDS.has(token))) return false;
  const hasAnchor = tokens.some((token, i) => {
    if (TAX_CORE_WORDS.has(token)) return true;
    const compound = [token, tokens[i + 1]].filter(Boolean).join(' ');
    return TAX_COMPOUND_ANCHORS.has(compound);
  });
  if (!hasAnchor) return false;
  return tokens.every(token => (
    TAX_CORE_WORDS.has(token)
    || TAX_QUALIFIERS.has(token)
    || /^\d+(\.\d+)?%$/.test(token)
    || /^\d+(\.\d+)?$/.test(token)
  ));
}

const SUPPORTED_CURRENCY_PREFIXES = /^(?:\$|€|£|¥|USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR)?\s*/i;

export function parseCanonicalChargeAmount(value: string | number | null | undefined): number | undefined {
  if (value == null) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? roundToDecimals(value, AMOUNT_DECIMALS) : undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/[\u2212-]/.test(trimmed)) return undefined;
  if (/\(.*\)/.test(trimmed)) return undefined;
  const prefixMatch = trimmed.match(SUPPORTED_CURRENCY_PREFIXES);
  const prefixEnd = prefixMatch ? prefixMatch[0].length : 0;
  const rest = trimmed.slice(prefixEnd).trim();
  if (!/^\d/.test(rest)) return undefined;
  const suffix = rest.replace(/^[\d,.]+/, '').trim();
  if (suffix && !/^(?:\$|€|£|¥|USD|EUR|GBP|JPY|CAD|AUD|CHF|CNY|INR)?\s*[*†‡]*$/i.test(suffix)) return undefined;
  const digits = rest.slice(0, rest.length - suffix.length).trim();
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(digits)) return undefined;
  const numeric = digits.replace(/,/g, '');
  const parsed = parseFloat(numeric);
  if (Number.isNaN(parsed) || !Number.isFinite(parsed) || parsed < 0) return undefined;
  return roundToDecimals(parsed, AMOUNT_DECIMALS);
}

function isValidNonNegativeAmount(value: string | null | undefined): boolean {
  return parseCanonicalChargeAmount(value) !== undefined;
}

export interface NormalizedFreightAndTax {
  extractedFreightAmount?: string;
  extractedTaxAmount?: string;
  freightCleared: boolean;
  taxCleared: boolean;
  reviewNote?: string;
  // A read amount was not submitted, so the header keeps whatever Workday already has.
  chargeWithheld?: boolean;
  // The freight amount is the sum of freight rows, not an amount the document printed as freight.
  freightFromRows?: boolean;
}

function sameAmount(a: string | undefined, b: string | undefined): boolean {
  return a != null && b != null && parseCanonicalChargeAmount(a) === parseCanonicalChargeAmount(b);
}

export function printable(value: string | null | undefined): string {
  const singleLine = (value ?? '').replace(/["\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
}

function conflictingChargeNote(field: 'Freight' | 'Tax', amount: string | undefined, label: string | null | undefined, otherAmount: string | undefined): string {
  const other = field === 'Freight' ? 'tax' : 'freight';
  return `${field} amount ${printable(amount)} is labeled "${printable(label)}" and a separate ${other} amount ${printable(otherAmount)} was also read; both were kept as read. Verify freight and tax against the document.`;
}

function withheldChargeNote(withheld: { field: 'Freight' | 'Tax'; amount: string; label?: string | null }[]): string {
  const described = withheld
    .map(({ field, amount, label }) => `${field.toLowerCase()} amount "${printable(amount)}"${label ? ` labeled "${printable(label)}"` : ''}`)
    .join(' and ');
  return `Could not safely apply ${described}, so ${withheld.length > 1 ? 'they were' : 'it was'} not submitted; any value already on the Workday invoice was left as is. Verify freight and tax against the document.`;
}

interface ExtractedHeaderCharges {
  extractedFreightAmount?: string | null;
  extractedFreightLabel?: string | null;
  extractedTaxAmount?: string | null;
  extractedTaxLabel?: string | null;
}

export function normalizeExtractedFreightAndTax(options: ExtractedHeaderCharges): NormalizedFreightAndTax {
  return normalizeHeaderCharges(options).normalized;
}

// freightMovedToTax: freight was cleared because its amount was a tax row, not because the document printed zero freight.
function normalizeHeaderCharges(options: ExtractedHeaderCharges): { normalized: NormalizedFreightAndTax; freightMovedToTax: boolean } {
  const rawFreightAmount = options.extractedFreightAmount?.trim() ? options.extractedFreightAmount : undefined;
  const rawTaxAmount = options.extractedTaxAmount?.trim() ? options.extractedTaxAmount : undefined;
  const freightLabel = options.extractedFreightLabel;
  const taxLabel = options.extractedTaxLabel;

  const freightIsTax = labelMatchesTax(freightLabel);
  const taxIsFreight = !labelMatchesTax(taxLabel) && labelMatchesFreight(taxLabel);

  const freightNonZero = rawFreightAmount != null && isValidNonNegativeAmount(rawFreightAmount) && parseExtractedAmount(rawFreightAmount) !== 0;
  const taxNonZero = rawTaxAmount != null && isValidNonNegativeAmount(rawTaxAmount) && parseExtractedAmount(rawTaxAmount) !== 0;
  const freightZero = rawFreightAmount != null && isValidNonNegativeAmount(rawFreightAmount) && parseExtractedAmount(rawFreightAmount) === 0;
  const taxZero = rawTaxAmount != null && isValidNonNegativeAmount(rawTaxAmount) && parseExtractedAmount(rawTaxAmount) === 0;

  const freightValid = freightNonZero || freightZero;
  const taxValid = taxNonZero || taxZero;
  const freightUnreadable = rawFreightAmount != null && !freightValid;
  const taxUnreadable = rawTaxAmount != null && !taxValid;

  let freightAmount: string | undefined;
  let taxAmount: string | undefined;
  let freightCleared = false;
  let taxCleared = false;
  let freightMovedToTax = false;
  let reviewNote: string | undefined;
  let chargeWithheld = false;

  const labeledFreightZero = freightZero && Boolean(freightLabel);
  const labeledTaxZero = taxZero && Boolean(taxLabel);

  // The Workday builder parses leniently (it strips signs and separators), so an amount that does not parse cleanly is
  // withheld rather than submitted. With one amount unreadable, a crossed label on the other cannot be resolved either.
  if (freightUnreadable || taxUnreadable) {
    const withheld: { field: 'Freight' | 'Tax'; amount: string; label?: string | null }[] = [];
    if (rawFreightAmount != null && (freightUnreadable || freightIsTax)) {
      withheld.push({ field: 'Freight', amount: rawFreightAmount, label: freightLabel });
    } else if (labeledFreightZero) {
      freightCleared = true;
    } else {
      freightAmount = rawFreightAmount;
    }
    if (rawTaxAmount != null && (taxUnreadable || taxIsFreight)) {
      withheld.push({ field: 'Tax', amount: rawTaxAmount, label: taxLabel });
    } else if (labeledTaxZero) {
      taxCleared = true;
    } else {
      taxAmount = rawTaxAmount;
    }
    reviewNote = withheldChargeNote(withheld);
    chargeWithheld = true;
  } else if (freightIsTax && taxIsFreight) {
    if (freightValid && taxValid) {
      freightAmount = rawTaxAmount;
      taxAmount = rawFreightAmount;
      freightCleared = Boolean(rawTaxAmount && parseExtractedAmount(rawTaxAmount) === 0);
      taxCleared = Boolean(rawFreightAmount && parseExtractedAmount(rawFreightAmount) === 0);
    } else if (freightValid) {
      taxAmount = rawFreightAmount;
      freightCleared = true;
      freightMovedToTax = true;
      taxCleared = Boolean(rawFreightAmount && parseExtractedAmount(rawFreightAmount) === 0);
    } else if (taxValid) {
      freightAmount = rawTaxAmount;
      taxCleared = true;
      freightCleared = Boolean(rawTaxAmount && parseExtractedAmount(rawTaxAmount) === 0);
    }
  } else if (freightIsTax) {
    if (freightNonZero && taxNonZero && !sameAmount(rawFreightAmount, rawTaxAmount)) {
      freightAmount = rawFreightAmount;
      taxAmount = rawTaxAmount;
      reviewNote = conflictingChargeNote('Freight', rawFreightAmount, freightLabel, rawTaxAmount);
    } else if (freightNonZero) {
      freightCleared = true;
      freightMovedToTax = true;
      taxAmount = taxNonZero ? rawTaxAmount : rawFreightAmount;
    } else if (freightZero) {
      freightCleared = true;
      freightMovedToTax = true;
      if (taxNonZero) {
        taxAmount = rawTaxAmount;
      } else {
        taxCleared = true;
      }
    } else if (labeledTaxZero) {
      taxCleared = true;
    } else {
      taxAmount = rawTaxAmount;
    }
  } else if (taxIsFreight) {
    if (taxNonZero && freightNonZero && !sameAmount(rawTaxAmount, rawFreightAmount)) {
      freightAmount = rawFreightAmount;
      taxAmount = rawTaxAmount;
      reviewNote = conflictingChargeNote('Tax', rawTaxAmount, taxLabel, rawFreightAmount);
    } else if (taxNonZero) {
      taxCleared = true;
      freightAmount = freightNonZero ? rawFreightAmount : rawTaxAmount;
    } else if (taxZero) {
      taxCleared = true;
      if (freightNonZero) {
        freightAmount = rawFreightAmount;
      } else {
        freightCleared = true;
      }
    } else if (labeledFreightZero) {
      freightCleared = true;
    } else {
      freightAmount = rawFreightAmount;
    }
  } else {
    if (labeledFreightZero) {
      freightCleared = true;
    } else {
      freightAmount = rawFreightAmount;
    }
    if (labeledTaxZero) {
      taxCleared = true;
    } else {
      taxAmount = rawTaxAmount;
    }
  }

  return {
    normalized: {
      extractedFreightAmount: freightAmount,
      extractedTaxAmount: taxAmount,
      freightCleared,
      taxCleared,
      ...(reviewNote && { reviewNote }),
      ...(chargeWithheld && { chargeWithheld }),
    },
    freightMovedToTax,
  };
}

export interface RestoredClearedFreight {
  /** Freight-row total to submit as header freight, when it replaces a cleared header. */
  freight?: string;
  message?: string;
}

/**
 * A printed zero freight clears the header (resolveHeaderChargeAmounts). When freight rows carry
 * an amount and merchandise + those rows + tax is exactly the amount due, the rows are the freight:
 * they go on the header instead of disappearing from both the lines and the header.
 */
export function restoreClearedFreightFromRows(
  extractedLines: ExtractedInvoiceLine[],
  charges: { amountDue?: string; tax?: string; freightCleared: boolean }
): RestoredClearedFreight {
  if (!charges.freightCleared) return {};
  const amountDue = chargeAmount(charges.amountDue);
  const { merchandiseLines, freightAmountFromLines } = splitFreightLines(extractedLines);
  if (amountDue == null || freightAmountFromLines == null || freightAmountFromLines <= 0) return {};
  const merchandiseCents = merchandiseLines.reduce((total, line) => total + toCents(signedChargeLineAmount(line) ?? 0), 0);
  const taxCents = toCents(chargeAmount(charges.tax) ?? 0);
  if (merchandiseCents + toCents(freightAmountFromLines) + taxCents !== toCents(amountDue)) return {};
  return {
    freight: String(freightAmountFromLines),
    message: `Header freight printed as zero, but the freight rows (${formatChargeDollars(freightAmountFromLines)}) make up the rest of the amount due, so they count as the invoice freight.`,
  };
}

/**
 * Header freight that was never printed as one amount but taken from freight rows. The notes label a header
 * freight "from document", so AP needs to see which rows made up the number. A freight row whose amount is zero,
 * negative, or unreadable leaves the lines without adding a charge, so it is named separately.
 */
export function freightFromRowsMessage(
  extractedLines: ExtractedInvoiceLine[],
  charges: { freight?: string; headerFreightRead: boolean }
): string | undefined {
  if (charges.headerFreightRead) return undefined;
  const { freightLines, freightAmountFromLines } = splitFreightLines(extractedLines);
  const submitted = chargeAmount(charges.freight);
  if (freightAmountFromLines == null || submitted == null || toCents(submitted) !== toCents(freightAmountFromLines)) return undefined;
  const charged = freightLines.filter(line => (signedChargeLineAmount(line) ?? 0) > 0);
  const others = freightLines.filter(line => !charged.includes(line));
  if (charged.length === 0 || (charged.length === 1 && others.length === 0)) return undefined;
  const source = charged.length === 1
    ? `Freight ${formatChargeDollars(submitted)} is this freight row, which is not an invoice line: ${describeRemovedLines(charged)}.`
    : `Freight ${formatChargeDollars(submitted)} is the sum of these ${charged.length} freight rows, which are not invoice lines: ${describeRemovedLines(charged)}.`;
  const othersNote = others.length
    ? ` Also left out of the lines, with an amount that is zero, negative, or unreadable, so check them against the document: ${describeRemovedLines(others)}.`
    : '';
  return source + othersNote;
}

export function resolveHeaderChargeAmounts(options: {
  extractedFreightAmount?: string | null;
  extractedFreightLabel?: string | null;
  extractedTaxAmount?: string | null;
  extractedTaxLabel?: string | null;
  freightAmountFromLines?: number;
}): NormalizedFreightAndTax {
  const { freightAmountFromLines, ...extracted } = options;
  const { normalized, freightMovedToTax } = normalizeHeaderCharges(extracted);
  const freightFromLines = freightAmountFromLines != null ? String(freightAmountFromLines) : undefined;
  // splitFreightLines already removed freight rows from the lines, so their sum must land in the header or it is lost.
  if (freightMovedToTax && freightFromLines != null) {
    return {
      ...normalized,
      extractedFreightAmount: freightFromLines,
      freightCleared: false,
      freightFromRows: true,
      extractedTaxAmount: normalized.taxCleared ? undefined : normalized.extractedTaxAmount,
    };
  }
  // Line-derived freight only fills a header with no amount read; a withheld header amount keeps the existing value.
  const lineFreight = !options.extractedFreightAmount?.trim() ? freightFromLines : undefined;
  const freightFromRows = !normalized.freightCleared && normalized.extractedFreightAmount == null && lineFreight != null;
  return {
    ...normalized,
    ...(freightFromRows ? { freightFromRows } : {}),
    extractedFreightAmount: normalized.freightCleared ? undefined : (normalized.extractedFreightAmount ?? lineFreight),
    extractedTaxAmount: normalized.taxCleared ? undefined : normalized.extractedTaxAmount,
  };
}

function extractWorktagId(worktags: any[], type: string): string | null {
  for (const worktag of worktags) {
    const ids = ([] as any[]).concat(worktag.ID ?? []);
    const match = ids.find((id: any) => id.$attributes?.type === type);
    if (match) return match.$value;
  }
  return null;
}

function uniformSplitWorktagId(splits: PurchaseOrderLineSplit[], type: string): string | null {
  const values = new Set<string>();
  for (const split of splits) {
    const id = extractWorktagId(split.worktagReference, type);
    if (id) values.add(id);
  }
  return values.size === 1 ? [...values][0] : null;
}

function uniformSplitLineOfBusinessId(splits: PurchaseOrderLineSplit[]): string | null {
  const values = splits
    .map(split => extractLineOfBusinessId(split.worktagReference))
    .filter((id): id is string => Boolean(id));
  if (values.length === 0) return null;
  const first = values[0];
  return values.every(id => id === first) ? first : null;
}

function scalarWorktagIdsFromPoLine(
  line: PurchaseOrderLine,
  lineLevelWorktagsReference: any[]
): { costCenterId: string | null; fundId: string | null; lineOfBusinessId: string | null } {
  const splits = line.splitLineData ?? [];
  if (splits.length === 0) {
    const worktags = ([] as any[]).concat(line.worktagsReference ?? []);
    return {
      costCenterId: extractWorktagId(worktags, 'Cost_Center_Reference_ID'),
      fundId: extractWorktagId(worktags, 'Fund_ID'),
      lineOfBusinessId: extractLineOfBusinessId(worktags),
    };
  }

  return {
    costCenterId: uniformSplitWorktagId(splits, 'Cost_Center_Reference_ID')
      ?? extractWorktagId(lineLevelWorktagsReference, 'Cost_Center_Reference_ID'),
    fundId: uniformSplitWorktagId(splits, 'Fund_ID')
      ?? extractWorktagId(lineLevelWorktagsReference, 'Fund_ID'),
    lineOfBusinessId: uniformSplitLineOfBusinessId(splits)
      ?? extractLineOfBusinessId(lineLevelWorktagsReference),
  };
}


function extractSpendCategoryId(spendCategoryReference: any): string | null {
  if (!spendCategoryReference) return null;
  const ids = ([] as any[]).concat(spendCategoryReference.ID ?? []);
  const match = ids.find((id: any) => id.$attributes?.type === 'Spend_Category_ID');
  return match?.$value ?? null;
}

export interface ParsedPoLineWorktags {
  purchaseOrderLineId: string | null;
  lineOfBusinessId: string | null;
  costCenterId: string | null;
  fundId: string | null;
  spendCategoryId: string | null;
  worktagsReference: any[];
  lineLevelWorktagsReference?: any[];
  lineOrder: number;
  description: string | null;
  memo: string | null;
  shipToAddressId: string | null;
  splitLineData: PurchaseOrderLineSplit[];
  quantity?: number | null;
  unitCost?: number | null;
  extendedAmount?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  availableForInvoicing?: boolean;
}

function parsePoLineWorktags(poLines: PurchaseOrderLine[] | undefined): ParsedPoLineWorktags[] {
  return (poLines ?? []).map(line => {
    const worktags = ([] as any[]).concat(line.worktagsReference ?? []);
    const lineLevelWorktagsReference = ([] as any[]).concat(
      line.lineLevelWorktagsReference ?? line.worktagsReference ?? []
    );
    const scalarIds = scalarWorktagIdsFromPoLine(line, lineLevelWorktagsReference);
    return {
      lineOrder: line.lineOrder,
      purchaseOrderLineId: line.purchaseOrderLineId ?? null,
      description: line.description ?? null,
      memo: line.memo ?? null,
      costCenterId: scalarIds.costCenterId,
      fundId: scalarIds.fundId,
      spendCategoryId: extractSpendCategoryId(line.spendCategoryReference),
      lineOfBusinessId: scalarIds.lineOfBusinessId,
      worktagsReference: worktags,
      lineLevelWorktagsReference,
      shipToAddressId: line.shipToAddressId ?? null,
      splitLineData: line.splitLineData ?? [],
      quantity: line.quantity != null && Number.isFinite(line.quantity) && line.quantity > 0 ? line.quantity : null,
      unitCost: line.unitCost != null && Number.isFinite(line.unitCost) && line.unitCost > 0 ? line.unitCost : null,
      extendedAmount: line.extendedAmount != null && Number.isFinite(Number(line.extendedAmount)) && Number(line.extendedAmount) > 0
        ? Number(line.extendedAmount)
        : null,
      startDate: line.startDate ?? null,
      endDate: line.endDate ?? null,
      availableForInvoicing: line.availableForInvoicing !== false,
    };
  });
}

// worktagsReference also holds every split's worktags, so a split line's pass-through comes only
// from its own line-level worktags; otherwise each split would inherit its siblings' coding.
function passthroughForPoLine(poLine: ParsedPoLineWorktags): any[] {
  if (poLine.splitLineData.length > 0) return poLine.lineLevelWorktagsReference ?? [];
  return poLine.lineLevelWorktagsReference?.length
    ? poLine.lineLevelWorktagsReference
    : poLine.worktagsReference;
}

function allWorktagsForPoLine(poLine: ParsedPoLineWorktags): any[] {
  return poLine.lineLevelWorktagsReference?.length
    ? poLine.lineLevelWorktagsReference
    : poLine.worktagsReference;
}

function sharedPassthroughWorktags(poLines: ParsedPoLineWorktags[]): any[] {
  if (poLines.length === 0) return [];
  const perLineIdentities = poLines.map(
    line =>
      new Set(
        allWorktagsForPoLine(line)
          .map(tag => worktagIdentity(tag))
          .filter((identity): identity is string => identity != null)
      )
  );
  return allWorktagsForPoLine(poLines[0]).filter(tag => {
    const identity = worktagIdentity(tag);
    return identity != null && perLineIdentities.every(set => set.has(identity));
  });
}

export function overlayPoWorktagsFromPurchaseOrder(
  lines: FinalInvoiceLine[],
  poLines: ParsedPoLineWorktags[]
): FinalInvoiceLine[] {
  if (poLines.length === 0) return lines;

  const byPurchaseOrderLineId = new Map(
    poLines
      .filter(line => line.purchaseOrderLineId)
      .map(line => [line.purchaseOrderLineId as string, line])
  );
  const fallbackPassthrough = sharedPassthroughWorktags(poLines);

  return lines.map(line => {
    const poLine = line.purchaseOrderLineId
      ? byPurchaseOrderLineId.get(line.purchaseOrderLineId)
      : undefined;
    if (poLine) {
      return {
        ...line,
        poPassthroughWorktagsReference: passthroughForPoLine(poLine),
        ...(poLine.splitLineData.length > 0 && { supplierInvoiceSplitLineData: poLine.splitLineData }),
        purchaseOrderLineQuantity: poLine.quantity,
        purchaseOrderLineUnitCost: poLine.unitCost,
        purchaseOrderLineDescription: poLine.description?.trim() || null,
      };
    }
    if (fallbackPassthrough.length === 0 || line.poPassthroughWorktagsReference?.length) return line;
    return { ...line, poPassthroughWorktagsReference: fallbackPassthrough };
  });
}

export function overlaySharedPoWorktagsOnUnmatchedLines(
  lines: FinalInvoiceLine[],
  poLines: PurchaseOrderLine[] | undefined
): FinalInvoiceLine[] {
  const unmatched = lines.map(line => ({
    ...line,
    purchaseOrderLineId: null,
    purchaseOrderLineQuantity: undefined,
    purchaseOrderLineUnitCost: undefined,
    purchaseOrderLineDescription: undefined,
    unitCostFromLineTotal: undefined,
    forcePositivePoQuantity: undefined,
    poPassthroughWorktagsReference: undefined,
    supplierInvoiceSplitLineData: undefined,
  }));
  return overlayPoWorktagsFromPurchaseOrder(unmatched, parsePoLineWorktags(poLines));
}

function applyFallbacks(
  mergedLines: MergeInvoiceLinesResult['lines'],
  fallbackIds: InvoiceLineFallbackIds
): { lines: FinalInvoiceLine[]; appliedFallbacks: LineFallbacks } {
  let fundApplied = false;
  let costCenterApplied = false;
  let spendCategoryApplied = false;

  const lines: FinalInvoiceLine[] = mergedLines.map(line => {
    const fundId = line.fundId ?? fallbackIds.fundId ?? null;
    const costCenterId = line.costCenterId ?? fallbackIds.costCenterId ?? null;
    const spendCategoryId = line.spendCategoryId ?? fallbackIds.spendCategoryId ?? null;

    if (!line.fundId && fallbackIds.fundId) fundApplied = true;
    if (!line.costCenterId && fallbackIds.costCenterId) costCenterApplied = true;
    if (!line.spendCategoryId && fallbackIds.spendCategoryId) spendCategoryApplied = true;

    return {
      lineOrder: line.lineOrder,
      description: line.description,
      memo: line.memo ?? null,
      quantity: line.quantity,
      unitCost: line.unitCost,
      extendedAmount: line.extendedAmount,
      hasDiscount: line.hasDiscount ?? null,
      costCenterId,
      fundId,
      spendCategoryId,
      lineOfBusinessId: line.lineOfBusinessId ?? null,
      eventId: line.eventId ?? null,
      eventWid: null,
      shipToAddressId: line.shipToAddressId ?? null,
      purchaseOrderLineId: line.purchaseOrderLineId ?? null,
    };
  });

  return { lines, appliedFallbacks: { fund: fundApplied, costCenter: costCenterApplied, spendCategory: spendCategoryApplied, lineOfBusiness: false } };
}

function buildFallbackLines(
  extractedLines: ExtractedInvoiceLine[],
  fallbackIds: InvoiceLineFallbackIds
): { lines: FinalInvoiceLine[]; appliedFallbacks: LineFallbacks } {
  const lines: FinalInvoiceLine[] = extractedLines.map((line, idx) => ({
    lineOrder: idx + 1,
    description: line.description,
    quantity: line.quantity,
    unitCost: line.unitCost ? (parseExtractedUnitCost(line.unitCost) ?? null) : null,
    extendedAmount: line.totalPrice ? (parseExtractedLineAmount(line.totalPrice) ?? null) : null,
    hasDiscount: line.hasDiscount ?? null,
    costCenterId: fallbackIds.costCenterId ?? null,
    fundId: fallbackIds.fundId ?? null,
    spendCategoryId: fallbackIds.spendCategoryId ?? null,
    lineOfBusinessId: null,
    eventId: null,
    shipToAddressId: null,
  }));
  return {
    lines,
    appliedFallbacks: {
      fund: !!fallbackIds.fundId,
      costCenter: !!fallbackIds.costCenterId,
      spendCategory: !!fallbackIds.spendCategoryId,
      lineOfBusiness: false,
    },
  };
}

function applyEmailWorktags(lines: FinalInvoiceLine[], emailWorktags?: EmailWorktags): FinalInvoiceLine[] {
  if (!emailWorktags) return lines;
  return lines.map(line => ({
    ...line,
    ...(emailWorktags.costCenterId != null && { costCenterId: emailWorktags.costCenterId }),
    ...(emailWorktags.eventWid != null && { eventWid: emailWorktags.eventWid }),
    ...(emailWorktags.lobReferenceId != null && { lineOfBusinessId: emailWorktags.lobReferenceId }),
    ...(emailWorktags.fundReferenceId != null && { fundId: emailWorktags.fundReferenceId }),
    ...(emailWorktags.spendCategoryReferenceId != null && { spendCategoryId: emailWorktags.spendCategoryReferenceId }),
  }));
}

const BUDGET_LINE_DESCRIPTION_LIMIT = 200;

// Each budget line stands for every merged invoice line, so a long folio would otherwise put hundreds of
// descriptions on every budget. The full list stays in the Workday note's invoice lines.
function combinedBudgetLineDescription(lines: FinalInvoiceLine[]): string {
  const unique = [...new Set(lines.map(line => line.description))];
  const shown: string[] = [];
  let length = 0;
  for (const description of unique) {
    const next = length + (shown.length ? 2 : 0) + (description?.length ?? 0);
    if (shown.length > 0 && next > BUDGET_LINE_DESCRIPTION_LIMIT) break;
    shown.push(description);
    length = next;
  }
  const omitted = unique.length - shown.length;
  const joined = shown.join('; ');
  return omitted > 0 ? `${joined}; and ${omitted} more line${omitted === 1 ? '' : 's'}` : joined;
}

function budgetSplitName(split: Pick<EmailBudgetSplit, 'label'>, index: number): string {
  return split.label?.trim() || `Budget ${index + 1}`;
}

interface BudgetSplitShares {
  cents?: number[];
  problem?: string;
  /** True when the email's amounts total the amount due, so header tax and freight are carried by the budget lines. */
  includesHeaderCharges?: boolean;
}

function budgetSplitCents(splits: EmailBudgetSplit[], baseCents: number, grossCents?: number | null, residualCents = 0): BudgetSplitShares {
  const kinds = splits.map(split => (
    split.amount?.trim() ? 'amount'
      : split.percent != null ? 'percent'
        : split.equalShare === true ? 'equal'
          : 'none'
  ));
  if (kinds.every(kind => kind === 'none')) {
    return { problem: 'the email gives no dollar amounts, percentages, or even split' };
  }
  if (new Set(kinds).size !== 1) {
    return { problem: 'the email does not give the same kind of share (dollar amount, percentage, or even split) for every budget' };
  }

  if (kinds[0] === 'amount') {
    const amounts = splits.map(split => parseCanonicalChargeAmount(split.amount));
    if (amounts.some(amount => amount == null || amount <= 0)) {
      return { problem: 'a budget amount in the email could not be read as a positive dollar amount' };
    }
    const cents = amounts.map(amount => toCents(amount as number));
    const total = cents.reduce((sum, value) => sum + value, 0) + residualCents;
    if (total === baseCents) return { cents };
    // An email that budgets the full amount due has each budget carry its share of header tax and freight.
    if (grossCents != null && grossCents > baseCents && total === grossCents) {
      return { cents, includesHeaderCharges: true };
    }
    const expected = grossCents != null && grossCents > baseCents
      ? `${formatCents(baseCents)} before freight and tax or ${formatCents(grossCents)} with them`
      : formatCents(baseCents);
    return { problem: `the budget amounts total ${formatCents(total)}${residualCents ? ` with the ${formatCents(residualCents)} the email does not code` : ''}, not ${expected}` };
  }
  if (residualCents) return { problem: 'an amount the email does not code can only be set apart when the email gives a dollar amount for every budget' };

  if (kinds[0] === 'percent') {
    const percents = splits.map(split => split.percent as number);
    if (percents.some(percent => !Number.isFinite(percent) || percent <= 0 || percent > 100)) {
      return { problem: 'a budget percentage in the email is not between 0 and 100' };
    }
    const percentTotal = percents.reduce((sum, value) => sum + value, 0);
    if (Math.abs(Math.round(percentTotal * 100) - 10000) > 1) {
      return { problem: `the budget percentages total ${Math.round(percentTotal * 100) / 100}%, not 100%` };
    }
    const cents = percents.map(percent => Math.round((baseCents * percent) / 100));
    cents[cents.length - 1] = baseCents - cents.slice(0, -1).reduce((sum, value) => sum + value, 0);
    return cents.every(value => value > 0) ? { cents } : { problem: 'a budget share rounds to zero' };
  }

  const each = Math.floor(baseCents / splits.length);
  const cents = splits.map(() => each);
  cents[cents.length - 1] = baseCents - each * (splits.length - 1);
  return each > 0 ? { cents } : { problem: 'a budget share rounds to zero' };
}

export function unappliedEmailBudgetSplit(
  splits: Array<Pick<EmailBudgetSplit, 'label'>>,
  reason: string,
  defaultCodingNote?: string
): EmailBudgetSplitOutcome {
  const names = splits.map(budgetSplitName).join('; ');
  return {
    applied: false,
    review: `The email splits the cost across ${splits.length} budgets (${names}), but ${reason}. The invoice was not split by budget; check the coding before approving.${defaultCodingNote ? ` ${defaultCodingNote}` : ''}`,
    budgets: [],
  };
}

// With no cost center shared by the whole invoice and no split applied, every line lands on the fallback coding.
function defaultCodingNote(lines: FinalInvoiceLine[], emailWorktags: EmailWorktags): string | undefined {
  const fallbackCostCenterId = process.env.FALLBACK_COST_CENTER_ID;
  if (!fallbackCostCenterId || lines.length === 0 || emailWorktags.costCenterId) return undefined;
  if (!lines.every(line => line.costCenterId === fallbackCostCenterId)) return undefined;
  const coding = [
    `cost center ${fallbackCostCenterId}`,
    process.env.FALLBACK_LOB_ID && `line of business ${process.env.FALLBACK_LOB_ID}`,
    process.env.FALLBACK_SPEND_CATEGORY_ID && `spend category ${process.env.FALLBACK_SPEND_CATEGORY_ID}`,
  ].filter(Boolean).join(', ');
  return `The email gives no single coding for the whole invoice, so ${lines.length === 1 ? 'the line is' : `all ${lines.length} lines are`} on default coding (${coding}); recode before approving.`;
}

// An email that divides the cost across budgets gets one invoice line per budget. Spend category is a
// line-level field, so budgets that differ in spend category cannot share a line with split rows.
// Anything that does not reconcile exactly leaves the lines alone and says why.
export function applyEmailBudgetSplits(
  lines: FinalInvoiceLine[],
  emailWorktags: EmailWorktags | undefined,
  purchaseOrderLinked: boolean
): { lines: FinalInvoiceLine[]; outcome?: EmailBudgetSplitOutcome } {
  const splits = emailWorktags?.budgetSplits;
  const residualCents = emailWorktags?.uncodedResidualCents ?? 0;
  if (!emailWorktags || !splits || (splits.length < 2 && !(residualCents > 0 && splits.length === 1))) return { lines };

  const reject = (reason: string): { lines: FinalInvoiceLine[]; outcome: EmailBudgetSplitOutcome } => {
    debug(`Email budget split not applied: ${reason}`);
    return { lines, outcome: unappliedEmailBudgetSplit(splits, reason, defaultCodingNote(lines, emailWorktags)) };
  };

  if (emailWorktags.budgetSplitBlockedReason) return reject(emailWorktags.budgetSplitBlockedReason);
  if (purchaseOrderLinked || lines.some(line => line.purchaseOrderLineId || line.poPassthroughWorktagsReference?.length || line.supplierInvoiceSplitLineData?.length)) {
    return reject('the invoice is coded from a purchase order, which keeps its own coding');
  }
  if (lines.length === 0) return reject('the invoice has no lines to split');
  if (lines.some(line => isDiscountLine(line))) return reject('the invoice has credit or discount lines');

  const lineAmounts = lines.map(submittedLineAmount);
  if (lineAmounts.some(amount => amount == null)) return reject('an invoice line has no readable amount');
  const lineCents = lineAmounts.reduce<number>((sum, amount) => sum + toCents(amount as number), 0);
  const baseCents = emailWorktags.budgetSplitBaseCents ?? lineCents;
  if (lineCents !== baseCents) {
    return reject(`the invoice lines total ${formatCents(lineCents)}, not ${formatCents(baseCents)}`);
  }
  if (baseCents <= 0) return reject('the invoice total is not positive');

  const missingCoding = splits.findIndex(split => !split.costCenterId && !split.spendCategoryReferenceId);
  if (missingCoding >= 0) {
    return reject(`no cost center or spend category was found for ${budgetSplitName(splits[missingCoding], missingCoding)}`);
  }

  const { cents, problem, includesHeaderCharges } = budgetSplitCents(splits, baseCents, emailWorktags.budgetSplitGrossCents, residualCents);
  if (!cents) return reject(problem as string);

  const first = lines[0];
  const description = lines.length === 1 ? first.description : combinedBudgetLineDescription(lines);
  const invoiceCompany = invoiceCompanyReferenceId(emailWorktags);
  const splitLines: FinalInvoiceLine[] = splits.map((split, index) => ({
    lineOrder: index + 1,
    description,
    memo: lines.length === 1 ? first.memo ?? null : null,
    quantity: 0,
    unitCost: 0,
    extendedAmount: cents[index] / 100,
    hasDiscount: null,
    costCenterId: split.costCenterId ?? first.costCenterId ?? null,
    fundId: split.fundReferenceId ?? first.fundId ?? null,
    spendCategoryId: split.spendCategoryReferenceId ?? first.spendCategoryId ?? null,
    lineOfBusinessId: split.lobReferenceId ?? (split.costCenterId ? null : emailWorktags.lobReferenceId ?? null),
    eventId: null,
    eventWid: split.eventWid ?? first.eventWid ?? null,
    shipToAddressId: first.shipToAddressId ?? null,
    intercompanyAffiliateId: intercompanyCompanyId(split, invoiceCompany),
    purchaseOrderLineId: null,
  }));

  const review = budgetSplitReviewNotes(splits, emailWorktags);
  const budgets: EmailBudgetSplitOutcome['budgets'] = splits.map((split, index) => ({
    label: budgetSplitName(split, index),
    amountCents: cents[index],
    costCenterId: splitLines[index].costCenterId ?? null,
    spendCategoryId: splitLines[index].spendCategoryId ?? null,
    ...(splitLines[index].intercompanyAffiliateId ? { companyId: splitLines[index].intercompanyAffiliateId } : {}),
  }));
  if (residualCents > 0) {
    // The row the email left out is set apart with no email coding at all, never folded into a budget's coding.
    const matchingRows = lines.filter(line => toCents(submittedLineAmount(line) as number) === residualCents);
    splitLines.push({
      lineOrder: splitLines.length + 1,
      description: matchingRows.length === 1 ? matchingRows[0].description : description,
      memo: null,
      quantity: 0,
      unitCost: 0,
      extendedAmount: residualCents / 100,
      hasDiscount: null,
      costCenterId: null,
      fundId: null,
      spendCategoryId: null,
      lineOfBusinessId: null,
      eventId: null,
      eventWid: null,
      shipToAddressId: first.shipToAddressId ?? null,
      intercompanyAffiliateId: null,
      purchaseOrderLineId: null,
    });
    budgets.push({ label: 'Not coded in the email', amountCents: residualCents, costCenterId: null, spendCategoryId: null, uncoded: true });
    review.push(`${formatCents(residualCents)} is on the statement but not in the email's coding, so that line has no email coding. Get its coding from the requester before approving.`);
  }
  return {
    lines: splitLines,
    outcome: {
      applied: true,
      ...(review.length ? { review: review.join(' ') } : {}),
      budgets,
      ...(includesHeaderCharges
        ? { headerChargesRolledIn: { amountDueCents: emailWorktags.budgetSplitGrossCents as number, lineTotalCents: baseCents } }
        : {}),
    },
  };
}

// The company the header is submitted under. When it is not known, no budget can be compared against it.
function invoiceCompanyReferenceId(emailWorktags: EmailWorktags): string | undefined {
  return emailWorktags.companyReferenceId ?? undefined;
}

// A budget that names a company other than the invoice's gets that company on its own line (an intercompany line).
function intercompanyCompanyId(split: EmailBudgetSplit, invoiceCompany: string | undefined): string | null {
  return split.companyReferenceId && invoiceCompany && split.companyReferenceId !== invoiceCompany
    ? split.companyReferenceId
    : null;
}

// An applied split can still need AP's eyes: a budget the email gave no spend category for.
function budgetSplitReviewNotes(splits: EmailBudgetSplit[], emailWorktags: EmailWorktags): string[] {
  const notes: string[] = [];
  const invoiceCompany = invoiceCompanyReferenceId(emailWorktags);
  splits.forEach((split, index) => {
    const name = budgetSplitName(split, index);
    if (split.companyUnverified) {
      notes.push(`${name} names company ${split.companyUnverified}, but the email and the company list do not confirm it, so its line stays on the invoice company; check the company before approving.`);
    } else if (split.companyReferenceId && !invoiceCompany) {
      notes.push(`${name} names company ${split.companyName ?? split.companyReferenceId} (${split.companyReferenceId}), but the invoice company could not be identified, so no company was set on its line; check the company before approving.`);
    }
    if (!split.spendCategoryReferenceId && !emailWorktags.spendCategoryReferenceId) {
      const fallback = process.env.FALLBACK_SPEND_CATEGORY_ID;
      notes.push(
        `${name} has no spend category in the email${fallback ? `, so it is on ${fallback}` : ''}; set its spend category before approving.`
      );
    }
  });
  return notes;
}

export function expectedMerchandiseCents(charges: LineTotalCharges): number | undefined {
  return expectedLineTotal(charges, [charges.currentFreightAmount])?.expectedCents;
}

export function expectedAmountDueCents(charges: LineTotalCharges): number | undefined {
  return expectedLineTotal(charges, [charges.currentFreightAmount])?.amountDueCents;
}

export function constrainEmailLobToRelatedWorktags(
  lines: FinalInvoiceLine[],
  relatedByCostCenterId: Map<string, RelatedLob>,
  emailWorktags?: EmailWorktags,
  fallbackCostCenterId?: string | null
): FinalInvoiceLine[] {
  const hasBudgetSplits = (emailWorktags?.budgetSplits?.length ?? 0) > 1;
  if (!hasBudgetSplits && (!emailWorktags?.costCenterId || !emailWorktags.lobReferenceId)) return lines;

  return lines.map(line => {
    const costCenterId = line.costCenterId;
    if (!costCenterId || costCenterId === fallbackCostCenterId) return line;
    const related = relatedByCostCenterId.get(costCenterId);
    if (!relatedLobHasUsableValue(related)) return line;
    if (relatedLobAllowsId(related, line.lineOfBusinessId)) return line;
    const resolved = resolveRelatedLobId(related, costCenterId, fallbackCostCenterId);
    return resolved && resolved !== line.lineOfBusinessId
      ? { ...line, lineOfBusinessId: resolved }
      : line;
  });
}

export function overlayPoLineOfBusiness(
  lines: FinalInvoiceLine[],
  poLines: ParsedPoLineWorktags[]
): FinalInvoiceLine[] {
  if (poLines.length === 0) return lines;

  const byPurchaseOrderLineId = new Map(
    poLines
      .filter(line => line.purchaseOrderLineId && line.lineOfBusinessId)
      .map(line => [line.purchaseOrderLineId as string, line.lineOfBusinessId as string])
  );
  const uniquePoLobs = [...new Set(poLines.map(line => line.lineOfBusinessId).filter((id): id is string => !!id))];

  return lines.map(line => {
    if (line.lineOfBusinessId) return line;
    if (line.purchaseOrderLineId && byPurchaseOrderLineId.has(line.purchaseOrderLineId)) {
      return { ...line, lineOfBusinessId: byPurchaseOrderLineId.get(line.purchaseOrderLineId) };
    }
    if (uniquePoLobs.length === 1) {
      return { ...line, lineOfBusinessId: uniquePoLobs[0] };
    }
    return line;
  });
}

export function applyRelatedLobWorktags(
  lines: FinalInvoiceLine[],
  relatedByCostCenterId: Map<string, RelatedLob>,
  fallbackCostCenterId?: string | null,
  options?: { replaceIds?: Iterable<string>; anyAllowed?: boolean; replaceDisallowed?: boolean }
): FinalInvoiceLine[] {
  const replaceIds = new Set(options?.replaceIds ?? []);
  const replaceDisallowed = Boolean(options?.replaceDisallowed);
  return lines.map(line => {
    const current = line.lineOfBusinessId;
    const related = relatedByCostCenterId.get(line.costCenterId ?? '');
    const relatedDefault = related?.defaultReferenceId;
    if (current && relatedDefault && relatedLobIdsMatch(relatedDefault, current)) {
      return relatedDefault !== current
        ? { ...line, lineOfBusinessId: relatedDefault }
        : line;
    }
    const shouldReplace = !current
      || replaceIds.has(current)
      || replaceDisallowed;
    if (!shouldReplace) return line;
    const exclude = new Set(replaceIds);
    if (replaceDisallowed && current && !relatedLobAllowsId(related, current)) {
      exclude.add(current);
    }
    const resolved = resolveRelatedLobId(
      related,
      line.costCenterId,
      fallbackCostCenterId,
      exclude,
      { anyAllowed: Boolean(options?.anyAllowed) }
    );
    return resolved && resolved !== current ? { ...line, lineOfBusinessId: resolved } : line;
  });
}

export interface EmailBudgetSplit {
  label?: string | null;
  amount?: string | null;
  percent?: number | null;
  equalShare?: boolean | null;
  costCenterId?: string | null;
  eventWid?: string | null;
  lobReferenceId?: string | null;
  fundReferenceId?: string | null;
  spendCategoryReferenceId?: string | null;
  /** The email heading this budget is listed under when the email groups budgets by statement or month. */
  sourceHeading?: string | null;
  /** Company the email names for this budget, when it names one. */
  companyReferenceId?: string | null;
  companyName?: string | null;
  /** The company the model read for this budget when the email and company cache do not confirm it. */
  companyUnverified?: string | null;
}

export interface EmailWorktags {
  costCenterId?: string | null;
  eventWid?: string | null;
  lobReferenceId?: string | null;
  fundReferenceId?: string | null;
  spendCategoryReferenceId?: string | null;
  /** The budgets the email divides the invoice across; two or more means one invoice line per budget. */
  budgetSplits?: EmailBudgetSplit[];
  /** Merchandise total (amount due less header freight and tax) the budgets must cover, when it can be read. */
  budgetSplitBaseCents?: number | null;
  /** Amount due, which an email may budget instead when its amounts include header freight and tax. */
  budgetSplitGrossCents?: number | null;
  /** Company reference id the invoice header uses for the email's coding. */
  companyReferenceId?: string | null;
  /** Set by the caller when a split must not apply (all-freight invoice, unreadable header charge). */
  budgetSplitBlockedReason?: string | null;
  /** The part of the invoice no email budget codes (a statement row the email left out); it becomes its own line without email coding. */
  uncodedResidualCents?: number | null;
}

export interface EmailBudgetSplitOutcome {
  applied: boolean;
  /** Why the budgets were not split, for the Workday note and Slack. */
  review?: string;
  /** The line created for each budget, when applied. */
  budgets: Array<{
    label: string;
    amountCents: number;
    costCenterId: string | null;
    spendCategoryId: string | null;
    /** Company set on this budget's line when it differs from the invoice company. */
    companyId?: string | null;
    /** True for the line that carries an amount the email gave no coding for. */
    uncoded?: boolean;
  }>;
  /**
   * Set when the email's amounts total the amount due: the budget lines carry the header tax and freight, so the
   * caller must submit the header with no tax or freight.
   */
  headerChargesRolledIn?: { amountDueCents: number; lineTotalCents: number };
}

export function applyDefaultCompanyLineWorktags(
  lines: FinalInvoiceLine[],
  fallbackIds: InvoiceLineFallbackIds
): FinalInvoiceLine[] {
  return lines.map(line => ({
    ...line,
    costCenterId: fallbackIds.costCenterId ?? null,
    fundId: fallbackIds.fundId ?? null,
    spendCategoryId: fallbackIds.spendCategoryId ?? null,
    lineOfBusinessId: fallbackIds.lineOfBusinessId ?? null,
    purchaseOrderLineId: null,
    omitPurchaseOrderLineReference: undefined,
    eventId: null,
    eventWid: null,
    shipToAddressId: null,
  }));
}

export function applyFallbackLineOfBusiness(
  lines: FinalInvoiceLine[],
  fallbackLineOfBusinessId?: string | null
): { lines: FinalInvoiceLine[]; applied: boolean } {
  if (!fallbackLineOfBusinessId) return { lines, applied: false };
  let applied = false;
  const next = lines.map(line => {
    if (line.lineOfBusinessId) return line;
    applied = true;
    return { ...line, lineOfBusinessId: fallbackLineOfBusinessId };
  });
  return { lines: next, applied };
}

export function resolveInvoiceLineQuantityDisplayed(
  flag: boolean | undefined | null,
  extractedLines: ExtractedInvoiceLine[]
): boolean {
  if (extractedLines.some(l => l.quantity != null)) {
    return true;
  }
  if (flag === true) return true;
  if (flag === false) return false;
  if (
    extractedLines.length > 0
    && extractedLines.every(l => l.quantity == null)
    && extractedLines.some(l => l.totalPrice || l.unitCost)
  ) {
    return false;
  }
  return true;
}

function finalLineExtendedAmount(line: FinalInvoiceLine): number | null {
  if (line.extendedAmount != null) return line.extendedAmount;
  if (line.unitCost != null) return line.unitCost;
  return null;
}

function toCents(value: number): number {
  return Math.round(roundToDecimals(value, AMOUNT_DECIMALS) * 100);
}

// A PO-linked line with no usable quantity submits one unit at the line amount, which always equals
// the total. A printed quantity is not kept: a misread one would count against the PO line.
function asAmountOnlyLine(line: FinalInvoiceLine, extendedAmount: number | null): FinalInvoiceLine {
  if (extendedAmount != null && extendedAmount > 0 && requiresPositivePoQuantity(line)) {
    return { ...line, quantity: 1, unitCost: extendedAmount, extendedAmount };
  }
  return {
    ...line,
    unitCostFromLineTotal: undefined,
    quantity: 0,
    unitCost: 0,
    extendedAmount,
  };
}

export function applyMissingQuantityColumnLines(
  lines: FinalInvoiceLine[],
  invoiceLineQuantityDisplayed: boolean
): FinalInvoiceLine[] {
  if (invoiceLineQuantityDisplayed) return lines;
  return lines.map(line => {
    if (isDiscountLine(line)) return line;
    return asAmountOnlyLine(line, finalLineExtendedAmount(line));
  });
}

// Workday only counts PO quantity as invoiced when the linked line keeps its quantity.
// A PO-linked discount line (printed price before discount) submits the net unit price
// when that price reproduces the printed line total. The WSDL allows six decimal places
// on Unit_Cost; we round to four, which covers ordinary percentage discounts that do not
// divide evenly to cents (e.g. 7 × $29.88 at 10% off = $188.24 → $26.8914).
function netUnitCostForDiscountedPurchaseOrderLine(line: FinalInvoiceLine, extendedAmount: number): number | null {
  const quantity = line.quantity;
  if (line.hasDiscount !== true || !line.purchaseOrderLineId || quantity == null || quantity <= 0) return null;
  const netUnitCost = Math.round((extendedAmount / quantity) * 10000) / 10000;
  if (line.unitCost != null && netUnitCost >= line.unitCost) return null;
  return toCents(quantity * netUnitCost) === toCents(extendedAmount) ? netUnitCost : null;
}

// Rounding never moves the line total: the cents check below sees the rounded quantity and unit
// cost, and a line they no longer reproduce submits amount-only with its extended amount. A line
// with no extended amount first records the total Workday would compute from the unrounded values.
function limitLineAmountPrecision(line: FinalInvoiceLine): FinalInvoiceLine {
  const quantity = line.quantity != null ? roundToDecimals(line.quantity, QUANTITY_DECIMALS) : line.quantity;
  const unitCost = line.unitCost != null ? roundToDecimals(line.unitCost, UNIT_COST_DECIMALS) : line.unitCost;
  // An extended amount Workday can take is kept as printed; a longer one rounds to cents, so its cent total holds.
  const extendedAmount = line.extendedAmount != null && roundToDecimals(line.extendedAmount, EXTENDED_AMOUNT_DECIMALS) !== line.extendedAmount
    ? toCents(line.extendedAmount) / 100
    : line.extendedAmount;
  const roundedQuantityOrUnitCost = quantity !== line.quantity || unitCost !== line.unitCost;
  // An unmarked credit submits amount-only, so it records the total Workday would compute from its quantity.
  const unmarkedCredit = line.hasDiscount !== true && isDiscountLine(line);
  const computedExtendedAmount = extendedAmount == null && line.unitCost != null
    && (unmarkedCredit || (roundedQuantityOrUnitCost && !isDiscountLine(line)))
    ? toCents(line.unitCost * (line.quantity ?? 1)) / 100
    : undefined;
  return {
    ...line,
    ...(quantity != null && { quantity }),
    ...(unitCost != null && { unitCost }),
    ...(extendedAmount != null && { extendedAmount }),
    ...(computedExtendedAmount != null && { extendedAmount: computedExtendedAmount }),
  };
}

// A supplier can price a unit with more decimals than the PO does (238.679815 against 238.68), so the printed
// total sits a few cents off quantity x PO unit cost. A quantity-split line then keeps its printed quantity, so
// Workday counts it against the PO line and each split's quantity, and takes its unit cost from the total.
// The gap is bounded per unit, so a real price change is never absorbed. Non-split lines keep the
// one-unit rule: their PO line may be partly invoiced, and nothing here knows what is still open on it.
const PO_UNIT_COST_MAX_DIFFERENCE = 0.01;

function unitCostFromPoRoundedTotal(line: FinalInvoiceLine, extendedAmount: number): FinalInvoiceLine | null {
  const quantity = line.quantity;
  const poQuantity = line.purchaseOrderLineQuantity;
  const poUnitCost = line.purchaseOrderLineUnitCost;
  if (!line.purchaseOrderLineId || line.omitPurchaseOrderLineReference || isDiscountLine(line)) return null;
  if (!isQuantityDistributedSplits(line.supplierInvoiceSplitLineData)) return null;
  if (quantity == null || quantity <= 0 || poQuantity == null || poQuantity <= 0) return null;
  if (poUnitCost == null || poUnitCost <= 0 || extendedAmount <= 0) return null;
  if (quantity > poQuantity + 1e-9) return null;
  const impliedUnitCost = roundToDecimals(extendedAmount / quantity, UNIT_COST_DECIMALS);
  if (Math.abs(impliedUnitCost - poUnitCost) >= PO_UNIT_COST_MAX_DIFFERENCE) return null;
  if (toCents(quantity * impliedUnitCost) !== toCents(extendedAmount)) return null;
  return { ...line, unitCost: impliedUnitCost, unitCostFromLineTotal: true };
}

export function alignSupplierInvoiceLineAmounts(lines: FinalInvoiceLine[]): FinalInvoiceLine[] {
  return lines.map(limitLineAmountPrecision).map(line => {
    if (isDiscountLine(line)) return line;
    if (line.quantity === 0 && line.unitCost === 0) {
      return line.extendedAmount != null && requiresPositivePoQuantity(line)
        ? asAmountOnlyLine(line, line.extendedAmount)
        : line;
    }

    const extendedAmount = line.extendedAmount ?? null;
    const unitCost = line.unitCost ?? null;
    const soapQuantity = line.quantity ?? 1;

    if (extendedAmount != null && unitCost == null) {
      const poPriced = unitCostFromPoRoundedTotal(line, extendedAmount);
      return poPriced ?? asAmountOnlyLine(line, extendedAmount);
    }

    if (extendedAmount != null && unitCost != null && toCents(soapQuantity * unitCost) !== toCents(extendedAmount)) {
      const netUnitCost = netUnitCostForDiscountedPurchaseOrderLine(line, extendedAmount);
      if (netUnitCost != null) return { ...line, unitCost: netUnitCost };
      const poPriced = unitCostFromPoRoundedTotal(line, extendedAmount);
      return poPriced ?? asAmountOnlyLine(line, extendedAmount);
    }

    return line;
  });
}

export function normalizeSupplierInvoiceLineAmounts(
  lines: FinalInvoiceLine[],
  invoiceLineQuantityDisplayed: boolean
): FinalInvoiceLine[] {
  return alignSupplierInvoiceLineAmounts(
    applyMissingQuantityColumnLines(lines, invoiceLineQuantityDisplayed)
  );
}

// Mirrors the Extended_Amount the SOAP builder sends, or Quantity * Unit_Cost when it sends none.
function submittedLineAmount(line: FinalInvoiceLine): number | undefined {
  if (isDiscountLine(line)) return line.extendedAmount ?? line.unitCost ?? undefined;
  if (line.extendedAmount != null) return line.extendedAmount;
  if (line.unitCost != null) return line.unitCost * (line.quantity ?? 1);
  return undefined;
}

function formatCents(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

const UNREADABLE = Symbol('unreadable');

function readChargeAmount(value: unknown): number | undefined | typeof UNREADABLE {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' && typeof value !== 'number') return UNREADABLE;
  return parseCanonicalChargeAmount(value) ?? UNREADABLE;
}

// Resolves a header charge the way buildSubmitInvoiceData does: a cleared charge is zero, a read
// amount wins, and otherwise the value already on the Workday invoice (or line-derived freight) stays.
function submittedHeaderCharge(
  extracted: string | undefined,
  cleared: boolean | undefined,
  fallbacks: unknown[]
): number | typeof UNREADABLE {
  if (cleared) return 0;
  const read = readChargeAmount(extracted);
  if (read !== undefined) return read;
  for (const fallback of fallbacks) {
    const amount = readChargeAmount(fallback);
    if (amount !== undefined) return amount;
  }
  return 0;
}

export interface LineTotalCharges {
  amountDue?: string;
  freightAmount?: string;
  taxAmount?: string;
  freightCleared?: boolean;
  taxCleared?: boolean;
  currentFreightAmount?: unknown;
  currentTaxAmount?: unknown;
}

interface ExpectedLineTotal {
  amountDueCents: number;
  freightCents: number;
  taxCents: number;
  expectedCents: number;
}

// Credit memos and amounts that do not parse cleanly leave nothing reliable to compare.
function expectedLineTotal(charges: LineTotalCharges, freightFallbacks: unknown[]): ExpectedLineTotal | undefined {
  const amountDue = parseCanonicalChargeAmount(charges.amountDue);
  if (amountDue == null) return undefined;
  const freight = submittedHeaderCharge(charges.freightAmount, charges.freightCleared, freightFallbacks);
  const tax = submittedHeaderCharge(charges.taxAmount, charges.taxCleared, [charges.currentTaxAmount]);
  if (freight === UNREADABLE || tax === UNREADABLE) return undefined;
  const amountDueCents = toCents(amountDue);
  const freightCents = toCents(freight);
  const taxCents = toCents(tax);
  return { amountDueCents, freightCents, taxCents, expectedCents: amountDueCents - freightCents - taxCents };
}

// Lines that restate another row (a monthly summary beside its hourly breakdown) would invoice
// the charge twice, so a line sum that misses the document's amount due is flagged for AP review.
export function lineTotalMismatchNote(lines: FinalInvoiceLine[], charges: LineTotalCharges): string | undefined {
  if (lines.length === 0) return undefined;
  // A row with no amount, freight-described or not, leaves the subtotal unknown.
  if (lines.some(line => submittedLineAmount(line) == null)) return undefined;
  const { merchandiseLines, freightAmountFromLines } = splitFreightLines(lines);
  if (merchandiseLines.length === 0) return undefined;
  const lineAmounts = merchandiseLines.map(submittedLineAmount);

  const expected = expectedLineTotal(charges, [charges.currentFreightAmount, freightAmountFromLines]);
  if (!expected) return undefined;
  const { amountDueCents, freightCents, taxCents, expectedCents } = expected;

  const lineCents = lineAmounts.reduce<number>((sum, amount) => sum + toCents(amount!), 0);
  if (lineCents === expectedCents) return undefined;

  const likelyCause = lineCents > expectedCents
    ? 'Check for a duplicated or summary line, or a payment, credit, or discount applied outside the lines, before approving.'
    : 'Check for a missing line or charge before approving.';
  return `Invoice lines total ${formatCents(lineCents)}, but the amount due ${formatCents(amountDueCents)}`
    + ` less freight ${formatCents(freightCents)} and tax ${formatCents(taxCents)} is ${formatCents(expectedCents)}.`
    + ` ${likelyCause}`;
}

const MONTH_TOKEN = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?![a-z])`;
// A two-digit year needs an apostrophe ("Sep'26"), so a day number ("May 15, 2026") is not read as a year.
// Four-digit years are 20xx so a PO or invoice number ("PO 4500 - March") is not read as a year.
const MONTH_THEN_YEAR = new RegExp(String.raw`\b${MONTH_TOKEN}\s*(?:['’]\s*(\d{2})(?!\d)|[\s,/-]*(20\d{2})(?!\d))`, 'i');
const YEAR_THEN_MONTH = new RegExp(String.raw`\b(20\d{2})\s*[-/\s]\s*${MONTH_TOKEN}`, 'i');
// US dates (MM/DD/YYYY) are read before MM/YYYY, which must not start inside a date ("03/01/2026").
const NUMERIC_DATE = /(?<![\d/])(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(20\d{2})(?![\d/])/;
// A two-digit year ("09/09/26") needs all three parts, so a fraction or size ("1/2", "3/26") is never a date.
const NUMERIC_DATE_SHORT_YEAR = /(?<![\d/])(0?[1-9]|1[0-2])\/(0?[1-9]|[12]\d|3[01])\/(\d{2})(?![\d/])/;
const NUMERIC_MONTH_YEAR = /(?<![\d/])(0?[1-9]|1[0-2])\/(20\d{2})(?![\d/])/;

interface StatedMonth {
  year: number;
  month: number;
}

function monthIndex(token: string): number {
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    .indexOf(token.slice(0, 3).toLowerCase()) + 1;
}

// Reads one month and year a row bills for, e.g. "Sep'26", "September 2026", "2026 - September", "09/2026".
function statedMonth(raw: string | null | undefined): StatedMonth | undefined {
  if (!raw) return undefined;
  // Collapsing whitespace keeps the overlapping separator patterns below linear on long runs.
  const text = raw.replace(/\s+/g, ' ');
  const monthThenYear = text.match(MONTH_THEN_YEAR);
  if (monthThenYear) {
    const year = monthThenYear[2] ? 2000 + Number(monthThenYear[2]) : Number(monthThenYear[3]);
    return { year, month: monthIndex(monthThenYear[1]) };
  }
  const yearThenMonth = text.match(YEAR_THEN_MONTH);
  if (yearThenMonth) return { year: Number(yearThenMonth[1]), month: monthIndex(yearThenMonth[2]) };
  const date = text.match(NUMERIC_DATE);
  if (date) {
    const [year, month, day] = [Number(date[3]), Number(date[1]), Number(date[2])];
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate() ? { year, month } : undefined;
  }
  const shortYearDate = text.match(NUMERIC_DATE_SHORT_YEAR);
  if (shortYearDate) {
    const [year, month, day] = [2000 + Number(shortYearDate[3]), Number(shortYearDate[1]), Number(shortYearDate[2])];
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate() ? { year, month } : undefined;
  }
  const numeric = text.match(NUMERIC_MONTH_YEAR);
  if (numeric) return { year: Number(numeric[2]), month: Number(numeric[1]) };
  return undefined;
}

// The PO line's service window must span the whole stated month; one open side counts as covering
// it, but a line with no dates says nothing about the month.
function poLineCoversMonth(line: Pick<PurchaseOrderLine, 'startDate' | 'endDate'>, { year, month }: StatedMonth): boolean {
  const startDate = toIsoDate(line.startDate);
  const endDate = toIsoDate(line.endDate);
  if (!startDate && !endDate) return false;
  // A date that is present but unparseable is unknown, not an open side.
  if ((line.startDate && !startDate) || (line.endDate && !endDate)) return false;
  const pad = (value: number) => String(value).padStart(2, '0');
  const firstDay = `${year}-${pad(month)}-01`;
  const lastDay = `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
  return (!startDate || startDate <= firstDay) && (!endDate || endDate >= lastDay);
}

function extractedLineCents(line: ExtractedInvoiceLine): number | undefined {
  if (line.totalPrice) {
    const amount = parseExtractedLineAmount(line.totalPrice);
    return amount == null ? undefined : toCents(amount);
  }
  // A unit cost with no printed quantity or total does not show what the row charges.
  if (line.quantity == null || !Number.isFinite(line.quantity) || line.quantity < 0) return undefined;
  const unitCost = line.unitCost ? parseExtractedUnitCost(line.unitCost) : undefined;
  return unitCost == null ? undefined : toCents(unitCost * line.quantity);
}

export type RepeatedTableKeepReason = 'purchase_order' | 'service_period' | 'unit_cost' | 'hours_by_rate' | 'timekeeper_summary';

export interface RepeatedLineTables<T extends ExtractedInvoiceLine> {
  lines: T[];
  removed: T[];
  keptTable?: number;
  keepReason?: RepeatedTableKeepReason;
  note?: string;
}

const KEEP_REASON_TEXT: Record<Exclude<RepeatedTableKeepReason, 'hours_by_rate' | 'timekeeper_summary'>, string> = {
  purchase_order: 'its lines match open PO lines by amount and service period',
  service_period: 'its lines state the service period',
  unit_cost: 'its quantities and unit costs reproduce the line totals to the cent',
};

function keepReasonText(reason: RepeatedTableKeepReason, removedTables: number[]): string {
  if (reason === 'hours_by_rate') {
    return `its rows itemize the same hours at the same rates as ${removedTables.length === 1 ? 'table' : 'tables'} ${removedTables.join(', ')}`;
  }
  if (reason === 'timekeeper_summary') {
    return `table ${removedTables.join(', ')} is a timekeeper summary (each row is a timekeeper name and title)`
      + ' that bills the same amounts as the lines that describe the work';
  }
  return KEEP_REASON_TEXT[reason];
}

export interface RepeatedTableOptions {
  /** The line-table total the document prints (`extractedLineSubtotal`), when it prints one. */
  lineSubtotal?: { label?: string | null; amount?: string | null } | null;
}

interface TableCandidate<T> {
  tableNumber: number;
  lines: T[];
  lineCents: number[];
}

// Largest one-to-one pairing of a table's rows with PO lines of the same amount whose window spans
// the row's stated month (augmenting paths), so the order PO lines are listed in cannot change the score.
function maxPoLineMatches<T extends ExtractedInvoiceLine>(table: TableCandidate<T>, openPoLines: PurchaseOrderLine[]): number {
  const candidates = table.lines.map((line, index) => {
    const month = statedMonth(line.description);
    if (!month) return [];
    return openPoLines
      .map((poLine, poIndex) => ({ poLine, poIndex }))
      .filter(({ poLine }) => toCents(poLine.extendedAmount!) === table.lineCents[index] && poLineCoversMonth(poLine, month))
      .map(({ poIndex }) => poIndex);
  });
  const rowForPoLine = new Map<number, number>();
  const assign = (row: number, visited: Set<number>): boolean => {
    for (const poIndex of candidates[row]) {
      if (visited.has(poIndex)) continue;
      visited.add(poIndex);
      const holder = rowForPoLine.get(poIndex);
      if (holder === undefined || assign(holder, visited)) {
        rowForPoLine.set(poIndex, row);
        return true;
      }
    }
    return false;
  };
  return candidates.reduce((matches, _, row) => matches + (assign(row, new Set()) ? 1 : 0), 0);
}

// The hours a table bills at each printed rate, as one comparable string. Undefined unless every row has
// a positive quantity and a rate with no more than two decimals whose product is the row's total to the
// cent, so a back-computed rate or a row with no hours never counts as an itemization.
function hoursByRateSignature<T extends ExtractedInvoiceLine>(table: TableCandidate<T>): string | undefined {
  const hoursByRate = new Map<string, number>();
  for (let index = 0; index < table.lines.length; index += 1) {
    const { quantity, unitCost: printedRate } = table.lines[index];
    const rate = printedRate ? parseExtractedUnitCost(printedRate) : undefined;
    if (quantity == null || !Number.isFinite(quantity) || quantity <= 0) return undefined;
    if (rate == null || roundToDecimals(rate, AMOUNT_DECIMALS) !== rate) return undefined;
    if (toCents(quantity * rate) !== table.lineCents[index]) return undefined;
    const key = rate.toFixed(AMOUNT_DECIMALS);
    hoursByRate.set(key, (hoursByRate.get(key) ?? 0) + Math.round(quantity * 1e6));
  }
  return [...hoursByRate.entries()].sort(([a], [b]) => Number(a) - Number(b)).map(([rate, hours]) => `${rate}:${hours}`).join('|');
}

// A summary of timekeepers beside the dated time entries bills the same hours twice. Only when every table
// itemizes identical hours at identical rates does the table with the most rows stand for the work; two real charges would not repeat each other's hours at each rate.
function keepItemizedTable<T extends ExtractedInvoiceLine>(
  tables: TableCandidate<T>[],
  candidates: TableCandidate<T>[]
): TableCandidate<T> | undefined {
  const signatures = tables.map(hoursByRateSignature);
  if (!signatures[0] || signatures.some(signature => signature !== signatures[0])) return undefined;
  const mostRows = Math.max(...candidates.map(table => table.lines.length));
  const itemized = candidates.filter(table => table.lines.length === mostRows);
  return itemized.length === 1 ? itemized[0] : undefined;
}

const TIMEKEEPER_TITLES = new Set([
  'partner', 'managing partner', 'senior partner', 'name partner', 'equity partner', 'associate', 'senior associate',
  'of counsel', 'counsel', 'senior counsel', 'attorney', 'paralegal', 'law clerk', 'legal assistant',
]);
const NAME_WORD = String.raw`\p{Lu}[\p{L}'\u2019.-]*`;
const FIRST_LAST_NAME = new RegExp(`^${NAME_WORD}(?: ${NAME_WORD}){1,3}$`, 'u');
const LAST_FIRST_NAME = new RegExp(`^${NAME_WORD}(?: ${NAME_WORD}){0,2}, ${NAME_WORD}(?: ${NAME_WORD}){0,2}$`, 'u');

// A timekeeper summary row is a person's name with a title ("First Last - Managing Partner"), never the work.
// A bare "Last, First" also counts; its caller has already proven every row bills hours at a rate, and a bare
// "First Last" does not, because it is too easy to confuse with a service description. Any digit (a date, an
// amount, a matter number) means the row describes work.
function isTimekeeperRow(line: ExtractedInvoiceLine): boolean {
  const text = (line.description ?? '').replace(/\s+/g, ' ').trim();
  if (!text || /\d/.test(text)) return false;
  let titleStart = -1;
  let titleEnd = -1;
  for (const separator of text.matchAll(/ [-\u2013\u2014] |, /g)) {
    titleStart = separator.index;
    titleEnd = separator.index + separator[0].length;
  }
  if (titleStart > 0) {
    const name = text.slice(0, titleStart);
    const title = text.slice(titleEnd).replace(/\.$/, '').toLowerCase();
    if (TIMEKEEPER_TITLES.has(title) && (FIRST_LAST_NAME.test(name) || LAST_FIRST_NAME.test(name))) return true;
  }
  return LAST_FIRST_NAME.test(text);
}

// Two tables with the same number of rows that bill identical hours at identical rates are a repeat, but
// row count cannot say which one is the work. When exactly one of them is made entirely of timekeeper
// names and the other has no such row, the other describes the work and is kept. Anything less clear keeps
// nothing, because a person billed as the charge itself would otherwise lose a real line.
function keepTableBesideTimekeeperSummary<T extends ExtractedInvoiceLine>(
  tables: TableCandidate<T>[],
  candidates: TableCandidate<T>[]
): TableCandidate<T> | undefined {
  if (tables.length !== 2 || candidates.length !== 2) return undefined;
  const signatures = tables.map(hoursByRateSignature);
  if (!signatures[0] || signatures[0] !== signatures[1]) return undefined;
  if (tables[0].lines.length !== tables[1].lines.length) return undefined;
  const summaries = tables.filter(table => table.lines.every(isTimekeeperRow));
  const work = tables.filter(table => !table.lines.some(isTimekeeperRow));
  return summaries.length === 1 && work.length === 1 ? work[0] : undefined;
}

function keepTable<T extends ExtractedInvoiceLine>(
  tables: TableCandidate<T>[],
  purchaseOrderLines: PurchaseOrderLine[]
): { table: TableCandidate<T>; reason: RepeatedTableKeepReason } | undefined {
  const openPoLines = purchaseOrderLines.filter(line => line.availableForInvoicing !== false && line.extendedAmount != null);
  const share = (table: TableCandidate<T>, matches: (line: T, cents: number) => boolean) =>
    table.lines.filter((line, index) => matches(line, table.lineCents[index])).length / table.lines.length;
  const criteria: Array<[RepeatedTableKeepReason, (table: TableCandidate<T>) => number]> = [
    // One PO line backs at most one row, so a table that repeats a charge cannot score twice on it.
    ['purchase_order', table => maxPoLineMatches(table, openPoLines) / table.lines.length],
    ['service_period', table => share(table, line => !!statedMonth(line.description))],
    ['unit_cost', table => share(table, (line, cents) => {
      const unitCost = line.unitCost ? parseExtractedUnitCost(line.unitCost) : undefined;
      return unitCost != null && line.quantity != null
        && roundToDecimals(unitCost, AMOUNT_DECIMALS) === unitCost
        && toCents(line.quantity * unitCost) === cents;
    })],
  ];

  let remaining = tables;
  for (const [reason, score] of criteria) {
    const scores = remaining.map(score);
    const best = Math.max(...scores);
    remaining = remaining.filter((_, index) => scores[index] === best);
    if (remaining.length === 1) return { table: remaining[0], reason };
  }
  // When nothing else tells the tables apart, a misread amount due could make two real charges look
  // like a repeat, so a table is removed only on proof that the tables bill the same hours at the same rates.
  const itemized = keepItemizedTable(tables, remaining);
  if (itemized) return { table: itemized, reason: 'hours_by_rate' };
  const beside = keepTableBesideTimekeeperSummary(tables, remaining);
  return beside ? { table: beside, reason: 'timekeeper_summary' } : undefined;
}

// Some invoices print the same charges twice, for example an hourly line-item table plus a monthly
// summary table. When extraction numbered the tables and each table on its own totals the amount due
// less freight and tax, one table restates the other, so only one table is kept. Anything less
// certain removes nothing and is left to lineTotalMismatchNote.
export function removeRepeatedLineTables<T extends ExtractedInvoiceLine>(
  lines: T[],
  charges: LineTotalCharges,
  purchaseOrderLines: PurchaseOrderLine[] = [],
  options: RepeatedTableOptions = {}
): RepeatedLineTables<T> {
  const unchanged: RepeatedLineTables<T> = { lines, removed: [] };
  if (lines.length < 2) return unchanged;
  if (lines.some(line => !Number.isInteger(line.tableNumber) || line.tableNumber! < 1)) return unchanged;
  // A credit or discount row is never removed with its table, and a malformed quantity leaves the
  // row's charge in doubt, so either keeps every line.
  if (lines.some(line => !line.description?.trim() || line.hasDiscount === true
    || (line.quantity != null && (!Number.isFinite(line.quantity) || line.quantity < 0)))) return unchanged;
  const lineCents = lines.map(extractedLineCents);
  if (lineCents.some(cents => cents == null || cents < 0)) return unchanged;
  const expected = expectedLineTotal(charges, [charges.currentFreightAmount]);
  if (!expected) return unchanged;
  const totalCents = lineCents.reduce<number>((sum, cents) => sum + cents!, 0);
  if (totalCents === expected.expectedCents) return unchanged;

  const byTable = new Map<number, TableCandidate<T>>();
  lines.forEach((line, index) => {
    const tableNumber = line.tableNumber as number;
    const table = byTable.get(tableNumber) ?? { tableNumber, lines: [], lineCents: [] };
    table.lines.push(line);
    table.lineCents.push(lineCents[index]!);
    byTable.set(tableNumber, table);
  });
  const tables = [...byTable.values()].sort((a, b) => a.tableNumber - b.tableNumber);
  if (tables.length < 2) return unchanged;
  // Numbering that skips a table means extraction lost track of the document's tables.
  if (tables.some((table, index) => table.tableNumber !== index + 1)) return unchanged;
  const tableTotals = tables.map(table => table.lineCents.reduce((sum, cents) => sum + cents, 0));
  if (tableTotals.some(cents => cents !== expected.expectedCents)) return unchanged;
  // A printed line total that is not the tables' total says the amount due or the tables were misread, or that
  // both tables are real charges, so nothing is removed.
  const printedSubtotalText = options.lineSubtotal?.amount?.trim();
  if (printedSubtotalText) {
    const printedSubtotal = parseCanonicalChargeAmount(printedSubtotalText);
    if (printedSubtotal == null || toCents(printedSubtotal) !== expected.expectedCents) return unchanged;
  }
  // Tables that state different months (a prior month's balance beside this month's charge) are
  // separate charges, not a restatement. A table that states no month, like an hourly table, can
  // still restate one that does.
  const tableMonths = tables
    .map(table => [...new Set(table.lines.map(line => statedMonth(line.description)).filter(month => !!month)
      .map(month => `${month!.year}-${month!.month}`))].sort().join(','))
    .filter(months => months.length > 0);
  if (new Set(tableMonths).size > 1) return unchanged;

  const choice = keepTable(tables, purchaseOrderLines);
  if (!choice) return unchanged;
  const { table: kept, reason } = choice;
  const keptLines = lines.filter(line => line.tableNumber === kept.tableNumber);
  const removed = lines.filter(line => line.tableNumber !== kept.tableNumber);

  const removedTables = tables.filter(table => table !== kept).map(table => table.tableNumber);
  const listed = removed
    .slice(0, REMOVED_LINES_LISTED)
    .map(line => `"${printable(line.description)}" (${formatCents(extractedLineCents(line)!)})`);
  const unlisted = removed.length - listed.length;
  if (unlisted > 0) {
    const unlistedCents = removed.slice(REMOVED_LINES_LISTED).reduce((sum, line) => sum + extractedLineCents(line)!, 0);
    listed.push(`${unlisted} more ${unlisted === 1 ? 'line' : 'lines'} (${formatCents(unlistedCents)})`);
  }
  const note = `Removed ${removed.length === 1 ? 'line' : 'lines'} ${listed.join(', ')} because`
    + ` ${removedTables.length === 1 ? `table ${removedTables[0]} repeats` : `tables ${removedTables.join(', ')} repeat`}`
    + ` the charges in table ${kept.tableNumber}: each table totals ${formatCents(expected.expectedCents)},`
    + ` the amount due less freight and tax. Kept table ${kept.tableNumber} because ${keepReasonText(reason, removedTables)}.`;

  return { lines: keptLines, removed, keptTable: kept.tableNumber, keepReason: reason, note };
}

function hasNonZeroQuantityOrUnitCost(line: FinalInvoiceLine): boolean {
  return (line.quantity != null && line.quantity !== 0)
    || (line.unitCost != null && line.unitCost !== 0);
}

export function lineHasQuantityOrUnitAndExtended(line: FinalInvoiceLine): boolean {
  return hasNonZeroQuantityOrUnitCost(line) && line.extendedAmount != null;
}

export function applyAmountOnlyLineRetry(lines: FinalInvoiceLine[]): FinalInvoiceLine[] {
  return lines.map(line => {
    if (isDiscountLine(line)) return line;
    if (!lineHasQuantityOrUnitAndExtended(line)) return line;
    return asAmountOnlyLine(line, line.extendedAmount ?? null);
  });
}

const POSITIVE_QUANTITY_NOTE_LINES_LISTED = 5;

// Lists the lines that now submit one unit because their PO line is ordered by quantity, so AP sees
// the quantity and unit cost that differ from the printed row.
export function positivePoQuantityNote(before: FinalInvoiceLine[], after: FinalInvoiceLine[]): string | undefined {
  const changed = after.filter((line, index) =>
    requiresPositivePoQuantity(line)
    && line.quantity === 1
    && before[index] != null
    && (before[index].quantity !== 1 || before[index].unitCost !== line.unitCost)
  );
  if (changed.length === 0) return undefined;
  const listed = changed
    .slice(0, POSITIVE_QUANTITY_NOTE_LINES_LISTED)
    .map(line => `"${line.description}" (${formatCents(toCents(line.extendedAmount ?? 0))})`);
  const unlisted = changed.length - listed.length;
  if (unlisted > 0) listed.push(`${unlisted} more`);
  return `${changed.length === 1 ? 'Line' : 'Lines'} ${listed.join(', ')} ${changed.length === 1 ? 'is' : 'are'}`
    + ` linked to a PO line ordered by quantity, so Workday requires a positive quantity.`
    + ` Submitted as quantity 1 at the line amount, which can differ from the printed quantity or unit cost; the line total is unchanged.`;
}

// Lists the lines whose unit cost was taken from the printed total, so AP sees why it is not the PO unit cost.
export function unitCostFromLineTotalNote(lines: FinalInvoiceLine[]): string | undefined {
  const changed = lines.filter(line => line.unitCostFromLineTotal && line.unitCost != null && line.quantity != null && line.quantity > 0);
  if (changed.length === 0) return undefined;
  const listed = changed
    .slice(0, POSITIVE_QUANTITY_NOTE_LINES_LISTED)
    .map(line => `"${line.description}" (${line.quantity} x ${line.unitCost} vs PO unit cost ${line.purchaseOrderLineUnitCost})`);
  const unlisted = changed.length - listed.length;
  if (unlisted > 0) listed.push(`${unlisted} more`);
  return `${changed.length === 1 ? 'Line' : 'Lines'} ${listed.join(', ')} ${changed.length === 1 ? 'was' : 'were'} submitted with the printed quantity`
    + ` and a unit cost taken from the line total, because the total differs from quantity x PO unit cost by less than a cent a unit; the total is unchanged.`;
}

// A line that bills nothing has no amount for Workday to count. Left on the invoice it needs a quantity of at least
// one on its PO line, which would use up PO quantity the priced lines need, so it is left off while a priced line
// remains. Freight rows and discount-marked lines keep their own handling.
export function removeZeroAmountLines(lines: FinalInvoiceLine[]): { lines: FinalInvoiceLine[]; removed: FinalInvoiceLine[] } {
  const isZero = (line: FinalInvoiceLine) => {
    if (line.hasDiscount === true || isDiscountLine(line) || isFreightOrHandlingLine(line.description) || isTaxChargeDescription(line.description)) return false;
    return submittedLineAmount(line) === 0;
  };
  const removed = lines.filter(isZero);
  if (removed.length === 0) return { lines, removed: [] };
  const remaining = lines.filter(line => !isZero(line));
  const pricedRemains = remaining.some(line => {
    const amount = submittedLineAmount(line);
    return amount != null && amount !== 0;
  });
  return pricedRemains ? { lines: remaining, removed } : { lines, removed: [] };
}

// Workday rejected quantity 0 on a PO-linked line, which proves its PO line is ordered by quantity.
// Every PO-linked merchandise line sent as quantity 0 submits one unit at its line amount instead. A line with no
// amount to submit is left off, unless that would leave no priced line.
export function applyPositivePoQuantityRetry(lines: FinalInvoiceLine[], zeroQuantityLineOrders: Set<number>): FinalInvoiceLine[] {
  const hasNoAmount = (line: FinalInvoiceLine) => zeroQuantityLineOrders.has(line.lineOrder) && (line.extendedAmount ?? line.unitCost ?? 0) === 0;
  const forced = lines.map(line => {
    if (!zeroQuantityLineOrders.has(line.lineOrder) || hasNoAmount(line)) return line;
    const amount = line.extendedAmount ?? line.unitCost ?? null;
    if (amount == null || amount <= 0) return line;
    return { ...line, forcePositivePoQuantity: true, quantity: 1, unitCost: amount, extendedAmount: amount };
  });
  const kept = forced.filter(line => !hasNoAmount(line));
  const pricedRemains = kept.some(line => (line.extendedAmount ?? line.unitCost ?? 0) > 0);
  return kept.length < forced.length && pricedRemains ? kept : forced;
}

export interface InvoiceDateContext {
  invoiceDate?: string | null;
  servicePeriod?: string | null;
}

function isValidIsoDate(iso: string): boolean {
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso;
}

function toIsoDate(value?: string | null): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const iso = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return isValidIsoDate(iso[1]) ? iso[1] : undefined;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString().split('T')[0];
}

// Month names, quarters, and numeric dates or month-years. Text that matches is a period the
// merge model must honor, so the invoice-date guard leaves it alone. Over-matching only keeps
// the model pick; under-matching would let the guard override a stated period.
const SERVICE_PERIOD_PATTERN = new RegExp([
  String.raw`\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?=\d|\b)`,
  String.raw`\bq[1-4]\b|\bh[12]\b|\bquarter\b|\b(?:first|second|third|fourth|1st|2nd|3rd|4th)\s+qtr\b`,
  String.raw`\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b`,
  String.raw`\b\d{1,2}[/-]\d{4}\b|\b\d{4}[/.-]\d{1,2}(?:[/.-]\d{1,2})?\b`,
  String.raw`\b\d{1,2}\.\d{1,2}\.\d{2,4}\b`,
].join('|'), 'i');

export function statesServicePeriod(text?: string | null): boolean {
  return !!text && SERVICE_PERIOD_PATTERN.test(text);
}

// A missing Start_Date or End_Date leaves that side of the window open. An unparseable or
// inverted window is unknown, so it neither triggers nor receives a relink.
function poLineCoversDate(line: Pick<ParsedPoLineWorktags, 'startDate' | 'endDate'>, isoDate: string): boolean | undefined {
  const startDate = toIsoDate(line.startDate);
  const endDate = toIsoDate(line.endDate);
  if ((line.startDate && !startDate) || (line.endDate && !endDate)) return undefined;
  if (!startDate && !endDate) return undefined;
  if (startDate && endDate && startDate > endDate) return undefined;
  return (!startDate || startDate <= isoDate) && (!endDate || isoDate <= endDate);
}

function worktagIdentityKey(worktags: any[]): string {
  const identities = worktags
    .map(worktagIdentity)
    .filter((identity): identity is string => !!identity);
  return [...new Set(identities)].sort().join('|');
}

function poLineCodingKey(line: ParsedPoLineWorktags): string {
  const passthrough = worktagIdentityKey(allWorktagsForPoLine(line));
  if (!passthrough) return '';
  const splits = line.splitLineData.map(split => worktagIdentityKey(split.worktagReference ?? [])).sort();
  return JSON.stringify([
    line.costCenterId,
    line.fundId,
    line.spendCategoryId,
    line.lineOfBusinessId,
    passthrough,
    splits,
  ]);
}

// A relink changes only the PO line reference, so it is allowed only between lines whose
// scalar IDs, passthrough worktags, and split worktags all match; every PO-derived field the
// merge copied from the original line is then also true of the target. Lines with no
// worktags never qualify.
function poLinesShareCoding(a: ParsedPoLineWorktags, b: ParsedPoLineWorktags): boolean {
  const key = poLineCodingKey(a);
  return key !== '' && key === poLineCodingKey(b);
}

// Stated service periods are left to the merge model. This only corrects a pick whose
// Start-End window excludes the invoice date when exactly one unclaimed PO line with the
// same coding covers it, so multi-month invoices that already split across lines are untouched.
export function alignPoLinesToInvoiceDate(
  lines: FinalInvoiceLine[],
  poLines: ParsedPoLineWorktags[],
  invoiceDate?: string | null
): FinalInvoiceLine[] {
  const isoDate = toIsoDate(invoiceDate);
  if (!isoDate || poLines.length < 2) return lines;
  const poLinesById = new Map(
    poLines
      .filter((line): line is ParsedPoLineWorktags & { purchaseOrderLineId: string } => !!line.purchaseOrderLineId)
      .map(line => [line.purchaseOrderLineId, line])
  );
  const claimed = new Set(lines.map(line => line.purchaseOrderLineId).filter((id): id is string => !!id));
  return lines.map(line => {
    const picked = line.purchaseOrderLineId ? poLinesById.get(line.purchaseOrderLineId) : undefined;
    if (!picked || statesServicePeriod(line.description) || poLineCoversDate(picked, isoDate) !== false) return line;
    const covering = [...poLinesById.values()].filter(candidate =>
      !claimed.has(candidate.purchaseOrderLineId)
      && poLineCoversDate(candidate, isoDate) === true
      && poLinesShareCoding(candidate, picked)
    );
    if (covering.length !== 1) return line;
    const target = covering[0];
    claimed.add(target.purchaseOrderLineId);
    debug(`Invoice date ${isoDate} is outside PO line ${picked.purchaseOrderLineId} (${picked.startDate} to ${picked.endDate}); linking line ${line.lineOrder} to ${target.purchaseOrderLineId} (${target.startDate} to ${target.endDate}) instead`);
    return {
      ...line,
      purchaseOrderLineId: target.purchaseOrderLineId,
      shipToAddressId: target.shipToAddressId,
    };
  });
}

export function markConsumedPoLineReferences(
  lines: FinalInvoiceLine[],
  poLines: ParsedPoLineWorktags[]
): FinalInvoiceLine[] {
  const consumedIds = new Set(
    poLines
      .filter(line => line.availableForInvoicing === false && line.purchaseOrderLineId)
      .map(line => line.purchaseOrderLineId as string)
  );
  if (consumedIds.size === 0) return lines;
  return lines.map(line => {
    if (!line.purchaseOrderLineId || !consumedIds.has(line.purchaseOrderLineId)) return line;
    debug(`Invoice line ${line.lineOrder} matched consumed PO line ${line.purchaseOrderLineId}; coding from it without Purchase_Order_Line_Reference`);
    return { ...line, omitPurchaseOrderLineReference: true };
  });
}

export async function buildFinalInvoiceLines(
  extractedLines: ExtractedInvoiceLine[],
  poLines: PurchaseOrderLine[] | undefined,
  emailBody: string | undefined,
  fallbackIds: InvoiceLineFallbackIds,
  emailWorktags?: EmailWorktags,
  relatedLobLookup?: RelatedLobLookup,
  invoiceLineQuantityDisplayed?: boolean,
  invoiceContext?: InvoiceDateContext,
  abortSignal?: AbortSignal
): Promise<BuiltInvoiceLines> {
  const parsedPoLines = parsePoLineWorktags(poLines);
  // Callers omit invoiceContext for Closed or Pending Close POs, which keep the legacy merge.
  // Invoices without PO lines also keep it; selection rules only apply to PO line matching.
  const poLineSelection = invoiceContext !== undefined && parsedPoLines.length > 0;
  const invoiceServicePeriod = invoiceContext?.servicePeriod?.trim() || null;
  const mergeInput = {
    invoiceLineQuantityDisplayed: invoiceLineQuantityDisplayed ?? true,
    ...(poLineSelection ? {
      invoiceDate: invoiceContext?.invoiceDate?.trim() || null,
      invoiceServicePeriod,
    } : {}),
    extractedInvoiceLines: extractedLines.map(({ pinnedPurchaseOrderLineId: _pinned, ...row }) => row),
    purchaseOrderLines: parsedPoLines.map(line => ({
      lineOrder: line.lineOrder,
      purchaseOrderLineId: line.purchaseOrderLineId,
      description: line.description,
      memo: line.memo,
      costCenterId: line.costCenterId,
      fundId: line.fundId,
      spendCategoryId: line.spendCategoryId,
      lineOfBusinessId: line.lineOfBusinessId,
      worktagsReference: line.worktagsReference,
      shipToAddressId: line.shipToAddressId,
      splitLineData: line.splitLineData ?? [],
      ...(poLineSelection ? {
        startDate: line.startDate,
        endDate: line.endDate,
        availableForInvoicing: line.availableForInvoicing,
      } : {}),
    })),
    emailBody: emailBody ?? null,
  };

  // A pinned row on a consumed PO line is coding only, so a failed or empty merge must not leave it linked.
  const pinnedFallbackLines = (lines: FinalInvoiceLine[]) => {
    const pinned = applyPinnedPoLines(lines, extractedLines, parsedPoLines);
    return poLineSelection ? markConsumedPoLineReferences(pinned, parsedPoLines) : pinned;
  };

  let mergeResult: MergeInvoiceLinesResult;
  try {
    mergeResult = await getAiResponse({
      prompt: mergeInvoiceLinesPromptFor(poLineSelection),
      schema: MergeInvoiceLinesSchema,
      messages: [{ role: 'user', content: JSON.stringify(mergeInput, null, 2) }],
      tools: {},
      abortSignal,
    }) as MergeInvoiceLinesResult;
  } catch (error) {
    if (abortSignal?.aborted) {
      debug('Line merge aborted by deadline signal; rethrowing so the processor error path runs');
      throw error;
    }
    debug('Failed to merge invoice lines via AI, falling back to extracted lines with fallback worktags:', error);
    const fallback = buildFallbackLines(extractedLines, fallbackIds);
    return finalizeInvoiceLines(pinnedFallbackLines(fallback.lines), fallback.appliedFallbacks, parsedPoLines, emailWorktags, relatedLobLookup, fallbackIds);
  }

  if (!mergeResult?.lines?.length) {
    debug('AI merge returned no lines, falling back to extracted lines with fallback worktags');
    const fallback = buildFallbackLines(extractedLines, fallbackIds);
    return finalizeInvoiceLines(pinnedFallbackLines(fallback.lines), fallback.appliedFallbacks, parsedPoLines, emailWorktags, relatedLobLookup, fallbackIds);
  }

  const { lines, appliedFallbacks } = applyFallbacks(mergeResult.lines, fallbackIds);
  const describedLines = pinExtractedLineDescriptions(lines, extractedLines);
  const { lines: pinnedLines, unlinked: unlinkedPoRows } = unlinkRowsOutsideTheirPoLine(
    applyPinnedPoLines(describedLines, extractedLines, parsedPoLines),
    parsedPoLines
  );
  // invoiceServicePeriod covers every line that states no period of its own, so when it
  // names a period no line is left for the invoice-date fallback.
  const selectedLines = !poLineSelection
    ? pinnedLines
    : markConsumedPoLineReferences(
      statesServicePeriod(invoiceServicePeriod)
        ? pinnedLines
        : alignPoLinesToInvoiceDate(pinnedLines, parsedPoLines, invoiceContext?.invoiceDate),
      parsedPoLines
    );
  // Checked last, against the PO line each row finally links to, after pins and date alignment have moved it.
  const poLinesById = new Map(parsedPoLines.filter(line => line.purchaseOrderLineId).map(line => [line.purchaseOrderLineId as string, line]));
  const eventCheck = dropUnverifiedEventIds(
    selectedLines,
    parsedPoLines.flatMap(poEventReferenceIds),
    (line) => {
      const poLine = line.purchaseOrderLineId ? poLinesById.get(line.purchaseOrderLineId) : undefined;
      return poLine ? poEventReferenceIds(poLine) : undefined;
    }
  );
  if (eventCheck.unresolvedEventNames.length > 0) {
    debug('Merge returned event text the PO does not carry on the matched line; no event worktag added', eventCheck.unresolvedEventNames);
  }
  const built = await finalizeInvoiceLines(
    eventCheck.lines,
    appliedFallbacks,
    parsedPoLines,
    emailWorktags,
    relatedLobLookup,
    fallbackIds
  );
  const modelUnlinkedPoRows = modelUnlinkedRows(pinnedLines, unlinkedPoRows, parsedPoLines);
  return {
    ...built,
    ...(unlinkedPoRows.length > 0 ? { unlinkedPoRows } : {}),
    ...(modelUnlinkedPoRows.length > 0 ? { modelUnlinkedPoRows } : {}),
    ...(parsedPoLines.length > 0 && eventCheck.unresolvedEventNames.length > 0 ? { unresolvedEventNames: eventCheck.unresolvedEventNames } : {}),
  };
}

// A PO line's own events. Split-row worktags stay on their split and are never offered for the whole row.
function poEventReferenceIds(line: ParsedPoLineWorktags): string[] {
  // Split tags are merged into worktagsReference, so a PO line with splits is read from its line-level tags only,
  // even when there are none.
  return eventReferenceIdsFromWorktags(
    line.splitLineData.length > 0 ? line.lineLevelWorktagsReference ?? [] : allWorktagsForPoLine(line)
  );
}

// A row code matched to a PO service line is linked to it whatever the merge returned, and takes that line's coding.
function applyPinnedPoLines(
  lines: FinalInvoiceLine[],
  extractedLines: ExtractedInvoiceLine[],
  poLines: ParsedPoLineWorktags[]
): FinalInvoiceLine[] {
  if (lines.length !== extractedLines.length || !extractedLines.some(row => row.pinnedPurchaseOrderLineId)) return lines;
  const byId = new Map(poLines.filter(line => line.purchaseOrderLineId).map(line => [line.purchaseOrderLineId as string, line]));
  return lines.map((line, index) => {
    const pinnedId = extractedLines[index].pinnedPurchaseOrderLineId;
    const poLine = pinnedId ? byId.get(pinnedId) : undefined;
    if (!pinnedId || !poLine) return line;
    return {
      ...line,
      pinnedPurchaseOrderLineId: pinnedId,
      purchaseOrderLineId: pinnedId,
      shipToAddressId: poLine.shipToAddressId ?? line.shipToAddressId ?? null,
      costCenterId: poLine.costCenterId ?? line.costCenterId,
      fundId: poLine.fundId ?? line.fundId,
      spendCategoryId: poLine.spendCategoryId ?? line.spendCategoryId,
      lineOfBusinessId: poLine.lineOfBusinessId ?? line.lineOfBusinessId,
    };
  });
}

/**
 * The merge links a row to a PO line even when nothing on the PO describes it (fuel on a light tower line).
 * A link is removed only when the row shares no descriptive word with its PO line and the rows on that line
 * bill more than the PO line's amount; either signal alone leaves the model's choice in place. The row keeps its
 * coding, so only the link to the PO line goes.
 */
export function unlinkRowsOutsideTheirPoLine(
  lines: FinalInvoiceLine[],
  poLines: ParsedPoLineWorktags[]
): { lines: FinalInvoiceLine[]; unlinked: Array<{ lineOrder: number; description: string }> } {
  const byId = new Map(poLines.filter(line => line.purchaseOrderLineId).map(line => [line.purchaseOrderLineId as string, line]));
  const billedByPoLine = new Map<string, number>();
  for (const line of lines) {
    if (!line.purchaseOrderLineId || isDiscountLine(line)) continue;
    billedByPoLine.set(line.purchaseOrderLineId, (billedByPoLine.get(line.purchaseOrderLineId) ?? 0) + (submittedLineAmount(line) ?? 0));
  }
  // A PO line is only trusted to judge its rows when at least one row on it does describe it; a line that no row
  // describes (one broad line such as "Annual maintenance") keeps every link so Workday's PO match still sees the overbilling.
  const describedPoLines = new Set<string>();
  for (const line of lines) {
    const poLine = line.purchaseOrderLineId ? byId.get(line.purchaseOrderLineId) : undefined;
    if (poLine && !isDiscountLine(line) && sharesDescriptiveWord(line.description, poLine)) {
      describedPoLines.add(poLine.purchaseOrderLineId as string);
    }
  }
  const unlinked: Array<{ lineOrder: number; description: string }> = [];
  const result = lines.map(line => {
    const poLine = line.purchaseOrderLineId ? byId.get(line.purchaseOrderLineId) : undefined;
    if (!poLine || line.pinnedPurchaseOrderLineId || isDiscountLine(line)) return line;
    const poAmount = poLine.extendedAmount;
    const billed = billedByPoLine.get(poLine.purchaseOrderLineId as string) ?? 0;
    if (poAmount == null || billed <= poAmount + 0.005) return line;
    if (!describedPoLines.has(poLine.purchaseOrderLineId as string)) return line;
    if (sharesDescriptiveWord(line.description, poLine)) return line;
    debug(`Invoice line ${line.lineOrder} "${line.description}" shares no wording with PO line ${poLine.purchaseOrderLineId} ("${poLine.description}") and the rows on it exceed its ${poAmount}; leaving it unlinked`);
    unlinked.push({ lineOrder: line.lineOrder, description: line.description });
    return { ...line, purchaseOrderLineId: null };
  });
  return { lines: result, unlinked };
}

/** Rows the merge left without a PO line although the PO has open lines (the guard's own unlinks are reported separately). */
function modelUnlinkedRows(
  lines: FinalInvoiceLine[],
  guarded: Array<{ lineOrder: number }>,
  poLines: ParsedPoLineWorktags[]
): Array<{ lineOrder: number; description: string }> {
  if (!poLines.some(line => line.purchaseOrderLineId && line.availableForInvoicing !== false)) return [];
  const guardedOrders = new Set(guarded.map(row => row.lineOrder));
  return lines
    .filter(line => !line.purchaseOrderLineId && !isDiscountLine(line) && !guardedOrders.has(line.lineOrder))
    .map(line => ({ lineOrder: line.lineOrder, description: line.description }));
}

export function unlinkedPoRowsNote(
  guarded: Array<{ description: string }> | undefined,
  leftUnlinked?: Array<{ description: string }>
): string | undefined {
  const sentences: string[] = [];
  const describe = (rows: Array<{ description: string }>) => {
    const plural = rows.length > 1;
    return { named: rows.map(row => `"${printable(row.description)}"`).join(', '), plural };
  };
  if (guarded?.length) {
    const { named, plural } = describe(guarded);
    sentences.push(`${named} ${plural ? 'are' : 'is'} not linked to a PO line: no line on the PO describes ${plural ? 'them' : 'it'}, and the rows on the PO line chosen for ${plural ? 'them' : 'it'} bill more than its amount.`);
  }
  if (leftUnlinked?.length) {
    const { named, plural } = describe(leftUnlinked);
    sentences.push(`${named} ${plural ? 'are' : 'is'} not linked to a PO line: no open line on the PO matched ${plural ? 'them' : 'it'}. Check ${plural ? 'their' : 'its'} coding.`);
  }
  return sentences.length ? sentences.join(' ') : undefined;
}

async function finalizeInvoiceLines(
  lines: FinalInvoiceLine[],
  appliedFallbacks: LineFallbacks,
  parsedPoLines: ParsedPoLineWorktags[],
  emailWorktags: EmailWorktags | undefined,
  relatedLobLookup: RelatedLobLookup | undefined,
  fallbackIds: InvoiceLineFallbackIds
): Promise<BuiltInvoiceLines> {
  const withPoLob = overlayPoLineOfBusiness(lines, parsedPoLines);
  const withPoWorktags = overlayPoWorktagsFromPurchaseOrder(withPoLob, parsedPoLines);
  const withEmail = applyEmailWorktags(withPoWorktags, emailWorktags);
  const budgetSplit = applyEmailBudgetSplits(withEmail, emailWorktags, parsedPoLines.length > 0);
  const { lines: withRelated, relatedByCostCenterId } = await fillRelatedLobs(budgetSplit.lines, relatedLobLookup);
  const withConstrainedEmailLob = constrainEmailLobToRelatedWorktags(
    withRelated,
    relatedByCostCenterId,
    emailWorktags,
    process.env.FALLBACK_COST_CENTER_ID
  );
  const fallbackLob = applyFallbackLineOfBusiness(withConstrainedEmailLob, fallbackIds.lineOfBusinessId);
  return {
    lines: fallbackLob.lines,
    appliedFallbacks: {
      ...appliedFallbacks,
      lineOfBusiness: appliedFallbacks.lineOfBusiness || fallbackLob.applied,
    },
    relatedLobByCostCenter: relatedByCostCenterId,
    emailBudgetSplit: budgetSplit.outcome,
  };
}

async function fillRelatedLobs(
  lines: FinalInvoiceLine[],
  relatedLobLookup?: RelatedLobLookup
): Promise<{ lines: FinalInvoiceLine[]; relatedByCostCenterId: Map<string, RelatedLob> }> {
  const empty = new Map<string, RelatedLob>();
  if (!relatedLobLookup) return { lines, relatedByCostCenterId: empty };

  const fallbackCostCenterId = process.env.FALLBACK_COST_CENTER_ID;
  const costCenterIds = [...new Set(
    lines
      .filter(line => line.costCenterId && line.costCenterId !== fallbackCostCenterId)
      .map(line => line.costCenterId)
      .filter((id): id is string => !!id)
  )];
  if (costCenterIds.length === 0) return { lines, relatedByCostCenterId: empty };

  try {
    const relatedByCostCenterId = await relatedLobLookup(costCenterIds);
    return {
      lines: applyRelatedLobWorktags(lines, relatedByCostCenterId, fallbackCostCenterId),
      relatedByCostCenterId,
    };
  } catch (error) {
    debug('Failed to look up related Line of Business worktags for cost centers:', error);
    return { lines, relatedByCostCenterId: empty };
  }
}
