import { debug } from '@pga/logger';
import {
  formatChargeDollars,
  parseCanonicalChargeAmount,
  parseExtractedLineAmount,
  printable,
} from './invoice_lines.js';

/** The two figures of a bill laid out as previous balance + payments + new charges = balance due, as printed. */
export interface PrintedStatementBalances {
  previousBalance: string;
  newCharges: string;
}

/**
 * Set by code when the amount due was replaced by the current period's new charges because the bill carries a
 * previous balance forward. Never produced by a model.
 */
export interface StatementCarryForward {
  previousBalance: string;
  previousBalanceCents: number;
  /** The payments total as printed ("$0.00"), or null when the bill prints no payment row. */
  payments: string | null;
  paymentsCents: number;
  newCharges: string;
  newChargesCents: number;
  /** The balance due the document prints, which includes the previous balance. */
  printedBalanceDue: string;
}

interface PrintedRow {
  label?: string | null;
  amount: string;
}

export interface StatementBalanceInput {
  extractedAmountDue: string | null;
  extractedStatementBalances?: PrintedStatementBalances | null;
  extractedPriorPayments: PrintedRow[] | null;
  extractedPartialPayment: unknown;
  extractedRetainage: unknown;
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function money(cents: number): string {
  return formatChargeDollars(cents / 100);
}

function paymentsCents(rows: PrintedRow[] | null): number | undefined {
  let total = 0;
  for (const row of rows ?? []) {
    const amount = parseExtractedLineAmount(row.amount);
    if (amount == null) return undefined;
    total += toCents(Math.abs(amount));
  }
  return total;
}

/**
 * Books only the current period's new charges on a bill laid out as previous balance + payments + new charges =
 * balance due (phone, utility, and member statements alike), so the carried-forward balance is never paid twice and
 * AP has one bill per period. Detection is arithmetic only, never a supplier or a label: both figures must be
 * printed, the payments must be readable, and previous balance - payments + new charges must equal the printed
 * balance due to the cent. It applies only when the payments fall short of the previous balance. Payments that
 * match it leave a balance due that already equals the new charges, payments above it are an overpayment or credit,
 * and a deposit or retainage belongs to a different layout; each of those, and any figures that do not add up, are
 * returned unchanged.
 */
export function applyStatementCurrentCharges<T extends StatementBalanceInput>(result: T): T & { extractedStatementCarryForward?: StatementCarryForward | null } {
  const balances = result.extractedStatementBalances;
  if (!balances || result.extractedPartialPayment || result.extractedRetainage) return result;
  const previous = parseCanonicalChargeAmount(balances.previousBalance);
  const current = parseCanonicalChargeAmount(balances.newCharges);
  const due = parseCanonicalChargeAmount(result.extractedAmountDue);
  const paid = paymentsCents(result.extractedPriorPayments);
  if (previous == null || current == null || due == null || paid === undefined) return result;
  const previousCents = toCents(previous);
  const currentCents = toCents(current);
  if (previousCents <= 0 || currentCents <= 0 || paid >= previousCents) return result;
  if (previousCents - paid + currentCents !== toCents(due)) return result;

  const payments = result.extractedPriorPayments?.length ? money(paid) : null;
  const carryForward: StatementCarryForward = {
    previousBalance: balances.previousBalance.trim(),
    previousBalanceCents: previousCents,
    payments,
    paymentsCents: paid,
    newCharges: balances.newCharges.trim(),
    newChargesCents: currentCents,
    printedBalanceDue: (result.extractedAmountDue ?? '').trim(),
  };
  debug('Statement carry-forward: booking new charges only', carryForward);
  return {
    ...result,
    extractedAmountDue: balances.newCharges.trim(),
    // These payments settled the previous period, not this bill.
    extractedPriorPayments: null,
    extractedStatementCarryForward: carryForward,
  };
}

/** What a search of the supplier's earlier invoices found for the previous balance. */
export type PriorInvoiceLookup =
  | { status: 'found'; invoiceNumbers: string[] }
  | { status: 'none' }
  | { status: 'not_checked' };

export const PRIOR_INVOICE_LOOKUP_TIMEOUT_MS = 20_000;

/**
 * Looks for earlier invoices of the supplier whose total is the previous balance. The note is never worth the
 * invoice: a lookup that cannot run (no supplier, the default supplier), fails, or outlasts the time budget (the
 * Lambda also has to submit the invoice) reports `not_checked`.
 */
export async function lookupPriorInvoices(
  carry: StatementCarryForward,
  options: Parameters<typeof lookupInvoicesByTotal>[1]
): Promise<PriorInvoiceLookup> {
  return lookupInvoicesByTotal(carry.previousBalanceCents, options);
}

/** The same bounded, never-throwing search for any total, used by the previous-balance and statement-series notes. */
export async function lookupInvoicesByTotal(
  totalCents: number,
  options: {
    supplierWID: string | undefined;
    defaultSupplierWID?: string;
    find: (supplierWID: string, totalCents: number) => Promise<string[]>;
    timeoutMs?: number;
  }
): Promise<PriorInvoiceLookup> {
  const { supplierWID, defaultSupplierWID, find, timeoutMs = PRIOR_INVOICE_LOOKUP_TIMEOUT_MS } = options;
  if (!supplierWID || supplierWID === defaultSupplierWID) return { status: 'not_checked' };
  let timer: NodeJS.Timeout | undefined;
  try {
    const timedOut = new Promise<'timeout'>(resolve => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs);
    });
    const found = await Promise.race([find(supplierWID, totalCents), timedOut]);
    if (found === 'timeout') {
      debug('Earlier invoice lookup timed out', { timeoutMs });
      return { status: 'not_checked' };
    }
    const invoiceNumbers = [...new Set(found)];
    return invoiceNumbers.length ? { status: 'found', invoiceNumbers } : { status: 'none' };
  } catch (error) {
    debug('Earlier invoice lookup failed', error);
    return { status: 'not_checked' };
  } finally {
    clearTimeout(timer);
  }
}

const INVOICES_LISTED = 3;

/**
 * The Workday note: what was left off and why, and what the earlier-invoice search found. A match on supplier and
 * total is a lead for AP, not proof, so the note asks AP to confirm it. `supplierChanged` is set when a repair retry
 * saved the invoice under the default supplier, so the matches belong to the supplier first matched.
 */
export function statementCarryForwardNote(carry: StatementCarryForward, lookup: PriorInvoiceLookup, options: { supplierChanged?: boolean } = {}): string {
  const previous = money(carry.previousBalanceCents);
  const shortBy = carry.previousBalanceCents - carry.paymentsCents;
  const paymentText = carry.payments === null
    ? 'and no payment is shown against it'
    : `but the payments shown (${carry.payments}) do not cover it (${money(shortBy)} short)`;
  const head = `The document prints a previous balance of ${previous} ${paymentText}, so the previous balance was left off as prior-period charges and only the ${money(carry.newChargesCents)} of new charges was booked. The printed balance due of ${printable(carry.printedBalanceDue)} includes that previous balance.`;
  const who = options.supplierChanged ? 'the supplier first matched (this invoice was saved under the default supplier)' : 'this supplier';
  if (lookup.status === 'found') {
    const listed = lookup.invoiceNumbers.slice(0, INVOICES_LISTED).join(', ');
    const more = lookup.invoiceNumbers.length > INVOICES_LISTED ? `, and ${lookup.invoiceNumbers.length - INVOICES_LISTED} more` : '';
    return lookup.invoiceNumbers.length === 1
      ? `${head} ${listed} from ${who} has the same total (${previous}) and is probably the bill for that period; confirm it covers the previous balance.`
      : `${head} These invoices from ${who} each have a total of ${previous}: ${listed}${more}. Confirm which one, if any, covers the previous balance.`;
  }
  const ask = 'Ask the supplier for the missing statement or bill for that period.';
  return lookup.status === 'none'
    ? `${head} No earlier invoice from ${who} with a total of ${previous} was found in Workday, so the bill for that period may be missing. ${ask}`
    : `${head} Workday was not searched for an earlier invoice, so the bill for that period may be missing. ${ask}`;
}

export function formatStatementNotes(note: string | undefined): string {
  return note ? `\n\nPrevious balance: ${note}` : '';
}

/** Slack's Amount Due annotation. */
export function statementAmountDueNote(carry: StatementCarryForward): string {
  return `new charges only, ${money(carry.previousBalanceCents)} previous balance left off`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const EARLIER_INVOICE_WINDOW_DAYS = 150;

/** The invoice dates (YYYY-MM-DD) in which the bill for the previous period would sit: up to five months before this bill. */
export function earlierInvoiceWindow(invoiceDate: string | undefined, now: Date = new Date()): { onOrAfter: string; onOrBefore: string } {
  const parsed = invoiceDate ? new Date(invoiceDate) : undefined;
  const reference = parsed && !Number.isNaN(parsed.getTime()) ? parsed : now;
  const day = (date: Date) => date.toISOString().slice(0, 10);
  return { onOrAfter: day(new Date(reference.getTime() - EARLIER_INVOICE_WINDOW_DAYS * DAY_MS)), onOrBefore: day(reference) };
}

/** Searches for the earlier bill once per bill; undefined for a bill that carried no balance forward. */
export async function statementLookupFor(
  carry: StatementCarryForward | null | undefined,
  options: Parameters<typeof lookupPriorInvoices>[1]
): Promise<PriorInvoiceLookup | undefined> {
  return carry ? lookupPriorInvoices(carry, options) : undefined;
}

/** The Workday note block, rebuilt for each submit attempt so it follows the supplier Workday accepted. */
export function statementNotesFor(
  carry: StatementCarryForward | null | undefined,
  lookup: PriorInvoiceLookup | undefined,
  options: { supplierChanged?: boolean } = {}
): string {
  return carry && lookup ? formatStatementNotes(statementCarryForwardNote(carry, lookup, options)) : '';
}
