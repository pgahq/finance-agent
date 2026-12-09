import { debug } from '@pga/logger';
import { getAiResponse } from './ai.js';
import { formatChargeDollars, parseCanonicalChargeAmount } from './invoice_lines.js';
import { toModelDocument } from './office_to_pdf.js';
import { defaultModel, getOcrModel } from './models.js';
import { lookupInvoicesByTotal, type PriorInvoiceLookup } from './statement_balance.js';
import { normalizePrintedDate } from '../prompts/invoice_ocr_prompt.js';
import {
  StatementSeriesSchema,
  statementSeriesPrompt,
  type StatementSeriesFigure,
  type StatementSeriesRead,
} from '../prompts/statement_series_prompt.js';

export interface SeriesPayment {
  label: string;
  date: string | null;
  amountCents: number;
}

export interface StatementFigures {
  fileName: string;
  /** YYYY-MM-DD. */
  statementDate: string;
  accountNumber: string | null;
  previousBalanceCents: number | null;
  payments: SeriesPayment[];
  newChargesCents: number | null;
  balanceDueCents: number;
  aging: { currentCents: number | null; days30Cents: number | null; days60Cents: number | null; days90PlusCents: number | null } | null;
}

export interface SettlingStatement {
  fileName: string;
  statementDate: string;
  /** Every payment row the later statement lists. */
  payments: SeriesPayment[];
  /** The part of those payments applied to this statement's charges. */
  appliedCents: number;
}

export interface PlannedStatement {
  fileName: string;
  statementDate: string;
  accountNumber: string | null;
  printedBalanceDueCents: number;
  /** The balance carried in from before this statement, 0 when none is printed. */
  previousBalanceCents: number;
  /** The payments this statement lists against the balance it carried in. */
  paymentsCents: number;
  /** The charges that arose in this statement's period. */
  newChargesCents: number;
  /** What is still owed from this period's charges once later statements' payments are applied oldest-first. */
  owedCents: number;
  settledBy: SettlingStatement[];
  /** The next statement's aging summary shows exactly the amount still owed from this statement. */
  agingCorroborated?: boolean;
}

export interface StatementSeriesContext {
  accountNumber: string | null;
  /** This invoice's position in `statements`, oldest first. */
  index: number;
  statements: PlannedStatement[];
}

export type StatementSeriesPlan =
  | { ok: true; statements: PlannedStatement[] }
  | { ok: false; reason: string };

function money(cents: number): string {
  return formatChargeDollars(cents / 100);
}

function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

function centsOf(raw: string | null | undefined): number | null | undefined {
  if (raw == null || !raw.trim()) return null;
  const parsed = parseCanonicalChargeAmount(raw);
  return parsed == null ? undefined : toCents(parsed);
}

/** The account in the form the series reads compare, claims and generated numbers use: letters and digits only, upper case. */
export function normalizeAccount(account: string | null | undefined): string | null {
  const normalized = (account ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  return normalized || null;
}

function monthDay(date: string): string {
  const [, month, day] = date.split('-');
  return `${Number(month)}/${Number(day)}`;
}

function longDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function describeStatementPeriod(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Converts one model read into figures; a statement whose figures cannot be read exactly is a problem, never a guess. */
function figuresFromRead(read: StatementSeriesRead, fileNames: string[]): { figures: StatementFigures[] } | { problem: string } {
  const figures: StatementFigures[] = [];
  for (let index = 0; index < fileNames.length; index++) {
    const fileName = fileNames[index];
    const entries = read.statements.filter((entry: StatementSeriesFigure) => entry.fileNumber === index + 1);
    if (entries.length !== 1) return { problem: `the read did not return exactly one entry for ${fileName}` };
    const entry = entries[0];
    const statementDate = normalizePrintedDate(entry.statementDate);
    if (!statementDate) return { problem: `the statement date of ${fileName} could not be read` };
    const balanceDue = centsOf(entry.balanceDue);
    if (balanceDue == null) return { problem: `the balance due of ${fileName} could not be read` };
    const previous = centsOf(entry.previousBalance);
    const charges = centsOf(entry.newCharges);
    if (previous === undefined) return { problem: `the previous balance of ${fileName} could not be read as an amount` };
    if (charges === undefined) return { problem: `the new charges of ${fileName} could not be read as an amount` };
    const payments: SeriesPayment[] = [];
    for (const payment of entry.payments) {
      const amount = centsOf(payment.amount);
      if (amount == null || amount <= 0) return { problem: `a payment amount on ${fileName} could not be read` };
      payments.push({ label: payment.label.trim(), date: normalizePrintedDate(payment.date), amountCents: amount });
    }
    const agingValues = [entry.agingCurrent, entry.aging30, entry.aging60, entry.aging90Plus].map(centsOf);
    if (agingValues.some((value) => value === undefined)) return { problem: `an aging amount on ${fileName} could not be read` };
    const aging = agingValues.some((value) => value != null)
      ? {
        currentCents: agingValues[0] ?? null,
        days30Cents: agingValues[1] ?? null,
        days60Cents: agingValues[2] ?? null,
        days90PlusCents: agingValues[3] ?? null,
      }
      : null;
    figures.push({
      fileName,
      statementDate,
      accountNumber: entry.accountNumber?.trim() || null,
      previousBalanceCents: previous,
      payments,
      newChargesCents: charges,
      balanceDueCents: balanceDue,
      aging,
    });
  }
  return { figures };
}

function sortedPaymentKey(payments: SeriesPayment[]): string {
  return payments.map((payment) => payment.amountCents).sort((a, b) => a - b).join(',');
}

function figuresAgree(a: StatementFigures, b: StatementFigures): string | undefined {
  if (a.statementDate !== b.statementDate) return `the statement date of ${a.fileName}`;
  if (normalizeAccount(a.accountNumber) !== normalizeAccount(b.accountNumber)) return `the account number of ${a.fileName}`;
  if ((a.previousBalanceCents ?? 0) !== (b.previousBalanceCents ?? 0)) return `the previous balance of ${a.fileName}`;
  if (a.newChargesCents !== b.newChargesCents) return `the new charges of ${a.fileName}`;
  if (a.balanceDueCents !== b.balanceDueCents) return `the balance due of ${a.fileName}`;
  if (sortedPaymentKey(a.payments) !== sortedPaymentKey(b.payments)) return `the payments of ${a.fileName}`;
  const agingKey = (figures: StatementFigures) => (figures.aging
    ? [figures.aging.currentCents, figures.aging.days30Cents, figures.aging.days60Cents, figures.aging.days90PlusCents].map((value) => value ?? 'none').join(',')
    : 'none');
  if (agingKey(a) !== agingKey(b)) return `the aging summary of ${a.fileName}`;
  return undefined;
}

export type StatementSeriesReadOutcome =
  | { status: 'agreed'; statements: StatementFigures[] }
  | { status: 'failed'; reason: string };

export interface SeriesDocument {
  fileName: string;
  contentType: string;
  buffer: Buffer;
}

async function readOnce(documents: SeriesDocument[], model: 'ocr' | 'matching', abortSignal?: AbortSignal): Promise<{ figures: StatementFigures[] } | { problem: string }> {
  const parts = await Promise.all(documents.map(async (original, index) => {
    const filename = `${index + 1}-${original.fileName}`;
    const doc = await toModelDocument(original);
    return doc
      ? { type: 'file' as const, data: doc.buffer, mediaType: doc.contentType, filename }
      : { type: 'text' as const, text: `${filename}: unreadable document (could not be opened)` };
  }));
  const fileList = documents.map((doc, index) => `${index + 1}. ${doc.fileName}`).join('\n');
  try {
    const response = await getAiResponse({
      prompt: statementSeriesPrompt,
      schema: StatementSeriesSchema,
      tools: {},
      abortSignal,
      model: model === 'ocr' ? getOcrModel() : defaultModel,
      temperature: null,
      messages: [{
        role: 'user',
        content: [{ type: 'text', text: `Read the figures of these ${documents.length} statements:\n${fileList}` }, ...parts],
      }],
    });
    const parsed = StatementSeriesSchema.safeParse(response);
    if (!parsed.success) {
      debug('Statement series read failed schema validation', { model, issues: parsed.error.issues });
      return { problem: 'a read returned an unexpected shape' };
    }
    return figuresFromRead(parsed.data, documents.map((doc) => doc.fileName));
  } catch (error) {
    if (abortSignal?.aborted) throw error;
    debug('Statement series read failed', { model, error });
    return { problem: 'a read failed' };
  }
}

/**
 * Two independent reads of the statements' figures must agree on every figure before they are used: a misread
 * balance or payment would book the wrong amount on each invoice of the series.
 */
export async function readStatementSeries(documents: SeriesDocument[], abortSignal?: AbortSignal): Promise<StatementSeriesReadOutcome> {
  const [first, second] = await Promise.all([readOnce(documents, 'ocr', abortSignal), readOnce(documents, 'matching', abortSignal)]);
  if ('problem' in first || 'problem' in second) {
    const problems = [first, second].flatMap((read) => ('problem' in read ? [read.problem] : []));
    return { status: 'failed', reason: `the statements could not be read reliably (${[...new Set(problems)].join('; ')})` };
  }
  for (let index = 0; index < first.figures.length; index++) {
    const disagreement = figuresAgree(first.figures[index], second.figures[index]);
    if (disagreement) {
      return { status: 'failed', reason: `two reads of the statements disagree on ${disagreement}` };
    }
  }
  debug('Statement series read', first.figures);
  return { status: 'agreed', statements: first.figures };
}

function agingContradiction(statement: StatementFigures, unpaidBeforeCents: number): string | undefined {
  const aging = statement.aging;
  if (!aging) return undefined;
  const buckets = [aging.currentCents, aging.days30Cents, aging.days60Cents, aging.days90PlusCents];
  if (buckets.some((value) => value == null)) return undefined;
  const label = `the ${longDate(statement.statementDate)} statement`;
  const total = buckets.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (total !== statement.balanceDueCents) {
    return `the aging summary of ${label} totals ${money(total)}, not its balance due ${money(statement.balanceDueCents)}`;
  }
  const pastDue = (aging.days30Cents ?? 0) + (aging.days60Cents ?? 0) + (aging.days90PlusCents ?? 0);
  if (pastDue !== unpaidBeforeCents) {
    return `the aging summary of ${label} shows ${money(pastDue)} past due, but the payments it lists leave ${money(unpaidBeforeCents)} unpaid from earlier statements`;
  }
  return undefined;
}

/**
 * What is still owed from each statement's own charges. Every statement must reconcile (previous balance - payments +
 * new charges = balance due), each statement's previous balance must be the one before it's balance due, and payments
 * apply oldest-first. Anything that does not tie to the cent returns a reason and no plan.
 */
export function planStatementSeries(figures: StatementFigures[]): StatementSeriesPlan {
  if (figures.length < 2) return { ok: false, reason: 'fewer than two statements were read' };
  const ordered = [...figures].sort((a, b) => a.statementDate.localeCompare(b.statementDate));
  const accounts = new Set(ordered.map((statement) => normalizeAccount(statement.accountNumber)));
  if (accounts.size !== 1 || accounts.has(null)) return { ok: false, reason: 'the statements do not all print the same account number' };
  for (let index = 1; index < ordered.length; index++) {
    if (ordered[index].statementDate === ordered[index - 1].statementDate) {
      return { ok: false, reason: `two statements carry the same date (${ordered[index].statementDate})` };
    }
    if (ordered[index].statementDate.slice(0, 7) === ordered[index - 1].statementDate.slice(0, 7)) {
      return { ok: false, reason: `two statements are dated in the same month (${ordered[index - 1].statementDate} and ${ordered[index].statementDate}), so they cannot be told apart by their invoice numbers` };
    }
  }

  const planned: PlannedStatement[] = [];
  /** Charges still unpaid, oldest first. The first entry is the balance carried into the first statement. */
  const ledger: Array<{ remainingCents: number; statementIndex: number | undefined }> = [];
  const settling = new Map<number, SettlingStatement[]>();

  for (let index = 0; index < ordered.length; index++) {
    const statement = ordered[index];
    const label = `the ${longDate(statement.statementDate)} statement`;
    const previous = statement.previousBalanceCents ?? 0;
    const paid = statement.payments.reduce((sum, payment) => sum + payment.amountCents, 0);
    const charges = statement.newChargesCents ?? statement.balanceDueCents - previous + paid;
    if (charges < 0) return { ok: false, reason: `${label} shows payments above its balance` };
    if (previous - paid + charges !== statement.balanceDueCents) {
      return { ok: false, reason: `${label} does not add up: previous balance ${money(previous)} - payments ${money(paid)} + new charges ${money(charges)} is not the balance due ${money(statement.balanceDueCents)}` };
    }
    if (index === 0) {
      ledger.push({ remainingCents: previous, statementIndex: undefined });
    } else if (previous !== ordered[index - 1].balanceDueCents) {
      return { ok: false, reason: `${label} carries a previous balance of ${money(previous)}, not the ${money(ordered[index - 1].balanceDueCents)} balance due of the statement before it` };
    }

    let toApply = paid;
    for (const entry of ledger) {
      if (toApply === 0) break;
      const applied = Math.min(entry.remainingCents, toApply);
      if (applied === 0) continue;
      entry.remainingCents -= applied;
      toApply -= applied;
      if (entry.statementIndex !== undefined) {
        const list = settling.get(entry.statementIndex) ?? [];
        list.push({ fileName: statement.fileName, statementDate: statement.statementDate, payments: statement.payments, appliedCents: applied });
        settling.set(entry.statementIndex, list);
      }
    }
    if (toApply > 0) return { ok: false, reason: `the payments on ${label} (${money(paid)}) are more than the balance they were applied to` };

    // The aging summary shows what was already unpaid when this statement was printed; it must be the plan's figure.
    const agingProblem = agingContradiction(statement, ledger.reduce((sum, entry) => sum + entry.remainingCents, 0));
    if (agingProblem) return { ok: false, reason: agingProblem };

    ledger.push({ remainingCents: charges, statementIndex: index });
    planned.push({
      fileName: statement.fileName,
      statementDate: statement.statementDate,
      accountNumber: statement.accountNumber,
      printedBalanceDueCents: statement.balanceDueCents,
      previousBalanceCents: previous,
      paymentsCents: paid,
      newChargesCents: charges,
      owedCents: charges,
      settledBy: [],
    });
  }

  for (const entry of ledger) {
    if (entry.statementIndex !== undefined) planned[entry.statementIndex].owedCents = entry.remainingCents;
  }
  planned.forEach((statement, index) => {
    statement.settledBy = settling.get(index) ?? [];
  });

  const last = ordered[ordered.length - 1];
  if (ordered.length === 2 && last.aging && last.aging.days30Cents != null && last.aging.days30Cents === planned[0].owedCents) {
    planned[0].agingCorroborated = true;
  }

  return { ok: true, statements: planned };
}

export function statementSeriesContext(plan: Extract<StatementSeriesPlan, { ok: true }>, index: number): StatementSeriesContext {
  return { accountNumber: plan.statements[index].accountNumber, index, statements: plan.statements };
}

/** The fields of a read invoice that a series statement can replace. */
export interface SeriesResultFields {
  extractedInvoiceDate?: string | null;
  extractedAmountDue?: string | null;
  extractedInvoiceLines?: Array<{ description: string; totalPrice?: string | null; quantity?: number | null; unitCost?: string | null; hasDiscount?: boolean | null; tableNumber?: number | null }> | null;
  extractedFreightAmount?: string | null;
  extractedFreightLabel?: string | null;
  extractedTaxAmount?: string | null;
  extractedTaxLabel?: string | null;
  extractedTaxRate?: string | null;
  extractedOtherCharges?: unknown[] | null;
  extractedSummaryCharges?: unknown[] | null;
  extractedSummaryCategories?: unknown[] | null;
  extractedLineSubtotal?: unknown | null;
  extractedPartialPayment?: unknown | null;
  extractedPriorPayments?: unknown[] | null;
  extractedStatementBalances?: unknown | null;
  extractedStatementCarryForward?: unknown | null;
  extractedRetainage?: unknown | null;
  extractedPerRowChargeNote?: string | null;
}

function dollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Makes the read invoice of one statement bill what the series plan says is still owed. A statement whose earlier
 * balance was paid by a later statement is billed as one remainder line; a statement that carries a balance forward
 * bills only its own new charges. Throws when the amount due the read produced is not a figure the series knows, so
 * nothing is booked from a reading the series contradicts.
 */
export function applyStatementSeries<T extends SeriesResultFields>(result: T, series: StatementSeriesContext): T {
  const statement = series.statements[series.index];
  const label = `the ${longDate(statement.statementDate)} statement`;
  if (statement.owedCents <= 0) throw new Error(`${label} has nothing left to bill`);
  const due = centsOf(result.extractedAmountDue);
  const known = [statement.printedBalanceDueCents, statement.newChargesCents, statement.owedCents];
  if (due == null || !known.includes(due)) {
    throw new Error(`The invoice read for ${label} shows an amount due of ${result.extractedAmountDue ?? 'none'}, which matches none of the statement series figures (${known.map(money).join(', ')}); no invoice was created`);
  }

  const base = {
    extractedInvoiceDate: statement.statementDate,
    extractedStatementCarryForward: null,
    extractedStatementBalances: null,
    extractedPriorPayments: null,
    extractedPartialPayment: null,
  };
  if (statement.owedCents === statement.newChargesCents) {
    return { ...result, ...base, extractedAmountDue: due === statement.newChargesCents ? result.extractedAmountDue : money(statement.newChargesCents) };
  }

  const paid = money(statement.newChargesCents - statement.owedCents);
  const settledOn = statement.settledBy.map((later) => `the ${longDate(later.statementDate)} statement`).join(' and ');
  return {
    ...result,
    ...base,
    extractedAmountDue: dollars(statement.owedCents),
    extractedInvoiceLines: [{
      description: `Balance still owed on the ${describeStatementPeriod(statement.statementDate)} statement (${money(statement.newChargesCents)} of charges, ${paid} paid per ${settledOn})`,
      quantity: null,
      unitCost: null,
      totalPrice: dollars(statement.owedCents),
      hasDiscount: null,
      tableNumber: 1,
    }],
    extractedFreightAmount: null,
    extractedFreightLabel: null,
    extractedTaxAmount: null,
    extractedTaxLabel: null,
    extractedTaxRate: null,
    extractedOtherCharges: null,
    extractedSummaryCharges: null,
    extractedSummaryCategories: null,
    extractedLineSubtotal: null,
    extractedRetainage: null,
    extractedPerRowChargeNote: null,
  };
}

function paymentList(payments: SeriesPayment[]): string {
  return payments
    .map((payment) => `${money(payment.amountCents)}${payment.date ? ` on ${monthDay(payment.date)}` : ''}${payment.label ? ` (${payment.label})` : ''}`)
    .join(', ');
}

export interface DoublePaymentLeads {
  /** Live invoices of the supplier whose total equals the statement's printed balance due. */
  sameAsPrintedBalance: PriorInvoiceLookup;
  /** Live invoices whose total equals what the later statement paid against this statement. */
  sameAsPayment: PriorInvoiceLookup;
}

function leadList(lookup: PriorInvoiceLookup): string | undefined {
  if (lookup.status !== 'found') return undefined;
  const listed = lookup.invoiceNumbers.slice(0, 3).join(', ');
  return lookup.invoiceNumbers.length > 3 ? `${listed}, and ${lookup.invoiceNumbers.length - 3} more` : listed;
}

/** The lines AP reads for one invoice of the series: Workday note and Slack both. */
export function statementSeriesLines(series: StatementSeriesContext, leads?: DoublePaymentLeads): string[] {
  const statement = series.statements[series.index];
  const count = series.statements.length;
  const dates = series.statements.map((entry) => longDate(entry.statementDate)).join(', ');
  const lines = [`Statement ${series.index + 1} of ${count} from account ${series.accountNumber ?? 'unknown'} sent together (${dates}); each statement is booked as its own invoice.`];

  if (statement.owedCents < statement.newChargesCents) {
    const later = statement.settledBy;
    lines.push(
      `The ${longDate(statement.statementDate)} statement prints ${money(statement.printedBalanceDueCents)}, but ${later
        .map((entry) => `the ${longDate(entry.statementDate)} statement shows payments of ${paymentList(entry.payments)}`)
        .join(' and ')}, applied oldest balance first. Only the ${money(statement.owedCents)} still owed was billed.`
    );
    const printedLeads = leads ? leadList(leads.sameAsPrintedBalance) : undefined;
    const paymentLeads = leads ? leadList(leads.sameAsPayment) : undefined;
    lines.push(
      `Possible double payment: the payment was made against this balance before this invoice existed. Check in Workday that ${money(statement.newChargesCents - statement.owedCents)} of it was not also paid through another invoice.${printedLeads ? ` ${printedLeads} from this supplier has the same total as the printed balance (${money(statement.printedBalanceDueCents)}); confirm it is not a bill for this statement.` : ''}${paymentLeads ? ` ${paymentLeads} has the same total as the payment; confirm it is not the payment already recorded.` : ''}`
    );
  } else if (statement.printedBalanceDueCents !== statement.newChargesCents) {
    const carried = statement.printedBalanceDueCents - statement.newChargesCents;
    lines.push(
      series.index === 0
        ? `The printed balance due of ${money(statement.printedBalanceDueCents)} includes ${money(carried)} carried in from before this statement, which belongs to an earlier bill. Only this statement's ${money(statement.newChargesCents)} of charges was booked.`
        : `The printed balance due of ${money(statement.printedBalanceDueCents)} includes ${money(carried)} carried forward from earlier statements in this series, which are booked on their own invoices. Only this statement's ${money(statement.newChargesCents)} of charges was booked.`
    );
  }
  if (statement.agingCorroborated) {
    lines.push("The next statement's aging summary shows the same amount as past due, which agrees.");
  }
  return lines;
}

export function formatStatementSeriesNotes(series: StatementSeriesContext | undefined, leads?: DoublePaymentLeads): string {
  return series ? `\n\nStatement series: ${statementSeriesLines(series, leads).join(' ')}` : '';
}

export function statementSeriesAmountDueNote(series: StatementSeriesContext): string {
  const statement = series.statements[series.index];
  return statement.owedCents < statement.newChargesCents
    ? `balance still owed, ${money(statement.printedBalanceDueCents)} printed`
    : `this statement's charges only, ${money(statement.printedBalanceDueCents)} printed`;
}

/** Searches Workday for invoices that could already cover the paid part; never blocks the invoice. */
export async function lookupDoublePaymentLeads(
  statement: PlannedStatement,
  options: Parameters<typeof lookupInvoicesByTotal>[1]
): Promise<DoublePaymentLeads | undefined> {
  if (!statement.settledBy.length) return undefined;
  const settledCents = statement.settledBy.reduce((sum, entry) => sum + entry.appliedCents, 0);
  const [sameAsPrintedBalance, sameAsPayment] = await Promise.all([
    lookupInvoicesByTotal(statement.printedBalanceDueCents, options),
    lookupInvoicesByTotal(settledCents, options),
  ]);
  return { sameAsPrintedBalance, sameAsPayment };
}

export interface SeriesManualEntry {
  reason: string;
  statements: string[];
}

export function statementSeriesManualEntry(reason: string, fileNames: string[]): SeriesManualEntry {
  return { reason, statements: fileNames };
}

export interface SeriesBudget {
  amount?: string | null;
  sourceHeading?: string | null;
}

export interface SeriesBudgetSelection<T> {
  /** The email budgets that code this statement, in the email's order. */
  splits: T[];
  /** The part of the statement no budget codes, when it is exactly one printed row or an exact set of rows. */
  uncodedResidualCents?: number;
  /** Why the budgets could not be tied to this statement, for the Workday note and Slack. */
  review?: string;
}

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** The statement a heading such as "October statement" or "Nov 25" points to, when it points to exactly one. */
function headingStatementIndex(heading: string | null | undefined, statements: PlannedStatement[]): number | undefined {
  const text = heading?.toLowerCase().trim();
  if (!text) return undefined;
  const yearMatch = text.match(/\b(20\d{2})\b/);
  const matches = statements
    .map((statement, index) => ({ statement, index }))
    .filter(({ statement }) => {
      const [year, month, day] = statement.statementDate.split('-').map(Number);
      if (yearMatch && Number(yearMatch[1]) !== year) return false;
      const fullNumeric = text.match(/\b\d{1,2}[/-]\d{1,2}[/-](?:\d{4}|\d{2})\b/);
      if (fullNumeric) return normalizePrintedDate(fullNumeric[0]) === statement.statementDate;
      const name = MONTH_NAMES[month - 1];
      const monthWord = `(?:${name}|${name.slice(0, 3)}\\.?)`;
      if (new RegExp(`\\b${monthWord}(?![a-z])`).test(text)) {
        const spelledDay = text.match(new RegExp(`\\b${monthWord}(?![a-z])\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`))
          ?? text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthWord}(?![a-z])`));
        return !spelledDay || Number(spelledDay[1]) === day;
      }
      const numeric = text.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-]\d{2,4})?\b/);
      return Boolean(numeric && Number(numeric[1]) === month && Number(numeric[2]) === day);
    });
  return matches.length === 1 ? matches[0].index : undefined;
}

const MAX_SUBSET_ITEMS = 20;
const MAX_ROW_SUBSET_ITEMS = 12;

function subsetsWithTotal(amounts: number[], accept: (total: number) => boolean, maxItems = MAX_SUBSET_ITEMS): number[][] {
  if (amounts.length > maxItems) return [];
  const found: number[][] = [];
  for (let mask = 1; mask < 1 << amounts.length; mask++) {
    let total = 0;
    const picked: number[] = [];
    for (let bit = 0; bit < amounts.length; bit++) {
      if (mask & (1 << bit)) {
        total += amounts[bit];
        picked.push(bit);
      }
    }
    if (accept(total)) found.push(picked);
  }
  return found;
}

function rowsCanSumTo(target: number, rowCents: number[]): boolean {
  const rows = rowCents.filter((cents) => cents > 0 && cents <= target);
  if (rows.includes(target)) return true;
  return subsetsWithTotal(rows, (total) => total === target, MAX_ROW_SUBSET_ITEMS).length > 0;
}

const MAX_ASSIGNMENTS = 1_000_000;

/**
 * An email that codes several statements lists all their budgets together. This picks the budgets of one statement
 * from a single assignment of every budget across the whole series, so two statements can never claim the same
 * budget. A budget listed under a heading that names one statement belongs to that statement; the rest are placed so
 * that every statement that is still billed gets at least one budget and its budgets total what it bills. Only the
 * newest billed statement may fall short, by one printed row or an exact set of printed rows (reported as uncoded):
 * each worker sees only its own statement's rows, so allowing a shortfall anywhere else could let two workers settle
 * the same budgets differently. A worker for another statement treats that shortfall as unknown. When no assignment
 * fits, or more than one does, nothing is chosen: no budget is applied to this statement and the review text tells
 * AP. Percentage, even, and amount-less splits cannot be tied to one statement of several and are never applied.
 */
export function selectSeriesBudgets<T extends SeriesBudget>(
  splits: T[],
  series: StatementSeriesContext,
  printedRowCents: number[]
): SeriesBudgetSelection<T> {
  if (splits.length === 0) return { splits };
  const amounts = splits.map((split) => centsOf(split.amount));
  const none = (review: string): SeriesBudgetSelection<T> => ({ splits: [], review });

  const billed = series.statements.flatMap((statement, index) => (statement.owedCents > 0 ? [index] : []));
  const current = series.index;
  const lastBilled = billed[billed.length - 1];
  const headings = splits.map((split) => headingStatementIndex(split.sourceHeading, series.statements));
  const withoutDollars = amounts.some((amount) => amount == null || amount <= 0);
  if (splits.some((split, position) => split.sourceHeading?.trim() && headings[position] === undefined)) {
    return none('The email lists a budget under a heading that does not name exactly one of these statements, so the invoice was not split by budget.');
  }

  if (billed.length <= 1) {
    if (headings.some((heading) => heading !== undefined && heading !== billed[0])) {
      return none('The email lists a budget under a statement that is not billed, so the invoice was not split by budget.');
    }
    if (withoutDollars) return { splits };
  } else if (withoutDollars) {
    return none('The email splits the cost by percentage, evenly, or without dollar amounts, which cannot be tied to one statement of several, so the invoice was not split by budget.');
  }
  const cents = amounts as number[];
  const targets = new Map(billed.map((index) => [index, series.statements[index].owedCents]));
  const totalOf = (indices: number[]) => indices.reduce((sum, index) => sum + cents[index], 0);

  const fixed = new Map<number, number[]>(billed.map((index) => [index, []]));
  const free: number[] = [];
  for (let position = 0; position < splits.length; position++) {
    const heading = headings[position];
    if (heading === undefined) free.push(position);
    else if (fixed.has(heading)) fixed.get(heading)?.push(position);
    else return none('The email lists a budget under a statement that is not billed, so the invoice was not split by budget.');
  }
  if (billed.length > 1 && billed.length ** free.length > MAX_ASSIGNMENTS) {
    return none('The email lists too many budgets to tell which statement each belongs to, so the invoice was not split by budget.');
  }

  const rowSums = new Map<number, boolean>();
  const rowsSumTo = (gap: number): boolean => {
    if (!rowSums.has(gap)) rowSums.set(gap, rowsCanSumTo(gap, printedRowCents));
    return rowSums.get(gap) as boolean;
  };

  const choices = new Map<string, { picked: number[]; residual: number }>();
  const owners = new Array<number>(free.length).fill(0);
  const evaluate = () => {
    const assigned = new Map<number, number[]>(billed.map((index) => [index, [...(fixed.get(index) ?? [])]]));
    free.forEach((position, slot) => assigned.get(billed[owners[slot]])?.push(position));
    for (const index of billed) {
      const picked = assigned.get(index) as number[];
      if (picked.length === 0) return;
      const gap = (targets.get(index) as number) - totalOf(picked);
      if (gap < 0) return;
      if (gap > 0 && index !== lastBilled) return;
      if (gap > 0 && index === current && !rowsSumTo(gap)) return;
    }
    const picked = [...(assigned.get(current) as number[])].sort((a, b) => a - b);
    choices.set(picked.join(','), { picked, residual: (targets.get(current) as number) - totalOf(picked) });
  };
  const place = (slot: number) => {
    if (slot === free.length) return evaluate();
    for (let owner = 0; owner < billed.length; owner++) {
      owners[slot] = owner;
      place(slot + 1);
    }
  };
  if (billed.includes(current)) place(0);

  if (choices.size === 1) {
    const [{ picked, residual }] = [...choices.values()];
    return { splits: picked.map((position) => splits[position]), ...(residual > 0 ? { uncodedResidualCents: residual } : {}) };
  }
  if (choices.size > 1) {
    return none(`More than one way of dividing the email's budgets among the statements gives this statement the ${money(targets.get(current) ?? 0)} it bills, so the budgets could not be told apart and the invoice was not split by budget.`);
  }
  return none(`The email's budgets cannot be divided among the statements so that each statement's budgets total what it bills (${money(targets.get(current) ?? 0)} for this one, the difference being at most printed rows), so the invoice was not split by budget.`);
}
