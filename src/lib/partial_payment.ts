import {
  chargeAmount,
  formatChargeDollars,
  isNoChargeAmount,
  normalizeLabel,
  parseCanonicalChargeAmount,
  parseExtractedLineAmount,
  printable,
  restatesHeaderTax,
  type ExtractedInvoiceLine,
} from './invoice_lines.js';
import { formatMoney } from './invoice_currency.js';
import type { PurchaseOrderLine } from './workday.js';
import { isRetainageHeldLabel } from './retainage_label.js';
import { printedExtraChargeCents, tieBalanceCharges, type BalanceChargeReading, type PrintedCharge, type PrintedSummaryCharge } from './header_charges.js';

export { isRetainageHeldLabel };

export interface PrintedAmount {
  label: string;
  amount: string;
}

export interface PrintedPartialPayment {
  label: string;
  /** The percentage as printed ("90%"), when the document prints one. */
  percent: string | null;
  amount: string;
}

const DEPOSIT_WORDS = new Set(['deposit', 'deposits', 'advance', 'down', 'downpayment', 'prepayment', 'installment', 'progress', 'partial']);
// Rows that report a payment already made or an amount still to come are not the amount this invoice bills.
export const NOT_BILLED_WORDS = new Set(['less', 'paid', 'applied', 'received', 'credit', 'credits', 'balance', 'remaining', 'previous', 'retainer', 'retainage', 'refund']);

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function centsDollars(cents: number, currency?: string): string {
  return formatMoney(cents / 100, currency);
}

function isDepositLabel(label: string): boolean {
  const tokens = (normalizeLabel(label) ?? '').split(' ').filter(Boolean);
  return tokens.some(token => DEPOSIT_WORDS.has(token)) && !tokens.some(token => NOT_BILLED_WORDS.has(token));
}

function printedPercent(raw: string | null | undefined): number | undefined {
  const match = raw?.match(/(\d+(?:\.\d+)?)\s*%/);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 && value < 100 ? value : undefined;
}

function formatPercent(percent: number): string {
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2).replace(/0+$/, '')}%`;
}

function lineTotalCents(line: ExtractedInvoiceLine): number | undefined {
  const amount = line.totalPrice ? parseExtractedLineAmount(line.totalPrice) : undefined;
  if (amount != null) return toCents(amount);
  // A row printed `N/C` or `Included` bills nothing; it does not make the printed total unreadable.
  return isNoChargeAmount(line.totalPrice) ? 0 : undefined;
}

/** Sum of the printed line totals in cents, or undefined when any row has no readable total. A no-charge row counts as $0. */
export function sumExtractedLineCents(lines: ExtractedInvoiceLine[]): number | undefined {
  if (lines.length === 0) return undefined;
  let total = 0;
  for (const line of lines) {
    const cents = lineTotalCents(line);
    if (cents == null) return undefined;
    total += cents;
  }
  return total;
}

/** The other charges in cents, leaving out a row that repeats the header tax: that money is already counted as tax. */
function otherChargesCents(charges: Array<{ label?: string | null; amount: string | null }> | null | undefined, taxLabel: string | null | undefined, taxCents: number): number {
  return (charges ?? []).reduce((total, charge) => {
    const cents = toCents(chargeAmount(charge.amount) ?? 0);
    return restatesHeaderTax(charge.label, cents, taxLabel, taxCents) ? total : total + cents;
  }, 0);
}

interface AmountDueGapInput {
  lines: ExtractedInvoiceLine[];
  amountDue?: string | null;
  freight?: string | null;
  tax?: string | null;
  otherCharges?: Array<{ label?: string | null; amount: string | null }> | null;
  taxLabel?: string | null;
  summaryCharges?: Array<{ amount: string | null }> | null;
  partialPayment?: unknown;
  priorPayments?: unknown[] | null;
  retainage?: PrintedRetainage | null;
  /**
   * Cents of unlined discounts and credits in the totals block (`summaryCreditCents`). Counted against the amount
   * due only when the rows overshoot it and the credit brings them back to it or below.
   */
  creditCents?: number;
}

/**
 * The amount due less the extracted rows, freight, and tax, in cents: positive when charges are missing, zero when
 * the rows reconcile. Undefined when a row total or the amount due is unreadable and for invoices that bill less
 * than their contract (a deposit, an advance, or payments already received), where the amount due is not the sum
 * of the rows.
 */
export function amountDueGapCents(input: AmountDueGapInput): number | undefined {
  if (input.partialPayment || input.priorPayments?.length || hasPrintedRetainage(input.retainage)) return undefined;
  const amountDue = chargeAmount(input.amountDue);
  const rows = sumExtractedLineCents(input.lines);
  if (amountDue == null || rows == null) return undefined;
  const taxCents = toCents(chargeAmount(input.tax) ?? 0);
  // An other-charge row that repeats the header tax is the same money, so it is not taken out a second time.
  const otherCents = otherChargesCents(input.otherCharges, input.taxLabel, taxCents);
  const gap = toCents(amountDue) - rows - toCents(chargeAmount(input.freight) ?? 0) - taxCents - otherCents;
  const credit = input.creditCents ?? 0;
  return gap < 0 && credit > 0 && gap + credit >= 0 ? gap + credit : gap;
}

/**
 * How far the extracted rows plus the printed freight and tax fall short of the amount due, in cents, or undefined
 * when they do not or the invoice cannot be checked this way. A shortfall that exactly equals a totals-block row is
 * that row's job, not a missing line's.
 */
export function amountDueShortfallCents(input: AmountDueGapInput): number | undefined {
  const gap = amountDueGapCents(input);
  if (gap == null || gap <= 0) return undefined;
  const summary = (input.summaryCharges ?? []).map(charge => toCents(chargeAmount(charge.amount) ?? 0)).filter(cents => cents !== 0);
  const explainedBySummary = new Set([...summary.map(Math.abs), summary.reduce((total, cents) => total + Math.abs(cents), 0), Math.abs(summary.reduce((total, cents) => total + cents, 0))]);
  return explainedBySummary.has(gap) ? undefined : gap;
}

/**
 * The amount-due gap for the review note: a gap that a totals-block row explains reads as zero, because that row is
 * placed as a line and the invoice then reconciles (the note must not claim rows were missed).
 */
export function reviewAmountDueGapCents(input: AmountDueGapInput): number | undefined {
  const gap = amountDueGapCents(input);
  return gap != null && gap > 0 && amountDueShortfallCents(input) === undefined ? 0 : gap;
}

/**
 * Cents of printed freight that the line-table subtotal already contains, or undefined when it does not. The
 * document's own arithmetic decides: a subtotal that, less any credits, plus tax and other charges equals the amount
 * due has no freight added on top, so the freight is inside it (SUPIN-472322: $48,102.66 - $8,866.66 + $2,354.16
 * = $41,590.16 with $2,000.00 freight inside the subtotal).
 */
export function subtotalFreightCents(input: {
  subtotal: PrintedAmount | null | undefined;
  amountDue?: string | null;
  freight?: string | null;
  tax?: string | null;
  taxLabel?: string | null;
  otherCharges?: Array<{ label?: string | null; amount: string | null }> | null;
  creditCents?: number;
}): number | undefined {
  const subtotal = parseCanonicalChargeAmount(input.subtotal?.amount);
  const amountDue = chargeAmount(input.amountDue);
  const freight = toCents(chargeAmount(input.freight) ?? 0);
  if (subtotal == null || amountDue == null || freight <= 0) return undefined;
  const taxCents = toCents(chargeAmount(input.tax) ?? 0);
  const inside = toCents(subtotal) + taxCents + otherChargesCents(input.otherCharges, input.taxLabel, taxCents);
  const credits = new Set([0, input.creditCents ?? 0]);
  const reaches = (total: number) => [...credits].some(credit => total - credit === toCents(amountDue));
  return !reaches(inside + freight) && reaches(inside) ? freight : undefined;
}

/**
 * How far the extracted rows fall short of the line-table total the document prints, in cents. Undefined when the
 * document prints no readable total, a row has no total, or the rows do not fall short. `freightCents` is freight
 * the printed total already contains (`subtotalFreightCents`), which is not a row.
 */
export function lineSubtotalShortfallCents(
  lines: ExtractedInvoiceLine[],
  subtotal: PrintedAmount | null | undefined,
  freightCents = 0
): number | undefined {
  const printed = parseCanonicalChargeAmount(subtotal?.amount);
  const summed = sumExtractedLineCents(lines);
  if (printed == null || summed == null) return undefined;
  const gap = toCents(printed) - freightCents - summed;
  return gap > 0 ? gap : undefined;
}

/**
 * What a missing-row second read did when its rows were not used: `rejected` returned the same rows and nothing new,
 * `inconclusive` added or changed rows without closing the gap, `not_lines` added a row that closes the amount-due gap
 * but is labeled like tax, a balance, a payment, or a finance charge, `failed` errored, and `skipped` never ran.
 */
export type SecondReadOutcome = 'rejected' | 'inconclusive' | 'not_lines' | 'failed' | 'skipped';

function describeLines(lines: ExtractedInvoiceLine[]): string {
  return lines.map(line => `"${printable(line.description)}"`).join(', ');
}

/**
 * A review sentence when the extracted rows do not add up to the printed line-table total. `dueGapCents` is
 * how far lines, freight, and tax are from the amount due (zero when they match; undefined when it is not a
 * meaningful check, as on a deposit invoice). A printed total can cover only part of the table (a rental
 * subtotal that leaves fuel out), so rows that match the amount due are not a problem and a shortfall is named
 * by the amount due, not by the printed total.
 */
export function lineSubtotalReviewNote(
  lines: ExtractedInvoiceLine[],
  subtotal: PrintedAmount | null | undefined,
  dueGapCents?: number,
  subtotalFreight = 0,
  secondRead?: SecondReadOutcome | null
): string | undefined {
  // A pay application's completed-to-date total is not a total of the table rows (they carry scheduled values), so there is nothing to compare.
  if (isCompletedToDateLabel(subtotal?.label)) return undefined;
  const printed = parseCanonicalChargeAmount(subtotal?.amount);
  const summed = sumExtractedLineCents(lines);
  if (printed == null || summed == null) return undefined;
  const printedCents = toCents(printed);
  if (printedCents === summed) return undefined;
  const label = printable(subtotal?.label) || 'line total';
  const rowsCents = printedCents - subtotalFreight;
  const gap = rowsCents - summed;
  const printedText = subtotalFreight > 0
    ? `${centsDollars(printedCents)} as "${label}", ${centsDollars(rowsCents)} without the ${centsDollars(subtotalFreight)} freight it includes`
    : `${centsDollars(printedCents)} as "${label}"`;
  const head = `The extracted lines total ${centsDollars(summed)}, but the document prints ${printedText}.`;
  // Rows, freight, and tax that already equal the amount due mean the printed total covers only part of the table.
  if (dueGapCents === 0 || gap === 0) return undefined;
  if (gap < 0) return `${head} Check for a row that was read twice or a charge that is not a line.`;
  if (dueGapCents != null && dueGapCents > 0 && dueGapCents !== gap) {
    return `${head} Lines, freight, and tax are ${centsDollars(dueGapCents)} short of the amount due, so charges that the document prints (for example delivery, pickup, or other rows) were probably not read.`;
  }
  const matching = lines.filter(line => {
    const cents = lineTotalCents(line);
    return cents != null && cents === gap;
  });
  if (matching.length) {
    return `${head} The ${centsDollars(gap)} difference equals ${describeLines(matching.slice(0, 3))}; check whether that row is printed more than once.`;
  }
  if (secondRead === 'rejected') {
    return `${head} A second read of the document found no row that makes up the ${centsDollars(gap)}, so the document's own totals may not agree (a section or summary total that is higher than its rows). Check the PDF; if no row carries the ${centsDollars(gap)}, it is not missing from the lines.`;
  }
  if (secondRead === 'not_lines') {
    return `${head} A second read returned a row that would make up the shortfall, but its label reads as tax, a balance, a payment, or a finance charge, so it was not added as a line. Check the PDF for what that row is.`;
  }
  const after = secondRead === 'skipped'
    ? ' A second read was skipped because the first read was slow.'
    : secondRead === 'inconclusive'
      ? ' A second read changed or added rows but did not make up the difference, so it was not used.'
      : '';
  return `${head} The ${centsDollars(gap)} difference may be a row that was not read.${after}`;
}

/**
 * A sentence for the line-subtotal review when the PO's own lines add up to the amount due: the supplier then billed
 * what the PO lists, and AP may need one invoice line per PO line rather than the supplier's printed rows. It only
 * names the match; the lines stay as extracted. Undefined when the PO's lines do not equal the amount due or the
 * invoice already has one line per PO line.
 */
export function poTotalReviewNote(
  poLines: PurchaseOrderLine[] | undefined,
  amountDue: string | null | undefined,
  rowCount: number
): string | undefined {
  const due = chargeAmount(amountDue);
  if (!poLines?.length || due == null || poLines.length === rowCount) return undefined;
  let total = 0;
  for (const line of poLines) {
    const cents = poLineAmountCents(line);
    if (cents == null) return undefined;
    total += cents;
  }
  if (total !== toCents(due)) return undefined;
  const lineText = poLines.length === 1 ? '1 line' : `${poLines.length} lines`;
  return `The PO's ${lineText} total ${centsDollars(total)}, which is the amount due, so the supplier may have billed what the PO lists rather than the ${rowCount} rows read from the PDF. The invoice lines were not changed to match the PO; AP may need to book one line per PO line.`;
}

export interface PartialPaymentPlan {
  applied: boolean;
  /** The single invoice line that replaces the printed lines. Present only when applied. */
  line?: ExtractedInvoiceLine;
  /** The PO lines to code and link the deposit line from. Present only when applied. */
  poLines?: PurchaseOrderLine[];
  /** Sentence for the Workday note. */
  note: string;
  /** What Slack shows under the Amount Due bullet, e.g. "90% deposit of $38,255.00". */
  amountDueNote?: string;
  /** Lines for the Slack Deposit section. */
  slackLines: string[];
  /** Prefix of the Workday note; "Deposit invoice" when absent. */
  noteLabel?: string;
  /**
   * Header Tax_Amount for a final-balance bill that carries tax. The single balance line is the amount due less this
   * tax, so the caller submits this amount instead of the header tax it read. Present only when applied. `settled` marks
   * a balance not larger than the printed taxes: the header tax is cleared, and the notes say the printed taxes were not billed.
   */
  headerTax?: { amount: string; breakdown: string; cleared?: boolean; settled?: boolean };
  /**
   * Set on a pay application booked as one lump-sum line because the document prints no contract sum. When several PO
   * lines are open, its PO line is the one the printed work lines are coded to, which only the line merge can say:
   * the caller runs `resolveLumpSumPoLine` before building the final lines.
   */
  lumpSum?: { itemizedLines: ExtractedInvoiceLine[] };
  /**
   * Set on a balance plan that was not applied only because several PO lines are for the balance amount. The caller
   * runs `resolveBalancePoLineTie`, which codes the printed lines and, when they all land on one of these (open) PO
   * lines, plans again with that line as `linkedPoLineId`.
   */
  poLineTie?: { candidateIds: string[]; reason: string };
}

function poLineAmountCents(line: PurchaseOrderLine): number | undefined {
  const extended = line.extendedAmount != null ? Number(line.extendedAmount) : undefined;
  if (extended != null && Number.isFinite(extended)) return toCents(extended);
  if (line.quantity != null && line.unitCost != null && Number.isFinite(line.quantity * line.unitCost)) {
    return toCents(line.quantity * line.unitCost);
  }
  return undefined;
}

type DepositPoSelection =
  | { status: 'no_po' }
  | { status: 'matched'; line: PurchaseOrderLine; consumed: boolean }
  | { status: 'unmatched'; reason: string; ambiguous?: boolean };

/** The one PO line whose amount is the deposit. An open line wins over a consumed one with the same amount. */
export function selectDepositPoLine(poLines: PurchaseOrderLine[] | undefined, depositCents: number, currency?: string): DepositPoSelection {
  if (!poLines?.length) return { status: 'no_po' };
  const matching = poLines.filter(line => poLineAmountCents(line) === depositCents);
  const open = matching.filter(line => line.availableForInvoicing !== false);
  if (open.length === 1) return { status: 'matched', line: open[0], consumed: false };
  if (matching.length === 1) return { status: 'matched', line: matching[0], consumed: matching[0].availableForInvoicing === false };
  if (matching.length === 0) return { status: 'unmatched', reason: `no PO line is for ${centsDollars(depositCents, currency)}` };
  return { status: 'unmatched', reason: `several PO lines are for ${centsDollars(depositCents, currency)}`, ambiguous: true };
}

const FINAL_PAYMENT_WORDS = new Set(['final', 'remaining']);
const FINAL_PAYMENT_NOUNS = new Set(['payment', 'balance', 'invoice']);

/** A PO line description that reads as covering whatever is left to pay ("Final payment...", "Remaining balance..."). */
function isFinalPaymentLineLabel(label: string | undefined): boolean {
  const tokens = (normalizeLabel(label) ?? '').split(' ').filter(Boolean);
  return tokens.some(token => FINAL_PAYMENT_WORDS.has(token)) && tokens.some(token => FINAL_PAYMENT_NOUNS.has(token));
}

type BalancePoSelection =
  | { status: 'no_po' }
  | { status: 'matched'; line: PurchaseOrderLine; consumed: boolean; exact: boolean; described: boolean; linked?: boolean }
  | { status: 'unmatched'; reason: string; ambiguous?: boolean };

/** The PO lines (with an ID to pin to) whose amount is exactly the given cents. */
function tiedPoLines(poLines: PurchaseOrderLine[] | undefined, cents: number): PurchaseOrderLine[] {
  return (poLines ?? []).filter(line => line.purchaseOrderLineId && poLineAmountCents(line) === cents);
}

/**
 * The PO line that covers a remaining balance that is smaller than the PO line (the PO's one line for the full
 * contract, used after earlier deposits, is often larger than what is left to bill). An exact-amount match
 * (`selectDepositPoLine`'s rule) wins first and keeps its messages. When `allowNonExactMatch` is false (AP has
 * not confirmed this trigger for a non-exact match — currently every trigger but printed deposits reconciling
 * the gap), that exact-match result is the only thing this returns.
 *
 * Several PO lines for exactly the balance (monthly retainer lines, say) are a tie that the amount cannot break.
 * Given `linkedPoLineId`, the PO line the printed line was already matched to, the tie goes to that line when it is
 * one of the tied lines and still open; otherwise the tie is returned unmatched as before. Like the non-exact match,
 * the tie-break is only for the trigger AP confirmed (`allowNonExactMatch`: printed payments that reconcile the
 * gap); an email-only balance signal keeps the tie unmatched.
 *
 * Short of an exact match, there is at most one other candidate to consider: the one PO line described as a
 * final or remaining payment, or the PO's only line when none is described that way. Two or more lines described
 * as a final or remaining payment are always left unmatched for AP to pick between, regardless of their amounts
 * (covering, short, or unreadable) or whether one is consumed, because the description — not the amount — is
 * what makes a line a plausible candidate at all, and we cannot tell which one the invoice is paying off. The
 * sole remaining candidate is matched only when its amount is at least the balance and it is not already fully
 * invoiced or closed (unlike the deposit rule, a non-exact match never takes a consumed line, because the final
 * invoice line would then be coded from it but not linked to it — see `markConsumedPoLineReferences` — and the
 * overage note's "booked on this line" would be false). A candidate smaller than the balance, one whose amount
 * cannot be read, or one that is consumed is left unmatched rather than guessed at.
 */
export function selectBalancePoLine(poLines: PurchaseOrderLine[] | undefined, balanceCents: number, allowNonExactMatch = true, currency?: string, linkedPoLineId?: string): BalancePoSelection {
  if (!poLines?.length) return { status: 'no_po' };

  const exact = selectDepositPoLine(poLines, balanceCents, currency);
  if (exact.status === 'matched') return { ...exact, exact: true, described: false };
  if (exact.status === 'unmatched' && exact.ambiguous) {
    const linked = linkedPoLineId && allowNonExactMatch ? tiedPoLines(poLines, balanceCents).find(line => line.purchaseOrderLineId === linkedPoLineId) : undefined;
    return linked && linked.availableForInvoicing !== false ? { status: 'matched', line: linked, consumed: false, exact: true, described: false, linked: true } : exact;
  }
  if (!allowNonExactMatch) return exact;

  const described = poLines.filter(line => isFinalPaymentLineLabel(line.description));
  if (described.length > 1) {
    return { status: 'unmatched', reason: `${described.length} PO lines could be the remaining-balance line; check which one applies` };
  }
  const candidate = described[0] ?? (poLines.length === 1 ? poLines[0] : undefined);
  if (!candidate) return exact;
  const cents = poLineAmountCents(candidate);
  if (cents == null) return exact;
  if (cents < balanceCents) {
    return {
      status: 'unmatched',
      reason: `the PO's final-payment line is only ${centsDollars(cents, currency)}, less than the ${centsDollars(balanceCents, currency)} amount due`,
    };
  }
  if (candidate.availableForInvoicing === false) {
    return { status: 'unmatched', reason: "the PO's final-payment line is already fully invoiced or closed" };
  }
  return { status: 'matched', line: candidate, consumed: false, exact: cents === balanceCents, described: described.length === 1 };
}

export interface PartialPaymentInput {
  /** ISO code of the document's currency, for the amounts in notes and descriptions; USD when absent. */
  currency?: string;
  partialPayment: PrintedPartialPayment | null | undefined;
  lineSubtotal: PrintedAmount | null | undefined;
  amountDue: string | null | undefined;
  freightAmount?: string | null;
  taxAmount?: string | null;
  /** The extracted merchandise rows, used only when the document prints no line-table total. */
  lines: ExtractedInvoiceLine[];
  /** The PO's lines after availability marking, or undefined when no PO line is used. */
  poLines: PurchaseOrderLine[] | undefined;
}

function notApplied(reason: string, label: string): PartialPaymentPlan {
  return {
    applied: false,
    note: `"${label}" looks like a deposit or partial payment, but ${reason}, so the printed lines were submitted unchanged. The submitted lines may not match the amount due; check before approving.`,
    slackLines: [`Deposit or partial payment not applied: ${reason}.`],
  };
}

/**
 * A deposit or advance-payment invoice prints its lines and a contract total, then a smaller amount due. The
 * submitted invoice must bill the amount due, so the printed lines are replaced by one line for that printed
 * amount. Nothing is computed from the percentage, which is only a cross-check. Returns undefined when the
 * document prints no deposit row.
 */
export function planPartialPayment(input: PartialPaymentInput): PartialPaymentPlan | undefined {
  const money = (cents: number) => centsDollars(cents, input.currency);
  const printed = input.partialPayment;
  if (!printed || !isDepositLabel(printed.label)) return undefined;

  const label = printable(printed.label);
  const depositAmount = parseCanonicalChargeAmount(printed.amount);
  const amountDue = parseCanonicalChargeAmount(input.amountDue);
  if (depositAmount == null) return notApplied('the deposit amount is not a readable amount', label);
  if (amountDue == null) return notApplied('the amount due is not a readable amount', label);
  const depositCents = toCents(depositAmount);
  if (depositCents !== toCents(amountDue)) {
    return notApplied(`the printed deposit ${money(depositCents)} is not the amount due ${money(toCents(amountDue))}`, label);
  }
  const freight = parseCanonicalChargeAmount(input.freightAmount) ?? 0;
  const tax = parseCanonicalChargeAmount(input.taxAmount) ?? 0;
  // AP does not pay tax on a deposit; it is paid with the balance invoice, so a printed tax needs a person to say
  // whether the amount due includes it.
  if (tax > 0) return notApplied('a tax amount is printed, and AP does not pay tax on a deposit (it is paid with the balance invoice), so check whether the amount due includes it', label);
  if (freight > 0) return notApplied('freight is also printed', label);

  const printedBase = parseCanonicalChargeAmount(input.lineSubtotal?.amount);
  const baseCents = printedBase != null ? toCents(printedBase) : sumExtractedLineCents(input.lines);
  if (baseCents == null) return notApplied('the document prints no contract total to compare it with', label);
  if (baseCents <= depositCents) return notApplied(`the deposit ${money(depositCents)} is not less than the contract total ${money(baseCents)}`, label);

  const percent = printedPercent(printed.percent);
  if (percent != null) {
    const expected = Math.round(baseCents * percent / 100);
    if (Math.abs(expected - depositCents) > 1) {
      return notApplied(`${formatPercent(percent)} of ${money(baseCents)} is ${money(expected)}, not the printed ${money(depositCents)}`, label);
    }
  }

  const selection = selectDepositPoLine(input.poLines, depositCents, input.currency);
  if (selection.status === 'unmatched') return notApplied(selection.reason, label);

  const depositText = money(depositCents);
  const baseText = money(baseCents);
  const share = percent != null ? `${formatPercent(percent)} of ${baseText}` : `part of ${baseText}`;
  const description = `${label} (${share})`;
  const lineCount = input.lines.length;
  const consumedNote = selection.status === 'matched' && selection.consumed
    ? ` The PO line for this amount is already fully invoiced or closed; check whether this deposit was billed before approving.`
    : '';
  const lineText = lineCount > 0 ? ` (${lineCount} printed line${lineCount === 1 ? '' : 's'})` : '';
  // Machine-read by the line parsers (which accept a plain $ prefix only), so it is never currency-formatted.
  const amount = formatChargeDollars(depositCents / 100);
  return {
    applied: true,
    line: { description, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1 },
    ...(selection.status === 'matched' ? { poLines: [selection.line] } : {}),
    note: `"${label}" ${depositText} is ${share} for the contract total${lineText}. The invoice bills the deposit, so it was submitted as one ${depositText} line instead of the printed lines. The full line list is below and on the attached PDF.${consumedNote}`,
    amountDueNote: `${percent != null ? `${formatPercent(percent)} deposit` : 'deposit'} of ${baseText}`,
    slackLines: [
      `${label}: ${depositText} is ${share}. Submitted as one deposit line, not the printed lines.`,
      ...(consumedNote ? [`The PO line for this amount is already fully invoiced or closed; check whether this deposit was billed before approving.`] : []),
    ],
  };
}

export interface PrintedPriorPayment {
  label: string;
  amount: string;
}

export interface PrintedRetainage {
  label: string;
  /** The percentage as printed ("10%"), when the document prints one. */
  percent: string | null;
  amount: string;
}

export interface BalanceInvoiceInput {
  /** ISO code of the document's currency, for the amounts in notes and descriptions; USD when absent. */
  currency?: string;
  /** Payments or deposits the document shows as already received. */
  priorPayments: PrintedPriorPayment[] | null | undefined;
  /** Retainage a construction pay application holds back from the contract total to date. */
  retainage?: PrintedRetainage | null;
  /** The remaining balance the email asks AP to pay, as the matching pass quoted it. */
  emailBalanceDue: { amount: string; phrase: string; reason?: string | null } | null | undefined;
  lineSubtotal: PrintedAmount | null | undefined;
  amountDue: string | null | undefined;
  freightAmount?: string | null;
  taxAmount?: string | null;
  /** The lines that would be submitted if no balance line replaced them. */
  lines: ExtractedInvoiceLine[];
  /** The PO's lines after availability marking, or undefined when no PO line is used. */
  poLines: PurchaseOrderLine[] | undefined;
  /** Priced totals-block rows (an administrative or service charge, a fee, a credit), which count toward the balance arithmetic. */
  summaryCharges?: PrintedSummaryCharge[] | null;
  /** Printed rows beside the main tax (a mixed beverage tax, a city tax), which count toward the balance arithmetic and join header tax. */
  otherCharges?: PrintedCharge[] | null;
  taxLabel?: string | null;
  /** The header tax was printed as zero or cleared, so none is counted. */
  taxCleared?: boolean;
  /** The invoice bills payroll cost (or payroll tax was moved onto lines): header tax is not sales tax there, so the full-charge balance is not used. */
  payrollInvoice?: boolean;
  /** The PO line the printed lines were matched to, which breaks a tie between several PO lines for the balance (`resolveBalancePoLineTie`). */
  linkedPoLineId?: string;
  /** Freight a draft being updated would keep (its saved header freight, else its freight rows); a settled balance books none, so any is refused. */
  savedFreightAmount?: number;
  /** Why the balance remains, copied from the email and already checked against it (`verifiedBalanceReason`); used only when a settled balance is booked. */
  balanceReason?: string | null;
}

const BALANCE_NOTE_LABEL = 'Balance invoice';
const PAY_APPLICATION_NOTE_LABEL = 'Pay application';

function balanceNotApplied(reason: string, payApplication = false): PartialPaymentPlan {
  if (payApplication) {
    return {
      applied: false,
      noteLabel: PAY_APPLICATION_NOTE_LABEL,
      note: `This looks like a construction pay application, but ${reason}, so the printed lines were submitted unchanged. The submitted lines may not match the current payment due; check before approving.`,
      slackLines: [`Pay application not applied: ${reason}.`],
    };
  }
  return {
    applied: false,
    noteLabel: BALANCE_NOTE_LABEL,
    note: `This looks like a remaining-balance invoice, but ${reason}, so the printed lines were submitted unchanged. The submitted lines may not match the amount due; check before approving.`,
    slackLines: [`Remaining-balance invoice not applied: ${reason}.`],
  };
}

/** Not applied because of the PO line: a tie between several PO lines for the amount is left for `resolveBalancePoLineTie`. */
function balancePoLineNotApplied(selection: { reason: string; ambiguous?: boolean }, poLines: PurchaseOrderLine[] | undefined, cents: number, allowTieBreak: boolean): PartialPaymentPlan {
  const plan = balanceNotApplied(selection.reason);
  if (!selection.ambiguous || !allowTieBreak) return plan;
  const candidateIds = tiedPoLines(poLines, cents).flatMap(line => (line.purchaseOrderLineId ? [line.purchaseOrderLineId] : []));
  return candidateIds.length > 1 ? { ...plan, poLineTie: { candidateIds, reason: selection.reason } } : plan;
}

/** A tie-resolved balance line is pinned to its PO line, so a failed or empty second merge cannot leave it with no PO link. */
function pinnedLink(selection: BalancePoSelection): { pinnedPurchaseOrderLineId?: string } {
  return selection.status === 'matched' && selection.linked && selection.line.purchaseOrderLineId ? { pinnedPurchaseOrderLineId: selection.line.purchaseOrderLineId } : {};
}

/** What the note and Slack say when the PO line came from the line the printed lines matched, not from the amount alone. */
function linkedPoLineClause(selection: BalancePoSelection, tiedReason: string, printedLineCount: number): string {
  if (selection.status !== 'matched' || !selection.linked) return '';
  return ` ${sentenceCase(tiedReason)}, so the PO line the ${printedLineCount === 1 ? 'printed line was' : 'printed lines were'} matched to ("${printable(selection.line.description) || selection.line.purchaseOrderLineId}") was picked for the balance line.`;
}

/**
 * The printed payment rows in cents, or undefined when there are none or any amount is unreadable. A $0.00 row
 * makes a plain balance invoice unreadable (as on main); on a pay application it counts as none.
 */
function priorPaymentCents(payments: PrintedPriorPayment[] | null | undefined, zeroRowIsNone = false): number | undefined {
  if (!payments?.length) return undefined;
  let total = 0;
  for (const payment of payments) {
    const amount = parseExtractedLineAmount(payment.amount);
    if (amount == null || (amount === 0 && !zeroRowIsNone)) return undefined;
    total += toCents(Math.abs(amount));
  }
  return total > 0 ? total : undefined;
}

// A whole printed amount (`$61,250.00`, `€61,250.00`, `61,250.00 EUR`, `(61,250.00)`, `61250.00-`), not text that merely contains digits.
// European separators (`61.250,00`) stay unreadable: the amount parser would read them as 61.25.
const CURRENCY = String.raw`(?:C\$|A\$|CN¥|[$€£¥]|USD|EUR|GBP|CAD|AUD|CHF|JPY|CNY)`;
const WHOLE_AMOUNT = new RegExp(String.raw`^\(?\s*[-\u2212]?\s*(?:${CURRENCY}\s*)?[-\u2212]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*(?:${CURRENCY})?\s*\)?\s*-?$`);

function readPrintedAmount(raw: string | null | undefined): number | undefined {
  const text = raw?.trim();
  return text && WHOLE_AMOUNT.test(text) ? parseExtractedLineAmount(text) : undefined;
}

/** A pay application's base line: "Total Completed and Stored to Date" (G702 line 4). */
function isCompletedToDateLabel(label: string | null | undefined): boolean {
  const tokens = (normalizeLabel(label) ?? '').split(' ');
  return tokens.includes('completed') && tokens.includes('stored') && tokens.includes('date');
}

/** Whether the document prints a readable amount, even $0.00, on a row labeled as retainage held: it is a pay application. */
export function hasPrintedRetainage(retainage: PrintedRetainage | null | undefined): boolean {
  const cents = retainageCents(retainage);
  return cents != null && !Number.isNaN(cents) && isRetainageHeldLabel(retainage?.label);
}

/** The printed retainage in cents (0 for a printed $0.00), or undefined when none is printed. NaN when it is printed but unreadable. */
function retainageCents(retainage: PrintedRetainage | null | undefined): number | undefined {
  if (!retainage?.amount) return undefined;
  const amount = readPrintedAmount(retainage.amount);
  if (amount == null) return Number.NaN;
  return toCents(Math.abs(amount));
}

/**
 * The PO line a pay application's current payment is coded to. A line equal to the payment wins (the deposit rule);
 * a pay application is normally billed against one PO line for the whole contract, so a single open line equal to
 * the printed base (the work completed to date, or the contract sum when that is the base), or a PO with only one
 * line that covers that total (what has been billed through this application), is also used. The PO data has no
 * remaining-amount field, so covering the total is the check. Anything else leaves the line unpinned for the merge
 * to code, and the note says so.
 */
function selectPayApplicationPoLine(poLines: PurchaseOrderLine[] | undefined, dueCents: number, baseCents: number, currency?: string): DepositPoSelection | { status: 'unpinned'; reason: string } {
  const exact = selectDepositPoLine(poLines, dueCents, currency);
  if (exact.status !== 'unmatched') return exact;
  const lines = poLines ?? [];
  const baseLines = lines.filter(line => poLineAmountCents(line) === baseCents && line.availableForInvoicing !== false);
  if (baseLines.length === 1) return { status: 'matched', line: baseLines[0], consumed: false };
  const onlyLineCents = lines.length === 1 ? poLineAmountCents(lines[0]) : undefined;
  if (onlyLineCents != null && onlyLineCents >= baseCents) return { status: 'matched', line: lines[0], consumed: lines[0].availableForInvoicing === false };
  return { status: 'unpinned', reason: `${exact.reason}, and no open PO line can be picked for the ${centsDollars(baseCents, currency)} total to date (an only line must cover it), so the PO line was left to the line merge` };
}

type LumpSumPoSelection =
  | { status: 'no_po' }
  | { status: 'matched'; line: PurchaseOrderLine; consumed: boolean }
  | { status: 'unpinned'; reason: string }
  | { status: 'from_itemized' };

/**
 * The PO line for a pay application's lump-sum line. A line equal to the amount due wins, then the PO's only line when
 * it covers the amount (an Intercom note that names a line has already narrowed the PO to it). With several lines the
 * work lines' own coding decides (`resolveLumpSumPoLine`), so the lump sum lands on the line they would have used.
 */
function selectLumpSumPoLine(poLines: PurchaseOrderLine[] | undefined, dueCents: number, currency?: string): LumpSumPoSelection {
  const exact = selectDepositPoLine(poLines, dueCents, currency);
  if (exact.status === 'no_po') return exact;
  if (exact.status === 'matched') return exact;
  const lines = poLines ?? [];
  if (lines.length > 1) return { status: 'from_itemized' };
  const onlyCents = poLineAmountCents(lines[0]);
  if (onlyCents != null && onlyCents >= dueCents) return { status: 'matched', line: lines[0], consumed: lines[0].availableForInvoicing === false };
  const lineText = onlyCents != null ? `the PO's only line is ${centsDollars(onlyCents, currency)}, less than` : "the PO's only line has no readable amount to compare with";
  return { status: 'unpinned', reason: `${lineText} the ${centsDollars(dueCents, currency)} current payment due, so the PO line was left to the line merge` };
}

/** The PO's only line when it is already fully invoiced or closed: a settled balance is coded from it without a link. */
function soleConsumedPoLine(poLines: PurchaseOrderLine[] | undefined): PurchaseOrderLine | undefined {
  return poLines?.length === 1 && poLines[0].availableForInvoicing === false && poLines[0].purchaseOrderLineId ? poLines[0] : undefined;
}

const BALANCE_REASON_LENGTH = 100;

function balanceReasonText(reason: string | null | undefined): string {
  const text = (reason ?? '').replace(/["\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/[.;:,]+$/, '');
  return text.length > BALANCE_REASON_LENGTH ? `${text.slice(0, BALANCE_REASON_LENGTH - 3)}...` : text;
}

function comparableText(text: string): string {
  return text.toLowerCase().replace(/[\u2018\u2019\u201c\u201d]/g, "'").replace(/\s+/g, ' ').trim();
}

/**
 * The reason the email gives for a remaining balance, only when it is words the email actually contains. A model
 * paraphrase, or a reason longer than a short phrase, is dropped so the line description never says something the
 * email did not.
 */
export function verifiedBalanceReason(reason: string | null | undefined, emailBody: string | null | undefined): string | undefined {
  const text = comparableText(reason ?? '');
  if (!text || text.length > 120 || !emailBody) return undefined;
  return comparableText(emailBody).includes(text) ? balanceReasonText(reason) || undefined : undefined;
}

function sentenceCase(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

const LUMP_SUM_ROWS_LISTED = 20;
const BREAKDOWN_LABEL_LENGTH = 160;

/** A work line's description for the breakdown: one line, no quotes or control characters, long enough to keep a full row name. */
function breakdownLabel(description: string | null | undefined): string {
  const text = (description ?? '').replace(/["\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return text.length > BREAKDOWN_LABEL_LENGTH ? `${text.slice(0, BREAKDOWN_LABEL_LENGTH - 3)}...` : text;
}

function paymentsText(payments: PrintedPriorPayment[] | null | undefined): string {
  return payments?.length === 1 ? `"${printable(payments[0].label)}"` : 'the previous payments';
}

/** "less X" for a deduction row, without repeating the word when the printed label already starts with it. */
function lessWord(quotedLabel: string): string {
  return /^"\s*less\b/i.test(quotedLabel) ? 'after' : 'less';
}

/** When other charges or taxes are printed, how the payments figure comes out with every one of them counted. */
function allChargesClause(input: BalanceInvoiceInput, contractCents: number, paidCents: number, dueCents: number, money: (cents: number) => string): string {
  const freightCents = toCents(parseCanonicalChargeAmount(input.freightAmount) ?? 0);
  const headerTaxCents = input.taxCleared ? 0 : toCents(parseCanonicalChargeAmount(input.taxAmount) ?? 0);
  const extra = printedExtraChargeCents({
    summaryCharges: input.summaryCharges,
    otherCharges: input.otherCharges,
    lines: input.lines,
    taxLabel: input.taxLabel,
    headerTaxCents,
    freightCents,
  });
  const extrasCents = extra.chargeCents + extra.extraTaxCents + freightCents + headerTaxCents;
  if (extrasCents === 0) return '';
  const counted = contractCents + extrasCents - paidCents;
  return `; counting every printed charge and tax (${money(extrasCents)} beyond the contract total) as well leaves ${money(counted)}${counted === dueCents ? '' : ', which is not the amount due either'}`;
}

interface BalanceOverage {
  note: string;
  slack: string[];
}

/**
 * The note about a selected PO line that is larger than the amount booked on it. For a line described as a final or
 * remaining payment, that is expected: it was sized for the full remaining contract before this invoice's own
 * deposits were netted off, so AP follows up with the PO owner about the PO itself. The sole-line fallback carries
 * no such description, so the note only states the overage: an undescribed PO line can read larger for other
 * reasons (for example a deposit already billed against the same line), and telling AP to chase the PO owner for
 * "the difference" would assume a cause the code has not checked.
 */
function balanceOverage(selection: BalancePoSelection, bookedCents: number, bookedText: string, money: (cents: number) => string): BalanceOverage {
  const line = selection.status === 'matched' && !selection.exact ? selection.line : undefined;
  const lineCents = line ? poLineAmountCents(line) : undefined;
  const overageCents = lineCents != null ? lineCents - bookedCents : 0;
  if (!line || overageCents <= 0) return { note: '', slack: [] };
  const lineText = `the PO's "${printable(line.description) || 'final payment'}" line (${money(lineCents as number)})`;
  const described = selection.status === 'matched' && selection.described;
  return {
    note: ` The invoice was booked for ${bookedText} on ${lineText}, ${money(overageCents)} under that line${described ? '; AP should follow up with the PO owner about the difference.' : '.'}`,
    slack: [`Booked ${bookedText} on ${lineText}, ${money(overageCents)} under that line.`],
  };
}

function describeBalanceRows(rows: Array<{ label: string; cents: number }>, money: (cents: number) => string): string {
  return rows.map(row => `${row.cents < 0 ? '-' : '+'} "${printable(row.label)}" ${money(Math.abs(row.cents))}`).join(' ');
}

/**
 * A final bill whose printed charges and taxes, less the payments already received, equal the amount due to the cent
 * (the line subtotal + an administrative or service charge + sales tax + a mixed beverage tax - payments = amount
 * due). AP's rule (confirmed for SUPIN-479211): book one balance line for the amount due less all taxes and header
 * freight, put every tax in header Tax_Amount, and say in the line description which payments were already received.
 * Undefined when the figures do not tie this way, so the older balance rules and the amount check still apply.
 */
function planFullChargeBalance(input: BalanceInvoiceInput, dueCents: number): PartialPaymentPlan | undefined {
  if (input.payrollInvoice) return undefined;
  if (retainageCents(input.retainage) != null || isCompletedToDateLabel(input.lineSubtotal?.label)) return undefined;
  const paidCents = priorPaymentCents(input.priorPayments);
  if (paidCents == null) return undefined;

  const printedBase = parseCanonicalChargeAmount(input.lineSubtotal?.amount);
  const linesCents = sumExtractedLineCents(input.lines);
  const baseCents = printedBase != null ? toCents(printedBase) : linesCents;
  if (baseCents == null || baseCents <= 0) return undefined;
  // Payments that alone reconcile the subtotal to the amount due are the original rule's case.
  if (baseCents - paidCents === dueCents) return undefined;

  const freightCents = toCents(parseCanonicalChargeAmount(input.freightAmount) ?? 0);
  const headerTaxCents = input.taxCleared ? 0 : toCents(parseCanonicalChargeAmount(input.taxAmount) ?? 0);
  // Lines, freight, and tax as printed already equal the amount due, so there is nothing to correct.
  if ((linesCents ?? baseCents) + freightCents + headerTaxCents === dueCents) return undefined;

  const tie = tieBalanceCharges({
    summaryCharges: input.summaryCharges,
    otherCharges: input.otherCharges,
    lines: input.lines,
    taxLabel: input.taxLabel,
    headerTaxCents,
    freightCents,
    needCents: dueCents + paidCents - baseCents - freightCents - headerTaxCents,
  });
  const money = (cents: number) => centsDollars(cents, input.currency);
  if (tie.status === 'ambiguous') {
    return balanceNotApplied(`${tie.rows} can be read as a charge or as a credit, and both readings make the printed charges, taxes, and payments equal the amount due ${money(dueCents)}`);
  }
  if (tie.status !== 'tied') return undefined;

  const reading: BalanceChargeReading = tie.reading;
  const taxCents = headerTaxCents + reading.extraTaxCents;
  if (taxCents < 0) return undefined;
  // An amount due that is not more than the printed taxes is what is left of a bill the earlier payments already settled,
  // so the whole amount due is booked with no header tax: subtracting the tax would leave nothing to book.
  const settled = dueCents - taxCents - freightCents <= 0;
  if (settled) {
    if (freightCents > 0) {
      return balanceNotApplied(`the amount due ${money(dueCents)} less ${money(taxCents)} tax and ${money(freightCents)} freight leaves nothing to book as the balance line, and header freight is not cleared automatically`);
    }
    const savedFreightCents = toCents(input.savedFreightAmount ?? 0);
    if (savedFreightCents !== 0) {
      const kind = savedFreightCents < 0 ? 'a freight credit of' : '';
      return balanceNotApplied(`the invoice being updated already carries ${kind ? `${kind} ${money(-savedFreightCents)}` : `${money(savedFreightCents)} of freight`}, which would stay on the draft against the ${money(dueCents)} amount due`);
    }
    const emailDueCents = parseCanonicalChargeAmount(input.emailBalanceDue?.amount);
    if (emailDueCents != null && toCents(emailDueCents) !== dueCents) {
      return balanceNotApplied(`the email calls ${money(toCents(emailDueCents))} the remaining balance, not the amount due ${money(dueCents)}`);
    }
  }
  const lineCents = settled ? dueCents : dueCents - taxCents - freightCents;

  const printedSelection = selectBalancePoLine(input.poLines, lineCents, true, input.currency, input.linkedPoLineId);
  const consumedOnlyLine = settled && printedSelection.status === 'unmatched' ? soleConsumedPoLine(input.poLines) : undefined;
  if (printedSelection.status === 'unmatched' && !consumedOnlyLine) return balancePoLineNotApplied(printedSelection, input.poLines, lineCents, true);
  const selection: BalancePoSelection = consumedOnlyLine
    ? { status: 'matched', line: consumedOnlyLine, consumed: true, exact: false, described: false }
    : printedSelection;
  const settledOnConsumedLine = settled && selection.status === 'matched' && selection.consumed;

  const label = printable(input.lineSubtotal?.label) || printable(input.lines[0]?.description) || 'Charges';
  const dueText = money(dueCents);
  const lineText = money(lineCents);
  const paidText = money(paidCents);
  const chargesCents = baseCents + reading.chargeCents;
  const totalCents = chargesCents + freightCents + taxCents;
  const lineCount = input.lines.length;
  const printedLines = lineCount > 0 ? ` (${lineCount} printed line${lineCount === 1 ? '' : 's'})` : '';
  const printedTax = headerTaxCents > 0 ? `${input.taxLabel ? `"${printable(input.taxLabel)}" ` : ''}${formatChargeDollars(headerTaxCents / 100)}` : undefined;
  const taxBreakdown = [printedTax, ...reading.taxRows.map(row => `"${printable(row.label)}" ${formatChargeDollars(row.cents / 100)}`)].filter(Boolean).join(' + ');
  const chargeRowsText = reading.chargeRows.length ? ` ${describeBalanceRows(reading.chargeRows, money)}` : '';
  // Taxes can net to zero (a refund cancels the printed tax); the header tax is then cleared rather than left as printed.
  const taxPrinted = taxCents > 0 || headerTaxCents > 0 || reading.taxRows.length > 0;
  const taxText = taxPrinted ? `${money(taxCents)}${taxBreakdown ? ` (${taxBreakdown})` : ''}` : undefined;
  const freightText = freightCents > 0 ? money(freightCents) : undefined;
  const componentText = [`"${label}" ${money(baseCents)}${chargeRowsText}`, ...(freightText ? [`freight ${freightText}`] : []), ...(taxText ? [`taxes ${taxText}`] : [])].join(', ');
  const headerParts = [...(taxPrinted ? [`taxes ${money(taxCents)} in header tax`] : []), ...(freightText ? [`freight ${freightText} in header freight`] : [])];
  const description = `Final balance due after payments received of ${paidText} ("${label}" ${money(baseCents)}${chargeRowsText}${headerParts.length ? `; ${headerParts.join('; ')}` : ''})`;
  const overage = settledOnConsumedLine ? { note: '', slack: [] as string[] } : balanceOverage(selection, lineCents, lineText, money);
  const linkedClause = linkedPoLineClause(selection, `several PO lines are for ${lineText}`, input.lines.length);
  const consumedLineText = selection.status === 'matched' ? `"${printable(selection.line.description) || selection.line.purchaseOrderLineId}"` : '';
  const poLineNote = settledOnConsumedLine
    ? ` The PO line ${consumedLineText} is already fully invoiced or closed, so the balance line was coded from it and no new link to it was added; AP may need to follow up with the PO owner.`
    : `${selection.status === 'matched' && selection.consumed
      ? ' The PO line for this amount is already fully invoiced or closed; check whether this balance was billed before approving.'
      : ''}${linkedClause}`;
  const amount = formatChargeDollars(lineCents / 100);
  const pin = settledOnConsumedLine && selection.status === 'matched' && selection.line.purchaseOrderLineId
    ? { pinnedPurchaseOrderLineId: selection.line.purchaseOrderLineId }
    : pinnedLink(selection);
  const poLines = selection.status === 'matched' ? { poLines: [selection.line] } : {};

  if (settled) {
    const reason = balanceReasonText(input.balanceReason);
    const reasonClause = reason ? ` The email gives the reason as "${reason}".` : '';
    return {
      applied: true,
      noteLabel: BALANCE_NOTE_LABEL,
      line: { description: reason ? `Final balance - ${reason}` : 'Final balance', quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1, ...pin },
      ...poLines,
      headerTax: { amount: '0.00', breakdown: taxBreakdown, cleared: true, settled: true },
      note: `The printed charges and taxes (${componentText}) total ${money(totalCents)}, and ${paidText} was already paid, which leaves the ${dueText} amount due${printedLines}. The amount due is not more than the ${money(taxCents)} of printed taxes, so the invoice bills only the ${dueText} balance with no header tax or freight, instead of the printed lines and taxes. The printed taxes are not booked on this invoice. The full line list is below and on the attached PDF.${reasonClause}${poLineNote}${overage.note}`,
      amountDueNote: `final balance after ${paidText} paid`,
      slackLines: [
        `${componentText}: ${money(totalCents)} less ${paidText} already paid is the ${dueText} due. Submitted as a ${dueText} balance with no header tax (the ${money(taxCents)} of printed taxes is not billed), not the printed lines.`,
        ...(poLineNote ? [poLineNote.trim()] : []),
        ...overage.slack,
      ],
    };
  }

  const headerClause = [taxPrinted ? 'with all taxes in header Tax_Amount' : undefined, freightText ? 'and the freight in header Freight_Amount' : undefined].filter(Boolean).join(' ');
  return {
    applied: true,
    noteLabel: BALANCE_NOTE_LABEL,
    line: { description, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1, ...pin },
    ...poLines,
    ...(taxPrinted ? { headerTax: { amount: (taxCents / 100).toFixed(2), breakdown: taxBreakdown, ...(taxCents === 0 ? { cleared: true } : {}) } } : {}),
    note: `The printed charges and taxes (${componentText}) total ${money(totalCents)}, and ${paidText} was already paid, which leaves the ${dueText} amount due${printedLines}. The invoice bills the final balance, so it was submitted as one ${lineText} line (the amount due less ${[taxPrinted ? 'tax' : undefined, freightText ? 'freight' : undefined].filter(Boolean).join(' and ') || 'nothing'})${headerClause ? ` ${headerClause}` : ''} instead of the printed lines. No printed charge was dropped. The full line list is below and on the attached PDF.${poLineNote}${overage.note}`,
    amountDueNote: `final balance after ${paidText} paid`,
    slackLines: [
      `${componentText}: ${money(totalCents)} less ${paidText} already paid is the ${dueText} due. Submitted as one ${lineText} balance line${headerClause ? ` ${headerClause}` : ''}, not the printed lines.`,
      ...(poLineNote ? [poLineNote.trim()] : []),
      ...overage.slack,
    ],
  };
}

interface NoBaseFigures {
  dueCents: number;
  linesCents: number | undefined;
  retainedCents: number | undefined;
  paidCents: number | undefined;
}

/** Why a pay application that prints no contract sum or completed-to-date total is left as printed, with the arithmetic when retainage is printed. */
function noBaseReason(input: BalanceInvoiceInput, figures: NoBaseFigures): string {
  const money = (cents: number) => centsDollars(cents, input.currency);
  const base = 'the document prints no contract sum or completed-to-date total to reconcile the figures against';
  const { linesCents, retainedCents, paidCents, dueCents } = figures;
  if (linesCents == null || retainedCents == null) return base;
  const settledCents = retainedCents + (paidCents ?? 0);
  if (linesCents - settledCents === dueCents) return base;
  const parts = [`${money(retainedCents)} retainage`, ...(paidCents != null ? [`${money(paidCents)} in previous payments`] : [])];
  const count = input.lines.length;
  return `${base}, and the ${count} printed line${count === 1 ? '' : 's'} (${money(linesCents)}) less ${parts.join(' and ')} is ${money(linesCents - settledCents)}, not the current payment due ${money(dueCents)}`;
}

/**
 * A pay application that prints a retainage amount but no contract sum or completed-to-date total (SUPIN-479572). The
 * work lines less the printed retainage must equal the amount due to the cent: that arithmetic is what makes a line
 * sum a safe base. Then AP's rule applies: one lump-sum line for the payment due, with the work lines and the
 * retainage listed in the note. Undefined when it does not tie or when anything else is printed beside the lines
 * (previous payments, freight, tax, other charges), which keeps the lines as printed with the warning note.
 */
function planRetainageLumpSum(input: BalanceInvoiceInput, figures: NoBaseFigures): PartialPaymentPlan | undefined {
  const { dueCents, linesCents, retainedCents, paidCents } = figures;
  if (retainedCents == null || retainedCents <= 0 || linesCents == null || input.lines.length === 0) return undefined;
  if (paidCents != null || linesCents - retainedCents !== dueCents) return undefined;
  const freightCents = toCents(parseCanonicalChargeAmount(input.freightAmount) ?? 0);
  const headerTaxCents = input.taxCleared ? 0 : toCents(parseCanonicalChargeAmount(input.taxAmount) ?? 0);
  if (freightCents !== 0 || headerTaxCents !== 0) return undefined;
  const extra = printedExtraChargeCents({
    summaryCharges: input.summaryCharges,
    otherCharges: input.otherCharges,
    lines: input.lines,
    taxLabel: input.taxLabel,
    headerTaxCents,
    freightCents,
  });
  if (extra.chargeCents !== 0 || extra.extraTaxCents !== 0) return undefined;
  const pricedExtras = [...(input.summaryCharges ?? []), ...(input.otherCharges ?? [])].some(charge => toCents(chargeAmount(charge.amount) ?? 0) !== 0);
  if (pricedExtras) return undefined;

  const money = (cents: number) => centsDollars(cents, input.currency);
  const selection = selectLumpSumPoLine(input.poLines, dueCents, input.currency);
  const retainageLabel = printable(input.retainage?.label) || 'Retainage';
  const percent = printedPercent(input.retainage?.percent);
  const count = input.lines.length;
  const workText = `${count} work line${count === 1 ? '' : 's'}`;
  const linesText = money(linesCents);
  const retainedText = money(retainedCents);
  const dueText = money(dueCents);
  const percentCheck = percent != null && Math.abs(Math.round(linesCents * percent / 100) - retainedCents) > 1
    ? ` ${formatPercent(percent)} of ${linesText} is ${money(Math.round(linesCents * percent / 100))}, not the printed retainage ${retainedText}; check the retainage against the PDF.`
    : '';
  const listed = input.lines.slice(0, LUMP_SUM_ROWS_LISTED).map((line, index) => `${index + 1}. "${breakdownLabel(line.description)}" ${money(lineTotalCents(line) ?? 0)}`);
  const unlisted = input.lines.slice(LUMP_SUM_ROWS_LISTED);
  const moreRow = unlisted.length
    ? [`and ${unlisted.length} more work line${unlisted.length === 1 ? '' : 's'} totaling ${money(unlisted.reduce((total, line) => total + (lineTotalCents(line) ?? 0), 0))} (see the PDF)`]
    : [];
  const breakdown = ['Breakdown:', ...listed, ...moreRow, `"${retainageLabel}" -${retainedText}`, `Current payment due ${dueText}`].join('\n');
  const amount = formatChargeDollars(dueCents / 100);
  const poLineNote = selection.status === 'unpinned'
    ? ` ${sentenceCase(selection.reason)}; check the PO line coding before approving.`
    : selection.status === 'matched' && selection.consumed
      ? ' The PO line for this pay application is already fully invoiced or closed; check whether this pay application was billed before approving.'
      : '';
  return {
    applied: true,
    noteLabel: PAY_APPLICATION_NOTE_LABEL,
    line: {
      description: `Pay application - current payment due (${workText} ${linesText} less "${retainageLabel}" ${retainedText})`,
      quantity: 1,
      unitCost: amount,
      totalPrice: amount,
      hasDiscount: null,
      tableNumber: 1,
    },
    ...(selection.status === 'matched' ? { poLines: [selection.line] } : {}),
    ...(selection.status === 'from_itemized' ? { lumpSum: { itemizedLines: input.lines } } : {}),
    note: `The document prints no contract sum or completed-to-date total. Its ${workText} total ${linesText}, less "${retainageLabel}"${percent != null && !retainageLabel.includes('%') ? ` (${formatPercent(percent)})` : ''} ${retainedText} is ${dueText}, which is the current payment due. The invoice bills the current payment due, so it was submitted as one ${dueText} line instead of the ${workText}.${percentCheck}${poLineNote}\n${breakdown}`,
    amountDueNote: `pay application, ${linesText} work less retainage`,
    slackLines: [
      `${workText} ${linesText}, less ${retainedText} retainage, ${dueText} current payment due (no contract sum printed). Submitted as one pay-application line, not the printed lines.`,
      ...(poLineNote ? [poLineNote.trim()] : []),
    ],
  };
}

/** What the line merge returned for the work lines, as far as their PO line goes. */
interface CodedLine {
  purchaseOrderLineId?: string | null;
}

/**
 * Settles the PO line of a lump-sum pay application with several PO lines: the work lines are coded exactly as they
 * would have been, and when every one of them lands on the same PO line the lump-sum line is pinned to it. Work lines
 * that split across PO lines, or link to none, leave the PO line to the line merge with a warning in the note.
 */
export async function resolveLumpSumPoLine(
  plan: PartialPaymentPlan,
  poLines: PurchaseOrderLine[] | undefined,
  codeWorkLines: (lines: ExtractedInvoiceLine[], poLines: PurchaseOrderLine[]) => Promise<{ lines: CodedLine[] }>,
  currency?: string
): Promise<PartialPaymentPlan> {
  if (!plan.applied || !plan.lumpSum || !poLines?.length) return plan;
  const { lines } = await codeWorkLines(plan.lumpSum.itemizedLines, poLines);
  const ids = new Set(lines.flatMap(line => (line.purchaseOrderLineId ? [line.purchaseOrderLineId] : [])));
  const someUnlinked = lines.some(line => !line.purchaseOrderLineId);
  const only = ids.size === 1 && !someUnlinked ? [...ids][0] : null;
  const line = only ? poLines.find(candidate => candidate.purchaseOrderLineId === only) : undefined;
  const rest: PartialPaymentPlan = { ...plan };
  delete rest.lumpSum;
  const dueCents = toCents(parseCanonicalChargeAmount(plan.line?.totalPrice) ?? 0);
  const due = centsDollars(dueCents, currency);
  const lineCents = line ? poLineAmountCents(line) : undefined;
  if (line && lineCents != null && lineCents >= dueCents) {
    const consumed = line.availableForInvoicing === false;
    const consumedNote = consumed ? ' The PO line the work lines are coded to is already fully invoiced or closed; check whether this pay application was billed before approving.' : '';
    return {
      ...rest,
      poLines: [line],
      note: `${plan.note.replace('\nBreakdown:', `${consumedNote}\nBreakdown:`)}`,
      slackLines: [...plan.slackLines, ...(consumedNote ? [consumedNote.trim()] : [])],
    };
  }
  const reason = line
    ? `the PO line the work lines were coded to ${lineCents != null ? `is ${centsDollars(lineCents, currency)}, less than` : 'has no readable amount to compare with'} the ${due} line, so the PO line was left to the line merge`
    : ids.size > 1
      ? `the work lines were coded to several PO lines, so no single PO line could be picked for the ${due} line and it was left to the line merge`
      : ids.size === 1
        ? `some work lines were coded to a PO line and some to none, so no single PO line could be picked for the ${due} line and it was left to the line merge`
        : `the work lines were coded to no PO line, so no single PO line could be picked for the ${due} line and it was left to the line merge`;
  const warning = ` ${sentenceCase(reason)}; check the PO line coding before approving.`;
  return {
    ...rest,
    note: plan.note.replace('\nBreakdown:', `${warning}\nBreakdown:`),
    slackLines: [...plan.slackLines, warning.trim()],
  };
}

/**
 * A remaining-balance invoice prints the full contract or project total, but only what is left after earlier
 * payments is due. The submitted invoice must bill the amount due, so the printed lines are replaced by one line
 * for that printed amount, the way a deposit invoice is booked. It applies only when something other than the
 * gap itself says why the lines exceed the amount due: printed payments, and printed retainage on a construction
 * pay application, that account for the gap to the cent (contract total - retainage - payments = amount due), or
 * an email that calls the printed amount due the remaining balance. Returns undefined when there is no such
 * signal, or when the lines do not exceed the amount due.
 */
export function planBalanceInvoice(input: BalanceInvoiceInput): PartialPaymentPlan | undefined {
  const money = (cents: number) => centsDollars(cents, input.currency);
  const amountDue = parseCanonicalChargeAmount(input.amountDue);
  if (amountDue == null || amountDue <= 0) return undefined;
  const dueCents = toCents(amountDue);

  const fullChargePlan = planFullChargeBalance(input, dueCents);
  if (fullChargePlan) return fullChargePlan;

  const printedBase = parseCanonicalChargeAmount(input.lineSubtotal?.amount);
  const linesCents = sumExtractedLineCents(input.lines);
  const contractCents = printedBase != null ? toCents(printedBase) : linesCents;
  if (contractCents == null || contractCents < dueCents) return undefined;
  if (linesCents != null && linesCents <= dueCents) return undefined;

  const retainageRead = retainageCents(input.retainage);
  if (retainageRead != null && Number.isNaN(retainageRead)) {
    return balanceNotApplied(`the printed retainage "${printable(input.retainage?.amount)}" is not a readable amount, so the figures cannot be checked`, true);
  }
  const retainedCents = retainageRead;
  const payApplication = retainedCents != null || isCompletedToDateLabel(input.lineSubtotal?.label);
  const paidCents = priorPaymentCents(input.priorPayments, payApplication);
  if (retainedCents != null && !isRetainageHeldLabel(input.retainage?.label)) {
    return balanceNotApplied(`the printed row "${printable(input.retainage?.label)}" is not labeled as retainage held, so the figures cannot be checked`, true);
  }
  if (payApplication && input.priorPayments?.some(payment => readPrintedAmount(payment.amount) == null)) {
    return balanceNotApplied('a printed previous payment is not a readable amount, so the figures cannot be checked', true);
  }
  const settledCents = (paidCents ?? 0) + (retainedCents ?? 0);
  const settlementPrinted = paidCents != null || retainedCents != null;
  // A first application prints no previous certificates (or $0.00) and no retainage, so the completed total is the payment due.
  if (contractCents === dueCents && !(payApplication && settledCents === 0)) return undefined;
  // A pay application's lines can be one period's work, so its printed base (completed to date or contract sum) must be printed, not summed.
  if (payApplication && printedBase == null) {
    return planRetainageLumpSum(input, { dueCents, linesCents, retainedCents, paidCents }) ?? balanceNotApplied(noBaseReason(input, { dueCents, linesCents, retainedCents, paidCents }), true);
  }
  const paymentsExplainGap = (settlementPrinted || payApplication) && contractCents - settledCents === dueCents;
  const emailAmount = parseCanonicalChargeAmount(input.emailBalanceDue?.amount);
  // The email alone must sit beside a printed contract total; a line sum can read high for other reasons. On a pay application
  // it never stands in for the retainage arithmetic: figures that do not add up are a warning sign, not something an email settles.
  const emailSaysBalance = !payApplication && printedBase != null && Boolean(input.emailBalanceDue?.phrase?.trim()) && emailAmount != null && toCents(emailAmount) === dueCents;
  if (!paymentsExplainGap && !emailSaysBalance) {
    if (!settlementPrinted && !payApplication) return undefined;
    if (payApplication) {
      if (!settlementPrinted) {
        return balanceNotApplied(`the work completed to date ${money(contractCents)} is not the current payment due ${money(dueCents)}, and no previous payments were read`, true);
      }
      const parts = [...(retainedCents != null ? [`${money(retainedCents)} retainage`] : []), ...(paidCents != null ? [`${money(paidCents)} in previous payments`] : [])];
      return balanceNotApplied(`${isCompletedToDateLabel(input.lineSubtotal?.label) ? `the work completed to date ${money(contractCents)}` : `the ${money(contractCents)} contract total`} less ${parts.join(' and ')} is ${money(contractCents - settledCents)}, not the current payment due ${money(dueCents)}`, true);
    }
    return balanceNotApplied(`the printed payments total ${money(paidCents as number)}, which leaves ${money(contractCents - (paidCents as number))} of the ${money(contractCents)} contract total, not the amount due ${money(dueCents)}${allChargesClause(input, contractCents, paidCents as number, dueCents, money)}`);
  }

  const freight = parseCanonicalChargeAmount(input.freightAmount) ?? 0;
  const tax = parseCanonicalChargeAmount(input.taxAmount) ?? 0;
  if (tax > 0 || freight > 0) {
    return balanceNotApplied(
      payApplication
        ? 'tax or freight is also printed, and pay applications with header charges are not booked automatically'
        : 'tax or freight is also printed, and balance invoices with header charges are not booked automatically',
      payApplication
    );
  }

  // AP has confirmed a non-exact PO-line match only for the signal where printed deposits reconcile the
  // contract total to the amount due; an email-only balance signal keeps the older exact-match-only rule
  // until AP sees that case too. A pay application keeps its own PO-line rule (the whole-contract line a
  // pay application is normally billed against), not the non-exact final-payment match.
  const selection = payApplication
    ? selectPayApplicationPoLine(input.poLines, dueCents, contractCents, input.currency)
    : selectBalancePoLine(input.poLines, dueCents, paymentsExplainGap, input.currency, input.linkedPoLineId);
  if (selection.status === 'unmatched') return payApplication ? balanceNotApplied(selection.reason, true) : balancePoLineNotApplied(selection as { reason: string; ambiguous?: boolean }, input.poLines, dueCents, paymentsExplainGap);

  const label = printable(input.lineSubtotal?.label) || printable(input.lines[0]?.description) || 'Contract total';
  const dueText = money(dueCents);
  const contractText = money(contractCents);
  const lineCount = input.lines.length;
  const lineText = lineCount > 0 ? ` (${lineCount} printed line${lineCount === 1 ? '' : 's'})` : '';
  const amount = formatChargeDollars(dueCents / 100);
  const poLineNote = selection.status === 'unpinned'
    ? ` ${selection.reason.charAt(0).toUpperCase()}${selection.reason.slice(1)}; check the PO line coding before approving.`
    : selection.status === 'matched' && selection.consumed
      ? ` The PO line for this ${payApplication ? 'pay application' : 'amount'} is already fully invoiced or closed; check whether this ${payApplication ? 'pay application' : 'balance'} was billed before approving.`
      : '';
  const poLines = selection.status === 'matched' ? { poLines: [selection.line] } : {};
  const slackPoLines = poLineNote ? [poLineNote.trim()] : [];

  if (payApplication) {
    const retainageLabel = printable(input.retainage?.label) || 'Retainage';
    const percent = printedPercent(input.retainage?.percent);
    const percentText = percent != null ? ` (${formatPercent(percent)})` : '';
    const retainedText = retainedCents != null ? money(retainedCents) : undefined;
    const percentCheck = retainedCents != null && percent != null && Math.abs(Math.round(contractCents * percent / 100) - retainedCents) > 1
      ? ` ${formatPercent(percent)} of ${contractText} is ${money(Math.round(contractCents * percent / 100))}, not the printed retainage ${retainedText}; check the retainage against the PDF.`
      : '';
    const retainageClause = retainedText != null ? `, ${lessWord(`"${retainageLabel}"`)} "${retainageLabel}"${percentText} ${retainedText}` : '';
    const noPaymentsClause = input.priorPayments?.length ? `, and the printed previous payments total ${money(0)}` : ' and no previous payments are printed';
    const paidClause = paidCents != null ? `, ${lessWord(paymentsText(input.priorPayments))} ${paymentsText(input.priorPayments)} ${money(paidCents)}` : settledCents === 0 ? noPaymentsClause : '';
    const basis = `"${label}" is ${contractText}${retainageClause}${paidClause}, which leaves the ${dueText} current payment due${lineText}.${percentCheck}`;
    return {
      applied: true,
      noteLabel: PAY_APPLICATION_NOTE_LABEL,
      line: { description: `Pay application - current payment due (${label} ${contractText})`, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1 },
      ...poLines,
      note: `${basis} The invoice bills the current payment due, so it was submitted as one ${dueText} line instead of the printed lines. The full line list is below and on the attached PDF.${poLineNote}`,
      amountDueNote: `pay application, ${contractText} to date`,
      slackLines: [
        `${label}: ${contractText} to date${retainedText != null ? `, less ${retainedText} retainage` : ''}${paidCents != null ? `, less ${money(paidCents)} previous payments` : settledCents === 0 ? (input.priorPayments?.length ? `, previous payments ${money(0)}` : ', no previous payments') : ''}, ${dueText} current payment due. Submitted as one pay-application line, not the printed lines.`,
        ...slackPoLines,
      ],
    };
  }

  const basis = paymentsExplainGap
    ? `"${label}" is ${contractText}, and ${money(paidCents as number)} was already paid, which leaves the ${dueText} amount due${lineText}.`
    : `"${label}" is ${contractText} but the amount due is ${dueText}, and the email calls ${dueText} the remaining balance${lineText}. ${paidCents != null ? `The document prints ${money(paidCents)} in payments, which leaves ${money(contractCents - paidCents)}, not the amount due; check the payments against the PDF.` : 'The document prints no payments that account for the difference.'}`;
  // payApplication is false past this point, so `selection` is what selectBalancePoLine returned, not selectPayApplicationPoLine's shape.
  const balanceSelection = selection as BalancePoSelection;
  const overage = balanceOverage(balanceSelection, dueCents, dueText, money);
  const linkedClause = linkedPoLineClause(balanceSelection, `several PO lines are for ${dueText}`, input.lines.length);
  // The line says what it nets: the printed line (or the subtotal) less the payments and credits already received.
  const linkedDescription = balanceSelection.status === 'matched' && balanceSelection.linked && paymentsExplainGap
    ? `${printable(input.lines.length === 1 ? input.lines[0].description : undefined) || label}: ${contractText} less ${money(paidCents as number)} ${input.priorPayments?.length === 1 ? printable(input.priorPayments[0].label) || 'payments' : 'payments'}`
    : undefined;
  return {
    applied: true,
    noteLabel: BALANCE_NOTE_LABEL,
    line: { description: linkedDescription ?? `${label} (balance due of ${contractText})`, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1, ...pinnedLink(balanceSelection) },
    ...poLines,
    note: `${basis} The invoice bills the balance due, so it was submitted as one ${dueText} line instead of the printed lines. The full line list is below and on the attached PDF.${poLineNote}${linkedClause}${overage.note}`,
    amountDueNote: `remaining balance of ${contractText}`,
    slackLines: [
      `${label}: ${contractText} contract total, ${dueText} due${paymentsExplainGap ? ` after ${money(paidCents as number)} paid` : paidCents != null ? ` (remaining balance per the email; the PDF prints ${money(paidCents)} in payments, which does not match, so check them)` : ' (remaining balance per the email)'}. Submitted as one balance line, not the printed lines.`,
      ...slackPoLines,
      ...(linkedClause ? [linkedClause.trim()] : []),
      ...overage.slack,
    ],
  };
}

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_ALIASES = new Map<string, string>([
  ...MONTH_NAMES.map((month): [string, string] => [month, month]),
  ...MONTH_NAMES.map((month): [string, string] => [month.slice(0, 3), month]),
  ['sept', 'september'],
]);

function lineWords(text: string | null | undefined): Set<string> {
  return new Set((normalizeLabel(text) ?? '').split(' ').filter(word => word.length > 1));
}

/**
 * The months a description names, with abbreviations folded to the full name. "May" is also a verb, so in printed text
 * it counts only when it is capitalized and sits within two words of a number or another month ("May 2026", "April and
 * May"). A PO label is a short name, so a capitalized "MAY" there is the month. A month printed next to a year is
 * kept as "month year", also across a day or day range ("April 30, 2026", "April 1-30, 2026").
 */
function namedMonths(text: string | null | undefined, poLabel = false): Set<string> {
  const tokens = (text ?? '').match(/[A-Za-z0-9]+/g) ?? [];
  const months = new Set<string>();
  tokens.forEach((token, index) => {
    const month = MONTH_ALIASES.get(token.toLowerCase());
    if (!month) return;
    if (month === 'may' && !(poLabel && token[0] === token[0].toUpperCase())) {
      const nearby = tokens.slice(Math.max(0, index - 2), index + 3).filter((_, offset) => offset !== Math.min(index, 2));
      const capitalized = token[0] === token[0].toUpperCase();
      if (!capitalized || !nearby.some(other => /^\d+$/.test(other) || (other.toLowerCase() !== 'may' && MONTH_ALIASES.has(other.toLowerCase())))) return;
    }
    const isYear = (other: string | undefined): other is string => other !== undefined && /^20\d\d$/.test(other);
    // A day or a run of days ("30", "1-30") can sit between the month and its year.
    let next = index + 1;
    while (next <= index + 3 && /^\d{1,2}$/.test(tokens[next] ?? '')) next += 1;
    const year = [tokens[index + 1], tokens[next], tokens[index - 1]].find(isYear);
    months.add(year ? `${month} ${year}` : month);
  });
  return months;
}

/**
 * Whether the invoice's own text singles the coded PO line out from the other tied lines, consumed ones included. A
 * tied line is supported when the invoice names evidence for it that is not on every tied line. When the tied lines
 * are monthly, the evidence is the month the line and the invoice name (abbreviations folded, "may" the verb ignored),
 * so ordinary wording cannot back a line; otherwise it is a word of the line's description printed on an invoice line
 * (a word all tied lines share, like the contract name, says nothing). A month two lines share still counts for both.
 * The coded line must be the only supported one: a row that names two months, or a month that two lines share,
 * supports more than one line and the tie stays open, even when the other line is already invoiced. A merge asked for
 * the best match returns one line even when nothing tells the candidates apart, so a returned ID alone is not enough.
 * Dates are not used here: the extracted service date is only the last or end date of what is printed.
 */
function singlesOutTiedPoLine(linked: PurchaseOrderLine, tied: PurchaseOrderLine[], printedLines: ExtractedInvoiceLine[]): boolean {
  const labelMonths = tied.map(line => namedMonths(line.description, true));
  const monthly = labelMonths.some(months => months.size > 0);
  // A tied line whose period cannot be read could be the line the invoice bills, so the tie stays open.
  if (monthly && labelMonths.some(months => months.size === 0)) return false;
  const evidence = (text: string | null | undefined): Set<string> => (monthly ? namedMonths(text) : lineWords(text));
  const printedAll = [...new Set(printedLines.flatMap(line => [...evidence(line.description)]))];
  // Once the invoice gives a year for a month, a bare mention of that month adds nothing and must not match any year.
  const printedEvidence = monthly ? printedAll.filter(printed => printed.includes(' ') || !printedAll.some(other => other.startsWith(`${printed} `))) : printedAll;
  // A row naming several billed periods leaves the tie open even when only one of them has a tied PO line.
  // The same month in two explicit years is two billed periods; a bare month beside a dated one is one.
  if (monthly) {
    const years = new Map<string, Set<string>>();
    for (const printed of printedEvidence) {
      const [month, year] = printed.split(' ');
      years.set(month, (years.get(month) ?? new Set()).add(year ?? ''));
    }
    if (years.size > 1 || [...years.values()].some(set => [...set].filter(Boolean).length > 1)) return false;
  }
  const lineEvidence = monthly ? labelMonths : tied.map(line => lineWords(line.description));
  // A month with a year on both sides must agree on the year; a month without one matches that month in any year.
  const same = (a: string, b: string): boolean => {
    if (!monthly) return a === b;
    const [monthA, yearA] = a.split(' ');
    const [monthB, yearB] = b.split(' ');
    return monthA === monthB && (!yearA || !yearB || yearA === yearB);
  };
  // Monthly lines are supported by any matching month, undated labels included; counting only the words that tell lines
  // apart would drop an undated label that matches every dated one and let a dated line win by default.
  const supported = tied.filter((_line, index) => [...lineEvidence[index]].some(word => (
    printedEvidence.some(printed => same(printed, word)) && (monthly || lineEvidence.some(other => ![...other].some(candidate => same(candidate, word))))
  )));
  return supported.length === 1 && supported[0] === linked;
}

/**
 * Settles a remaining-balance plan that was not applied only because several PO lines are for the balance (monthly
 * retainer lines, say). The printed lines are coded exactly as they would have been, and when every one of them
 * lands on the same one of the tied PO lines, that line is still open, and something on the invoice singles it out, the plan is made again with that line as
 * the tie-break, so the one balance line is booked on the PO line the invoice line belongs to. Anything else (the
 * lines split across PO lines, link to none, land on a line that is not tied, or land on a consumed line) leaves the
 * plan not applied, with what the coding did added to the reason: the line is never guessed.
 */
export async function resolveBalancePoLineTie(
  plan: PartialPaymentPlan | undefined,
  input: BalanceInvoiceInput,
  codePrintedLines: (lines: ExtractedInvoiceLine[], poLines: PurchaseOrderLine[]) => Promise<{ lines: CodedLine[] }>,
  abortSignal?: AbortSignal
): Promise<PartialPaymentPlan | undefined> {
  if (!plan || plan.applied || !plan.poLineTie || !input.poLines?.length || input.lines.length === 0) return plan;
  const printed = input.lines.length === 1 ? 'the printed line' : 'the printed lines';
  const { poLineTie, ...rest } = plan;
  const unresolved = (why: string): PartialPaymentPlan => ({ ...rest, ...balanceNotApplied(`${poLineTie.reason}, and ${why}`) });

  let lines: CodedLine[];
  try {
    const coded = await codePrintedLines(input.lines, input.poLines);
    if (!Array.isArray(coded?.lines)) throw new Error('The coding pass returned no lines');
    lines = coded.lines;
  } catch (error) {
    // The deadline must still stop the invoice; any other failure of this optional pass only leaves the tie unresolved.
    if (abortSignal?.aborted) throw error;
    return unresolved(`${printed} could not be coded against the PO lines to break the tie`);
  }
  abortSignal?.throwIfAborted();
  // Each printed line must come back as exactly one coded line; a dropped or merged row leaves its PO line unknown.
  if (lines.length !== input.lines.length) {
    return unresolved(`${printed} did not come back as the same number of coded lines, so no PO line was picked`);
  }
  const ids = new Set(lines.flatMap(line => (line.purchaseOrderLineId ? [line.purchaseOrderLineId] : [])));
  const someUnlinked = lines.some(line => !line.purchaseOrderLineId);
  const only = ids.size === 1 && !someUnlinked ? [...ids][0] : undefined;
  const linked = only ? input.poLines.find(line => line.purchaseOrderLineId === only) : undefined;
  const tied = only != null && poLineTie.candidateIds.includes(only);
  if (linked && tied && linked.availableForInvoicing !== false && input.linkedPoLineId == null) {
    const tiedLines = input.poLines.filter(line => line.purchaseOrderLineId && poLineTie.candidateIds.includes(line.purchaseOrderLineId));
    if (!singlesOutTiedPoLine(linked, tiedLines, input.lines)) {
      return unresolved(`${printed} matched the PO line "${printable(linked.description) || linked.purchaseOrderLineId}", but nothing on the invoice (a distinguishing word in the description) singles it out from the other PO lines for that amount`);
    }
    return planBalanceInvoice({ ...input, linkedPoLineId: only }) ?? plan;
  }
  const why = !linked
    ? ids.size > 1
      ? `${printed} matched several PO lines, so none was picked`
      : ids.size === 1 && !someUnlinked
        ? `${printed} matched a PO line that is not on this PO`
        : ids.size === 1
          ? `${printed} matched a PO line only in part, so none was picked`
          : `${printed} matched no PO line`
    : !tied
      ? `${printed} matched the PO line "${printable(linked.description) || linked.purchaseOrderLineId}", which is not one of them`
      : `${printed} matched the PO line "${printable(linked.description) || linked.purchaseOrderLineId}", which is already fully invoiced or closed`;
  return unresolved(why);
}

export interface SecondReadRow {
  description: string;
  totalPrice: string | null;
}

const SECOND_READ_ROWS_LISTED = 5;

/** Tells AP that rows came from a second read of the document, so the lines are checked against the PDF. */
export function secondReadRowsNote(rows: SecondReadRow[] | null | undefined): string | undefined {
  if (!rows?.length) return undefined;
  const listed = rows.slice(0, SECOND_READ_ROWS_LISTED)
    .map(row => `"${printable(row.description)}"${row.totalPrice ? ` ${printable(row.totalPrice)}` : ''}`)
    .join(', ');
  const more = rows.length > SECOND_READ_ROWS_LISTED ? `, and ${rows.length - SECOND_READ_ROWS_LISTED} more` : '';
  return `A second read of the document added ${rows.length === 1 ? 'a row' : `${rows.length} rows`} the first read missed: ${listed}${more}. Check ${rows.length === 1 ? 'it' : 'them'} against the PDF.`;
}

export function formatPartialPaymentNotes(note: string | undefined, label = 'Deposit invoice'): string {
  return note ? `\n\n${label}: ${note}` : '';
}

export function formatLineSubtotalNotes(note: string | undefined): string {
  return note ? `\n\nLine subtotal review: ${note}` : '';
}
