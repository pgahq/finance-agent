import {
  chargeAmount,
  formatChargeDollars,
  isFreightOrHandlingLine,
  isTaxChargeDescription,
  labelMatchesFreight,
  labelMatchesTax,
  normalizeLabel,
  parseCanonicalChargeAmount,
  parseExtractedLineAmount,
  parseExtractedUnitCost,
  printable,
  reconcileSubmittedCharges,
  restatesHeaderTax,
  restoreClearedFreightFromRows,
  signedChargeLineAmount,
  splitFreightLines,
  TAX_CORE_WORDS,
  TAX_METADATA_WORDS,
  type ExtractedInvoiceLine,
  type FinalInvoiceLine,
} from './invoice_lines.js';
import { hasPrintedRetainage, type PrintedRetainage } from './partial_payment.js';
import { uniqueServiceLineMatches } from './po_service_lines.js';
import type { PurchaseOrderLine } from './workday.js';

/** A printed tax row besides the main tax, as OCR read it. Only rows whose label says tax are applied. */
export interface PrintedCharge {
  label: string;
  amount: string;
}

const PICKUP_OR_DELIVERY = /\b(pick ?up|delivery|return)\b/i;

export interface PlacedPoServiceCharges {
  lines: ExtractedInvoiceLine[];
  /** The printed other charges that were not placed as lines. */
  otherCharges: PrintedCharge[] | null | undefined;
  /** Header freight, cleared when the placed rows are the freight it summed. */
  freightAmount: string | null | undefined;
  freightLabel: string | null | undefined;
  /** Rows created from printed other charges, so row counts taken before placement can be corrected. */
  addedLines: number;
  /** Rows and charges now tied to a PO service line. */
  placed: Array<{ description: string; purchaseOrderLineId: string }>;
}

/**
 * A priced row or printed other charge whose description names exactly one open PO service line (Delivery Charge,
 * Pick up Charge, Property Tax Surcharge) is billed on that line. Pinned rows stay invoice lines instead of being
 * folded into header freight or tax, and a printed other charge that names such a line becomes a row on it.
 * Anything that fits no line or several lines is left for the usual freight and tax handling.
 */
export function placeChargesOnPoServiceLines(input: {
  lines: ExtractedInvoiceLine[];
  otherCharges?: PrintedCharge[] | null;
  freightAmount?: string | null;
  freightLabel?: string | null;
  taxAmount?: string | null;
  poLines?: PurchaseOrderLine[];
  /**
   * True for a row that must never become a PO service-line pinning candidate (other rows can still name a
   * line). Payroll or employment tax is coded like its sibling rows, with no special PO pinning, even when its
   * printed label (`Employer Payroll Taxes`) is long enough to otherwise satisfy the matcher's length guard
   * (see `isPayrollTaxCharge`); a short label (`Taxes`, `FICA`) already fails that guard on its own.
   */
  excludeFromMatching?: (line: ExtractedInvoiceLine) => boolean;
}): PlacedPoServiceCharges {
  const unchanged: PlacedPoServiceCharges = {
    lines: input.lines,
    otherCharges: input.otherCharges,
    freightAmount: input.freightAmount,
    freightLabel: input.freightLabel,
    addedLines: 0,
    placed: [],
  };
  if (!input.poLines?.length) return unchanged;

  const taxCents = toCents(chargeAmount(input.taxAmount) ?? 0);
  const charges = (input.otherCharges ?? []).map(charge => {
    const amount = parseCanonicalChargeAmount(charge.amount);
    return { charge, cents: amount != null && amount > 0 ? toCents(amount) : undefined };
  });
  const rowAmounts = input.lines.map(line => signedChargeLineAmount(line));
  // Credits and rows with no amount are never placed, a charge equal to the header tax restates it, and an
  // excluded row (payroll tax) never offers itself as a candidate, though it can still occupy a PO line through
  // the ordinary item-line match elsewhere.
  const candidates = [
    ...input.lines.map((line, index) => (
      (rowAmounts[index] ?? 0) > 0 && !input.excludeFromMatching?.(line) ? line.description : undefined
    )),
    ...charges.map(({ charge, cents }) => (cents != null && cents !== taxCents ? charge.label : undefined)),
  ];
  const matches = uniqueServiceLineMatches(candidates, input.poLines);
  if (matches.size === 0) return unchanged;

  const placed: PlacedPoServiceCharges['placed'] = [];
  const lines = input.lines.map((line, index) => {
    const purchaseOrderLineId = matches.get(index);
    if (!purchaseOrderLineId) return line;
    placed.push({ description: line.description, purchaseOrderLineId });
    return { ...line, pinnedPurchaseOrderLineId: purchaseOrderLineId };
  });

  const addedLines: ExtractedInvoiceLine[] = [];
  const remainingCharges: PrintedCharge[] = [];
  charges.forEach(({ charge }, offset) => {
    const purchaseOrderLineId = matches.get(input.lines.length + offset);
    if (!purchaseOrderLineId) {
      remainingCharges.push(charge);
      return;
    }
    placed.push({ description: charge.label, purchaseOrderLineId });
    addedLines.push({
      description: charge.label,
      quantity: 1,
      unitCost: charge.amount.replace(/^\$/, ''),
      totalPrice: charge.amount,
      hasDiscount: null,
      pinnedPurchaseOrderLineId: purchaseOrderLineId,
    });
  });

  // Header freight that equals the delivery, pickup, or freight rows on the invoice (placed or not, once any is
  // placed) is those same rows read twice. A partial match still counts: delivery pinned, pickup unmatched.
  const isPlacedFreight = (index: number) => matches.has(index) && isFreightOrHandlingLine(input.lines[index].description);
  const placedFreightCents = input.lines.reduce((total, _, index) => (isPlacedFreight(index) ? total + toCents(rowAmounts[index] ?? 0) : total), 0);
  const allFreightRowCents = input.lines.reduce((total, line, index) => {
    const looksLikeFreight = isFreightOrHandlingLine(line.description) || PICKUP_OR_DELIVERY.test(line.description);
    return looksLikeFreight ? total + toCents(rowAmounts[index] ?? 0) : total;
  }, 0);
  const headerFreight = chargeAmount(input.freightAmount);
  const headerFreightCents = headerFreight != null ? toCents(headerFreight) : undefined;
  const freightRepeatsPlacedRows = placedFreightCents > 0
    && headerFreightCents != null
    && (headerFreightCents === placedFreightCents || headerFreightCents === allFreightRowCents);

  return {
    lines: [...lines, ...addedLines],
    otherCharges: input.otherCharges == null ? input.otherCharges : remainingCharges,
    freightAmount: freightRepeatsPlacedRows ? null : input.freightAmount,
    freightLabel: freightRepeatsPlacedRows ? null : input.freightLabel,
    addedLines: addedLines.length,
    placed,
  };
}

/**
 * A charge belongs in header tax when its printed label says tax (`Sales Tax`, `EnvChg Tax`,
 * `Tax - Environmental 5%`). A label without a tax word (`EnvChg`, `Fuel Surcharge`) is not moved,
 * and tax metadata such as `Tax ID` or `Tax Exempt` is not an amount.
 */
export function isTaxLikeChargeLabel(label: string | null | undefined): boolean {
  if (labelMatchesTax(label)) return true;
  const tokens = (normalizeLabel(label) ?? '').split(' ').filter(Boolean);
  return tokens.some(token => TAX_CORE_WORDS.has(token))
    && !tokens.some(token => TAX_METADATA_WORDS.has(token));
}

// Acronyms that are payroll tax on their own, with no "tax" word needed (`FICA`, not `FICA Processing Fee`).
const PAYROLL_TAX_ACRONYMS = new Set(['fica', 'futa', 'suta']);
// Words that turn a payroll- or acronym-tax-looking label into a service or administrative fee, not the tax or
// wages themselves (`FICA Processing Fee`, `FUTA Filing Fee`, `Payroll Administration Charge`).
const FEE_OR_SERVICE_WORDS = new Set([
  'fee', 'fees', 'filing', 'processing', 'administration', 'administrative', 'service', 'services', 'charge', 'charges',
]);
// Words that make a *tax-like* label payroll or employment tax, but are not tax on their own: `Payroll Processing
// Fee` and `Employer Service Charge` must stay excluded, so these only count alongside a TAX_CORE_WORDS word.
const PAYROLL_TAX_QUALIFIER_WORDS = new Set(['payroll', 'employer', 'employers', 'employment', 'unemployment', 'employee', 'employees']);
// A qualifier that names sales, use, or another transaction tax, so the row is not a bare `Tax` or `Taxes`.
const TRANSACTION_TAX_QUALIFIERS = new Set([
  'sales', 'use', 'vat', 'gst', 'hst', 'pst', 'qst', 'state', 'county', 'city', 'local', 'provincial', 'municipal', 'excise',
]);

type PayrollLineCategory = 'wages' | 'retirement' | 'benefits' | 'health' | 'workersComp';

const PAYROLL_LINE_CATEGORIES: Array<{ category: PayrollLineCategory; pattern: RegExp }> = [
  { category: 'wages', pattern: /\b(?:wages?|salary|salaries|payroll)\b/ },
  { category: 'retirement', pattern: /\b(?:401k|403b|retirement|pension)\b/ },
  { category: 'benefits', pattern: /\bbenefits?\b/ },
  { category: 'health', pattern: /\b(?:medical|health|dental)\b/ },
  { category: 'workersComp', pattern: /\bwork(?:er|ers|man|men)s? comp(?:ensation)?\b/ },
];

// A PO line that says the supplier recharges staff cost to PGA (`Labor recharge`, `Payroll recharge incl. taxes`).
const PO_RECHARGE_PATTERN = /\brecharge\b/;
const PO_PAYROLL_WORDS = /\b(?:payroll|labor|labour|wages?|salary|salaries|staff|staffing|benefits|employees?)\b/;

export interface PayrollTaxContext {
  lines?: Array<{ description?: string | null; descriptionCells?: string[] | null }> | null;
  poLines?: Array<{ description?: string | null; memo?: string | null }> | null;
}

// `wages` fires on a bare "payroll" mention, which also appears in service-fee labels that are not a wages
// recharge at all (`Payroll Processing Fee`). Require an actual wage/salary word before counting those as wages.
const EXPLICIT_WAGE_WORDS = /\b(?:wages?|salary|salaries)\b/;

function payrollCategoriesOnLines(lines: PayrollTaxContext['lines']): Set<PayrollLineCategory> {
  const found = new Set<PayrollLineCategory>();
  for (const line of lines ?? []) {
    const text = normalizeLabel([line.description, ...(line.descriptionCells ?? [])].filter(Boolean).join(' ')) ?? '';
    const tokens = text.split(' ').filter(Boolean);
    const isFeeContext = tokens.some(token => FEE_OR_SERVICE_WORDS.has(token));
    for (const { category, pattern } of PAYROLL_LINE_CATEGORIES) {
      if (!pattern.test(text)) continue;
      if (category === 'wages' && isFeeContext && !EXPLICIT_WAGE_WORDS.test(text)) continue;
      found.add(category);
    }
  }
  return found;
}

/**
 * Whether the invoice bills staff cost back to PGA: its lines name at least two payroll categories (Wages, 401K,
 * Benefits, Medical, Workers Comp) including wages or workers comp, or a PO line says the supplier recharges
 * payroll or labor. Benefits or health rows alone (an insurance administrator's bill) are not enough.
 */
export function isPayrollRechargeInvoice(context: PayrollTaxContext): boolean {
  const categories = payrollCategoriesOnLines(context.lines);
  if (categories.size >= 2 && (categories.has('wages') || categories.has('workersComp'))) return true;
  return (context.poLines ?? []).some(line => {
    const text = normalizeLabel([line.description, line.memo].filter(Boolean).join(' ')) ?? '';
    return PO_RECHARGE_PATTERN.test(text) && PO_PAYROLL_WORDS.test(text);
  });
}

/**
 * Header Tax_Amount is only for sales and use tax. A printed tax row is payroll or employment tax when its label
 * says so (`Payroll Taxes`, `Employer Taxes`, `FICA`), or when it is a bare tax label (`Taxes`, `Tax`, no sales,
 * use, VAT, GST, or similar qualifier) on an invoice that bills payroll cost back to PGA. Tax metadata or
 * documentation (`Payroll Tax ID`, `Employer Tax Exempt`) and a payroll-worded fee with no tax word
 * (`Payroll Processing Fee`, `Employer Service Charge`) are never payroll tax.
 */
export function isPayrollTaxCharge(label: string | null | undefined, context: PayrollTaxContext): boolean {
  const tokens = (normalizeLabel(label) ?? '').split(' ').filter(Boolean);
  if (tokens.length === 0 || tokens.some(token => TAX_METADATA_WORDS.has(token))) return false;
  const hasCoreTaxWord = tokens.some(token => TAX_CORE_WORDS.has(token));
  if (tokens.some(token => PAYROLL_TAX_ACRONYMS.has(token))) {
    const isAcronymFeeLabel = tokens.some(token => FEE_OR_SERVICE_WORDS.has(token));
    if (!isAcronymFeeLabel || hasCoreTaxWord) return true;
  } else {
    const hasPayrollQualifier = tokens.some(token => PAYROLL_TAX_QUALIFIER_WORDS.has(token));
    if (hasPayrollQualifier && hasCoreTaxWord) return true;
  }
  if (!isTaxLikeChargeLabel(label) || tokens.some(token => TRANSACTION_TAX_QUALIFIERS.has(token))) return false;
  return isPayrollRechargeInvoice(context);
}

export interface PlacedPayrollTaxCharges {
  lines: ExtractedInvoiceLine[];
  /** The printed other charges that stay for header tax handling. */
  otherCharges: PrintedCharge[] | null | undefined;
  /** Rows created from printed charges, so row counts taken before placement can be corrected. */
  addedLines: number;
  /** Set when the main Tax_Amount field itself held payroll tax, so the caller must clear it before submitting. */
  taxCleared?: boolean;
  /** Amount-check sentence naming the charges kept on the lines. */
  message?: string;
}

function labelTokenSet(text: string | null | undefined): Set<string> {
  return new Set((normalizeLabel(text) ?? '').split(' ').filter(token => token.length >= 3));
}

function lineLabelTokenSet(line: { description?: string | null; descriptionCells?: string[] | null }): Set<string> {
  return labelTokenSet([line.description, ...(line.descriptionCells ?? [])].filter(Boolean).join(' '));
}

function payrollTaxLine(label: string, cents: number): ExtractedInvoiceLine {
  return { description: label, quantity: null, unitCost: null, totalPrice: (cents / 100).toFixed(2), hasDiscount: null };
}

/**
 * A printed tax row that is payroll or employment tax is part of what the invoice bills, not sales or use tax, so
 * it becomes an invoice line instead of reaching header Tax_Amount (see isPayrollTaxCharge). This also covers OCR
 * misreading the payroll tax straight into the main Tax_Amount field instead of a line or other charge; the caller
 * must then clear its own tax amount and label (see the returned `taxCleared`). A row that repeats the header tax,
 * a credit or unparseable amount, and a charge an existing line already shows stay where they were, and a charge
 * that duplicates one already placed from this same invoice is dropped rather than doubled onto the lines.
 * Runs before applyPrintedTaxCharges, so the gap arithmetic never decides where the row goes.
 */
export function placePayrollTaxCharges(input: {
  lines: ExtractedInvoiceLine[];
  otherCharges?: PrintedCharge[] | null;
  tax?: string | null;
  taxLabel?: string | null;
  poLines?: PayrollTaxContext['poLines'];
  /**
   * The full printed rows, before the caller drops a free ($0.00) row or one with no parseable amount. A
   * category row can be free (`Wages $0.00`, a pay period with no overtime) or otherwise unpriced and still be
   * the signal that makes an invoice a payroll recharge; dropping it from classification, not just from the
   * rows that become lines, could misclassify its sibling `Taxes` row as header tax. Defaults to `lines` when
   * the caller has no broader row set (classification and line placement see the same rows either way).
   */
  classificationLines?: PayrollTaxContext['lines'];
}): PlacedPayrollTaxCharges {
  const context: PayrollTaxContext = { lines: input.classificationLines ?? input.lines, poLines: input.poLines };
  // Signed cents, so a credit line never looks like it already covers a positive payroll charge of the same size.
  const knownAmounts: Array<{ tokens: Set<string>; cents: number }> = input.lines.map(line => ({
    tokens: lineLabelTokenSet(line),
    cents: toCents(signedChargeLineAmount(line) ?? 0),
  }));
  const isAlreadyKnown = (tokens: Set<string>, cents: number) => knownAmounts.some(
    entry => entry.cents === cents && [...tokens].some(token => entry.tokens.has(token))
  );

  let lines = input.lines;
  let headerTaxCents = toCents(chargeAmount(input.tax) ?? 0);
  const placed: TaxCandidate[] = [];
  let taxCleared = false;
  // The amount moved off the header field onto its own line, kept even after headerTaxCents is zeroed below, so a
  // later other charge of the same amount is recognized as the same OCR read repeated under a different label
  // (`FICA` in Tax_Amount, `Employer Payroll Taxes` as an other charge) and dropped rather than doubled onto the
  // lines (see dedupe below).
  let clearedHeaderTaxCents: number | undefined;

  // The main tax field itself can be a misread payroll or employment tax row (OCR put a bare "Taxes" straight
  // into extractedTaxAmount instead of leaving it a line or other charge). Header Tax_Amount is only sales/use tax.
  if (headerTaxCents > 0 && isPayrollTaxCharge(input.taxLabel, context)) {
    const label = input.taxLabel || 'Taxes';
    const tokens = labelTokenSet(label);
    if (!isAlreadyKnown(tokens, headerTaxCents)) {
      lines = [...lines, payrollTaxLine(label, headerTaxCents)];
      placed.push({ label, cents: headerTaxCents });
      knownAmounts.push({ tokens, cents: headerTaxCents });
    }
    taxCleared = true;
    clearedHeaderTaxCents = headerTaxCents;
    headerTaxCents = 0;
  }

  // How many printed other charges are payroll tax at exactly the amount just cleared off the header field.
  // Only when that count is 1 can the charge below safely be assumed to be the same OCR-duplicated row as the
  // header: with two or more, a genuinely distinct payroll tax that happens to match the header's amount is
  // indistinguishable from a duplicate by amount alone, so none of them is dropped as a guess.
  const clearedAmountOtherChargeCount = clearedHeaderTaxCents == null ? 0 : (input.otherCharges ?? []).filter(charge => {
    const amount = parseCanonicalChargeAmount(charge.amount);
    const cents = amount != null && amount > 0 ? toCents(amount) : undefined;
    return cents === clearedHeaderTaxCents && isPayrollTaxCharge(charge.label, context);
  }).length;

  const remaining: PrintedCharge[] = [];
  let droppedOrRepeatedAny = false;
  for (const charge of input.otherCharges ?? []) {
    const amount = parseCanonicalChargeAmount(charge.amount);
    const cents = amount != null && amount > 0 ? toCents(amount) : undefined;
    if (cents == null || !isPayrollTaxCharge(charge.label, context)) {
      remaining.push(charge);
      continue;
    }
    // A charge that merely restates the (now resolved) header tax figure, or is the sole other charge at the
    // amount just moved off the header field, is a duplicate OCR read of the same row, not a second payroll tax
    // charge: drop it rather than leaving it to double onto the lines or surface as an unexplained charge.
    if (restatesHeaderTax(charge.label, cents, input.taxLabel, headerTaxCents) || (cents === clearedHeaderTaxCents && clearedAmountOtherChargeCount === 1)) {
      droppedOrRepeatedAny = true;
      continue;
    }
    const chargeTokens = labelTokenSet(charge.label);
    if (isAlreadyKnown(chargeTokens, cents)) {
      droppedOrRepeatedAny = true;
      continue;
    }
    placed.push({ label: charge.label, cents });
    knownAmounts.push({ tokens: chargeTokens, cents });
    lines = [...lines, payrollTaxLine(charge.label, cents)];
  }
  if (placed.length === 0 && !droppedOrRepeatedAny && !taxCleared) {
    return { lines: input.lines, otherCharges: input.otherCharges, addedLines: 0 };
  }

  return {
    lines,
    otherCharges: input.otherCharges == null ? input.otherCharges : remaining,
    addedLines: placed.length,
    ...(taxCleared && { taxCleared: true }),
    ...(placed.length && {
      message: `Kept ${describeCharges(placed)} on the invoice lines instead of header Tax_Amount: header tax is only sales and use tax, and ${placed.length > 1 ? 'these read' : 'this reads'} as payroll or employment tax.`,
    }),
  };
}

export interface AppliedTaxCharges {
  taxAmount?: string;
  taxCleared: boolean;
  /** Amount-check sentence naming the charges added to header tax. */
  message?: string;
  /** Tax note detail, for example `Sales Tax $28.26 + EnvChg $17.00`. */
  breakdown?: string;
  /** The amount was computed from the printed rate, not read from a printed tax amount. */
  computedFromRate?: boolean;
  /** Review sentence naming printed tax rows that were read but not added to header tax. */
  reviewNote?: string;
}

type NotAddedReason = 'noTie' | 'nonPositiveTax' | 'ambiguous';

interface TaxCandidate {
  label: string;
  /** Signed: a printed credit (`State Tax Refund -$0.40`) is negative. */
  cents: number;
  /**
   * A credit-worded row printed without a sign (`Tax Refund $0.40`). It may be a charge or a credit; `cents` is
   * the charge reading until candidatesClosingGap decides which one makes the invoice tie.
   */
  unsignedCredit?: boolean;
}

// A printed tax row with one of these words reduces the tax when its sign is not printed. "Adjustment" and
// "reversal" can go either way, so they are folded only with a printed sign (or as a charge, when that ties).
const TAX_CREDIT_WORDS = new Set([
  'refund', 'refunds', 'refunded', 'credit', 'credits', 'rebate', 'rebates',
]);
const MAX_UNSIGNED_CREDIT_ROWS = 4;

/** Cents of a printed tax row, with a printed minus sign, parentheses, or trailing minus kept as a credit. */
function parseSignedTaxAmount(raw: string | null | undefined): { cents: number; printedCredit: boolean } | undefined {
  let text = raw?.trim();
  if (!text) return undefined;
  let printedCredit = false;
  const wrapped = text.match(/^\(\s*(.*?)\s*\)$/);
  if (wrapped) {
    printedCredit = true;
    text = wrapped[1];
  }
  const trailing = text.match(/^(.*?)\s*[-\u2212]$/);
  if (trailing) {
    printedCredit = true;
    text = trailing[1];
  }
  const leading = text.match(/^[-\u2212]\s*(.*)$/);
  if (leading) {
    printedCredit = true;
    text = leading[1];
  }
  const afterCurrency = text.match(/^([$€£¥]|[A-Za-z]{3})\s*[-\u2212]\s*(.*)$/);
  if (afterCurrency) {
    printedCredit = true;
    text = `${afterCurrency[1]}${afterCurrency[2]}`;
  }
  const amount = parseCanonicalChargeAmount(text);
  return amount == null ? undefined : { cents: toCents(amount), printedCredit };
}

function toCents(value: number): number {
  return Math.round(value * 100);
}

const CHARGES_LISTED = 4;

function describeCharges(candidates: TaxCandidate[]): string {
  if (candidates.length > CHARGES_LISTED) {
    const totalCents = candidates.reduce((total, candidate) => total + candidate.cents, 0);
    return `${candidates.length} printed tax rows totaling ${formatChargeDollars(totalCents / 100)}`;
  }
  return candidates.map(candidate => `"${printable(candidate.label)}" ${formatChargeDollars(candidate.cents / 100)}`).join(' and ');
}

/** The printed total of the line rows, as OCR read it. */
export interface PrintedLineSubtotal {
  label?: string | null;
  amount?: string | null;
}

// Printed tax-like rows that could join header tax: label says tax, not payroll or employment tax, a nonzero amount
// (a refund or credit is negative), not a restatement of the tax already read, and one entry per label and amount
// unless `keepRepeats`.
function printedTaxCandidates(input: {
  charges?: PrintedCharge[] | null;
  lines: ExtractedInvoiceLine[];
  poLines?: PayrollTaxContext['poLines'];
  taxLabel?: string | null;
  currentTaxCents: number;
  keepRepeats?: boolean;
}): TaxCandidate[] {
  const seen = new Set<string>();
  const candidates: TaxCandidate[] = [];
  for (const charge of input.charges ?? []) {
    if (!isTaxLikeChargeLabel(charge.label)) continue;
    if (isPayrollTaxCharge(charge.label, { lines: input.lines, poLines: input.poLines })) continue;
    const parsed = parseSignedTaxAmount(charge.amount);
    if (!parsed || parsed.cents <= 0) continue;
    if (!parsed.printedCredit && restatesHeaderTax(charge.label, parsed.cents, input.taxLabel, input.currentTaxCents)) continue;
    const unsignedCredit = !parsed.printedCredit && labelTokens(charge.label).some(token => TAX_CREDIT_WORDS.has(token));
    const cents = parsed.printedCredit ? -parsed.cents : parsed.cents;
    const key = `${normalizeLabel(charge.label)}|${cents}`;
    if (!input.keepRepeats && seen.has(key)) continue;
    seen.add(key);
    candidates.push({ label: charge.label, cents, ...(unsignedCredit && { unsignedCredit: true }) });
  }
  return candidates;
}

// A "Total Taxes" or subtotal row restates the tax rows above it, so it is never a tax row of its own.
const TOTAL_ROW_LABEL = /\b(?:sub)?total\b/;

/**
 * OCR files a printed tax row under `extractedOtherCharges`, but a tax row printed in the totals block can come back
 * under `extractedSummaryCharges` (which never books tax-like labels). Tax-like rows with an amount are added to the
 * other charges so a state tax, city tax, or refund is considered wherever it printed; a row already listed with
 * the same label and amount is not repeated.
 */
export function mergePrintedTaxRows(
  otherCharges: PrintedCharge[] | null | undefined,
  summaryCharges: PrintedSummaryCharge[] | null | undefined
): PrintedCharge[] | null | undefined {
  const rowKey = (label: string, amount: string) => `${normalizeLabel(label)}|${amount.replace(/[\s$]/g, '')}`;
  const seen = new Set((otherCharges ?? []).map(charge => rowKey(charge.label, charge.amount)));
  const added: PrintedCharge[] = [];
  for (const charge of summaryCharges ?? []) {
    const amount = charge.amount?.trim();
    if (!amount || !isTaxLikeChargeLabel(charge.label) || TOTAL_ROW_LABEL.test(normalizeLabel(charge.label) ?? '')) continue;
    const key = rowKey(charge.label, amount);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push({ label: charge.label, amount });
  }
  return added.length ? [...(otherCharges ?? []), ...added] : otherCharges;
}

// Each way the candidates can be signed: an unsigned credit-worded row is read as a charge and as a credit.
function signedReadings(candidates: TaxCandidate[]): TaxCandidate[][] {
  let unsignedLeft = MAX_UNSIGNED_CREDIT_ROWS;
  return candidates.reduce<TaxCandidate[][]>((readings, candidate) => {
    const asCredit = candidate.unsignedCredit && unsignedLeft > 0;
    if (asCredit) unsignedLeft -= 1;
    const options = asCredit ? [candidate, { ...candidate, cents: -candidate.cents }] : [candidate];
    return readings.flatMap(reading => options.map(option => [...reading, option]));
  }, [[]]);
}

// Every candidate when together they are the gap (state + county + city, less a refund), else the one candidate that
// is the gap. A credit-worded row without a printed sign counts as a credit only when that reading is what ties; two
// readings that both tie leave the rows alone and say so.
function closeGap(candidates: TaxCandidate[], gapCents: number): { applied: TaxCandidate[]; ambiguous: boolean } {
  if (candidates.length === 0 || gapCents === 0) return { applied: [], ambiguous: false };
  const readings = signedReadings(candidates);
  const together = readings.filter(reading => reading.reduce((total, candidate) => total + candidate.cents, 0) === gapCents);
  if (together.length === 1) return { applied: together[0], ambiguous: false };
  if (together.length > 1) return { applied: [], ambiguous: true };
  const single = readings.flat().find(candidate => candidate.cents === gapCents);
  return { applied: single ? [single] : [], ambiguous: false };
}

function candidatesClosingGap(candidates: TaxCandidate[], gapCents: number): TaxCandidate[] {
  return closeGap(candidates, gapCents).applied;
}

// The printed line total counts as evidence only when it is labeled, parses to a positive amount, and no deposit,
// payment, retainage, or balance is printed (those make the amount due something other than total + tax).
function printedSubtotalCents(subtotal: PrintedLineSubtotal | null | undefined, settlementPrinted: boolean | undefined): number | undefined {
  if (settlementPrinted || !subtotal?.label?.trim()) return undefined;
  const amount = chargeAmount(subtotal.amount);
  return amount != null && amount > 0 ? toCents(amount) : undefined;
}

/**
 * Adds printed tax-like charges to the header tax amount. A printed tax row beside the main one (a city or
 * county tax under the state tax) joins when the charges are exactly what is missing, judged two ways:
 * lines + freight + tax fall short of the amount due by those charges, or, when the lines are not trustworthy,
 * the printed line subtotal + freight + tax fall short of the amount due by those charges. A rate is never turned
 * into an amount, a charge that repeats the tax already read is skipped, payroll or employment tax is never
 * header tax, and any other gap is left for the amount check.
 */
export function applyPrintedTaxCharges(input: {
  charges?: PrintedCharge[] | null;
  amountDue?: string | null;
  lines: ExtractedInvoiceLine[];
  freight?: string;
  tax?: string;
  taxLabel?: string | null;
  taxCleared: boolean;
  chargeWithheld?: boolean;
  /** PO lines, so a payroll recharge PO keeps a bare tax row out of header tax. */
  poLines?: PayrollTaxContext['poLines'];
  /** The total the document prints for its line rows; lets the printed figures decide when the lines do not add up. */
  lineSubtotal?: PrintedLineSubtotal | null;
  /** A deposit, prior payment, retainage, or balance due is printed, so the subtotal is not compared with the amount due. */
  settlementPrinted?: boolean;
}): AppliedTaxCharges {
  const unchanged: AppliedTaxCharges = { taxAmount: input.tax, taxCleared: input.taxCleared };
  if (input.chargeWithheld || !input.charges?.length || input.lines.length === 0) return unchanged;
  const amountDue = chargeAmount(input.amountDue);
  if (amountDue == null) return unchanged;

  const currentTax = input.taxCleared ? 0 : (chargeAmount(input.tax) ?? 0);
  const currentTaxCents = toCents(currentTax);
  const candidates = printedTaxCandidates({
    charges: input.charges,
    lines: input.lines,
    poLines: input.poLines,
    taxLabel: input.taxLabel,
    currentTaxCents,
  });
  if (candidates.length === 0) return unchanged;

  // The same folio or check can print one tax several times at equal amounts. Those rows are separate money, so
  // when the one-per-label-and-amount reading closes no gap, every printed row is tried, and only as an exact total.
  const closingGap = (gapCents: number): { applied: TaxCandidate[]; ambiguous: boolean } => {
    const closed = closeGap(candidates, gapCents);
    if (closed.applied.length || closed.ambiguous) return closed;
    const withRepeats = printedTaxCandidates({
      charges: input.charges,
      lines: input.lines,
      poLines: input.poLines,
      taxLabel: input.taxLabel,
      currentTaxCents,
      keepRepeats: true,
    });
    return withRepeats.length > candidates.length ? closeGap(withRepeats, gapCents) : closed;
  };

  const printedTax = currentTaxCents > 0
    ? `${input.taxLabel ? `"${printable(input.taxLabel)}" ` : ''}${formatChargeDollars(currentTax)}`
    : undefined;
  // Header tax is never submitted at or below zero, so rows that would leave it there are not applied.
  const result = (applied: TaxCandidate[], message: string): AppliedTaxCharges | undefined => {
    const addedCents = applied.reduce((total, candidate) => total + candidate.cents, 0);
    if (currentTaxCents + addedCents <= 0) return undefined;
    const described = describeCharges(applied);
    const unsigned = applied.filter(candidate => candidate.unsignedCredit);
    const unsignedSentence = unsigned.length
      ? ` ${unsigned.map(candidate => `"${printable(candidate.label)}" is printed without a sign and was counted as a ${candidate.cents < 0 ? 'credit' : 'charge'}, the reading that makes the total tie`).join('; ')}.`
      : '';
    return {
      taxAmount: ((currentTaxCents + addedCents) / 100).toFixed(2),
      taxCleared: false,
      message: message.replace('{charges}', () => described) + unsignedSentence,
      breakdown: [printedTax, described].filter(Boolean).join(' + '),
    };
  };

  const { merchandiseLines } = splitFreightLines(input.lines);
  const totals = reconcileSubmittedCharges(
    merchandiseLines,
    { amountDue: input.amountDue, freight: input.freight, tax: currentTax },
    { removeDuplicates: false, checkWithoutLines: true }
  ).unreconciled;
  if (!totals) return unchanged;
  const submittedCents = toCents(totals.lineTotal) + toCents(totals.freight) + toCents(totals.tax);
  const gapCents = toCents(totals.amountDue) - submittedCents;
  // Rows read but not added are named, with the reason, so AP is told rather than left to find a gap with no explanation.
  const notAdded = (reason: NotAddedReason): AppliedTaxCharges => {
    const plural = candidates.length > 1;
    const shown = candidates.map(candidate => `"${printable(candidate.label)}" ${formatChargeDollars((candidate.unsignedCredit ? Math.abs(candidate.cents) : candidate.cents) / 100)}`).join(' and ');
    const because = {
      noTie: `${plural ? 'they do' : 'it does'} not make lines, freight, and tax (${formatChargeDollars(submittedCents / 100)}) equal the amount due (${formatChargeDollars(amountDue)})`,
      nonPositiveTax: `adding ${plural ? 'them' : 'it'} would leave header tax at or below zero`,
      ambiguous: `${plural ? 'they' : 'it'} can be read as a charge or as a credit, and both readings make lines, freight, and tax equal the amount due`,
    }[reason];
    return {
      ...unchanged,
      reviewNote: `${shown} ${plural ? 'were' : 'was'} printed as tax but not added to header Tax_Amount: ${because}. Check ${plural ? 'them' : 'it'} against the document before approving.`,
    };
  };
  let reason: NotAddedReason = 'noTie';
  if (gapCents !== 0) {
    const { applied, ambiguous } = closingGap(gapCents);
    if (applied.length) {
      const subtotalCents = printedSubtotalCents(input.lineSubtotal, input.settlementPrinted);
      const insideSubtotalCents = subtotalCents == null ? 0 : subtotalCents - toCents(totals.lineTotal) - toCents(totals.freight);
      const addedCents = applied.reduce((total, candidate) => total + candidate.cents, 0);
      const inside = insideSubtotalCents > 0 && insideSubtotalCents < addedCents
        ? ` ${formatChargeDollars(insideSubtotalCents / 100)} of that is already inside the printed "${printable(input.lineSubtotal?.label)}" ${formatChargeDollars((subtotalCents ?? 0) / 100)}, which is why the lines come to less than that subtotal.`
        : '';
      const closed = result(applied, `Added {charges} to header Tax_Amount so lines, freight, and tax equal the amount due.${inside}`);
      if (closed) return closed;
      reason = 'nonPositiveTax';
    } else if (ambiguous) {
      reason = 'ambiguous';
    }
  }

  // The lines are off (a duplicated or mispriced row), so they cannot say what tax is missing. The printed
  // subtotal can: it is the figure the document's own tax and amount due were computed from.
  const subtotalCents = printedSubtotalCents(input.lineSubtotal, input.settlementPrinted);
  if (subtotalCents == null) return notAdded(reason);
  const freightCents = toCents(chargeAmount(input.freight) ?? 0);
  const subtotalGapCents = toCents(amountDue) - subtotalCents - freightCents - currentTaxCents;
  if (subtotalGapCents === 0) return notAdded(reason);
  const { applied, ambiguous } = closingGap(subtotalGapCents);
  if (applied.length === 0) return notAdded(ambiguous ? 'ambiguous' : reason);
  const label = printable(input.lineSubtotal?.label);
  return result(
    applied,
    `Added {charges} to header Tax_Amount so the printed "${label}" ${formatChargeDollars(subtotalCents / 100)}, freight, and tax equal the amount due. The invoice lines did not match that subtotal and are checked separately.`
  ) ?? notAdded('nonPositiveTax');
}

// Cents of difference allowed between the tax the amount due implies and the printed rate applied to the pre-tax total.
const RATE_TAX_TOLERANCE_CENTS = 2;
const MAX_PRINTED_TAX_RATE_PERCENT = 30;

// The one percentage in the text, or undefined when none or several are printed.
function parsePrintedTaxRate(raw: string | null | undefined): number | undefined {
  // No digit, dot, or comma may sit right before the number, so ".5%", "7,5%", and "112.5%" are not read as 5, 5, and 12.5.
  const matches = [...(raw ?? '').matchAll(/(?<![\d.,])(\d{0,2}(?:\.\d{1,4})?)\s*%/g)].filter(match => match[1] && match[1] !== '.');
  if (matches.length !== 1) return undefined;
  const rate = Number(matches[0][1]);
  return rate > 0 && rate <= MAX_PRINTED_TAX_RATE_PERCENT ? rate : undefined;
}

/**
 * An invoice that prints a sales tax rate but no tax dollar amount: the tax is what the amount due leaves after the
 * pre-tax total (lines and header freight, after discounts), and it is accepted only when that pre-tax total times
 * the printed rate matches it within RATE_TAX_TOLERANCE_CENTS. The pre-tax total is read two ways, with and without
 * the priced rows in the totals block (a discount or fee printed only there); the tax is taken only when exactly one
 * reading passes the rate check. Anything else leaves the tax as it was, so the amount check reports the gap.
 * It never runs when a tax amount was read (including a printed zero or a cleared payroll tax), another tax row is
 * printed, a deposit, payment, retainage, or balance is printed, or the invoice bills payroll cost, where header tax
 * is not sales or use tax.
 */
export function deriveTaxFromPrintedRate(applied: AppliedTaxCharges, input: {
  rate?: string | null;
  amountDue?: string | null;
  lines: ExtractedInvoiceLine[];
  freight?: string;
  summaryCharges?: PrintedSummaryCharge[] | null;
  /** Printed tax-like rows beside the main tax; any one of them means more than one tax is printed. */
  taxCharges?: PrintedCharge[] | null;
  taxLabel?: string | null;
  chargeWithheld?: boolean;
  settlementPrinted?: boolean;
  /** Payroll or employment tax was moved onto the lines, so the invoice bills payroll cost. */
  payrollTaxPlaced?: boolean;
  /** The full printed rows and PO lines, to tell a payroll recharge invoice. */
  classificationLines?: PayrollTaxContext['lines'];
  poLines?: PayrollTaxContext['poLines'];
}): AppliedTaxCharges {
  if (applied.taxCleared || chargeAmount(applied.taxAmount) != null) return applied;
  if (input.chargeWithheld || input.settlementPrinted || input.payrollTaxPlaced) return applied;
  const rate = parsePrintedTaxRate(input.rate);
  const amountDue = chargeAmount(input.amountDue);
  if (rate == null || amountDue == null || input.lines.length === 0) return applied;
  if (isPayrollRechargeInvoice({ lines: input.classificationLines ?? input.lines, poLines: input.poLines })) return applied;
  if (printedTaxCandidates({ charges: input.taxCharges, lines: input.lines, poLines: input.poLines, taxLabel: input.taxLabel, currentTaxCents: 0 }).length) return applied;

  const { merchandiseLines } = splitFreightLines(input.lines);
  const lineCents = merchandiseLines.map(line => toCents(signedChargeLineAmount(line) ?? 0));
  const freightCents = toCents(chargeAmount(input.freight) ?? 0);
  const linesAndFreightCents = lineCents.reduce((total, cents) => total + cents, 0) + freightCents;
  const totalsRows = input.summaryCharges?.length
    ? sumSignedCents(collectSummaryCandidates(input.summaryCharges, merchandiseLines, lineCents, freightCents, 0).candidates)
    : 0;

  const amountDueCents = toCents(amountDue);
  const readings = [...new Set([linesAndFreightCents, linesAndFreightCents + totalsRows])]
    .filter(pretaxCents => pretaxCents > 0 && amountDueCents > pretaxCents)
    .filter(pretaxCents => Math.abs((pretaxCents * rate) / 100 - (amountDueCents - pretaxCents)) <= RATE_TAX_TOLERANCE_CENTS + 1e-9);
  if (readings.length !== 1) return applied;

  const taxCents = amountDueCents - readings[0];
  const detail = `Sales tax ${formatChargeDollars(taxCents / 100)} computed from printed rate ${rate}% on ${formatChargeDollars(readings[0] / 100)} pre-tax subtotal`;
  return {
    taxAmount: (taxCents / 100).toFixed(2),
    taxCleared: false,
    message: `${detail}, so lines, freight, and tax equal the amount due.`,
    breakdown: detail,
    computedFromRate: true,
  };
}

export interface RemovedBreakdownRows<T extends ExtractedInvoiceLine> {
  lines: T[];
  removed: T[];
  /** Review sentence naming the rows left off and the printed total the rest reconcile to. */
  note?: string;
}

interface BreakdownGroup {
  parent: number;
  children: number[];
}

const BREAKDOWN_MIN_CHILDREN = 2;
const BREAKDOWN_MAX_GROUPS = 10;
const BREAKDOWN_ROWS_LISTED = 5;

function sameSection(a: ExtractedInvoiceLine, b: ExtractedInvoiceLine): boolean {
  return (a.tableNumber ?? null) === (b.tableNumber ?? null)
    && (a.sectionLabel?.trim() ?? '') === (b.sectionLabel?.trim() ?? '');
}

interface PrintedLinesTarget {
  cents: number;
  /** The figure the lines are held to, worded for a review note. */
  text: string;
}

interface PrintedLinesTargetInput {
  lineSubtotal?: PrintedLineSubtotal | null;
  amountDue?: string | null;
  /** Header freight and tax as they will be submitted (undefined when cleared). */
  freight?: string | null;
  tax?: string | null;
  taxLabel?: string | null;
  printedTaxCharges?: PrintedCharge[] | null;
  settlementPrinted?: boolean;
  poLines?: PayrollTaxContext['poLines'];
}

// What the merchandise lines should total: the printed line subtotal, or without one, the amount due less freight,
// tax, and every printed tax row.
function printedLinesTarget(input: PrintedLinesTargetInput, lines: ExtractedInvoiceLine[]): PrintedLinesTarget | undefined {
  const printedSubtotal = printedSubtotalCents(input.lineSubtotal, input.settlementPrinted);
  if (printedSubtotal != null) {
    return { cents: printedSubtotal, text: `the printed "${printable(input.lineSubtotal?.label)}" ${formatChargeDollars(printedSubtotal / 100)}` };
  }
  const amountDue = chargeAmount(input.amountDue);
  if (amountDue == null) return undefined;
  const headerTaxCents = toCents(chargeAmount(input.tax) ?? 0);
  const printedTaxCents = printedTaxCandidates({
    charges: input.printedTaxCharges,
    lines,
    poLines: input.poLines,
    taxLabel: input.taxLabel,
    currentTaxCents: headerTaxCents,
  }).reduce((sum, candidate) => sum + candidate.cents, 0);
  const cents = toCents(amountDue) - toCents(chargeAmount(input.freight) ?? 0) - headerTaxCents - printedTaxCents;
  return { cents, text: `the amount due less freight and tax, ${formatChargeDollars(cents / 100)}` };
}

/**
 * A priced row followed by its own breakdown (a usage total with its tier rows under it) bills the same charge
 * twice when both are booked. Each parent row whose next rows, in the same table and section, add up to its
 * amount exactly is a candidate; the breakdown rows are removed only when that, and nothing else, makes the lines
 * equal what the document prints: the line subtotal, or without one, the amount due less freight, tax, and every
 * printed tax row. A coincidental sum on an invoice whose lines already reconcile, several ways to reconcile, or a
 * printed deposit, payment, or retainage leaves every row in place for the amount check. The parent stays because
 * it names the service and is the single sum.
 */
export function removeBreakdownRows<T extends ExtractedInvoiceLine>(allLines: T[], input: PrintedLinesTargetInput): RemovedBreakdownRows<T> {
  const unchanged: RemovedBreakdownRows<T> = { lines: allLines, removed: [] };
  // Freight rows are not part of the target (it leaves header freight out), so only merchandise rows are searched.
  const { merchandiseLines: lines } = splitFreightLines(allLines);
  const printedPosition = lines.map(line => allLines.indexOf(line));
  if (input.settlementPrinted || lines.length < BREAKDOWN_MIN_CHILDREN + 1) return unchanged;
  if (lines.some(line => !line.description?.trim())) return unchanged;
  const amounts = lines.map(line => signedChargeLineAmount(line));
  if (amounts.some(amount => amount == null)) return unchanged;
  const cents = amounts.map(amount => toCents(amount as number));
  const totalCents = cents.reduce((sum, value) => sum + value, 0);

  const target = printedLinesTarget(input, lines);
  if (!target) return unchanged;
  const { cents: targetCents, text: targetText } = target;
  if (targetCents <= 0 || totalCents <= targetCents) return unchanged;

  const groupable = (index: number) => cents[index] > 0
    && lines[index].hasDiscount !== true
    && !lines[index].pinnedPurchaseOrderLineId;
  const groups: BreakdownGroup[] = [];
  for (let parent = 0; parent < lines.length; parent += 1) {
    if (!groupable(parent)) continue;
    const children: number[] = [];
    let sum = 0;
    for (let next = parent + 1; next < lines.length && sum < cents[parent]; next += 1) {
      // A freight row printed between two rows ends the breakdown: rows after it are not the total's tiers.
      if (printedPosition[next] !== printedPosition[next - 1] + 1) break;
      if (cents[next] === 0) continue;
      if (!groupable(next) || !sameSection(lines[parent], lines[next])) break;
      children.push(next);
      sum += cents[next];
    }
    if (sum === cents[parent] && children.length >= BREAKDOWN_MIN_CHILDREN) groups.push({ parent, children });
  }
  if (groups.length === 0 || groups.length > BREAKDOWN_MAX_GROUPS) return unchanged;

  const outcomes = new Map<string, { groups: BreakdownGroup[]; removed: Set<number> }>();
  for (let mask = 1; mask < 1 << groups.length; mask += 1) {
    const chosen = groups.filter((_, bit) => mask & (1 << bit));
    const removed = new Set(chosen.flatMap(group => group.children));
    if (chosen.some(group => removed.has(group.parent))) continue;
    const remainingCents = cents.reduce((sum, value, index) => (removed.has(index) ? sum : sum + value), 0);
    if (remainingCents !== targetCents) continue;
    outcomes.set([...removed].sort((a, b) => a - b).join(','), { groups: chosen, removed });
  }
  if (outcomes.size !== 1) return unchanged;

  const { groups: chosen, removed } = [...outcomes.values()][0];
  const describeRow = (index: number) => `"${printable(lines[index].description)}" ${formatChargeDollars(cents[index] / 100)}`;
  const listed = (indexes: number[]) => {
    const shown = indexes.slice(0, BREAKDOWN_ROWS_LISTED).map(describeRow);
    const more = indexes.length - shown.length;
    return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
  };
  const parts = chosen.map(group => `${describeRow(group.parent)} is already the sum of ${listed(group.children)}`);
  const remainingTotal = formatChargeDollars((totalCents - [...removed].reduce((sum, index) => sum + cents[index], 0)) / 100);
  const removedRows = new Set<T>(lines.filter((_, index) => removed.has(index)));
  return {
    lines: allLines.filter(line => !removedRows.has(line)),
    removed: allLines.filter(line => removedRows.has(line)),
    note: `Left off ${removed.size === 1 ? 'row' : 'rows'} that break down a charge printed above ${removed.size === 1 ? 'it' : 'them'}: ${parts.join('; ')}. With ${removed.size === 1 ? 'it' : 'them'} left off the lines total ${remainingTotal}, ${targetText}.`,
  };
}

export interface NettedLineDiscounts<T extends ExtractedInvoiceLine> {
  lines: T[];
  /** Review sentence naming the rows booked at their discounted amounts and the total they now reach. */
  note?: string;
}

type PrintedLineDiscount = { kind: 'amount'; cents: number } | { kind: 'percent'; basisPoints: number };

function parsePrintedLineDiscount(raw: string | null | undefined): PrintedLineDiscount | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const percentPattern = /(\d+(?:\.\d+)?)\s*(?:%|percent\b)/gi;
  const percents = [...text.matchAll(percentPattern)];
  const withoutPercents = text.replace(percentPattern, ' ');
  const amountPattern = /\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/g;
  const amounts = [...withoutPercents.matchAll(amountPattern)];
  if (amounts.length + percents.length !== 1) return undefined;
  // Only a plain discount phrase around the one figure ("-$200.00", "($25.00)", "Discount: 25.00", "5% off") counts.
  const rest = withoutPercents.replace(amountPattern, ' ');
  const opens = (text.match(/\(/g) ?? []).length;
  const closes = (text.match(/\)/g) ?? []).length;
  if (opens !== closes || !/^[\s\-\u2212():]*(?:(?:discount|off|less)\b[\s\-\u2212():]*)*$/i.test(rest)) return undefined;
  if (percents.length === 1) return { kind: 'percent', basisPoints: Math.round(Number(percents[0][1]) * 100) };
  return { kind: 'amount', cents: toCents(Number(`${amounts[0][1].replace(/,/g, '')}.${amounts[0][2] ?? '0'}`)) };
}

// The row's amount after its printed discount, when the row still shows the list amount (quantity x unit price) in
// its total and prints a discount that can be applied.
function discountedRowCents(line: ExtractedInvoiceLine): { listCents: number; netCents: number } | undefined {
  if (line.hasDiscount !== true || line.quantity == null || !Number.isFinite(line.quantity) || line.quantity <= 0) return undefined;
  const discount = parsePrintedLineDiscount(line.lineDiscount);
  const unitCost = line.unitCost?.trim() ? parseExtractedUnitCost(line.unitCost) : undefined;
  const total = line.totalPrice?.trim() ? parseExtractedLineAmount(line.totalPrice) : undefined;
  if (!discount || unitCost == null || total == null || total <= 0) return undefined;
  const listCents = toCents(total);
  if (toCents(unitCost * line.quantity) !== listCents) return undefined;
  const netCents = discount.kind === 'amount'
    ? listCents - discount.cents
    : Math.floor((listCents * (10000 - discount.basisPoints) + 5000) / 10000);
  if (discount.kind === 'amount' ? discount.cents <= 0 : discount.basisPoints <= 0 || discount.basisPoints > 10000) return undefined;
  return netCents >= 0 && netCents < listCents ? { listCents, netCents } : undefined;
}

/**
 * A row that prints a discount is booked at its discounted amount, not its list price and not as list price plus a
 * separate negative line. OCR is asked to return the discounted amount; when it returned the list amount (quantity x
 * unit price) beside a printed discount, the row is netted here, but only when the netted rows, with every other
 * row as read, equal what the document prints (the line subtotal, or without one, the amount due less freight, tax,
 * and every printed tax row) and the lines did not already. Anything else leaves every row as read for the amount
 * check. A printed deposit, payment, or retainage leaves the rows alone too. A discount printed only in the totals
 * block is not a row discount here (`placeSummaryCharges` books it as a negative line).
 */
export function applyPrintedLineDiscounts<T extends ExtractedInvoiceLine>(allLines: T[], input: PrintedLinesTargetInput): NettedLineDiscounts<T> {
  const unchanged: NettedLineDiscounts<T> = { lines: allLines };
  if (input.settlementPrinted) return unchanged;
  const { merchandiseLines: lines } = splitFreightLines(allLines);
  const netted = new Map<T, { listCents: number; netCents: number }>();
  for (const line of lines) {
    const row = discountedRowCents(line);
    if (row) netted.set(line, row);
  }
  if (netted.size === 0) return unchanged;
  const amounts = lines.map(line => signedChargeLineAmount(line));
  if (amounts.some(amount => amount == null)) return unchanged;
  const target = printedLinesTarget(input, lines);
  if (!target) return unchanged;
  const asReadCents = amounts.reduce<number>((total, amount) => total + toCents(amount ?? 0), 0);
  if (asReadCents === target.cents) return unchanged;
  const nettedCents = asReadCents + [...netted.values()].reduce((total, row) => total + row.netCents - row.listCents, 0);
  if (nettedCents !== target.cents) return unchanged;

  const listCents = [...netted.values()].reduce((total, row) => total + row.listCents, 0);
  const netCents = [...netted.values()].reduce((total, row) => total + row.netCents, 0);
  const rows = netted.size === 1 ? 'row' : 'rows';
  return {
    lines: allLines.map(line => {
      const row = netted.get(line);
      return row ? { ...line, totalPrice: (row.netCents / 100).toFixed(2) } : line;
    }),
    note: `Booked ${netted.size} ${rows} at the discounted amount the invoice prints a discount on, not the list price: list ${formatChargeDollars(listCents / 100)} less discounts ${formatChargeDollars((listCents - netCents) / 100)} is ${formatChargeDollars(netCents / 100)}. With ${netted.size === 1 ? 'it' : 'them'} the lines total ${formatChargeDollars(nettedCents / 100)}, which equals ${target.text}.`,
  };
}

/** A priced totals-block row other than freight and tax (`Decoration $5.00`, `Merchandise Discount $13.80`). */
export interface PrintedSummaryCharge {
  label: string;
  /** Null when the row prints only a rate. */
  amount: string | null;
}

/** A category row of the supplier's own summary block (`Equipment $7,000.00`). */
export interface PrintedSummaryCategory {
  label: string;
  amount: string;
}

/** The part of the supplier's summary that no printed row itemizes. It is flagged for AP, never added as a line. */
export interface UnitemizedSummary {
  cents: number;
  /** Review sentences for the Workday note and Slack. */
  note: string;
}

export interface PlacedSummaryCharges {
  /** Invoice lines for the rows that close the gap, in printed order. */
  lines: ExtractedInvoiceLine[];
  /** Replaces "so lines, freight, and tax equal the amount due" when the lines are not the whole amount due. */
  equalsClause?: string;
  /** Set when the supplier's summary bills more than the printed rows itemize. */
  unitemized?: UnitemizedSummary;
  /** Amount-check sentence naming the rows added as lines. */
  message?: string;
  /** Review sentences for rows that were read but not added. */
  reviewNote?: string;
  /** Set when the totals credits were netted into the invoice's only priced line instead of added as lines. */
  netted?: NettedSummaryCredits;
}

/** The totals-block credits taken off the invoice's only priced line. */
export interface NettedSummaryCredits {
  description: string;
  listCents: number;
  netCents: number;
  credits: Array<{ label: string; cents: number }>;
}

// `unsignedDiscount` is a discount-style label printed without a minus sign or parentheses: a credit by
// default, but only placed when the credit reading makes the invoice add up.
type SummarySign = 'charge' | 'credit' | 'unsignedDiscount';

interface SummaryCandidate {
  label: string;
  cents: number;
  sign: SummarySign;
}

interface SettlementRow {
  label: string;
  cents?: number;
  printedCredit: boolean;
}

const SUMMARY_ROW_WORDS = new Set([
  'due', 'balance', 'paid', 'payment', 'payments', 'deposit', 'deposits', 'prepayment', 'prepaid', 'prepay',
  'previous', 'remaining', 'owing',
]);
// A credit memo, retainer, retainage, or refund applied to the bill settles it; it does not lower the cost of the goods,
// and the credit may already be its own document in Workday.
const SETTLEMENT_WORDS = new Set(['credit', 'credits', 'memo', 'memos', 'retainer', 'retainers', 'retainage', 'retention', 'refund', 'refunds']);
const TOTAL_WORDS = new Set(['total', 'totals', 'subtotal', 'subtotals']);
const GENERIC_SUMMARY_WORDS = new Set([
  'sub', 'grand', 'invoice', 'order', 'merchandise', 'goods', 'product', 'products', 'item', 'items',
  'line', 'lines', 'net', 'amount', 'the', 'of',
]);
const DEFAULT_EQUALS_CLAUSE = 'so lines, freight, and tax equal the amount due';
const DISCOUNT_WORDS = new Set([
  'discount', 'discounts', 'disc', 'allowance', 'allowances', 'promo', 'promotion', 'promotional',
  'rebate', 'rebates', 'coupon', 'coupons', 'markdown', 'markdowns',
]);
const FEE_WORDS = new Set(['fee', 'fees', 'charge', 'charges', 'surcharge', 'surcharges']);

function labelTokens(label: string): string[] {
  return (normalizeLabel(label) ?? '').split(' ').filter(Boolean);
}

// `S&H`, `S & H`, and `S/H` normalize to `sh` or `s h`.
function isShippingAbbreviation(tokens: string[]): boolean {
  const body = tokens.filter(token => !TOTAL_WORDS.has(token) && token !== 'amount').join(' ');
  return body === 'sh' || body === 's h';
}

function hasFeeWord(tokens: string[]): boolean {
  return tokens.some(token => FEE_WORDS.has(token));
}

function isDiscountLabel(tokens: string[]): boolean {
  return tokens.some(token => DISCOUNT_WORDS.has(token)) && !hasFeeWord(tokens);
}

// `Credit Card Fee` is a fee, not an applied credit.
function isSettlementLabel(tokens: string[]): boolean {
  return tokens.some(token => SETTLEMENT_WORDS.has(token)) && !hasFeeWord(tokens);
}

// Subtotals, totals, and payments restate or settle the lines; they are never a charge of their own.
// `Merchandise Discount` is a discount, and `Decoration Total` names a charge, so neither is a summary.
function isSummaryLabel(tokens: string[]): boolean {
  if (tokens.some(token => SUMMARY_ROW_WORDS.has(token))) return true;
  if (isDiscountLabel(tokens)) return false;
  return tokens.every(token => TOTAL_WORDS.has(token) || GENERIC_SUMMARY_WORDS.has(token));
}

// Words that say what the charge is, so a line that repeats the row can be recognized.
function significantTokens(tokens: string[]): string[] {
  return tokens.filter(token => token.length > 2
    && !/\d/.test(token)
    && !GENERIC_SUMMARY_WORDS.has(token)
    && !TOTAL_WORDS.has(token)
    && !FEE_WORDS.has(token)
    && token !== 'less');
}

function parseSummaryAmount(raw: string | null | undefined): { cents: number; printedCredit: boolean } | undefined {
  const text = raw?.trim();
  if (!text || text.includes('%')) return undefined;
  const printedCredit = /^\s*(?:\$\s*)?[-\u2212(]/.test(text) || /[-\u2212]\s*$/.test(text);
  const amount = parseCanonicalChargeAmount(text.replace(/[-\u2212()]/g, '').trim());
  return amount == null ? undefined : { cents: toCents(amount), printedCredit };
}

function signedCents(candidate: SummaryCandidate): number {
  return candidate.sign === 'charge' ? candidate.cents : -candidate.cents;
}

function sumSignedCents(candidates: SummaryCandidate[]): number {
  return candidates.reduce((total, candidate) => total + signedCents(candidate), 0);
}

function centsDollars(cents: number): string {
  return formatChargeDollars(cents / 100);
}

// An unsigned discount is shown as printed, since its sign is what is in doubt.
function describeSummaryCandidates(candidates: SummaryCandidate[]): string {
  return candidates
    .map(candidate => `"${printable(candidate.label)}" ${centsDollars(candidate.sign === 'credit' ? -candidate.cents : candidate.cents)}`)
    .join(' and ');
}

function describeSettlementRows(rows: SettlementRow[]): string {
  return rows
    .map(row => `"${printable(row.label)}"${row.cents == null ? '' : ` ${centsDollars(row.printedCredit ? -row.cents : row.cents)}`}`)
    .join(' and ');
}

function describeExtractedLines(lines: ExtractedInvoiceLine[]): string {
  return lines.map(line => `"${printable(line.description)}" ${formatChargeDollars(chargeAmount(line.totalPrice) ?? 0)}`).join(' and ');
}

// Merchandise rows that print a unit price, a quantity, and a lower net total already carry this much discount.
function lineDiscountCents(lines: ExtractedInvoiceLine[]): number {
  return lines.reduce((total, line) => {
    if (line.hasDiscount !== true || line.quantity == null || !Number.isFinite(line.quantity)) return total;
    const unitCost = line.unitCost ? parseExtractedUnitCost(line.unitCost) : undefined;
    const lineTotal = line.totalPrice ? parseExtractedLineAmount(line.totalPrice) : undefined;
    if (unitCost == null || lineTotal == null) return total;
    const discount = toCents(unitCost * line.quantity) - toCents(lineTotal);
    return discount > 0 ? total + discount : total;
  }, 0);
}

function notAddedNotes(rows: {
  unexplained: SummaryCandidate[];
  withoutAmount: string[];
  settlements: SettlementRow[];
  /** Set when nothing was added, to say what difference the rows fail to explain. */
  gap?: { gapCents: number; submittedCents: number; amountDueCents: number };
}): string[] {
  const notes: string[] = [];
  const { unexplained, withoutAmount, settlements, gap } = rows;
  if (unexplained.length) {
    const plural = unexplained.length > 1;
    const reason = gap
      ? `${plural ? 'they do' : 'it does'} not explain the ${centsDollars(Math.abs(gap.gapCents))} difference between lines, freight, and tax (${centsDollars(gap.submittedCents)}) and the amount due (${centsDollars(gap.amountDueCents)})`
      : `lines, freight, and tax equal the amount due without ${plural ? 'them' : 'it'}`;
    notes.push(`${describeSummaryCandidates(unexplained)} ${plural ? 'were' : 'was'} printed in the invoice totals but not added: ${reason}.`);
  }
  if (settlements.length) {
    const plural = settlements.length > 1;
    notes.push(`${describeSettlementRows(settlements)} in the invoice totals ${plural ? 'look' : 'looks'} like an applied credit, credit memo, retainer, retainage, or refund, so ${plural ? 'they were' : 'it was'} not added as ${plural ? 'lines' : 'a line'}. Check whether the credit is already in Workday before approving.`);
  }
  if (withoutAmount.length) {
    const plural = withoutAmount.length > 1;
    notes.push(`${withoutAmount.map(label => `"${printable(label)}"`).join(' and ')} ${plural ? 'were' : 'was'} printed in the invoice totals without an amount, so ${plural ? 'they were' : 'it was'} not added.`);
  }
  return notes;
}

interface SummaryCandidates {
  candidates: SummaryCandidate[];
  withoutAmount: string[];
  settlements: SettlementRow[];
}

function collectSummaryCandidates(
  charges: PrintedSummaryCharge[],
  lines: ExtractedInvoiceLine[],
  lineCentsList: number[],
  freightCents: number,
  taxCents: number
): SummaryCandidates {
  const discountInLines = lineDiscountCents(lines);
  const lineEntries = lines.map((line, index) => ({
    tokens: new Set(labelTokens(line.description ?? '')),
    cents: lineCentsList[index] ?? 0,
  }));
  const seen = new Set<string>();
  const candidates: SummaryCandidate[] = [];
  const withoutAmount: string[] = [];
  const settlements: SettlementRow[] = [];
  for (const charge of charges) {
    const tokens = labelTokens(charge.label);
    if (tokens.length === 0 || isSummaryLabel(tokens)) continue;
    if (labelMatchesFreight(charge.label) || isShippingAbbreviation(tokens) || isTaxLikeChargeLabel(charge.label)) continue;
    const parsed = parseSummaryAmount(charge.amount);
    if (isSettlementLabel(tokens)) {
      if (parsed?.cents !== 0) settlements.push({ label: charge.label, cents: parsed?.cents, printedCredit: Boolean(parsed?.printedCredit) });
      continue;
    }
    if (!parsed) {
      withoutAmount.push(charge.label);
      continue;
    }
    if (parsed.cents === 0) continue;
    const discount = isDiscountLabel(tokens);
    // `Less Early Pay $3.00` says the row reduces the bill, the same as a printed minus sign.
    const printedCredit = parsed.printedCredit || tokens[0] === 'less';
    const sign: SummarySign = printedCredit ? 'credit' : discount ? 'unsignedDiscount' : 'charge';
    // A charge row for the same amount as header freight or tax is that charge under a label the matchers miss.
    if (sign === 'charge' && (parsed.cents === freightCents || parsed.cents === taxCents)) continue;
    const significant = significantTokens(tokens);
    const alreadyLine = lineEntries.some(entry => Math.abs(entry.cents) === parsed.cents
      && ((sign !== 'charge' && entry.cents < 0) || significant.some(token => entry.tokens.has(token))));
    if (alreadyLine) continue;
    if (sign !== 'charge' && discountInLines === parsed.cents) continue;
    const key = `${tokens.join(' ')}|${parsed.cents}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ label: charge.label, cents: parsed.cents, sign });
  }
  return { candidates, withoutAmount, settlements };
}

/**
 * Cents of totals-block rows that reduce the bill and are not on a line yet: a printed minus sign or parentheses,
 * a leading `Less`, or a discount-style label printed without a sign (a credit only when the amounts then add up,
 * which the caller checks).
 */
export function summaryCreditCents(
  charges: PrintedSummaryCharge[] | null | undefined,
  lines: ExtractedInvoiceLine[]
): number {
  if (!charges?.length) return 0;
  const { candidates } = collectSummaryCandidates(charges, lines, lines.map(line => toCents(signedChargeLineAmount(line) ?? 0)), 0, 0);
  return candidates.filter(candidate => candidate.sign !== 'charge').reduce((total, candidate) => total + candidate.cents, 0);
}

/** A row that prints a quantity (hours, days) and no price at all, such as a time entry under a priced timekeeper row. */
function isQuantityOnlyRow(line: ExtractedInvoiceLine): boolean {
  return Boolean(line.description?.trim()) && line.quantity != null && !line.totalPrice?.trim() && !line.unitCost?.trim();
}

/**
 * How many printed rows are quantity-only detail rows of a billed total. Callers drop them before the line steps
 * (they have no amount), and a dropped row normally stops totals charges from being placed because its table's total
 * is unknown. A quantity-only row adds nothing to any amount, so beside at least one priced row it is not a missing
 * amount and the caller can leave it out of the count of rows that were dropped.
 */
export function quantityOnlyRowCount(rows: ExtractedInvoiceLine[]): number {
  const quantityOnly = rows.filter(isQuantityOnlyRow).length;
  return quantityOnly > 0 && rows.some(row => signedChargeLineAmount(row) != null) ? quantityOnly : 0;
}

// Quantity-only rows are left out of the sum, but only beside at least one priced row. A row whose price is printed
// but unreadable still stops the judgment, because its amount is unknown. Undefined when the rows cannot be summed.
function pricedRowsOnly(lines: ExtractedInvoiceLine[]): ExtractedInvoiceLine[] | undefined {
  const priced = lines.filter(line => signedChargeLineAmount(line) != null);
  if (priced.length === 0) return undefined;
  return lines.every(line => priced.includes(line) || isQuantityOnlyRow(line)) ? priced : undefined;
}

/**
 * Adds priced totals-block rows (a decoration fee, a merchandise discount) as invoice lines, but only when
 * lines + freight + tax miss the amount due by exactly those rows. An unsigned discount is a credit only when
 * the credit makes the invoice add up; when only the charge reading does, nothing is added and the review note
 * gives both readings. Rows already on a line, subtotals, payments, applied credits, freight, tax, and rates are
 * never added; rows that were read but not added are named in the review note.
 */
export function placeSummaryCharges(input: {
  charges?: PrintedSummaryCharge[] | null;
  amountDue?: string | null;
  lines: ExtractedInvoiceLine[];
  freight?: string;
  tax?: string;
  freightCleared: boolean;
  taxCleared: boolean;
}): PlacedSummaryCharges {
  const none: PlacedSummaryCharges = { lines: [] };
  if (!input.charges?.length || input.lines.length === 0) return none;
  const amountDue = chargeAmount(input.amountDue);
  if (amountDue == null) return none;
  const lines = pricedRowsOnly(input.lines);
  if (!lines) return none;
  const lineAmounts = lines.map(line => signedChargeLineAmount(line));

  const lineCents = lineAmounts.reduce<number>((total, amount) => total + toCents(amount ?? 0), 0);
  const freightCents = input.freightCleared ? 0 : toCents(chargeAmount(input.freight) ?? 0);
  const taxCents = input.taxCleared ? 0 : toCents(chargeAmount(input.tax) ?? 0);
  const submittedCents = lineCents + freightCents + taxCents;
  const amountDueCents = toCents(amountDue);
  const gapCents = amountDueCents - submittedCents;
  if (gapCents === 0) return none;

  const { candidates, withoutAmount, settlements } = collectSummaryCandidates(
    input.charges,
    lines,
    lineAmounts.map(amount => toCents(amount ?? 0)),
    freightCents,
    taxCents
  );
  if (candidates.length === 0 && withoutAmount.length === 0 && settlements.length === 0) return none;

  const allCents = sumSignedCents(candidates);
  const singles = candidates.filter(candidate => signedCents(candidate) === gapCents);
  const matched = candidates.length && allCents === gapCents ? candidates : singles.length === 1 ? singles : [];
  const placed = lineCents + sumSignedCents(matched) > 0 ? matched : [];
  if (placed.length) {
    const notes = notAddedNotes({
      unexplained: candidates.filter(candidate => !placed.includes(candidate)),
      withoutAmount,
      settlements,
    });
    return {
      lines: placed.map(candidate => {
        const cents = signedCents(candidate);
        return {
          description: candidate.label,
          quantity: null,
          unitCost: null,
          totalPrice: (cents / 100).toFixed(2),
          hasDiscount: cents < 0 ? true : null,
        };
      }),
      message: `Added ${placed.map(candidate => `"${printable(candidate.label)}" ${centsDollars(signedCents(candidate))}`).join(' and ')} from the invoice totals as ${placed.length > 1 ? 'invoice lines' : 'an invoice line'} ${DEFAULT_EQUALS_CLAUSE}.`,
      ...(notes.length && { reviewNote: notes.join(' ') }),
    };
  }

  const notes: string[] = [];
  let unexplained = candidates;
  const unsignedDiscounts = candidates.filter(candidate => candidate.sign === 'unsignedDiscount');
  const chargeAlone = unsignedDiscounts.find(candidate => candidate.cents === gapCents);
  const chargeWithOthers = chargeAlone ? undefined : unsignedDiscounts.find(candidate => allCents + 2 * candidate.cents === gapCents);
  const ambiguous = chargeAlone ?? chargeWithOthers;
  if (ambiguous) {
    const others = chargeWithOthers ? candidates.filter(candidate => candidate !== ambiguous) : [];
    const creditCents = submittedCents - ambiguous.cents + sumSignedCents(others);
    notes.push(`"${printable(ambiguous.label)}" ${centsDollars(ambiguous.cents)} was not added: as a credit, lines, freight, and tax would total ${centsDollars(creditCents)}; as a charge${others.length ? ` with ${describeSummaryCandidates(others)}` : ''}, ${centsDollars(amountDueCents)}, which matches the amount due. Check which it is before approving.`);
    unexplained = candidates.filter(candidate => candidate !== ambiguous && !others.includes(candidate));
  }
  notes.push(...notAddedNotes({ unexplained, withoutAmount, settlements, gap: { gapCents, submittedCents, amountDueCents } }));
  return { lines: [], reviewNote: notes.join(' ') };
}

function describeNettedCredits(credits: NettedSummaryCredits['credits']): string {
  return credits.map(credit => `"${printable(credit.label)}" ${centsDollars(credit.cents)}`).join(' and ');
}

function nettedArithmetic(netted: NettedSummaryCredits): string {
  return `"${printable(netted.description)}" ${centsDollars(netted.listCents)} less ${describeNettedCredits(netted.credits)} from the invoice totals is ${centsDollars(netted.netCents)}`;
}

/**
 * AP books a bill with one priced row and only totals-block credits (`Less Negotiated Discount ($184.00)`) as one
 * line at the net amount, not as the row plus a negative line. It applies when `placeSummaryCharges` placed credits
 * and nothing else (no fee, no supplier-summary tie-out), exactly one row is priced (quantity-only detail rows are
 * ignored) and positive, it is not a freight row, and the net stays above zero. Anything else keeps the separate
 * negative lines. The row keeps its quantity and unit price and takes the net as `totalPrice` with `hasDiscount`,
 * the same shape `applyPrintedLineDiscounts` gives a netted row. The check that the submitted lines show it is in
 * `settlePlacedSummaryLines`.
 */
export function netSummaryCreditsIntoSingleLine<T extends ExtractedInvoiceLine>(
  placed: PlacedSummaryCharges,
  lines: T[]
): { lines: T[]; placed: PlacedSummaryCharges } | undefined {
  if (placed.lines.length === 0 || placed.unitemized || placed.equalsClause || placed.netted) return undefined;
  const credits = placed.lines.map(line => ({ label: line.description, cents: toCents(chargeAmount(line.totalPrice) ?? 0) }));
  if (credits.some(credit => credit.cents >= 0)) return undefined;
  const priced = lines.filter(line => signedChargeLineAmount(line) != null);
  if (priced.length !== 1 || lines.some(line => !priced.includes(line) && !isQuantityOnlyRow(line))) return undefined;
  const [row] = priced;
  if (isFreightOrHandlingLine(row.description)) return undefined;
  const listCents = toCents(signedChargeLineAmount(row) ?? 0);
  const netCents = listCents + credits.reduce((total, credit) => total + credit.cents, 0);
  if (listCents <= 0 || netCents <= 0) return undefined;
  return {
    lines: lines.map(line => (line === row ? { ...line, totalPrice: (netCents / 100).toFixed(2), hasDiscount: true } : line)),
    placed: {
      lines: [],
      netted: { description: row.description, listCents, netCents, credits: credits.map(credit => ({ label: credit.label, cents: -credit.cents })) },
      ...(placed.reviewNote && { reviewNote: placed.reviewNote }),
    },
  };
}

const MIN_SUMMARY_CATEGORIES = 2;

// Whitespace, case, currency symbols, commas, and a leading minus or parentheses do not make two printed rows differ.
function summaryRowKey(label: string, amount: string): string {
  const credit = /^\s*(?:\$\s*)?[-\u2212(]/.test(amount) || /[-\u2212]\s*$/.test(amount);
  const value = Number.parseFloat(amount.replace(/[^0-9.]/g, ''));
  const cents = Number.isFinite(value) ? Math.round(value * 100) : amount.trim();
  return `${label.toLowerCase().replace(/\s+/g, ' ').trim()}|${credit ? '-' : ''}${cents}`;
}

function listCategories(categories: Array<{ label: string; cents: number }>): string {
  const described = categories.map(category => `${printable(category.label)} ${centsDollars(category.cents)}`);
  return described.length > 1 ? `${described.slice(0, -1).join(', ')} and ${described[described.length - 1]}` : described[0];
}

/**
 * Some suppliers print a summary block (`Equipment $7,000.00`, `Labor $9,800.00`) that bills more than the itemized
 * rows add up to. When the summary categories plus freight, tax, and the printed totals-block rows equal the amount due
 * to the cent, the difference between the summary and the rows is an amount the supplier never itemized. It is not
 * added as a line: the review note names it so AP can confirm it with the supplier. Printed totals-block rows (a
 * discount) are placed as lines, because the summary and the amount due both count them. Returns undefined, so the
 * exact-gap rule decides, unless the summary ties out and the rows fall short of it.
 */
export function planSummaryTieOut(input: {
  categories?: PrintedSummaryCategory[] | null;
  charges?: PrintedSummaryCharge[] | null;
  amountDue?: string | null;
  lines: ExtractedInvoiceLine[];
  freight?: string;
  tax?: string;
  freightCleared: boolean;
  taxCleared: boolean;
}): PlacedSummaryCharges | undefined {
  if (!input.categories?.length || input.lines.length === 0) return undefined;
  const amountDue = chargeAmount(input.amountDue);
  if (amountDue == null) return undefined;
  const lineAmounts = input.lines.map(line => signedChargeLineAmount(line));
  if (lineAmounts.some(amount => amount == null)) return undefined;
  // A row with no printed amount would count as quantity times rate, an amount the supplier never printed, and a
  // credit row would put the rows on a different basis than the pre-discount category totals.
  if (input.lines.some(line => !line.totalPrice?.trim()) || lineAmounts.some(amount => (amount ?? 0) < 0)) return undefined;
  // The categories are printed before discounts. A row that already carries a discount may be part of the totals-block
  // discount too, so the difference could be that discount and not unitemized goods.
  // A zero figure ("0.00", "0%", "-") is an empty Discount column, not a discount.
  const printsLineDiscount = (text?: string | null) => Boolean(text?.trim()) && !/^[\s$\-\u2212().,0%]*$/.test(text ?? '');
  if (input.lines.some(line => line.hasDiscount === true || printsLineDiscount(line.lineDiscount))) return undefined;
  // A freight or tax row among the lines would be counted again beside the header amount.
  if (input.lines.some(line => isFreightOrHandlingLine(line.description) || isTaxChargeDescription(line.description))) return undefined;

  const categories: Array<{ label: string; amount: string; cents: number }> = [];
  const seenLabels = new Set<string>();
  for (const category of input.categories) {
    const tokens = labelTokens(category.label);
    if (tokens.length === 0) return undefined;
    if (isSummaryLabel(tokens) || isDiscountLabel(tokens) || isSettlementLabel(tokens)
      || labelMatchesFreight(category.label) || isShippingAbbreviation(tokens) || isTaxLikeChargeLabel(category.label)) continue;
    const parsed = parseSummaryAmount(category.amount);
    if (!parsed || parsed.printedCredit || parsed.cents < 0) return undefined;
    if (parsed.cents === 0) continue;
    // A repeated category is more likely a repeated summary block than two categories, and would inflate the sum.
    const identity = tokens.join(' ');
    if (seenLabels.has(identity)) return undefined;
    seenLabels.add(identity);
    categories.push({ label: category.label, amount: category.amount, cents: parsed.cents });
  }
  if (categories.length < MIN_SUMMARY_CATEGORIES) return undefined;

  const lineCentsList = lineAmounts.map(amount => toCents(amount ?? 0));
  const lineCents = lineCentsList.reduce((total, cents) => total + cents, 0);
  const freightCents = input.freightCleared ? 0 : toCents(chargeAmount(input.freight) ?? 0);
  const taxCents = input.taxCleared ? 0 : toCents(chargeAmount(input.tax) ?? 0);
  // A totals-block row that repeats a category is the same printed row, not a charge on top of it. It is removed here,
  // once the categories are accepted, so the exact-gap fallback still sees every totals row.
  const categoryKeys = new Set(categories.map(category => summaryRowKey(category.label, category.amount)));
  const { candidates, withoutAmount, settlements } = collectSummaryCandidates(
    (input.charges ?? []).filter(charge => charge.amount == null || !categoryKeys.has(summaryRowKey(charge.label, charge.amount))),
    input.lines,
    lineCentsList,
    freightCents,
    taxCents
  );
  if (withoutAmount.length || settlements.length) return undefined;

  const summaryCents = categories.reduce((total, category) => total + category.cents, 0);
  const amountDueCents = toCents(amountDue);
  if (summaryCents + freightCents + taxCents + sumSignedCents(candidates) !== amountDueCents) return undefined;
  const unitemizedCents = summaryCents - lineCents;
  if (unitemizedCents <= 0 || lineCents + sumSignedCents(candidates) <= 0) return undefined;

  const tableSums = new Set<number>();
  const byTable = new Map<number, number>();
  input.lines.forEach((_, index) => {
    const table = input.lines[index].tableNumber ?? 0;
    byTable.set(table, (byTable.get(table) ?? 0) + lineCentsList[index]);
  });
  byTable.forEach(cents => tableSums.add(cents));
  const tied = categories.filter(category => tableSums.has(category.cents));
  const untied = categories.filter(category => !tableSums.has(category.cents));
  const tablesKnown = input.lines.every(line => line.tableNumber != null);
  const naming = tablesKnown && tied.length && untied.length
    ? ` The rows add up to ${listCategories(tied)} exactly, so the difference is likely in ${untied.map(category => printable(category.label)).join(' and ')}.`
    : '';

  const unitemized: UnitemizedSummary = {
    cents: unitemizedCents,
    note: `The supplier's summary bills ${listCategories(categories)} (${centsDollars(summaryCents)}), but the rows printed on the invoice add up to ${centsDollars(lineCents)}, `
      + `so ${centsDollars(unitemizedCents)} is not itemized on any row. That amount was not added as a line.${naming}`
      + ` Confirm the ${centsDollars(unitemizedCents)} with the supplier before approving.`,
  };
  // No claim about the totals here: the unitemized amount is not final until Workday builds the request, so the
  // submit-time amount check alone states the gap.
  const equalsClause = '';
  return {
    lines: candidates.map(candidate => {
      const cents = signedCents(candidate);
      return {
        description: candidate.label,
        quantity: null,
        unitCost: null,
        totalPrice: (cents / 100).toFixed(2),
        hasDiscount: cents < 0 ? true : null,
      };
    }),
    unitemized,
    equalsClause,
    ...(candidates.length && {
      message: `Added ${candidates.map(candidate => `"${printable(candidate.label)}" ${centsDollars(signedCents(candidate))}`).join(' and ')} from the invoice totals as ${candidates.length > 1 ? 'invoice lines' : 'an invoice line'}.`,
    }),
  };
}

export interface BalanceChargeReading {
  /** Signed cents of the totals-block rows and non-tax other charges that sit beside the line subtotal. */
  chargeCents: number;
  chargeRows: Array<{ label: string; cents: number }>;
  /** Signed cents of the tax rows besides the main header tax. */
  extraTaxCents: number;
  taxRows: Array<{ label: string; cents: number }>;
}

export type BalanceChargeTie =
  | { status: 'tied'; reading: BalanceChargeReading }
  | { status: 'ambiguous'; rows: string }
  | { status: 'none' };

/**
 * Best-effort totals of the printed charges beside the line subtotal, for a review sentence when the figures do not
 * tie: signed totals-block and non-tax other rows (an unsigned discount counts as a credit), and the printed tax
 * rows besides the main tax.
 */
export function printedExtraChargeCents(input: {
  summaryCharges?: PrintedSummaryCharge[] | null;
  otherCharges?: PrintedCharge[] | null;
  lines: ExtractedInvoiceLine[];
  poLines?: PayrollTaxContext['poLines'];
  taxLabel?: string | null;
  headerTaxCents: number;
  freightCents: number;
}): { chargeCents: number; extraTaxCents: number } {
  const lineCents = input.lines.map(line => toCents(signedChargeLineAmount(line) ?? 0));
  const { candidates } = collectSummaryCandidates(input.summaryCharges ?? [], input.lines, lineCents, input.freightCents, input.headerTaxCents);
  const plain = (input.otherCharges ?? [])
    .filter(charge => !isTaxLikeChargeLabel(charge.label))
    .reduce((total, charge) => total + toCents(chargeAmount(charge.amount) ?? 0), 0);
  const taxRows = printedTaxCandidates({ charges: input.otherCharges, lines: input.lines, poLines: input.poLines, taxLabel: input.taxLabel, currentTaxCents: input.headerTaxCents });
  return {
    chargeCents: candidates.reduce((total, candidate) => total + (candidate.sign === 'charge' ? candidate.cents : -candidate.cents), 0) + plain,
    extraTaxCents: taxRows.reduce((total, candidate) => total + candidate.cents, 0),
  };
}

const MAX_UNSIGNED_DISCOUNT_ROWS = 4;

/**
 * Whether every printed charge besides the line subtotal and the main tax adds up to `needCents` exactly: the
 * totals-block rows (an administrative or service charge, a fee, a signed credit), the non-tax rows OCR filed
 * under other charges, and the printed tax rows beside the main one (a mixed beverage tax, a city tax, a refund).
 * Subtotals, payments, freight, and the main tax are never counted here. A discount-style row printed without a
 * sign and a credit-worded tax row printed without a sign are read both ways, and the figures must tie under
 * exactly one reading. An applied credit memo, retainer, or refund in the totals block means the figures cannot
 * be judged, so it never ties.
 */
export function tieBalanceCharges(input: {
  summaryCharges?: PrintedSummaryCharge[] | null;
  otherCharges?: PrintedCharge[] | null;
  lines: ExtractedInvoiceLine[];
  poLines?: PayrollTaxContext['poLines'];
  taxLabel?: string | null;
  headerTaxCents: number;
  freightCents: number;
  needCents: number;
}): BalanceChargeTie {
  const lineCents = input.lines.map(line => toCents(signedChargeLineAmount(line) ?? 0));
  const { candidates, settlements } = collectSummaryCandidates(
    input.summaryCharges ?? [],
    input.lines,
    lineCents,
    input.freightCents,
    input.headerTaxCents
  );
  if (settlements.length) return { status: 'none' };

  const plainRows = (input.otherCharges ?? [])
    .filter(charge => !isTaxLikeChargeLabel(charge.label))
    .map(charge => ({ label: charge.label, cents: toCents(chargeAmount(charge.amount) ?? 0) }))
    .filter(row => row.cents !== 0);

  let unsignedLeft = MAX_UNSIGNED_DISCOUNT_ROWS;
  const summaryReadings = candidates.reduce<Array<Array<{ label: string; cents: number }>>>((readings, candidate) => {
    const asEither = candidate.sign === 'unsignedDiscount' && unsignedLeft > 0;
    if (asEither) unsignedLeft -= 1;
    const options = candidate.sign === 'charge'
      ? [candidate.cents]
      : asEither ? [-candidate.cents, candidate.cents] : [-candidate.cents];
    return readings.flatMap(reading => options.map(cents => [...reading, { label: candidate.label, cents }]));
  }, [[]]);

  const tryTaxCandidates = (taxCandidates: TaxCandidate[]): BalanceChargeReading[] => {
    const matches: BalanceChargeReading[] = [];
    for (const taxReading of signedReadings(taxCandidates)) {
      const extraTaxCents = taxReading.reduce((total, candidate) => total + candidate.cents, 0);
      for (const summaryReading of summaryReadings) {
        const chargeRows = [...summaryReading, ...plainRows];
        const chargeCents = chargeRows.reduce((total, row) => total + row.cents, 0);
        if (chargeCents + extraTaxCents !== input.needCents) continue;
        matches.push({
          chargeCents,
          chargeRows,
          extraTaxCents,
          taxRows: taxReading.map(candidate => ({ label: candidate.label, cents: candidate.cents })),
        });
      }
    }
    return matches;
  };

  const taxOptions = { charges: input.otherCharges, lines: input.lines, poLines: input.poLines, taxLabel: input.taxLabel, currentTaxCents: input.headerTaxCents };
  let matches = tryTaxCandidates(printedTaxCandidates(taxOptions));
  if (matches.length === 0) {
    // One folio can print the same tax several times at equal amounts; those are separate money.
    const withRepeats = printedTaxCandidates({ ...taxOptions, keepRepeats: true });
    if (withRepeats.length > printedTaxCandidates(taxOptions).length) matches = tryTaxCandidates(withRepeats);
  }
  if (matches.length === 0) return { status: 'none' };
  if (matches.length > 1) {
    // Only the rows the matching readings disagree on can be read either way; naming the rest would be untrue.
    const [first, ...others] = matches;
    const disagreeing = (rowsOf: (reading: BalanceChargeReading) => Array<{ label: string; cents: number }>) =>
      rowsOf(first).filter((row, index) => others.some(other => rowsOf(other)[index]?.cents !== row.cents)).map(row => row.label);
    const rows = [...disagreeing(reading => reading.chargeRows), ...disagreeing(reading => reading.taxRows)];
    return { status: 'ambiguous', rows: [...new Set(rows)].map(label => `"${printable(label)}"`).join(' and ') };
  }
  return { status: 'tied', reading: matches[0] };
}

export interface SettledSummaryLines {
  lines: FinalInvoiceLine[];
  /** Amount-check sentence for the rows added from the totals. */
  message?: string;
  /** Review sentences: a placed row the submitted lines do not show, or a discount beside several cost centers. */
  reviewNote?: string;
}

function finalLineAmount(line: FinalInvoiceLine): number | undefined {
  if (line.extendedAmount != null) return line.extendedAmount;
  if (line.unitCost != null) return line.unitCost * (line.quantity ?? 1);
  return undefined;
}

function sumCentsOrUndefined(amounts: Array<number | undefined>): number | undefined {
  return amounts.some(amount => amount == null)
    ? undefined
    : amounts.reduce<number>((total, amount) => total + toCents(amount ?? 0), 0);
}

// The netted credits are on the invoice only when the submitted lines total the net amount, so the claim is made
// from the lines that were built, not from the plan.
function settleNettedSummary(finalLines: FinalInvoiceLine[], netted: NettedSummaryCredits): SettledSummaryLines {
  const arithmetic = nettedArithmetic(netted);
  const submittedCents = sumCentsOrUndefined(finalLines.map(finalLineAmount));
  if (submittedCents === netted.netCents) {
    const shape = finalLines.length === 1
      ? 'Booked one line at the net amount'
      : `Booked the net amount, submitted as ${finalLines.length} lines that total it`;
    return { lines: finalLines, message: `${shape}: ${arithmetic}, so lines, freight, and tax equal the amount due.` };
  }
  const shown = submittedCents == null ? 'the submitted lines do not show it' : `the submitted lines total ${centsDollars(submittedCents)}`;
  return {
    lines: finalLines,
    reviewNote: `${arithmetic}, and it was netted into the line before line coding, but ${shown}. Check the lines before approving.`,
  };
}

/**
 * After the line merge, finds the lines placeSummaryCharges added and drops any PO line link from them: a fee
 * or discount read from the totals is not a PO line's goods, so it keeps the matched coding without invoicing
 * PO quantity. A placed row the merge or an email budget split folded into other lines is still named: as
 * included when the submitted lines total what was read, otherwise as a review item.
 */
export function settlePlacedSummaryLines(
  finalLines: FinalInvoiceLine[],
  placed: PlacedSummaryCharges,
  candidateLines: ExtractedInvoiceLine[]
): SettledSummaryLines {
  if (placed.netted) return settleNettedSummary(finalLines, placed.netted);
  if (placed.lines.length === 0 || !placed.message) return { lines: finalLines };
  const equalsClause = placed.equalsClause ?? DEFAULT_EQUALS_CLAUSE;
  const claimed: number[] = [];
  const missing: ExtractedInvoiceLine[] = [];
  for (const line of placed.lines) {
    const cents = toCents(chargeAmount(line.totalPrice) ?? 0);
    const index = finalLines.findIndex((final, i) => {
      const amount = final.extendedAmount ?? final.unitCost;
      return !claimed.includes(i) && final.description === line.description && amount != null && toCents(amount) === cents;
    });
    if (index < 0) missing.push(line);
    else claimed.push(index);
  }

  const unlinked = claimed.filter(index => finalLines[index].purchaseOrderLineId).map(index => finalLines[index]);
  const lines = finalLines.map((line, index) => (claimed.includes(index)
    ? {
      ...line,
      purchaseOrderLineId: null,
      purchaseOrderLineQuantity: null,
      purchaseOrderLineUnitCost: null,
      purchaseOrderLineDescription: null,
      forcePositivePoQuantity: undefined,
      omitPurchaseOrderLineReference: undefined,
    }
    : line));
  const unlinkedSentence = unlinked.length === 0
    ? ''
    : missing.length === 0 && unlinked.length === claimed.length
      ? ` ${claimed.length > 1 ? 'They are' : 'It is'} not linked to a PO line.`
      : ` ${unlinked.map(line => `"${printable(line.description)}"`).join(' and ')} ${unlinked.length > 1 ? 'are' : 'is'} not linked to a PO line.`;

  const costCenters = new Set(lines.filter((_, index) => !claimed.includes(index)).map(line => line.costCenterId ?? ''));
  const discounts = claimed.map(index => lines[index]).filter(line => (line.extendedAmount ?? line.unitCost ?? 0) < 0);
  const codingNote = discounts.length && costCenters.size > 1
    ? discounts.map(line => `"${printable(line.description)}" ${formatChargeDollars(line.extendedAmount ?? line.unitCost ?? 0)}`).join(' and ')
      + ` ${discounts.length > 1 ? 'are single lines' : 'is a single line'}, but the invoice lines use more than one cost center. Check how the discount should be coded before approving.`
    : undefined;

  if (missing.length === 0) {
    return { lines, message: placed.message + unlinkedSentence, ...(codingNote && { reviewNote: codingNote }) };
  }

  const plural = missing.length > 1;
  const submittedCents = sumCentsOrUndefined(finalLines.map(finalLineAmount));
  const readCents = sumCentsOrUndefined(candidateLines.map(line => signedChargeLineAmount(line)));
  const included = submittedCents != null && submittedCents === readCents;
  const described = describeExtractedLines(placed.lines);
  const message = included
    ? `Added ${described} from the invoice totals${equalsClause ? ` ${equalsClause}` : ''}. ${describeExtractedLines(missing)} ${plural ? 'are' : 'is'} included in the submitted lines but not as ${plural ? 'separate lines' : 'a separate line'}.${unlinkedSentence}`
    : undefined;
  const missingNote = included
    ? undefined
    : `${describeExtractedLines(missing)} from the invoice totals ${plural ? 'were' : 'was'} added before line coding, but the submitted lines do not show ${plural ? 'them' : 'it'}. Check the lines before approving.${unlinkedSentence}`;
  const reviewNote = [missingNote, codingNote].filter(Boolean).join(' ') || undefined;
  return { lines, ...(message && { message }), ...(reviewNote && { reviewNote }) };
}

export interface SinglePriceReinterpretation {
  lines: ExtractedInvoiceLine[];
  /** Review sentence naming the lines whose single price was read as a unit price. */
  note?: string;
}

// Eligible lines are searched as subsets, so the cap bounds the work (2^8 candidates).
const SINGLE_PRICE_MAX_ELIGIBLE_LINES = 8;

function wholeCents(amount: number): number | undefined {
  const cents = amount * 100;
  return Math.abs(cents - Math.round(cents)) < 1e-6 ? Math.round(cents) : undefined;
}

type LinePriceReadingKind = 'unitPrice' | 'extension' | 'subtotal' | 'taxInclusive';

interface LinePriceReading {
  kind: LinePriceReadingKind;
  /** The line total in cents under the alternative reading. */
  cents: number;
}

function isChargeRowDescription(description: string): boolean {
  return isFreightOrHandlingLine(description) || isTaxChargeDescription(description);
}

// Quantity above 1, no unit price, one positive price printed as the total, and a product that is a whole-cent amount.
function singlePriceReading(line: ExtractedInvoiceLine): LinePriceReading | undefined {
  const quantity = line.quantity;
  if (quantity == null || !Number.isFinite(quantity) || quantity <= 1) return undefined;
  if (line.unitCost?.trim() || line.hasDiscount === true) return undefined;
  if (isChargeRowDescription(line.description)) return undefined;
  const price = line.totalPrice ? chargeAmount(line.totalPrice) : undefined;
  if (price == null || price <= 0) return undefined;
  const cents = wholeCents(quantity * price);
  return cents == null ? undefined : { kind: 'unitPrice', cents };
}

// A positive quantity and unit price whose whole-cent product differs from the printed positive line total.
function extensionReading(line: ExtractedInvoiceLine): LinePriceReading | undefined {
  const quantity = line.quantity;
  if (quantity == null || !Number.isFinite(quantity) || quantity <= 0) return undefined;
  if (!line.unitCost?.trim() || !line.totalPrice || line.hasDiscount === true) return undefined;
  if (isChargeRowDescription(line.description)) return undefined;
  const unitCost = parseExtractedUnitCost(line.unitCost);
  const total = chargeAmount(line.totalPrice);
  if (unitCost == null || unitCost <= 0 || total == null || total <= 0) return undefined;
  const cents = wholeCents(quantity * unitCost);
  if (cents == null || cents <= 0) return undefined;
  // A unit price printed rounded to the cent is off by at most half a cent per unit, so a gap that small is the
  // vendor's rounding and the printed total stands (3 x $33.33 printed as $100.00).
  const totalCents = Math.round(total * 100);
  return Math.abs(totalCents - cents) <= Math.ceil(quantity / 2) ? undefined : { kind: 'extension', cents };
}

// The only priced row prints the amount due as its price while the invoice prints a pre-tax subtotal that, with the
// header tax, makes the amount due: OCR took the tax-inclusive total for the line. A unit price beside a different
// total, and a quantity above one, are left to the readings above.
function subtotalReading(line: ExtractedInvoiceLine, pretax: PretaxSubtotal | undefined): LinePriceReading | undefined {
  if (!pretax || line.hasDiscount === true || isChargeRowDescription(line.description)) return undefined;
  if (line.quantity != null && line.quantity !== 1) return undefined;
  const total = line.totalPrice ? chargeAmount(line.totalPrice) : undefined;
  if (total == null || Math.round(total * 100) !== pretax.amountDueCents) return undefined;
  const unitCost = line.unitCost?.trim() ? parseExtractedUnitCost(line.unitCost) : undefined;
  if (line.unitCost?.trim() && (unitCost == null || Math.round(unitCost * 100) !== pretax.amountDueCents)) return undefined;
  return { kind: 'subtotal', cents: pretax.cents };
}

// The only priced row prints a total that already contains the header tax: its amount, tax, and total print as
// separate figures and OCR took the total. With no printed pre-tax figure to point at, the only evidence is the math,
// so the reading is the price less the header tax, and the caller's reconcile check decides whether it holds.
function taxInclusiveReading(line: ExtractedInvoiceLine, tax: TaxInclusiveContext | undefined): LinePriceReading | undefined {
  if (!tax || line.hasDiscount === true || isChargeRowDescription(line.description)) return undefined;
  if (line.quantity != null && line.quantity !== 1) return undefined;
  const total = line.totalPrice ? chargeAmount(line.totalPrice) : undefined;
  if (total == null) return undefined;
  const totalCents = Math.round(total * 100);
  if (line.unitCost?.trim()) {
    const unitCost = parseExtractedUnitCost(line.unitCost);
    if (unitCost == null || Math.round(unitCost * 100) !== totalCents) return undefined;
  }
  const cents = totalCents - tax.taxCents;
  if (cents <= 0) return undefined;
  // A printed line total is either the row total itself (a Subtotal column that includes tax) or the pre-tax amount;
  // any other figure means the document's own numbers disagree with this reading.
  if (tax.printedSubtotalCents != null && tax.printedSubtotalCents !== totalCents && tax.printedSubtotalCents !== cents) return undefined;
  return { kind: 'taxInclusive', cents };
}

function linePriceReading(line: ExtractedInvoiceLine, allowExtension: boolean, pretax?: PretaxSubtotal, taxInclusive?: TaxInclusiveContext): LinePriceReading | undefined {
  return singlePriceReading(line) ?? (allowExtension ? extensionReading(line) : undefined) ?? subtotalReading(line, pretax) ?? taxInclusiveReading(line, taxInclusive);
}

function describeSubtotalLines(lines: ExtractedInvoiceLine[], pretax: PretaxSubtotal): string {
  return lines
    .map(line => `"${printable(line.description)}" prints ${formatChargeDollars(chargeAmount(line.totalPrice) ?? 0)}, the amount due, as its price, but the invoice prints "${printable(pretax.label)}" ${formatChargeDollars(pretax.cents / 100)} and ${formatChargeDollars(pretax.taxCents / 100)} of tax`)
    .join('; ');
}

function subtotalNote(changed: ExtractedInvoiceLine[], pretax: PretaxSubtotal): string {
  return `${describeSubtotalLines(changed, pretax)}. Counted with that tax, the line overshoots the amount due, but the printed subtotal plus tax equals it, so the line total was set to ${formatChargeDollars(pretax.cents / 100)} and the tax is not counted twice.`;
}

function describeTaxInclusiveLines(lines: ExtractedInvoiceLine[], tax: TaxInclusiveContext): string {
  return lines
    .map(line => `"${printable(line.description)}" prints ${formatChargeDollars(chargeAmount(line.totalPrice) ?? 0)} as its total and the invoice also prints ${formatChargeDollars(tax.taxCents / 100)} of tax`)
    .join('; ');
}

// Nothing printed proves the row holds the tax: the reading rests on the amount due. The note names the other reading
// AP must rule out so it stays true even when the change is wrong.
function taxInclusiveNote(changed: ExtractedInvoiceLine[], tax: TaxInclusiveContext, readings: Map<ExtractedInvoiceLine, number>): string {
  const cents = changed.length ? readings.get(changed[0]) ?? 0 : 0;
  const printed = formatChargeDollars(chargeAmount(changed[0]?.totalPrice) ?? 0);
  return `${describeTaxInclusiveLines(changed, tax)}. Counted with that tax, the line overshoots the amount due, but taking the tax out of the line makes the line plus the tax equal it, so the line total was set to ${formatChargeDollars(cents / 100)} (the amount before tax) and the tax is not counted twice. If the invoice's amount due does not include this tax, set the line back to ${printed} and check the amount due.`;
}

function describeSinglePriceLines(lines: ExtractedInvoiceLine[]): string {
  return lines
    .map(line => {
      const price = chargeAmount(line.totalPrice) ?? 0;
      return `"${printable(line.description)}" prints quantity ${line.quantity} and one price of ${formatChargeDollars(price)}`;
    })
    .join('; ');
}

function describeExtensionLines(lines: ExtractedInvoiceLine[], readings: Map<ExtractedInvoiceLine, number>): string {
  return lines
    .map(line => {
      const unitCost = parseExtractedUnitCost(line.unitCost ?? '') ?? 0;
      const total = chargeAmount(line.totalPrice) ?? 0;
      const product = (readings.get(line) ?? 0) / 100;
      return `"${printable(line.description)}" prints quantity ${line.quantity} at ${formatChargeDollars(unitCost)} (${formatChargeDollars(product)}) but a line total of ${formatChargeDollars(total)}`;
    })
    .join('; ');
}

function singlePriceNote(changed: ExtractedInvoiceLine[]): string {
  const many = changed.length > 1;
  return `${describeSinglePriceLines(changed)}. Read as ${many ? 'line totals' : 'a line total'}, the lines do not add up to the amount due, but reading ${many ? 'those prices' : 'that price'} as ${many ? 'unit prices' : 'a unit price'} does, so the line ${many ? 'totals were' : 'total was'} set to quantity x price.`;
}

function extensionNote(changed: ExtractedInvoiceLine[], readings: Map<ExtractedInvoiceLine, number>): string {
  const many = changed.length > 1;
  return `${describeExtensionLines(changed, readings)}. With the printed ${many ? 'line totals' : 'line total'}, the lines do not add up to the amount due, but with quantity x unit price they do, so the line ${many ? 'totals were' : 'total was'} set to quantity x unit price.`;
}

/** A printed pre-tax subtotal that, with header freight and tax, adds up to the amount due. */
export interface PretaxSubtotal {
  label: string;
  cents: number;
  taxCents: number;
  amountDueCents: number;
}

/** The header tax a single priced line may already contain. */
export interface TaxInclusiveContext {
  taxCents: number;
  /** The total OCR read for the line table, when one is printed; a printed total that fits neither reading argues against it. */
  printedSubtotalCents?: number;
}

export interface LinePriceReadingOptions {
  /** Set when a single priced line may be the tax-inclusive total of an invoice that prints its subtotal and tax. */
  pretaxSubtotal?: PretaxSubtotal;
  /** Set when a single priced line may be a row total that already contains the header tax, with no printed pre-tax figure. */
  taxInclusive?: TaxInclusiveContext;
  /**
   * Whether a line whose printed total differs from quantity x unit price may take the product as its total.
   * Callers turn it off when a deposit, prior payment, or balance due is printed, because the lines then
   * legitimately exceed the amount due and a coincidental match proves nothing.
   */
  allowExtension?: boolean;
}

/**
 * Two readings of a line whose quantity and prices disagree with the amount due:
 * - A line that prints a quantity and one price may print that price per unit, with the line total
 *   left off. OCR then reads it as the line total (unit cost null), and the line submits amount-only
 *   at the unit price. The line total becomes quantity x price.
 * - A line that prints a quantity, a unit price, and a line total that is not their product (OCR took
 *   the tax-inclusive amount due as the total). The line total becomes quantity x unit price.
 * Either reading is taken only when the lines as read do not reconcile with the amount due and the
 * reading does. `reconciles` is the caller's check against the amount due; the search takes a reading
 * only when exactly one set of lines reconciles, so an ambiguous or unreconcilable invoice keeps its
 * mismatch flag.
 */
export function reinterpretSinglePriceLines(
  lines: ExtractedInvoiceLine[],
  reconciles: (candidate: ExtractedInvoiceLine[]) => boolean,
  options: LinePriceReadingOptions = {}
): SinglePriceReinterpretation {
  const unchanged: SinglePriceReinterpretation = { lines };
  const allowExtension = options.allowExtension ?? true;
  const pretax = lines.length === 1 ? options.pretaxSubtotal : undefined;
  const taxInclusive = lines.length === 1 ? options.taxInclusive : undefined;
  const eligible = lines.flatMap((line, index) => {
    const reading = linePriceReading(line, allowExtension, pretax, taxInclusive);
    return reading == null ? [] : [{ index, reading }];
  });
  // Quantity x unit price rows share the cap with single-price rows, so too many of them must not switch off the
  // single-price reading, which has always worked on its own.
  if (eligible.length > SINGLE_PRICE_MAX_ELIGIBLE_LINES && allowExtension) {
    return reinterpretSinglePriceLines(lines, reconciles, { ...options, allowExtension: false });
  }
  if (eligible.length === 0 || eligible.length > SINGLE_PRICE_MAX_ELIGIBLE_LINES) return unchanged;
  if (reconciles(lines)) return unchanged;

  const apply = (mask: number): ExtractedInvoiceLine[] => {
    const chosen = new Map(eligible.filter((_, bit) => mask & (1 << bit)).map(entry => [entry.index, entry.reading]));
    return lines.map((line, index) => {
      const reading = chosen.get(index);
      if (reading == null) return line;
      const totalPrice = formatChargeDollars(reading.cents / 100);
      if (reading.kind === 'unitPrice') return { ...line, unitCost: line.totalPrice, totalPrice };
      if (reading.kind === 'subtotal' || reading.kind === 'taxInclusive') return { ...line, totalPrice, ...(line.unitCost?.trim() && { unitCost: totalPrice }) };
      return { ...line, totalPrice };
    });
  };
  const matches: number[] = [];
  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    if (reconciles(apply(mask))) matches.push(mask);
  }
  if (matches.length !== 1) return unchanged;

  const reinterpreted = apply(matches[0]);
  const changedEntries = eligible.filter((_, bit) => matches[0] & (1 << bit));
  const ofKind = (kind: LinePriceReadingKind) => changedEntries.filter(entry => entry.reading.kind === kind).map(entry => lines[entry.index]);
  const singlePrice = ofKind('unitPrice');
  const extension = ofKind('extension');
  const subtotal = ofKind('subtotal');
  const taxIncluded = ofKind('taxInclusive');
  const products = new Map(changedEntries.map(entry => [lines[entry.index], entry.reading.cents]));
  return {
    lines: reinterpreted,
    note: [
      ...(singlePrice.length ? [singlePriceNote(singlePrice)] : []),
      ...(extension.length ? [extensionNote(extension, products)] : []),
      ...(subtotal.length && pretax ? [subtotalNote(subtotal, pretax)] : []),
      ...(taxIncluded.length && taxInclusive ? [taxInclusiveNote(taxIncluded, taxInclusive, products)] : []),
    ].join(' '),
  };
}

export interface SinglePriceChargeContext {
  amountDue?: string | null;
  /** Header freight and tax as resolveHeaderChargeAmounts returned them, before any restore or added charge. */
  freight?: string;
  tax?: string;
  taxLabel?: string | null;
  freightCleared: boolean;
  taxCleared: boolean;
  chargeWithheld?: boolean;
  /** False when the caller will not place totals-block charges (a printed row was dropped), so one cannot close the gap. */
  summaryChargesPlaceable: boolean;
  printedTaxCharges?: PrintedCharge[] | null;
  printedSummaryCharges?: PrintedSummaryCharge[] | null;
  /** A deposit, prior payment, or balance due is printed, so a line total is not replaced by quantity x unit price. */
  settlementPrinted?: boolean;
  /** The pre-tax total the document prints for its line rows (`Before taxes`), as OCR read it. */
  lineSubtotal?: { label: string; amount: string } | null;
}

// The printed subtotal counts only when it is labeled, no deposit, payment, or balance is printed, and it plus the
// header freight and tax (the main tax row and every printed tax-like row beside it) is exactly the amount due, so
// it cannot be a subtotal that leaves a charge out or one that already contains the tax.
function pretaxSubtotalFor(context: SinglePriceChargeContext, lines: ExtractedInvoiceLine[]): PretaxSubtotal | undefined {
  const label = context.lineSubtotal?.label?.trim();
  if (!label || context.settlementPrinted) return undefined;
  const amountDue = chargeAmount(context.amountDue);
  const subtotal = chargeAmount(context.lineSubtotal?.amount);
  const tax = context.taxCleared ? undefined : chargeAmount(context.tax);
  if (amountDue == null || subtotal == null || tax == null || subtotal <= 0 || tax <= 0) return undefined;
  const freight = context.freightCleared ? 0 : chargeAmount(context.freight) ?? 0;
  const cents = Math.round(subtotal * 100);
  const headerTaxCents = Math.round(tax * 100);
  const amountDueCents = Math.round(amountDue * 100);
  const beforeTax = cents + Math.round(freight * 100);
  if (beforeTax + headerTaxCents === amountDueCents) return { label, cents, taxCents: headerTaxCents, amountDueCents };
  const additional = candidatesClosingGap(
    printedTaxCandidates({ charges: context.printedTaxCharges, lines, taxLabel: context.taxLabel, currentTaxCents: headerTaxCents }),
    amountDueCents - beforeTax - headerTaxCents
  );
  const taxCents = headerTaxCents + additional.reduce((total, candidate) => total + candidate.cents, 0);
  return additional.length && beforeTax + taxCents === amountDueCents ? { label, cents, taxCents, amountDueCents } : undefined;
}

// A use, consumer, or self-assessed tax is often one the customer pays on its own rather than a charge in the amount
// due, so it is not evidence that the row total contains it. "Sales and use tax" is the ordinary billed tax.
function isSelfAssessedTaxLabel(label: string | null | undefined): boolean {
  const text = label?.toLowerCase() ?? '';
  if (/\bconsumers?\b|\bself[\s-]*assess/.test(text)) return true;
  if (/\bsales\b/.test(text)) return false;
  return /\buse\s+tax(?:es)?\b/.test(text);
}

// A row total can hold the header tax only when the tax is printed and booked as header tax, and no deposit, payment,
// or balance is printed (the lines are then expected to differ from the amount due, so a match proves nothing).
function taxInclusiveFor(context: SinglePriceChargeContext): TaxInclusiveContext | undefined {
  if (context.settlementPrinted || context.taxCleared) return undefined;
  // Another printed tax row means the row total may hold both taxes while only one is the header tax, so the split
  // cannot be established from the math alone.
  if (context.printedTaxCharges?.length) return undefined;
  if (isSelfAssessedTaxLabel(context.taxLabel)) return undefined;
  const tax = chargeAmount(context.tax);
  if (tax == null || tax <= 0) return undefined;
  const subtotal = chargeAmount(context.lineSubtotal?.amount);
  return {
    taxCents: Math.round(tax * 100),
    ...(subtotal != null && subtotal > 0 && { printedSubtotalCents: Math.round(subtotal * 100) }),
  };
}

/** Whether the document or email prints a deposit, a payment already received, retainage, or a remaining balance. */
export function hasPrintedSettlement(result: {
  extractedPartialPayment: unknown;
  extractedPriorPayments: unknown[] | null | undefined;
  extractedRetainage?: PrintedRetainage | null;
  emailBalanceDue: unknown;
}): boolean {
  return Boolean(result.extractedPartialPayment || result.extractedPriorPayments?.length || hasPrintedRetainage(result.extractedRetainage) || result.emailBalanceDue);
}

/**
 * reinterpretSinglePriceLines against the same gap-closing steps create and enrich run next:
 * restored freight, duplicate freight and tax lines, printed tax-like charges, and totals-block
 * charges. A reading counts as reconciled only when none of those is still needed.
 */
export function reinterpretSinglePriceLinesForCharges(
  lines: ExtractedInvoiceLine[],
  context: SinglePriceChargeContext
): SinglePriceReinterpretation {
  if (context.chargeWithheld || chargeAmount(context.amountDue) == null) return { lines };
  const reconciles = (candidate: ExtractedInvoiceLine[]): boolean => {
    const restored = restoreClearedFreightFromRows(candidate, {
      amountDue: context.amountDue ?? undefined,
      tax: context.tax,
      freightCleared: context.freightCleared,
    });
    const freight = restored.freight ?? context.freight;
    const taxCharges = applyPrintedTaxCharges({
      charges: context.printedTaxCharges,
      amountDue: context.amountDue,
      lines: candidate,
      freight,
      tax: context.tax,
      taxLabel: context.taxLabel,
      taxCleared: context.taxCleared,
    });
    const { merchandiseLines } = splitFreightLines(candidate);
    const reconciliation = reconcileSubmittedCharges(
      merchandiseLines,
      { amountDue: context.amountDue, freight, tax: taxCharges.taxAmount },
      { allowSingleLineFreight: true, removeDuplicates: true }
    );
    if (!reconciliation.unreconciled) return true;
    if (!context.summaryChargesPlaceable) return false;
    return placeSummaryCharges({
      charges: context.printedSummaryCharges,
      amountDue: context.amountDue,
      lines: reconciliation.lines,
      freight,
      tax: taxCharges.taxAmount,
      freightCleared: context.freightCleared && restored.freight == null,
      taxCleared: taxCharges.taxCleared,
    }).lines.length > 0;
  };
  return reinterpretSinglePriceLines(lines, reconciles, {
    allowExtension: !context.settlementPrinted,
    pretaxSubtotal: pretaxSubtotalFor(context, lines),
    taxInclusive: taxInclusiveFor(context),
  });
}
