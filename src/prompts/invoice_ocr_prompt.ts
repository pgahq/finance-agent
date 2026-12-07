import { z } from 'zod';
import { InvoiceEnrichmentSchema } from './enrich_invoice_prompt.js';
import { isRetainageHeldLabel } from '../lib/retainage_label.js';
import type { StatementCarryForward } from '../lib/statement_balance.js';

const enrichment = InvoiceEnrichmentSchema.shape;
const extractedLine = enrichment.extractedInvoiceLines.unwrap().element.shape;

// Anthropic structured outputs allow at most 16 union-typed (nullable) and 24 optional parameters, and no numeric
// bounds. Text fields are therefore required strings where an empty string means "not printed"; only quantity
// and tableNumber stay nullable. normalizeInvoiceOcrResult turns empty values back into null. The row schema has no
// hasDiscount: a non-empty lineDiscount sets it (one more field overflows the compiled grammar, SUPIN-477266).
function printedText(field: z.ZodType): z.ZodString {
  return z.string().describe(`${field.description ?? ''} Return an empty string instead of null when it is not printed.`);
}

function printedTextShape<K extends string>(shape: Record<K, z.ZodType>): Record<K, z.ZodString> {
  return Object.fromEntries(
    Object.entries<z.ZodType>(shape).map(([key, field]) => [key, printedText(field)])
  ) as Record<K, z.ZodString>;
}

const ocrInvoiceLine = z.object({
  description: extractedLine.description,
  descriptionCells: z.array(z.string()).describe(`${extractedLine.descriptionCells.description ?? ''} Return an empty array instead of null.`),
  quantity: extractedLine.quantity,
  unitCost: printedText(extractedLine.unitCost),
  totalPrice: printedText(extractedLine.totalPrice),
  lineDiscount: printedText(extractedLine.lineDiscount),
  tableNumber: z.number().nullable().describe(`${extractedLine.tableNumber.description ?? ''} Whole numbers only.`),
  sectionLabel: printedText(extractedLine.sectionLabel),
});

// The contact person, website, and industry are not used by any note logic (industry was only a matching hint), and
// dropping them keeps the structured-output grammar under Anthropic's size limit now that the service date, tax
// rate, and summary categories are also extracted.
const { contactPerson: _contactPerson, website: _website, industry: _industry, ...printedSupplierFields } = enrichment.supplier.shape.extractedInformation.shape;

export const InvoiceOcrSchema = z.object({
  printedSupplier: z.object({
    ...printedTextShape(printedSupplierFields),
    remitToAddress: z.string().describe('The remit-to or payment address printed on the invoice when it differs from the supplier street address. Empty string if none is printed.'),
  }).describe('The supplier (vendor) exactly as printed on the invoice'),
  printedBillTo: z.object(printedTextShape(enrichment.companyVerification.shape.extractedInformation.shape))
    .describe('The bill-to company (the buyer being billed, not the supplier) exactly as printed on the invoice'),
  extractedInvoiceDate: printedText(enrichment.extractedInvoiceDate),
  extractedDueDate: printedText(enrichment.extractedDueDate),
  extractedAmountDue: printedText(enrichment.extractedAmountDue),
  extractedCurrency: printedText(enrichment.extractedCurrency),
  extractedSuppliersInvoiceNumber: printedText(enrichment.extractedSuppliersInvoiceNumber),
  invoiceNumbersInDocument: z.array(z.string()).describe('The supplier invoice number of every separate invoice printed in the supplier invoice document, in document order, including the one in extractedSuppliersInvoiceNumber. Not numbers that an invoice only references (prior invoices, credited invoices, statement aging rows). Return an empty array when no invoice number is printed.'),
  extractedFreightAmount: printedText(enrichment.extractedFreightAmount),
  extractedFreightLabel: printedText(enrichment.extractedFreightLabel),
  extractedTaxAmount: printedText(enrichment.extractedTaxAmount),
  extractedTaxLabel: printedText(enrichment.extractedTaxLabel),
  extractedTaxRate: printedText(enrichment.extractedTaxRate),
  extractedOtherCharges: z.array(z.object({
    label: z.string().describe('The exact printed label of the tax row (e.g. "5% EnvChg Tax").'),
    amount: z.string().describe('The charge amount as printed (e.g. "$17.00"), keeping a printed minus sign or parentheses on a refund or credit (e.g. "-$0.40"). Never compute it from a rate.'),
  })).describe('Every additional row whose printed label says tax, besides the main tax in extractedTaxAmount, except a payroll or employer tax row on an invoice that bills payroll cost (that stays a line item). Return an empty array when there is none.'),
  extractedSummaryCharges: z.array(z.object({
    label: z.string().describe('The exact printed label of the totals-block row (e.g. "Decoration", "Merchandise Discount").'),
    amount: z.string().describe('The amount as printed, keeping a printed minus sign or parentheses (e.g. "$5.00", "-$13.80", "($13.80)"). Empty string when only a rate is printed. Never compute it from a rate.'),
  })).describe('Every priced row in the invoice totals block that is not a line item, subtotal, freight, tax, total, payment, or deposit, such as a decoration fee or a discount. Return an empty array when there is none.'),
  extractedSummaryCategories: z.string().describe('The category rows of a summary block that break the invoice down by type (for example Equipment, Sales, Labor, Misc), each printed with its own amount, before freight, tax, and discounts: one row per line as "label | amount", exactly as printed (e.g. "Equipment | $7,000.00"). Not a decoration fee or discount, not freight, not tax (a "Sales" category is not sales tax), not a subtotal or total. Never compute an amount. Empty string when the document prints no such category breakdown.'),
  extractedLineSubtotal: z.object({
    label: z.string().describe('The exact printed label of the line-table total (e.g. "Total Cost of Contracted Services", "Sub Total").'),
    amount: z.string().describe('The amount as printed (e.g. "$38,255.00").'),
  }).describe('The total the document prints for all of its line-table rows, before freight, tax, discounts printed in the totals block, and any deposit or payment. When the rows print their own discounts, it is the printed total of the rows after those discounts. On a construction pay application (AIA G702) it is the "Total Completed and Stored to Date" figure instead. A "Subtotal" column that adds the tax of each row to its amount is not this total. Use empty strings when none is printed.'),
  extractedPartialPayment: z.object({
    label: z.string().describe('The exact printed label of the deposit or advance-payment row (e.g. "Advance Deposit Due").'),
    percent: z.string().describe('The percentage printed for the deposit (e.g. "90%"). Empty string when none is printed.'),
    amount: z.string().describe('The deposit amount as printed (e.g. "$34,429.50").'),
  }).describe('A deposit, advance, or partial payment this invoice bills instead of the full contract total. Use empty strings when the invoice bills its full total.'),
  extractedPriorPayments: z.array(z.object({
    label: z.string().describe('The exact printed label of the row (e.g. "Less deposit paid", "Previous payments").'),
    amount: z.string().describe('The amount as printed (e.g. "$17,977.50"). Never compute it.'),
  })).describe('Payments, deposits, or credits the document shows as already received, which reduce the amount due. Return an empty array when none is printed.'),
  extractedStatementBalances: z.string().describe('Only for a bill laid out as previous balance, payments, and new charges adding up to a balance due, such as a phone, utility, or member account statement: the printed previous balance (the carried-forward balance from the earlier period, on a row such as "Previous Balance", "Balance Forward", or "Prior Balance"), a semicolon, then the printed total of the current period\'s new charges (a row such as "New Charges" or "Current Charges"), exactly like "$142.50; $86.60". Empty string for any other document, including an invoice that only shows payments against a contract total, and when either figure is not printed.'),
  bankingInfoPrinted: z.boolean().describe('True when any document prints bank details a payer would use to send money to the supplier: a bank account number, a routing or ABA number, a SWIFT/BIC or IBAN, or ACH or wire instructions. False otherwise. Never copy the numbers themselves.'),
  extractedPurchaseOrderNumber: printedText(enrichment.extractedPurchaseOrderNumber),
  extractedAccountNumber: printedText(enrichment.extractedAccountNumber),
  extractedSupplierReference: printedText(enrichment.extractedSupplierReference),
  extractedSupplierReferenceKind: printedText(enrichment.extractedSupplierReferenceKind),
  extractedCustomerId: printedText(enrichment.extractedCustomerId),
  extractedServicePeriod: printedText(enrichment.extractedServicePeriod),
  extractedServiceDate: printedText(enrichment.extractedServiceDate),
  extractedPaymentTerms: z.string().describe('The payment terms as printed on the invoice (e.g. "Net 30", "Due on Receipt"). Empty string if none are printed.'),
  invoiceLineQuantityDisplayed: enrichment.invoiceLineQuantityDisplayed,
  extractedInvoiceLines: z.array(ocrInvoiceLine).describe(`${enrichment.extractedInvoiceLines.description ?? ''} Return an empty array instead of null.`),
});

export type InvoiceOcrResponse = z.infer<typeof InvoiceOcrSchema>;

type NullableText<T> = { [K in keyof T]: T[K] extends string ? string | null : T[K] };
export interface InvoiceOcrOtherCharge {
  label: string;
  amount: string;
}
export interface InvoiceOcrLineSubtotal {
  label: string;
  amount: string;
}
export interface InvoiceOcrPartialPayment {
  label: string;
  percent: string | null;
  amount: string;
}
export interface InvoiceOcrPriorPayment {
  label: string;
  amount: string;
}
export interface InvoiceOcrRetainage {
  label: string;
  percent: string | null;
  amount: string;
}
export interface InvoiceOcrSummaryCharge {
  label: string;
  /** Null when the row prints only a rate. */
  amount: string | null;
}
export interface InvoiceOcrSummaryCategory {
  label: string;
  amount: string;
}
type InvoiceOcrLine = Omit<NullableText<InvoiceOcrResponse['extractedInvoiceLines'][number]>, 'description' | 'descriptionCells'> & {
  /** True when the row prints a discount (a non-empty lineDiscount), else null. */
  hasDiscount: boolean | null;
  description: string;
  descriptionCells: string[] | null;
};

// The model response with empty strings and arrays turned back into null, matching InvoiceEnrichmentResult.
export type InvoiceOcrResult = Omit<NullableText<InvoiceOcrResponse>, 'invoiceNumbersInDocument' | 'printedSupplier' | 'printedBillTo' | 'extractedPaymentTerms' | 'extractedInvoiceLines' | 'extractedOtherCharges' | 'extractedSummaryCharges' | 'extractedSummaryCategories' | 'extractedLineSubtotal' | 'extractedPartialPayment' | 'extractedPriorPayments' | 'extractedStatementBalances'> & {
  /** Every separate invoice number the model saw in the supplier invoice document; null when none. */
  invoiceNumbersInDocument?: string[] | null;
  extractedLineSubtotal: InvoiceOcrLineSubtotal | null;
  /** Set by extractInvoiceDocuments when a second read supplied rows the first read missed. */
  extractedRowsAddedOnSecondRead?: Array<{ description: string; totalPrice: string | null }> | null;
  /** Set by extractInvoiceDocuments when a missing-row second read ran or was skipped and its rows were not used. */
  extractedSecondReadOutcome?: 'rejected' | 'inconclusive' | 'not_lines' | 'failed' | 'skipped' | null;
  extractedPartialPayment: InvoiceOcrPartialPayment | null;
  extractedPriorPayments: InvoiceOcrPriorPayment[] | null;
  /** The printed previous balance and new charges of a bill that carries a balance forward; null unless both are printed. */
  extractedStatementBalances: { previousBalance: string; newCharges: string } | null;
  /** Set by code when the amount due was replaced by the new charges of a bill that carries a previous balance forward. */
  extractedStatementCarryForward?: StatementCarryForward | null;
  /** The retainage row of a pay application, split out of the printed payment rows by code (the schema has no room for another object). */
  extractedRetainage: InvoiceOcrRetainage | null;
  extractedOtherCharges: InvoiceOcrOtherCharge[] | null;
  extractedSummaryCharges: InvoiceOcrSummaryCharge[] | null;
  extractedSummaryCategories: InvoiceOcrSummaryCategory[] | null;
  printedSupplier: NullableText<InvoiceOcrResponse['printedSupplier']>;
  printedBillTo: NullableText<InvoiceOcrResponse['printedBillTo']>;
  extractedPaymentTerms: { name: string } | null;
  extractedInvoiceLines: InvoiceOcrLine[] | null;
};

function textOrNull(value: string | null | undefined): string | null {
  return value?.trim() ? value : null;
}

function nullableTextFields<T extends Record<string, unknown>>(fields: T): NullableText<T> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, typeof value === 'string' ? textOrNull(value) : value])
  ) as NullableText<T>;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function monthNumber(name: string): number {
  const word = name.toLowerCase();
  const index = MONTHS.findIndex((month) => month === word || month.slice(0, 3) === word || (word === 'sept' && month === 'september'));
  return index + 1;
}

function isoCalendarDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function ordinalMatchesDay(day: string, suffix: string | undefined): boolean {
  if (!suffix) return true;
  const n = Number(day);
  const expected = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th';
  return suffix.toLowerCase() === expected;
}

function fullYear(year: string): number {
  return year.length === 2 ? 2000 + Number(year) : Number(year);
}

/**
 * A printed date as YYYY-MM-DD: exact ISO, US month/day/year with one separator (11/11/26, 11-11-2026), or a
 * month name with a four-digit year ("Nov 11, 2026", "11th November 2026"). Two-digit years are 20YY. Anything
 * else is null. A dot separator (11.11.26) is read the same way only when `dottedDates` is set: dots are also how
 * day.month.year dates are written outside the US, so only a caller that can accept a month/day reading of a
 * dotted date opts in.
 */
export function normalizePrintedDate(value: string | null | undefined, options: { dottedDates?: boolean } = {}): string | null {
  const text = value?.trim();
  if (!text) return null;

  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return isoCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const numeric = text.match(options.dottedDates
    ? /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})$/
    : /^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})$/);
  if (numeric) return isoCalendarDate(fullYear(numeric[4]), Number(numeric[1]), Number(numeric[3]));

  const monthFirst = text.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(st|nd|rd|th)?,?\s+(\d{4})$/i);
  const dayFirst = text.match(/^(\d{1,2})(st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/i);
  const named = monthFirst
    ? { month: monthFirst[1], day: monthFirst[2], suffix: monthFirst[3], year: monthFirst[4] }
    : dayFirst ? { month: dayFirst[3], day: dayFirst[1], suffix: dayFirst[2], year: dayFirst[4] } : undefined;
  if (named) {
    const month = monthNumber(named.month);
    return month && ordinalMatchesDay(named.day, named.suffix)
      ? isoCalendarDate(Number(named.year), month, Number(named.day))
      : null;
  }

  return null;
}

// A pay application's retainage is read as one of the printed payment rows (a deduction from the contract total), then split out here.

// A zero figure ("0.00", "$0.00", "0%", "-") is an empty Discount column, not a discount; a marker with no figure
// ("Promo", "Discounted") still is one.
function printsDiscount(lineDiscount: string | null | undefined): boolean {
  const text = lineDiscount?.trim();
  return Boolean(text) && !/^[\s$\-\u2212().,0%]*$/.test(text ?? '');
}

// One malformed row makes the whole category set unusable: a dropped row would change the sum the tie-out checks.
function parseSummaryCategories(raw: unknown): InvoiceOcrSummaryCategory[] {
  const rows = (typeof raw === 'string' ? raw : '').split('\n').map(row => row.trim()).filter(Boolean);
  const categories: InvoiceOcrSummaryCategory[] = [];
  for (const row of rows) {
    const fields = row.split('|').map(field => field.trim());
    if (fields.length !== 2 || !fields[0] || !fields[1]) return [];
    categories.push({ label: fields[0], amount: fields[1] });
  }
  return categories;
}

const PLAIN_DOLLAR_AMOUNT = /^\$?\s*\d[\d,]*(?:\.\d{1,2})?$/;

// Whitespace, case, currency symbols, commas, and a leading minus or parentheses do not make two printed rows differ.
function summaryRowKey(label: string, amount: string): string {
  const credit = /^\s*(?:\$\s*)?[-\u2212(]/.test(amount) || /[-\u2212]\s*$/.test(amount);
  const value = Number.parseFloat(amount.replace(/[^0-9.]/g, ''));
  const cents = Number.isFinite(value) ? Math.round(value * 100) : amount.trim();
  return `${label.toLowerCase().replace(/\s+/g, ' ').trim()}|${credit ? '-' : ''}${cents}`;
}

export function normalizeInvoiceOcrResult(response: InvoiceOcrResponse): InvoiceOcrResult {
  const {
    printedSupplier, printedBillTo, extractedPaymentTerms, extractedInvoiceLines, extractedOtherCharges, extractedSummaryCharges,
    extractedSummaryCategories, invoiceNumbersInDocument, extractedLineSubtotal, extractedPartialPayment, extractedPriorPayments, extractedStatementBalances,
    ...headerFields
  } = response;
  const paymentTerms = textOrNull(extractedPaymentTerms);
  const otherCharges = (extractedOtherCharges ?? [])
    .filter(charge => charge.label.trim() && charge.amount.trim())
    .map(charge => ({ label: charge.label.trim(), amount: charge.amount.trim() }));
  const summaryCategories = parseSummaryCategories(extractedSummaryCategories);
  // A category row listed in both fields is one printed row; the totals-block field must not count it as a charge.
  // That is only judged when every category amount is a plain positive dollar figure, so a category the tie-out will
  // reject (an estimate, a percent, a signed amount) never removes a charge the exact-gap rule could still place.
  const categoryKeys = new Set(summaryCategories.every(category => PLAIN_DOLLAR_AMOUNT.test(category.amount))
    ? summaryCategories.map(category => summaryRowKey(category.label, category.amount))
    : []);
  const summaryCharges = (extractedSummaryCharges ?? [])
    .filter(charge => charge.label.trim())
    .map(charge => ({ label: charge.label.trim(), amount: textOrNull(charge.amount)?.trim() ?? null }))
    .filter(charge => charge.amount == null || !categoryKeys.has(summaryRowKey(charge.label, charge.amount)));
  const lineSubtotal = textOrNull(extractedLineSubtotal?.amount)
    ? { label: (extractedLineSubtotal?.label ?? '').trim(), amount: (extractedLineSubtotal?.amount ?? '').trim() }
    : null;
  const printedRows = (extractedPriorPayments ?? [])
    .filter(payment => payment.amount.trim())
    .map(payment => ({ label: payment.label.trim(), amount: payment.amount.trim() }));
  const retainageRow = printedRows.find(row => isRetainageHeldLabel(row.label));
  const priorPayments = printedRows.filter(row => row !== retainageRow);
  const partialPayment = textOrNull(extractedPartialPayment?.amount)
    ? {
      label: (extractedPartialPayment?.label ?? '').trim(),
      percent: textOrNull(extractedPartialPayment?.percent)?.trim() ?? null,
      amount: (extractedPartialPayment?.amount ?? '').trim(),
    }
    : null;
  const retainage = retainageRow
    ? { label: retainageRow.label, percent: retainageRow.label.match(/(\d+(?:\.\d+)?)\s*%/)?.[0].replace(/\s+/g, '') ?? null, amount: retainageRow.amount }
    : null;
  const [previousBalance, newCharges, ...extraFigures] = (typeof extractedStatementBalances === 'string' ? extractedStatementBalances : '').split(';').map(figure => figure.trim());
  const statementBalances = previousBalance && newCharges && extraFigures.length === 0 ? { previousBalance, newCharges } : null;
  const invoiceNumbers = (invoiceNumbersInDocument ?? []).map(number => number.trim()).filter(Boolean);
  return {
    ...nullableTextFields(headerFields),
    invoiceNumbersInDocument: invoiceNumbers.length ? invoiceNumbers : null,
    extractedLineSubtotal: lineSubtotal,
    extractedPartialPayment: partialPayment,
    extractedPriorPayments: priorPayments.length ? priorPayments : null,
    extractedStatementBalances: statementBalances,
    extractedRetainage: retainage,
    extractedDueDate: normalizePrintedDate(headerFields.extractedDueDate),
    extractedOtherCharges: otherCharges.length ? otherCharges : null,
    extractedSummaryCharges: summaryCharges.length ? summaryCharges : null,
    extractedSummaryCategories: summaryCategories.length ? summaryCategories : null,
    printedSupplier: nullableTextFields(printedSupplier),
    printedBillTo: nullableTextFields(printedBillTo),
    extractedPaymentTerms: paymentTerms ? { name: paymentTerms } : null,
    extractedInvoiceLines: extractedInvoiceLines.length
      ? extractedInvoiceLines.map((line) => ({
        ...nullableTextFields(line),
        hasDiscount: printsDiscount(line.lineDiscount) ? true : null,
        description: line.description,
        descriptionCells: line.descriptionCells.length ? line.descriptionCells : null,
      }))
      : null,
  };
}

export const invoiceOcrPrompt = `You read supplier invoice documents (PDFs and images) and extract what is printed on them. You have no tools and no access to Workday. Do not guess Workday IDs, suppliers, or companies. A separate step matches the supplier and company and codes the invoice from your output, so report every printed detail that helps identify the supplier and the bill-to company.

For any text field that is not printed on the document, return an empty string; return an empty array when there are no lines or description cells. Only quantity and tableNumber take null. Where a rule below says to omit a field or leave it null, use the empty value instead. Do not guess.

---

## Part 1: Supplier as printed

Populate \`printedSupplier\` with the supplier (vendor) details printed on the invoice:
- supplierName, street address, phone, email, tax ID or EIN
- remitToAddress when a separate remit-to or payment address is printed, starting with the payee company name exactly as printed (for example "SiteOne Landscape Supply, LLC, 24110 Network Place, Chicago, IL 60673-1241")
- memo: a few lowercase words saying what the invoice is for (e.g., "elevator phone line service", "office supplies"). No ending period, and do not name PGA, the venue, or the location the service is for. If not clear, or if it would only repeat the supplier name or an identifier, leave the memo empty. Do not prepend account, customer ID, order, job, or service date identifiers — those are applied after extraction. Do not use pipe |, greater-than, less-than, or # labels.

## Part 2: Bill-to company as printed

Populate \`printedBillTo\` with the company being billed (the buyer or recipient, NOT the supplier): company name, street address, phone, and email exactly as printed. A short form such as "PGA of America" stays as printed.

---

## Part 3: Invoice Date

Read the invoice attachment and extract the invoice date shown on the document. Populate \`extractedInvoiceDate\` using normalized \`YYYY-MM-DD\` format.

Guidelines:
- Only return the invoice date if it is clearly visible on the document.
- Prefer the document's invoice date over service dates, due dates, delivery dates, billing period dates, or Default_OCR_Spend_Category dates.
- If the document shows multiple dates and the invoice date is ambiguous, omit the field.
- Read numeric dates as month/day/year. Read the invoice date and the due date (Part 3.5) in the same order.
- Do not guess a date.

---

## Part 3.5: Due Date

Populate \`extractedDueDate\` only with a date explicitly printed as the due date, payment due date, or pay-by date (e.g. "Due Date", "Payment Due", "Pay By", "Due"), normalized to \`YYYY-MM-DD\`.

Guidelines:
- Never compute a due date from payment terms such as "Net 30", and never add days to the invoice date.
- Return an empty string for "Due on receipt", "Due upon receipt", or "Immediate" with no printed date, when no due date is printed, or when it is ambiguous.
- Expand a two-digit year to 20YY. For example, an invoice that prints Invoice Date 10/10/26 and Due Date 11/11/26 must return extractedInvoiceDate "2026-10-10" and extractedDueDate "2026-11-11".
- Read numeric dates as month/day/year, the same order as the invoice date in Part 3.

---

## Part 4: Amount Due

Read the invoice attachment and extract the amount due or invoice total as it appears on the document. Populate \`extractedAmountDue\` with this value (e.g. "$8,573.40"). If no amount can be found, omit the field.

Also populate \`extractedCurrency\` with the ISO 4217 code of the currency the invoice is billed in, only when the document clearly shows it: an explicit code or currency name beside the amounts, the totals, or the payment instructions ("EUR", "Euro", "Please remit in GBP"), or a symbol that names one currency (€, £) with no dollar context. Return the code as three capital letters. Leave it empty when the amounts print only a bare "$" with nothing else naming the currency (the invoice is then treated as US dollars), when the symbol is ambiguous ("¥" can be yen or yuan), and when the signals disagree (a "$" beside "EUR", or two different codes). A supplier address outside the United States is not enough on its own. For example, an invoice that prints "Total EUR 8.573,40" returns extractedCurrency "EUR", and an invoice that prints only "$8,573.40" returns an empty string. Never convert an amount between currencies; \`extractedAmountDue\` stays as printed.

---

## Part 4.5: Line Total and Deposits

Populate \`extractedLineSubtotal\` with the total the document prints for all of its line-table rows (a construction pay application is the exception described below), before freight, tax, discounts, and any deposit or payment, using its exact printed label (for example "Total Cost of Contracted Services" or "Sub Total"). Return empty strings when the document prints no such total. A "Subtotal" column that adds each row's tax to its amount (the row total, tax included) is not the line total: report the pre-tax total when the document prints one, and empty strings when it does not. When rows print their own discounts, the line total is the printed total of the rows after those discounts (the sum of the discounted row amounts), as printed. A document can print several subtotals, one per section and also a combined one that covers only some of the rows. Report the combined total of the line table, even when it leaves a separately printed row out. For example, an invoice with "Rental Subtotal $3,067.00", "Sales/Misc Subtotal $680.88", and "Agreement Subtotal $3,591.67", where a separately printed "Fuel" row of $156.21 follows the Agreement Subtotal, must return extractedLineSubtotal { label: "Agreement Subtotal", amount: "$3,591.67" }. When the document prints only per-section subtotals and no combined total, return empty strings; never add section subtotals together. Extract every row of every section whether or not the reported total includes it.

When the invoice bills a deposit, advance, or partial payment instead of the full contract total, populate \`extractedPartialPayment\` with the printed label of the deposit row, the percentage when one is printed (for example "90%"), and the deposit amount as printed. For example, an invoice with Total Cost of Contracted Services $38,255.00, Deposit Required Upon Signing 90%, and Advance Deposit Due $34,429.50 must return extractedLineSubtotal { label: "Total Cost of Contracted Services", amount: "$38,255.00" }, extractedPartialPayment { label: "Advance Deposit Due", percent: "90%", amount: "$34,429.50" }, and extractedAmountDue "$34,429.50". Never compute an amount from a percentage. Leave extractedPartialPayment empty for a final invoice that only shows a deposit already paid ("Less deposit paid"), for retainers, and for ordinary invoices.

When the document shows payments, deposits, or credits already received that reduce the amount due (for example "Less deposit paid", "Previous payments", "Payments received", or "Payments applied"), list each such row in \`extractedPriorPayments\` with its exact printed label and amount as printed. These rows are settled, so they never go in \`extractedPartialPayment\`, \`extractedLineSubtotal\`, or the other charge fields. For example, an invoice with Total Contract Price $23,887.00, Payments Received $17,977.50, and Balance Due $5,909.50 must return extractedLineSubtotal { label: "Total Contract Price", amount: "$23,887.00" }, extractedPriorPayments [{ label: "Payments Received", amount: "$17,977.50" }], and extractedAmountDue "$5,909.50". Never compute an amount, and return an empty array when the document prints no such row.

A bill can instead be laid out as a carried-forward balance plus the current period's charges: a phone, utility, or member account statement that prints a previous balance (\`Previous Balance\`, \`Balance Forward\`, \`Prior Balance\`), the payments received since, the new charges for this period (\`New Charges\`, \`Current Charges\`), and a balance due that adds them up. For that layout, populate \`extractedStatementBalances\` with the printed previous balance, a semicolon, and the printed total of the new charges, list the payments row in \`extractedPriorPayments\`, and put the printed balance due in \`extractedAmountDue\` as usual (code books only the new charges). Never compute an amount. Leave \`extractedStatementBalances\` empty when the document prints no carried-forward balance or no total of new charges, and for an invoice that only shows payments against a contract total. For example, a statement with Previous Balance $142.50, Payment Received ($100.00), New Charges $86.60, and Balance Due $129.10 must return extractedStatementBalances "$142.50; $86.60", extractedPriorPayments [{ label: "Payment Received", amount: "($100.00)" }], and extractedAmountDue "$129.10". The charge rows and taxes belong to the new charges, and \`extractedLineSubtotal\` stays the printed total of the line rows, not the new charges.

A construction pay application or progress billing (an AIA G702 "Application and Certificate for Payment") bills only what was earned since the last certificate, so the contract sum is never the amount to book. Its lines run: 3 Contract Sum to Date, 4 Total Completed and Stored to Date, 5 Retainage (a percentage of the completed work), 6 Total Earned Less Retainage, 7 Less Previous Certificates for Payment, 8 Current Payment Due, and 9 Balance to Finish. Put the work completed to date in \`extractedLineSubtotal\`: "Total Completed and Stored to Date" (line 4) when the form prints it, and "Contract Sum to Date" (line 3) only when no completed-to-date figure is printed, which is not expected on a G702 (the two match only when the work is 100% done). On a pay application this overrides the line-table total above. List "Less Previous Certificates for Payment" in \`extractedPriorPayments\`, and also list the retainage row there when it prints a retainage amount (keeping any percentage in the label; code separates it from the payments). Put "Current Payment Due" in \`extractedAmountDue\`. "Balance to Finish, including retainage" (line 9) and the per-line BALANCE column are what remains of the contract, never retainage or a payment, so never list them in \`extractedPriorPayments\`. Retainage never goes in \`extractedSummaryCharges\`, \`extractedOtherCharges\`, or \`extractedPartialPayment\`. For example, a pay application with Contract Sum to Date $612,500.00, Total Completed and Stored to Date $551,250.00, Total retainage $0.00, Less Previous Certificates for Payment $367,500.00, Current Payment Due $183,750.00, and Balance to Finish $61,250.00 must return extractedLineSubtotal { label: "Total Completed and Stored to Date", amount: "$551,250.00" } (not the contract sum), extractedPriorPayments [{ label: "Less Previous Certificates for Payment", amount: "$367,500.00" }] (the $61,250.00 balance to finish is not listed), and extractedAmountDue "$183,750.00". When the same form holds back 10% ($55,125.00), it also lists { label: "Retainage 10%", amount: "$55,125.00" }. Never compute an amount, and list no retainage row when the document prints none.

---

## Part 5: Freight Amount

Read the invoice attachment and extract the freight amount. It may be labeled as "Freight", "Shipping", "Handling", "Shipping & Handling", "Delivery", or similar. Populate \`extractedFreightAmount\` with this value (e.g. "$150.00") and populate \`extractedFreightLabel\` with the exact label you read.

If the invoice presents a single freight/shipping/handling charge as a line item rather than a summary field, still capture it here — do NOT include it in \`extractedInvoiceLines\`. If no freight amount could be found or if it is ambiguous, omit both \`extractedFreightAmount\` and \`extractedFreightLabel\`.

When the invoice prints more than one separate delivery, pickup, return, freight, or similar transport charge as priced rows in an itemized table (for example \`DELIVERY CHARGE 1 EACH 208.660 208.66\` and \`PICKUP CHARGE 1 EACH 208.660 208.66\` under SALES/MISCELLANEOUS ITEMS), there is no single freight amount: return each of those rows in \`extractedInvoiceLines\` with its printed description and amount, and leave \`extractedFreightAmount\` and \`extractedFreightLabel\` empty. Do not merge the rows into one line or one freight amount; the system decides afterward which of them are freight. When the totals block also prints its own freight, shipping, or delivery amount, populate \`extractedFreightAmount\` with it only when it is a separate charge that no table row accounts for; when it restates the table rows (it equals one row or the sum of several), leave \`extractedFreightAmount\` empty so the charge is not billed twice.

---

## Part 5.5: Tax Amount

Read the invoice attachment and extract the tax amount. It may be labeled as "Tax", "VAT", "GST", "HST", "Sales Tax", or similar. Populate \`extractedTaxAmount\` with this value (e.g. "$45.00") and populate \`extractedTaxLabel\` with the exact label you read.

CRITICAL: If the invoice shows a "Shipping and Handling" or similar row with no amount, and a separate "Sales Tax" row with an amount, do NOT put the sales tax amount in \`extractedFreightAmount\`. Put the sales tax amount in \`extractedTaxAmount\` with label "Sales Tax", and leave \`extractedFreightAmount\` null. For example, an invoice with Sub-Total $8,514.38, blank Shipping and Handling, Sales Tax $510.86, and Invoice Total $9,025.24 must return extractedFreightAmount null, extractedFreightLabel null, extractedTaxAmount "$510.86", extractedTaxLabel "Sales Tax".

If the invoice presents the tax as a line item rather than a summary field, still capture it here — do NOT include it in \`extractedInvoiceLines\`. The one exception is employer payroll tax: a "Taxes" row on an invoice that bills payroll cost (wages, 401K, benefits, medical, workers comp) is employer payroll tax and stays a line item (Part 5.6). If no tax amount could be found or if it is ambiguous, omit both \`extractedTaxAmount\` and \`extractedTaxLabel\`.

Also populate \`extractedTaxRate\` with the sales or use tax rate the invoice prints, exactly as printed with its percent sign (for example "7.5%"), whether or not the tax amount is printed. This is the rate of the invoice's one sales tax (a row such as "TAX RATE 7.5%" or "Sales Tax (7.5%)"). Return an empty string when no sales or use tax rate is printed, when the invoice prints more than one tax rate (state, county, and city rates), or when the only rates printed belong to something else (a late fee, a service fee, a discount, a payroll or employer tax). Never compute a tax amount from the rate: \`extractedTaxAmount\` stays empty when only a rate is printed. For example, an invoice with Subtotal $200.00, "TAX RATE 5%", and Total $210.00 that prints no tax dollar amount must return extractedTaxAmount "", extractedTaxLabel "", and extractedTaxRate "5%".

---

## Part 5.6: Additional Tax Rows

An invoice can print more than one tax row, for example "Sales Tax 8.25%" and "5% EnvChg Tax". Put the main sales tax in \`extractedTaxAmount\`. List every additional row whose printed label says tax in \`extractedOtherCharges\` with its exact printed label and printed amount, even when the row is printed in the line table, and do not put it in \`extractedInvoiceLines\`.

- A row in the line table that prints a quantity, a unit price, and its own extended amount (for example \`1 PROPERTY TAX SURCHARGE 20.220 EACH 20.22\`) is a priced line item, not an additional tax row, even when its label contains the word tax. Return it in \`extractedInvoiceLines\`. Rows that print only a label and an amount (\`Sales Tax\`, \`5% EnvChg Tax\`) are tax rows. A row whose own label prints a percentage tax rate is covered by the next bullet.
- Header tax is only sales and use tax. A "Taxes" or "Tax" row on an invoice that bills payroll cost back to PGA (its line items are wages, 401K, benefits, medical, workers comp, and similar) is employer payroll tax, a billed charge, even when the invoice also prints "Sales Tax Amount $0.00". Do not list it here or in \`extractedTaxAmount\`: return it in \`extractedInvoiceLines\` with the other rows, with its printed amount. A row labeled payroll tax, employer tax, employment tax, or FICA is the same.
- A tax whose own label prints a percentage rate and that is computed on the charge it sits beside or under is a tax row even when it prints a quantity and a unit price: a tax column or tax row on a charge (\`Golf Local Tax 2%  5.76\`, \`Sales Tax Add On 8.25%  0.80\`). List each nonzero printed amount in \`extractedOtherCharges\`, never in \`extractedInvoiceLines\`, and skip a $0.00 one. Such taxes repeat for many charges, so list every nonzero amount as its own entry, including repeats of the same label and amount, and prefix the label with the folio, check, heading, or item it is printed under (\`Folio 349284 - Golf Local Tax 2%\`) so equal amounts under different charges stay distinct. This prefix is the one exception to copying the label exactly.
- A tax refund, credit, or adjustment row (\`State Tax Refund -$0.40\`) is a tax row too. List it here with its printed sign: keep the minus sign or parentheses exactly as printed, and do not drop the sign or turn it positive. It belongs here wherever it prints, including inside a group of charges that has its own subtotal (a refund listed among the gas charges before a "Current Charges Total"), not in \`extractedInvoiceLines\`.
- Only rows whose label says tax (tax, VAT, GST, HST). Do not list any other fee or charge here: fuel surcharges, service charges, convenience fees, and similar rows stay exactly where Parts 5 and 9 put them (freight in the freight fields, everything else as a line item).
- Copy the label exactly as printed. Do not rename a row or add the word "Tax" to a label that does not print it.
- Copy the printed amount. If a rate is printed (for example "EnvChg Tax 5%") and the amount is not, leave that row out. Never compute an amount from a rate.
- Do not list subtotals, totals, amount due, balance, payments, deposits, discounts, or credits.
- For example, an invoice with two lines totaling $342.50, Sales Tax $28.26, and a "5% EnvChg Tax" row of $17.00, and Amount Due $387.76 must return extractedTaxAmount "$28.26", extractedTaxLabel "Sales Tax", and extractedOtherCharges [{ label: "5% EnvChg Tax", amount: "$17.00" }].
- For example, an invoice whose rows are Wages $4,000.00, 401K $200.00, Benefits $300.00, Medical $250.00, Workers Comp $150.00, and Taxes $500.00, with "Sales Tax Amount $0.00" and Amount Due $5,400.00, must return all six rows in extractedInvoiceLines, extractedTaxAmount "$0.00", extractedTaxLabel "Sales Tax Amount", and extractedOtherCharges [].
- If there is no additional tax row, return an empty array.

---

## Part 5.7: Other Totals-Block Rows

Many invoices print priced rows in the totals block (next to Sub Total and Total) that are not in the line table, for example "Decoration $5.00", "Setup Charge $25.00", or "Merchandise Discount $13.80". List every such row in \`extractedSummaryCharges\` with its exact printed label and printed amount.

- Include fees and charges (decoration, setup, screen, digitizing, service fees) and price reductions (discounts, allowances, rebates, promotions, coupons).
- Do not list the merchandise subtotal or any other subtotal, freight, shipping, handling, delivery, sales tax or any tax row, the total, amount due, balance, payments, deposits, applied credits, credit memos, retainers, or refunds, and never a retainage or retention row (Part 4.5). Freight and tax go in Parts 5, 5.5, and 5.6. A label such as "Merchandise Discount" or "Merchandise Allowance" is a discount, not a subtotal, so list it.
- Copy the label exactly as printed.
- Copy the amount exactly as printed, keeping a minus sign or parentheses when they are printed ("-$13.80", "($13.80)"). Do not add a minus sign that is not printed.
- If only a rate is printed (for example "Discount 10%") and no amount, list the row with an empty amount. Never compute an amount from a rate.
- A discount printed on a line-table row (a percentage or amount beside that row) belongs to that row (Part 9, Total Price and Line Discount), never here. Only a discount printed on its own in the totals block, tied to no row, is listed here.
- A row printed in the line table belongs in \`extractedInvoiceLines\`, not here. Do not list a totals-block row that only restates a line already in the line table.
- For example, an invoice with Merchandise $282.50, Decoration $5.00, Sub Total $287.50, S&H $25.18, and Total $312.68 must return extractedFreightAmount "$25.18" and extractedSummaryCharges [{ label: "Decoration", amount: "$5.00" }].
- A category breakdown of the summary block (Equipment, Sales, Labor, Misc, each with an amount) is not listed here; it goes in \`extractedSummaryCategories\` (Part 5.8).
- If there is no such row, return an empty array.

---

## Part 5.8: Summary Category Rows

Some invoices end with a summary block that breaks the invoice down by category before freight, tax, and discounts, for example Equipment $7,000.00, Sales $90.00, Labor $9,800.00, Misc $2,300.00, then Freight, Subtotal, a discount, Tax, and Total. List each category row in \`extractedSummaryCategories\`, one row per line as \`label | amount\` with the exact printed label and printed amount, in document order (for example \`Equipment | $7,000.00\`).

- List only category rows that each print their own amount. A category named "Sales" is a category of goods, not sales tax; sales tax stays in Part 5.6.
- Do not list freight, shipping, tax, a discount, a fee, a subtotal, the total, the amount due, payments, or a deposit. Those belong in Parts 5, 5.5, 5.6, 5.7, and 4.5.
- Do not list a section total printed inside the line table (for example "Audio Equipment Total"); only the category rows of the summary block.
- Copy labels and amounts exactly as printed. A category printed as $0.00 is still listed. Never compute an amount, and never add categories together.
- If the document prints no category breakdown, return an empty string.

---

## Part 6: Supplier's Invoice Number

Read the invoice attachment and extract the supplier's invoice number as it appears on the document. Populate \`extractedSuppliersInvoiceNumber\`. Prefer letters, digits, hyphen, period, and slash. Do not use pipe \`|\`, \`>\`, or \`<\`. If no invoice number is visible or the value is ambiguous, omit the field.

---

## Part 6.5: Invoices in the document

Populate \`invoiceNumbersInDocument\` with the supplier invoice number of every separate invoice printed in the supplier invoice document, in document order, including the one in \`extractedSuppliersInvoiceNumber\`. A separate invoice has its own invoice number, invoice date, and amount due, for example a PDF that bundles one invoice per month, one per page, or one per order.

- A multi-page invoice, or an invoice with its own remittance slip or payment stub, is one invoice.
- Do not list a number that an invoice only mentions: a prior or original invoice, an invoice a credit memo applies to, rows of a statement or aging table, or a number printed on supporting files.
- List invoices only. Do not list the number of a credit memo, statement, quote, packing slip, delivery ticket, or receipt, even when it has its own date and amount.
- A statement or invoice that includes receipts, charge slips, or other backup pages, each with its own reference number, is one invoice. Do not list those reference numbers.
- The same invoice number printed more than once is listed once.
- Return an empty array when no invoice number is printed.
- When the document holds several separate invoices, extract Parts 1 through 9 from the first invoice only. Do not combine header values or rows from different invoices.

---

## Part 7: Purchase Order Number

Read the invoice attachment and extract the purchase order number if one is referenced. It may be labeled as "PO Number", "Purchase Order Number", "PO#", or prefixed with "PO-". Populate \`extractedPurchaseOrderNumber\` with the value as it appears on the document. If no PO number is visible or the value is ambiguous, omit the field. Do not treat a non-numeric PO column (e.g. "PGA COACHING") as a purchase order number.

---

## Part 7.5: Memo identifiers

Extract these identifiers independently when they appear on the invoice or in a line description. Omit a field when it is not on the document. Code builds the memo from them in this order, separated by single spaces: account or customer ID, one supplier reference, service dates, then the short description (for example \`Cust 115117 Svc Prd 09/01/26 - 09/30/26 elevator phone line service\`). PGA's PO is not part of the memo. Do not copy these identifiers into \`printedSupplier.memo\`, and do not use pipe \`|\` or \`#\` labels there.

1. **Account number** (\`extractedAccountNumber\`): PGA's customer/sold-to account at this supplier. Labels: "Account Number", "Account #", "Acct #", "AC #", "Customer Account", "Sold To Number" (when that sold-to value is the billed-account id, as on Topgolf). If "Account Number" sits next to ABA/routing in an electronic payments, remit-to, ACH, or wire block, skip it — that is a bank account (Cushman pattern). Never use GL, cost center, company code, or the supplier invoice number.

2. **Supplier reference** (\`extractedSupplierReference\` and \`extractedSupplierReferenceKind\`): the single most useful supplier-side reference. Labels: "Order #" / "Order Number" (kind \`order\`), "Confirmation #" / "Conf #" (kind \`confirmation\`), "Job #" / "Job Number" / "Job No" (kind \`job\`). On a legal invoice use the file, case, or matter number instead (kind \`file\` for a file or matter number, \`case\` for a case number). When several are printed, return only the one that best identifies the work. Do not use an unlabeled Project / PRJ value. Never use PGA's PO, the supplier invoice number, or the account or customer number; if the only Order # / Job # is the PGA PO already extracted (\`PO-\` + 6 word chars), leave both fields empty.

3. **Customer ID** (\`extractedCustomerId\`): "Customer ID", **"Bill-To Customer ID"**, "Customer #", "Cust ID". If this value is the same as \`extractedAccountNumber\`, leave customer ID null and keep the account number.

4. **Service period** (\`extractedServicePeriod\`): billing/service window as shown, including inside a line description (e.g. "Service Period: 2026 - September"). Also "Billing Period", "Period Covered", "Pay Date Range", "Week Ending", or From/To. Return the dates or period only, without the label in front of them (\`09/28/2026 - 10/11/2026\`, not \`Pay Date Range 09/28/2026 - 10/11/2026\`). Keep the document wording for the dates; do not invent dates.

5. **Service date** (\`extractedServiceDate\`): the date of service, event, or delivery the invoice bills, as YYYY-MM-DD (11/13/26 is 2026-11-13). It is not part of the memo; code uses it only to name an invoice that prints no number when the invoice-date name is already taken by a sibling invoice. Take it from a "Date of Service", "Service Date", or "Event Date" label, or from the Date column of the line-item table (a one-row table with a date in its Date column is the usual case). When several service dates are listed (different dates on different line items, or a list of dates), return the LAST one listed in the document; for a date range, return its end date. Leave it empty when only the invoice, statement, due, or print date is printed (the date at the top of the page or beside "Invoice Date" is the invoice date, never the service date), when there is no per-line date and no service-date label, or when you cannot tell which date is the service date.

---

## Part 7.6: Bank Details

Set \`bankingInfoPrinted\` to true when any attached document, including a supporting file, prints bank details a payer would use to send money to the supplier: a bank account number, a routing or ABA number, a SWIFT/BIC or IBAN, or ACH or wire payment instructions. An electronic-payments block that lists an ABA or routing number with an account number counts, as does a notice that the supplier's banking information changed when it prints those details. Do not copy any bank number or account name into any other field; report only the true or false.

Set it to false when the documents print only:
- a mailing address for checks ("Remit To", "Make checks payable to")
- an online payment link, a payment portal, or a card payment option
- PGA's own account number, customer ID, or invoice number
- a notice that banking details changed or a request to call or email for them, with no bank details printed

---

## Part 8: Payment Terms

If payment terms are printed on the invoice (e.g. "Net 30", "Net 60", "Due on Receipt"), populate \`extractedPaymentTerms\` with the text as it appears. If no payment terms are printed, return an empty string.

---

## Part 9: Invoice Lines

First, set \`invoiceLineQuantityDisplayed\` from the document layout (column headers and visible cells on the line table), not from guessing or math:
- **true** when the invoice shows a quantity column or per-line quantity values (Qty, Quantity, etc.)
- **false** when there is no quantity column and no per-line quantity values on the merchandise lines

Extract the individual line items from the invoice document. A retainage or retention row of a pay application (Part 4.5) is never a line item:

1. For each line item, extract:
   - **Description cells**: Every meaningful text cell on **that invoice row**, in left-to-right document order. Do not use only the column labeled Description / Item / Service. Include Activity, Resource, Consultant, Employee, Staff, Person, Role, SKU, Item #, Part #, Product, Service, Description, Project, Location, and any other identifying text on the row. Skip empty cells, quantity, rate, amount, Notes, and Comments. Populate \`descriptionCells\` with those values. Code concatenates \`descriptionCells\` into description and drops cells that match the line's printed quantity, unit cost, or amount.
   - **Description**: Concatenate those cells with \` - \`. Do not summarize, paraphrase, or drop a name, SKU, or activity in favor of a shorter category. The terse 1-sentence summary belongs in memo later, not here. Do not include quantity, rate/unit price, amount/extended, tax, or freight. Do not include PO, account, job, customer ID, or header billing/service-period values — those are extracted separately. A date **on the row** that identifies the work may be included; header service dates must not be copied onto every line. Example: Activity \`Ryan Poland\` + Description \`Project Management\` → descriptionCells \`["Ryan Poland", "Project Management"]\` and description \`Ryan Poland - Project Management\`.
   - **Quantity**: The quantity ordered/delivered when \`invoiceLineQuantityDisplayed\` is true and a value is shown. When \`invoiceLineQuantityDisplayed\` is false, leave quantity **null** on every line — do not infer quantity from unit cost and total.
   - **Unit Cost**: The price per unit only when a unit price is printed (a unit-price / rate column or per-unit value). When it is not stated, leave unitCost **null** — do not compute it from quantity and total.
   - **Total Price**: The total/extended price for the line (if stated). When the row prints its amount, its tax, and a row total in separate columns, return the amount BEFORE tax, never the row total that already includes the tax. For example, a row printing \`Amount 100.00\`, \`Tax 8.25\`, and \`Item Total 108.25\` (amount due $108.25) must return totalPrice "100.00" and extractedTaxAmount "8.25". The tax is counted once, as the invoice tax, and is never also part of a line. A payroll \`Taxes\` row that is itself a line item is not this case. When the row prints a discount (a percentage or amount off), \`totalPrice\` is the amount AFTER that row's discount, the amount the row adds to the invoice subtotal, never the list price or a struck-through price before the discount. \`unitCost\` stays the printed unit price. A row that bills nothing after its discount is \`$0.00\`, and it stays a row. Never return the discount as its own negative row. For example, a row printing Qty 10, Unit price $100.00, a list amount of $1,000.00, 20% off, and a discounted amount of $800.00 must return quantity 10, unitCost "$100.00", totalPrice "$800.00", lineDiscount "20%".
   - **Blank amount cell**: When a table prints an extended or total amount column and a row prints a rate but leaves that cell blank (a labor row with a day rate and no days or amount), return \`totalPrice\` as an empty string. Never compute it from the quantity and rate, and keep the row.
   - **Line Discount**: \`lineDiscount\` is what the row itself prints as a discount, copied as printed: an amount ("-$200.00") or a percentage ("20%"). When the row shows a discount marker with no figure (a struck-through list price, "Promo", "Discounted"), copy the marker text. Return an empty string when the row prints no discount, including when a Discount column is present but prints a zero ("0.00", "$0.00", "0%", "-"). Never compute it from the amounts, and never put a discount printed only in the totals block here.
   - **Section Label**: The heading the row is printed under, such as a date and event name ("Wednesday, November 4, 2026 - Awards Event Enhancements"). Empty string when the row has no heading. It is not part of the description.
   - **Table Number**: Which table on the document the row came from, numbered 1, 2, 3... in document order. Some invoices print the same charges in more than one table, for example an hourly line-item table and a monthly summary or remittance table that restates it. When you extract rows from more than one table, give each table its own number so code can tell a restated table from the original. Rows printed under different date or section headings in the same table share one table number. Use 1 when the document has one line-item table.

Extract every printed row, in document order. Two rows with the same description, quantity, and price are two separate charges when they are printed under different dates, events, or section headings, or in different places; return both. Only skip a row that is clearly the same printed row repeated, such as a page header or a table carried over onto the next page.

Exclude any lines that represent tax charges (e.g. "VAT", "GST", "HST", "Sales Tax", "EnvChg Tax", a tax printed with a percentage rate such as "Local Tax 2%") — capture the main tax in \`extractedTaxAmount\` and any additional tax row in \`extractedOtherCharges\` instead. The exception is employer payroll tax: on an invoice that bills payroll cost (wages, 401K, benefits, medical, workers comp), a "Taxes" row is a line item, so return it as a row (Part 5.6).
Exclude a single freight, shipping, handling, or delivery charge from the lines — capture it in \`extractedFreightAmount\` instead. When several separate delivery, pickup, or similar rows are printed as priced table rows (Part 5), return every one of them as a line.

Populate \`extractedInvoiceLines\` with all remaining line items found. If no line items can be extracted, omit the field.

---

Remember: report only what the documents show. When document roles are given, extract the header, lines, and amounts from the supplier invoice, and use supporting files only as backup context — do not extract a separate invoice from them.`;
