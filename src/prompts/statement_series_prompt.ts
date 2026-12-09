import { z } from 'zod';

export const StatementSeriesPaymentSchema = z.object({
  label: z.string().describe('The printed label of the payment row (for example "Payment - Thank You", "ACH Payment").'),
  date: z.string().nullable().describe('The date printed on the payment row, normalized to YYYY-MM-DD. Null when no date is printed.'),
  amount: z.string().describe('The payment amount as printed, without a minus sign or parentheses (for example "1,234.56").'),
});

export const StatementSeriesFigureSchema = z.object({
  fileNumber: z.number().int().describe('The number of this statement in the input list (1-based).'),
  statementDate: z.string().nullable().describe('The statement date printed on this statement, normalized to YYYY-MM-DD. Null when no statement date is printed.'),
  accountNumber: z.string().nullable().describe("The customer account number this statement is for, as printed. Null when none is printed."),
  previousBalance: z.string().nullable().describe('The previous balance (balance forward) printed on this statement. Null when the statement prints none.'),
  payments: z.array(StatementSeriesPaymentSchema).describe('Every payment row the statement lists for this period. Empty when it lists none.'),
  newCharges: z.string().nullable().describe('The total of the new charges for this statement period as printed (for example "Current charges" or "New charges"). Null when the statement prints no such total.'),
  balanceDue: z.string().nullable().describe('The total balance due / amount due printed on this statement. Null when unreadable.'),
  agingCurrent: z.string().nullable().describe('The "Current" amount of the aging summary when the statement prints one. Null otherwise.'),
  aging30: z.string().nullable().describe('The 1-30 / 30 day amount of the aging summary when printed. Null otherwise.'),
  aging60: z.string().nullable().describe('The 31-60 / 60 day amount of the aging summary when printed. Null otherwise.'),
  aging90Plus: z.string().nullable().describe('The 90 day and older amount of the aging summary when printed. Null otherwise.'),
});

export const StatementSeriesSchema = z.object({
  statements: z.array(StatementSeriesFigureSchema).describe('One entry per input statement.'),
});

export type StatementSeriesRead = z.infer<typeof StatementSeriesSchema>;
export type StatementSeriesFigure = z.infer<typeof StatementSeriesFigureSchema>;

export const statementSeriesPrompt = `You read the printed figures of several account statements from the same supplier and the same customer account, sent to Accounts Payable together. Return one entry per statement.

For each statement copy exactly what is printed; never compute, estimate, or infer a figure.
- statementDate: the statement date, as YYYY-MM-DD.
- accountNumber: the customer account number this statement is for.
- previousBalance: the previous balance or balance forward. Null when none is printed.
- payments: every payment row listed for the period, with its label, date, and amount. A payment is money the customer already paid; do not list credits, adjustments, or charges here.
- newCharges: the printed total of this period's new or current charges. Null when no such total is printed.
- balanceDue: the total balance or amount due on the statement. A balance printed as zero (0.00 or $0.00) is "0.00"; null only when no balance is printed or it cannot be read.
- agingCurrent, aging30, aging60, aging90Plus: the aging summary amounts when the statement prints one.

Amounts are copied as printed without a currency symbol requirement; keep the digits, commas, and decimal point. Use null for anything that is not printed. Set fileNumber to the statement's number in the input list.`;
