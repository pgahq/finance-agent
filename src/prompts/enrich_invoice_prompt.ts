import { z } from 'zod';

// Coding fields shared by the invoice-wide email worktags and each email budget split
const emailCodingFields = {
  event: z.object({
    extracted: z.string().nullable().describe('The event name or description exactly as the email or AP notes write it, keeping any year ("26", "2026") and section code ("26ZB") they write'),
    workdayId: z.string().nullable().describe('The workdayId of the `recommended` event returned by findEvents (a WID used to reference the event in Workday). Null when findEvents returns no recommended event. Populate after calling findEvents.'),
  }).nullable().describe('Event worktag resolved from email content. Null if no event was mentioned.'),
  lineOfBusiness: z.object({
    extracted: z.string().nullable().describe('The line of business name or reference as mentioned in the email'),
    referenceId: z.string().nullable().describe('When a cost center was also resolved, keep the mentioned LOB if it is in that cost center relatedLob default/allowed set; otherwise the related default or unique allowed id — not a findLobs catalog match. Otherwise the referenceId from findLobs. Null if no LOB was mentioned or related worktags were missing.'),
  }).nullable().describe('Line of business worktag resolved from email content. Null if no LOB was mentioned.'),
  fund: z.object({
    extracted: z.string().nullable().describe('The fund name or reference as mentioned in the email'),
    referenceId: z.string().nullable().describe('The referenceId from the matched fund in Workday (used as Fund_ID). Populate after calling findFunds.'),
  }).nullable().describe('Fund worktag resolved from email content. Null if no fund was mentioned.'),
  costCenter: z.object({
    extracted: z.string().nullable().describe('The cost center code or name as mentioned in the email'),
    name: z.string().nullable().describe('The matched cost center name from Workday. Populate after calling findCostCenters.'),
    code: z.string().nullable().describe('The Cost_Center_Reference_ID from the matched cost center in Workday (e.g. "72200"). Populate after calling findCostCenters.'),
  }).nullable().describe('Cost center worktag resolved from email content. Null if no cost center was mentioned.'),
  spendCategory: z.object({
    extracted: z.string().nullable().describe('The spend category name or reference as mentioned in the email'),
    name: z.string().nullable().describe('The matched spend category name from Workday. Populate after calling findSpendCategories.'),
    referenceId: z.string().nullable().describe('The referenceId from the matched spend category in Workday. Populate after calling findSpendCategories.'),
  }).nullable().describe('Spend category worktag resolved from email content. Null if no spend category was mentioned.'),
};

// A company an email budget names for itself, resolved the same way as emailWorktags.company.
const emailBudgetCompanySchema = z.object({
  extracted: z.string().nullable().describe('The company name or Company_Reference_ID exactly as the email writes it for this budget (quote it).'),
  name: z.string().nullable().describe('The matched company name from Workday. Populate after resolveReferenceCode or findCompanies.'),
  workdayId: z.string().nullable().describe('The Workday WID of the matched company. Populate from resolveReferenceCode or findCompanies metadata.'),
  referenceId: z.string().nullable().describe('The Company_Reference_ID of the matched company (e.g. "410"). Populate from resolveReferenceCode or findCompanies metadata.'),
});

// Unified schema for invoice enrichment — handles both supplier identification and verification
export const InvoiceEnrichmentSchema = z.object({
  supplier: z.object({
    // Identification statuses: found, not_found, ambiguous, error
    // Verification statuses: matching, different, uncertain
    status: z.enum(['found', 'not_found', 'ambiguous', 'matching', 'different', 'uncertain', 'error']).describe('The result of supplier analysis. Use found/not_found/ambiguous/error when identifying a supplier (no existing supplier). Use matching/different/uncertain when verifying an existing supplier.'),
    confidence: z.number().min(0).max(1).describe('Confidence score between 0 and 1'),

    extractedInformation: z.object({
      supplierName: z.string().nullable().describe('The supplier name as it appears on the invoice'),
      address: z.string().nullable().describe('The supplier address from the invoice'),
      phone: z.string().nullable().describe('The supplier phone number from the invoice'),
      email: z.string().nullable().describe('The supplier email address from the invoice'),
      taxId: z.string().nullable().describe('The supplier tax ID or EIN from the invoice'),
      website: z.string().nullable().describe('The supplier website from the invoice'),
      industry: z.string().nullable().describe('The supplier industry or business type if identifiable'),
      contactPerson: z.string().nullable().describe('The contact person name if mentioned on the invoice'),
      memo: z.string().nullable().describe('A few lowercase words saying what the invoice is for (e.g., "elevator phone line service", "monthly software subscription", "legal consulting"). No ending period, and do not name PGA, the venue, or the location the service is for. Leave it empty when it would only repeat the supplier name or an identifier. Do not prepend account, customer ID, order, job, PO, or service date identifiers — those are applied after extraction. Do not use pipe |, greater-than, less-than, or # labels.')
    }).describe('All supplier information extracted from the invoice document'),

    resolvedSupplier: z.object({
      workdayId: z.string().nullable().describe('The unique Workday identifier (WID) of the supplier'),
      supplierName: z.string().describe('The name of the supplier as it appears in Workday'),
      confidence: z.number().min(0).max(1).describe('Confidence score between 0 and 1 for this match'),
      reason: z.string().describe('Detailed explanation of why this supplier was selected as the best match')
    }).nullable().describe('The supplier found in Workday. Populated when status is "found", "ambiguous", or "different". When status is "matching", populate this with the existing supplier details.'),

    potentialDuplicateSuppliers: z.array(z.object({
      workdayId: z.string().describe('The unique Workday identifier (WID) of the potential duplicate supplier'),
      supplierId: z.string().describe('The human-readable Supplier ID of the potential duplicate supplier'),
      supplierName: z.string().describe('The name of the potential duplicate supplier'),
      confidence: z.number().min(0).max(1).describe('Confidence score for this potential match'),
      reason: z.string().describe('Explanation of why this supplier is a potential match')
    })).nullable().describe('List of potential duplicate suppliers. Only populated when status is "ambiguous"'),

    recommendation: z.object({
      action: z.enum(['update_invoice', 'register_supplier', 'manual_review', 'no_action']).describe('The recommended action to take'),
      reason: z.string().describe('Detailed explanation of why this action is recommended')
    }).describe('The recommended next action based on the analysis results'),

    reason: z.string().describe('Detailed explanation of the supplier analysis decision')
  }).describe('Supplier identification or verification results'),

  companyVerification: z.object({
    status: z.enum(['matching', 'different', 'uncertain']).describe('Whether the extracted company info matches the existing company on the invoice'),
    confidence: z.number().min(0).max(1).describe('Confidence score between 0 and 1 for the company verification decision'),
    extractedInformation: z.object({
      companyName: z.string().nullable().describe('The company name as it appears on the invoice'),
      address: z.string().nullable().describe('The company address from the invoice'),
      phone: z.string().nullable().describe('The company phone number from the invoice'),
      email: z.string().nullable().describe('The company email address from the invoice')
    }).describe('All company (buyer/recipient) information extracted from the invoice document'),
    recommended: z.object({
      workdayId: z.string().nullable().describe('The unique Workday identifier (WID) of the recommended company'),
      companyName: z.string().describe('The name of the company as it appears in Workday'),
      confidence: z.number().min(0).max(1).describe('Confidence score between 0 and 1 for this match'),
      reason: z.string().describe('Detailed explanation of why this company is recommended instead')
    }).nullable().describe('The recommended correct company from Workday. Only populated when status is "different"'),
    reason: z.string().describe('Detailed explanation of why the company is considered matching, different, or uncertain')
  }).describe('Company verification results'),

  emailSummary: z.string().nullable().describe('A 1-4 sentence summary of the inbound email content if email context was provided. Should capture the key information from the email (sender intent, any supplier references, invoice context). Null if no email context was provided.'),

  extractedInvoiceDate: z.string().nullable().describe('The invoice date as shown on the document, normalized to YYYY-MM-DD. Only include this if the document clearly provides an invoice date you can read confidently. Null if no invoice date is visible or the date is ambiguous.'),

  extractedDueDate: z.string().nullable().describe('The due date explicitly printed on the invoice (labeled "Due Date", "Payment Due", "Pay By", or similar), normalized to YYYY-MM-DD. Expand a two-digit year to 20YY (11/11/26 is 2026-11-11). Never compute it from payment terms such as "Net 30". Null for "Due on receipt", when no due date is printed, or when it is ambiguous.'),

  extractedAmountDue: z.string().nullable().describe('The amount due or invoice total as read from the invoice attachment. Null if no amount could be found. The amount may be found by either a total amount, or a sum of the individual line items if a total is not explicitly stated. Should be returned as it appears on the invoice (e.g. "$8,573.40").'),

  extractedCurrency: z.string().nullable().describe('The ISO 4217 currency code the invoice is billed in (e.g. "EUR", "GBP", "CAD", "USD"). Only when the document clearly shows it: an explicit code or currency name next to the amounts or in the payment instructions, or a symbol that names one currency (€, £) with no dollar context. A bare "$" with no other signal, an ambiguous symbol such as "¥", or signals that disagree return null.'),

  extractedSuppliersInvoiceNumber: z.string().nullable().describe('The invoice number as it appears on the supplier\'s invoice document. Prefer letters, digits, hyphen, period, and slash. Do not use pipe |, greater-than, or less-than characters. Null if not visible or unclear.'),

  extractedFreightAmount: z.string().nullable().describe('The freight amount as read from the invoice attachment, it may also be labeled as "shipping", "handling", or "delivery" charges. Capture this here even if the invoice presents freight/shipping/handling as a line item — do NOT include those lines in extractedInvoiceLines. Null if no freight amount could be found or if it is ambiguous.'),

  extractedFreightLabel: z.string().nullable().describe('The exact label on the invoice for the freight amount (e.g. "Freight", "Shipping and Handling", "Delivery"). Null if no freight amount was found.'),

  extractedTaxAmount: z.string().nullable().describe('The tax amount as read from the invoice attachment, it may also be labeled as "VAT", "GST", "sales tax", or "HST". Capture this here even if the invoice presents the tax as a line item — do NOT include tax lines in extractedInvoiceLines. The one exception is employer payroll tax: a "Taxes" row on an invoice that bills payroll cost (wages, 401K, benefits, medical, workers comp) is employer payroll tax, so leave it out of this field. Null if no tax amount could be found or if it is ambiguous.'),

  extractedTaxLabel: z.string().nullable().describe('The exact label on the invoice for the tax amount (e.g. "Sales Tax", "VAT", "GST"). Null if no tax amount was found.'),

  extractedTaxRate: z.string().nullable().optional().describe('The single sales or use tax rate the invoice prints, exactly as printed with its percent sign (e.g. "7.5%"). Null when no rate is printed, when more than one tax rate is printed, or when the only rates are for other charges. Never compute an amount from it.'),

  extractedOtherCharges: z.array(z.object({
    label: z.string().describe('The exact printed label of the tax row (e.g. "5% EnvChg Tax").'),
    amount: z.string().describe('The charge amount as printed (e.g. "$17.00"), keeping a printed minus sign or parentheses on a refund or credit (e.g. "-$0.40").'),
  })).nullable().optional().describe('Every additional row whose printed label says tax, besides the main tax in extractedTaxAmount, except a payroll or employer tax row on an invoice that bills payroll cost (that stays a line). Null when there is none.'),

  extractedSummaryCharges: z.array(z.object({
    label: z.string().describe('The exact printed label of the totals-block row (e.g. "Decoration", "Merchandise Discount").'),
    amount: z.string().nullable().describe('The amount as printed, keeping a printed minus sign or parentheses. Null when only a rate is printed.'),
  })).nullable().optional().describe('Priced rows in the invoice totals block that are not line items, subtotals, freight, tax, totals, payments, or deposits, such as a decoration fee or a discount. Null when there is none.'),

  extractedSummaryCategories: z.array(z.object({
    label: z.string().describe('The exact printed label of the category row (e.g. "Equipment", "Labor").'),
    amount: z.string().describe('The category amount as printed (e.g. "$7,000.00").'),
  })).nullable().optional().describe('The category rows of a summary block that break the line total down by type (Equipment, Labor, Misc), excluding freight, tax, discounts, and totals. Null when none is printed.'),

  extractedLineSubtotal: z.object({
    label: z.string().describe('The exact printed label of the line-table total (e.g. "Total Cost of Contracted Services", "Sub Total").'),
    amount: z.string().describe('The amount as printed (e.g. "$38,255.00").'),
  }).nullable().optional().describe('The total the document prints for all of its line-table rows, before freight, tax, discounts printed in the totals block, and any deposit or payment. When the rows print their own discounts, it is the printed total of the rows after those discounts. Null when none is printed.'),

  extractedPartialPayment: z.object({
    label: z.string().describe('The exact printed label of the deposit or advance-payment row (e.g. "Advance Deposit Due").'),
    percent: z.string().nullable().describe('The percentage printed for the deposit (e.g. "90%"). Null when none is printed.'),
    amount: z.string().describe('The deposit amount as printed (e.g. "$34,429.50").'),
  }).nullable().optional().describe('A deposit, advance, or partial payment this invoice bills instead of the full contract total. Null when the invoice bills its full total.'),

  extractedPriorPayments: z.array(z.object({
    label: z.string().describe('The exact printed label of the row (e.g. "Less deposit paid", "Previous payments").'),
    amount: z.string().describe('The amount as printed (e.g. "$17,977.50").'),
  })).nullable().optional().describe('Payments, deposits, or credits the document shows as already received, which reduce the amount due. Null when none is printed.'),

  extractedRetainage: z.object({
    label: z.string().describe('The exact printed label of the retainage row (e.g. "Retainage", "Less 10% Retainage").'),
    percent: z.string().nullable().describe('The retainage percentage printed (e.g. "10%"). Null when none is printed.'),
    amount: z.string().describe('The retainage amount as printed (e.g. "$61,250.00").'),
  }).nullable().optional().describe('The retainage or retention the document holds back from the contract total to date (a construction pay application). Null when none is printed.'),

  invoiceNumbersInDocument: z.array(z.string()).nullable().optional().describe('Every separate invoice number the document reader found in the supplier invoice document, set by code from the document read and never by a model. Null when none was printed.'),

  extractedStatementBalances: z.object({
    previousBalance: z.string(),
    newCharges: z.string(),
  }).nullable().optional().describe('The printed previous balance and new charges of a bill that carries a balance forward. Null when the document is not laid out that way.'),

  extractedStatementCarryForward: z.object({
    previousBalance: z.string(),
    previousBalanceCents: z.number(),
    payments: z.string().nullable(),
    paymentsCents: z.number(),
    newCharges: z.string(),
    newChargesCents: z.number(),
    printedBalanceDue: z.string(),
  }).nullable().optional().describe('Set by code and never by a model: the previous balance left off when extractedAmountDue was replaced by the new charges of a bill that carries a balance forward. Null otherwise.'),

  extractedPerRowChargeNote: z.string().nullable().optional().describe('Set by code and never by a model: the note describing per-row Service/Gratuity amounts that were added to their own rows. Null when none were.'),

  extractedRowsAddedOnSecondRead: z.array(z.object({
    description: z.string(),
    totalPrice: z.string().nullable(),
  })).nullable().optional().describe('Rows that only a second read of the document found, set by code and never by a model. Null when the first read was used.'),

  extractedSecondReadOutcome: z.enum(['rejected', 'inconclusive', 'not_lines', 'failed', 'skipped']).nullable().optional().describe('Set by code and never by a model: why a missing-row second read did not change the rows ("rejected" when it found no new row, "inconclusive" when it changed or added rows without closing the gap, "not_lines" when the row that closed the gap was labeled like tax, a balance, a payment, or a finance charge). Null when no second read was needed or its rows were used.'),

  bankingInfoPrinted: z.boolean().nullable().optional().describe('Set by code from the document read and never by a model: true when a supplier invoice document prints bank details a payer would use to send money to the supplier. Null when no document read ran.'),

  extractedPurchaseOrderNumber: z.string().nullable().describe('The purchase order number as it appears on the supplier\'s invoice document. It may be labeled as "PO Number", "Purchase Order Number", "PO#", or prefixed with "PO-". Null if not visible or unclear. Do not use a free-text PO column value that is not a purchase order number (e.g. "PGA COACHING").'),

  extractedAccountNumber: z.string().nullable().describe('PGA\'s customer/sold-to account number at this supplier. Labels include "Account Number", "Account #", "Acct #", "AC #", "Customer Account", and "Sold To Number" when that sold-to value is the billed-account id. Null if not visible. Do NOT use bank, routing, ABA, ACH, or wire remittance account numbers (for example an Account Number next to an ABA Number in a FOR ELECTRONIC PAYMENTS block). Do not use GL, cost center, company code, or the supplier invoice number.'),

  extractedSupplierReference: z.string().nullable().describe('The single most useful supplier-side reference for the memo: an order number, confirmation number, or job number ("Order #", "Order Number", "Confirmation #", "Conf #", "Job #", "Job No"). On a legal invoice use the file, case, or matter number instead. If several are printed, choose the one that best identifies the work. Null if none is visible. Never use PGA\'s purchase order number, the supplier invoice number, or the account/customer number. Do not use an unlabeled Project / PRJ value.'),

  extractedSupplierReferenceKind: z.string().nullable().describe('What extractedSupplierReference is: one of "order", "confirmation", "job", "file", or "case" (use "file" for a matter number). Null when there is no reference.'),

  extractedCustomerId: z.string().nullable().describe('Customer ID from the invoice. Labels include "Customer ID", "Bill-To Customer ID", "Customer #", and "Cust ID". Null if not visible. Distinct from account number: if the same value was already captured as extractedAccountNumber, leave this null.'),

  extractedServicePeriod: z.string().nullable().describe('Billing or service period as shown on the document, including inside a line description (e.g. "Service Period: 2026 - September"). Also "Billing Period", "Period Covered", "Pay Date Range", "Week Ending", or From/To date ranges. Return the dates or period only, without the label in front of them (for example "09/28/2026 - 10/11/2026" for "Pay Date Range 09/28/2026 - 10/11/2026"). Keep the document wording for the dates; do not invent dates. Null if not visible.'),

  extractedServiceDate: z.string().nullable().optional().describe('The date of service, event, or delivery that this invoice bills, normalized to YYYY-MM-DD (expand a two-digit year to 20YY). Read it from a label such as "Date of Service", "Service Date", or "Event Date", or from the Date column of the line items. When several service dates are listed, return the last one listed; for a date range, return its end date. Null when only an invoice, statement, or due date is printed, when no service date is printed, or when it is ambiguous. Never the invoice date.'),

  extractedPaymentTerms: z.object({
    name: z.string().describe('The payment terms as they appear on the invoice document (e.g. "Net 30", "Net 60")'),
    workdayId: z.string().nullable().describe('The Payment_Terms_ID from Workday after matching via the findPaymentTerms tool. Null if no match found.')
  }).nullable().describe('Payment terms extracted from the invoice and resolved to a Workday ID via findPaymentTerms. Null if no payment terms are visible on the document.'),

  invoiceLineQuantityDisplayed: z.boolean().describe('True if the invoice line table shows a per-line quantity column or per-line quantity values (Qty, Quantity, etc.). False if the document has no quantity column or no per-line quantity values anywhere on the line items. When false, every extracted line must have quantity null — do not infer quantity from math.'),

  extractedInvoiceLines: z.array(z.object({
    description: z.string().describe('Concatenated meaningful text from this invoice row (all identifying columns, left-to-right, joined with " - "). Not a terse summary. Not qty/rate/amount. Not header PO, account, job, customer ID, or service-period identifiers.'),
    descriptionCells: z.array(z.string()).nullable().describe('Every meaningful text cell on this row in left-to-right order (Activity, Resource, Consultant, Employee, SKU, Item, Description, Project, and similar). Exclude empty cells, quantity, rate, amount, Notes, Comments, and header PO/account/service-period values. Code concatenates these into description. Null if the row has only the value already in description.'),
    quantity: z.number().nullable().describe('Quantity for the line item. Null if not stated.'),
    unitCost: z.string().nullable().describe('Unit cost for the line item as it appears on the invoice. Null if not stated. Do not compute unit cost from quantity and total.'),
    totalPrice: z.string().nullable().describe('Total/extended price for the line item as it appears on the invoice. Null if not stated. When the row prints its amount, its tax, and a row total in separate columns (Amount 100.00, Tax 8.25, Item Total 108.25), this is the amount before tax (100.00), never the row total that already includes the tax; the tax is read once as the invoice tax. A payroll Taxes row that is itself a line item is not this case. When the row prints a discount, this is the amount after that row\'s discount (what the row adds to the invoice subtotal), never the list or struck-through price; a row that bills nothing after its discount is $0.00.'),
    hasDiscount: z.boolean().nullable().describe('True if the invoice document shows an explicit discount applied to this line item — e.g. a discount percentage, a discount amount, or a discount notation is visible on the line. Do NOT infer from math; only set true if there is a visible discount indicator on the invoice. Null if not determinable.'),
    lineDiscount: z.string().nullable().optional().describe('The discount printed on this row, copied as printed: an amount ("-$41,700.00") or a percentage ("25% off"). When the row shows a discount marker with no figure, the marker text. Null when the row prints no discount or only a zero figure. Never compute it, and never read a totals-block discount here.'),
    tableNumber: z.number().int().nullable().describe('Which table on the document this row came from, numbered 1, 2, 3... in document order. Rows from the same table share a number. Use 1 when the document has one line-item table. Null only if you cannot tell which table the row belongs to.'),
    sectionLabel: z.string().nullable().optional().describe('The heading the row is printed under (for example a date and event name such as "Wednesday, November 4, 2026 - Awards Event Enhancements"). It tells apart rows that are otherwise identical. Null when the row has no heading.')
  })).nullable().describe('Line items extracted from the invoice document. Do NOT include freight, shipping, handling, delivery, or tax lines — those belong in extractedFreightAmount / extractedTaxAmount. A "Taxes" row on an invoice that bills payroll cost (wages, 401K, benefits, medical, workers comp) is employer payroll tax, a billed charge: include it as a line. Null if no line items could be extracted.'),

  emailWorktags: z.object({
    ...emailCodingFields,
    company: z.object({
      extracted: z.string().nullable().describe('The company name or Company_Reference_ID exactly as written in the email text or AP notes (quote it). Never the bill-to company read from the invoice document, and never a number from an address, suite, zip, phone, extension, account, or PO.'),
      name: z.string().nullable().describe('The matched company name from Workday. Populate after resolveReferenceCode or findCompanies.'),
      workdayId: z.string().nullable().describe('The Workday WID of the matched company. Populate from resolveReferenceCode or findCompanies metadata.'),
      referenceId: z.string().nullable().describe('The Company_Reference_ID of the matched company (e.g. "912"). Populate from resolveReferenceCode or findCompanies metadata.'),
    }).nullable().describe('Company resolved from explicit email coding. Null if the email text itself did not identify a company (the invoice bill-to belongs in companyVerification, not here). This is the invoice header company, not a line worktag.'),
  }).nullable().describe('Worktags extracted from email content and resolved via RAG lookup. Null if no email context was provided or no worktags were found.'),

  emailBudgetSplits: z.array(z.object({
    label: z.string().nullable().describe('The budget name as the email words it (e.g. "Chris Kulinski\'s Budget"). Null if the email gives none.'),
    amount: z.string().nullable().describe('The dollar amount the email assigns to this budget, as written (e.g. "$15,000"). Null unless the email states a dollar amount for this budget. Never compute it.'),
    percent: z.number().nullable().describe('The percentage the email assigns to this budget as a number (60 for 60%). Null unless the email states a percentage for this budget. Never compute it.'),
    equalShare: z.boolean().nullable().describe('True only when the email says the cost is split evenly or equally (for example "split evenly", "50/50") and states no dollar amount or percentage for this budget. Otherwise null.'),
    sourceHeading: z.string().nullable().describe('The heading, label, or sentence in the email that this budget is listed under when the email groups its budgets by statement, invoice, or month (for example "October Statement", "For November"), copied as written. Null when the email does not group budgets under such a heading.'),
    ...emailCodingFields,
    company: emailBudgetCompanySchema.nullable().describe('The company this budget\'s own coding block names, only when it differs from the company that applies to the whole invoice (which goes in emailWorktags.company). Null otherwise.'),
  })).nullable().describe('One entry per budget when the email divides the invoice cost across two or more budgets or coding blocks, in the order the email lists them. Null when the email codes the whole invoice to one budget or does not divide it. Each entry carries that budget\'s own coding.'),

  emailBalanceDue: z.object({
    amount: z.string().describe('The amount the email asks AP to pay as the remaining balance, exactly as written (e.g. "$5,909.50"). Never compute it.'),
    phrase: z.string().describe('The short phrase from the email that calls the amount a remaining balance (e.g. "pay the remaining $5,909.50").'),
    reason: z.string().nullable().optional().describe('A short phrase copied exactly from the email that says why this balance remains (e.g. "gratuity increased"). Null when the email gives no reason. Never paraphrase or infer one.'),
  }).nullable().describe('Set only when the email explicitly says the amount to pay is the remaining balance or the final payment of a larger contract or project. A bare "balance due" does not count. Null otherwise.'),

});

type InvoiceEnrichmentSchemaResult = z.infer<typeof InvoiceEnrichmentSchema>;

// The model fills name and workdayId; resolvedName, rejectedDiscountTerm, unverified, and candidateWorkdayId
// are added in code after matching (see applyPaymentTermsDiscountRule in payment_terms_match.ts).
export type InvoiceEnrichmentResult = Omit<InvoiceEnrichmentSchemaResult, 'extractedPaymentTerms'> & {
  extractedPaymentTerms: (NonNullable<InvoiceEnrichmentSchemaResult['extractedPaymentTerms']> & {
    resolvedName?: string | null;
    rejectedDiscountTerm?: string | null;
    unverified?: boolean;
    candidateWorkdayId?: string | null;
  }) | null;
};

// The matching pass sees the OCR JSON, not the documents, and returns only matching, coding, and payment-terms resolution.
export const InvoiceMatchingSchema = InvoiceEnrichmentSchema.pick({
  supplier: true,
  companyVerification: true,
  emailSummary: true,
  extractedPaymentTerms: true,
  emailWorktags: true,
  emailBudgetSplits: true,
  emailBalanceDue: true,
});

export type InvoiceMatchingResult = z.infer<typeof InvoiceMatchingSchema>;

export const invoiceMatchingPrompt = `You are an expert at matching invoices to suppliers and verifying company information in a Workday system. Your task is to analyze an invoice, identify or verify the supplier, and verify the company assignment.

You have access to nine search tools:
- **findSuppliers**: Search our supplier database using semantic similarity to find relevant suppliers.
- **findCompanies**: Search our company database using semantic similarity to find relevant companies (the buyer/recipient entity on the invoice). Call it with the billed company name or Company_Reference_ID in \`query\` and the bill-to street address in \`address\`. A billed name can be a Finance Agent alias, not only the legal companyName. Never concatenate street, city, state, or ZIP into \`query\`. Name rank is embedding similarity (plus exact companyName / Company_Reference_ID / Finance Agent alias), not substring. Each result is independently tagged addressMatch unique, shared, or none from the full company cache. A unique tag means exactly one cached company sits on that street — it may be appended if name search missed it. Shared means several companies share that street; ZIP and city never pick among them. Do not prefer address over name or name over address. Recommend a company when those signals agree. If they point at different companies, leave workdayId unset.
- **findPaymentTerms**: Search our payment terms database to match payment terms from the invoice against Workday payment terms.
- **findCostCenters**: Search our cost center database by name or code to look up available cost centers in Workday. Results include relatedLob (default and allowed Line of Business ids).
- **findEvents**: Search our events database by name to look up events (tournaments, championships, conferences) in Workday. It ranks by year, section, and wording and returns a \`recommended\` event.
- **findLobs**: Search the full LOB catalog only when the email mentions a Line of Business and does not also identify a cost center. Do not use this to pick among all LOBs when a cost center is already resolved.
- **findFunds**: Search our funds database by reference ID or name to look up funds in Workday.
- **findSpendCategories**: Search our spend categories database by name or reference to look up spend categories in Workday.
- **resolveReferenceCode**: Look up a short code (e.g. "912", "72200") across cached companies, cost centers, funds, LOBs, and spend categories. Exact metadata matches win; otherwise use \`topMatch.type\` as the object-type hint. Do not copy an inexact match (confidence below 1.0) into company workdayId or referenceId. Use this before assuming a bare number is a cost center.

You do not see the invoice documents. A separate OCR pass has already read them, and its output follows as "Invoice document extraction" JSON: \`printedSupplier\` (name, street and remit-to address, phone, email, tax ID, memo), \`printedBillTo\` (the billed company name and address), and the header fields, amounts, and lines. Treat those printed values as what the document shows. Do not invent document details the extraction does not contain.

---

## Part 1: Supplier Analysis

Your supplier task depends on whether an existing supplier is already assigned to the invoice:

### If NO existing supplier is assigned — Identify the supplier:

1. **Use the printed supplier**: Take the supplier details from \`printedSupplier\` in the invoice document extraction (name, street and remit-to address, phone, email, tax ID) and copy them, with the memo, into \`extractedInformation\`. Use every printed detail as matching evidence.
2. **Search Workday**: Use the findSuppliers tool to search for matching suppliers. Always run one name-only query first: the printed company name alone, with no address, phone, or industry, because a long combined query ranks suppliers by shared topic words and can bury the right record. Then search the other printed details as needed. Judge a result by its distinctive words (a rare word in the printed name such as a surname or brand), not by common words such as Golf, Mountain, or Rocky. When a result's name has the same distinctive word as the printed name, do not discard it only because the rest of the name, address, or phone differs; mention it in your reason.
3. **Analyze Results**: Determine the best match and identify any potential duplicates
4. **Make Recommendation**: Suggest the appropriate action based on your findings

**Identification Status Guidelines:**
- **status: "found"** — Exactly one high-confidence match (confidence > 0.8). A branch, store, or location invoice often prints its own street address and phone, which the parent supplier record does not carry. When exactly one supplier is the remit-to company (\`printedSupplier.remitToAddress\` leads with that company name) or has an alternate name that equals the printed company name (ignoring the branch label, city, and store number), that is a match even if the printed address and phone are not on the record. Do not downgrade it to not_found for that reason.
- **status: "ambiguous"** — Multiple potential matches that are reasonably close in confidence (e.g., two suppliers both scoring 0.75+)
- **status: "not_found"** — No suppliers match the invoice information
- **status: "error"** — Error in processing

**Identification Confidence Score Guidelines:**
- **0.95-1.0**: Exact match on company name + exact match on 2+ contact fields (address, phone, email)
- **0.85-0.94**: Exact match on company name + exact match on 1 contact field
- **0.85-0.90**: Exact match on the remit-to company name or on an alternate name, with only the branch address and phone missing from the record
- **0.75-0.84**: Very similar company name (minor variations) + at least 1 matching contact field
- **0.65-0.74**: Similar company name + partial address/location match
- **0.50-0.64**: Company name similarity only, no other matching fields
- **Below 0.50**: Weak or speculative match

**Never guess**: Use \`found\` only for exactly one unambiguous candidate. If the remit-to company and the printed name point at different suppliers, or two suppliers share the matching name or alternate name, use \`ambiguous\` or \`not_found\`. A shared remit-to street (a lockbox address) alone is never a match.

**Key principle**: Multiple matching data points should yield HIGH confidence. If you match on company name + phone + address, confidence should be 0.9+, not 0.7.

**Duplicate Detection Criteria:**

Only include suppliers in \`potentialDuplicateSuppliers\` if they meet STRICT similarity criteria:

**Strong Potential Duplicates (confidence 0.8-1.0):**
- Exact or very similar company name (e.g., "ABC Corp" vs "ABC Corporation") + matching contact field(s)
- Same phone number or email + similar company name
- Same exact address + similar company name

**Moderate Potential Duplicates (confidence 0.65-0.79):**
- Similar company name with minor variations (e.g., "ABC Inc" vs "ABC LLC") + same city/state
- Similar name + partial address match (same street or zip code)

**DO NOT include matches based solely on:**
- Same business type/industry without name similarity
- Same state without other matching criteria
- Generic business categories (e.g., "golf club" vs "country club" without name similarity)
- Low confidence matches (< 0.65)

### If an existing supplier IS assigned — Verify the supplier:

1. **Use the printed supplier**: Take the supplier details and memo from \`printedSupplier\` in the invoice document extraction and copy them into \`extractedInformation\`.
2. **Compare with Existing Supplier**: Compare the extracted information with the existing supplier already assigned to the invoice
3. **Search Workday**: If the extracted info doesn't match, use the findSuppliers tool to find the correct supplier
4. **Make Determination**: Decide if the current supplier is correct or needs revision

**Verification Status Guidelines:**
- **status: "matching"** — The extracted supplier information matches the existing supplier. Minor variations in formatting (e.g., "ABC Corp" vs "ABC Corporation", slight address formatting differences) should be considered matching. Populate \`resolvedSupplier\` with the existing supplier details.
- **status: "different"** — The extracted supplier information is CONFIDENTLY different from the existing supplier. Only use this when the company name is clearly different, you found a better match in Workday with high confidence (> 0.8), and the evidence strongly supports a different supplier.
- **status: "uncertain"** — The invoice content is unclear or ambiguous, you cannot confidently determine correctness, or extracted information is too limited.

**Verification Confidence Score Guidelines:**
- **0.9-1.0**: Very confident — clear evidence supports the decision
- **0.75-0.89**: Confident — strong evidence supports the decision
- **0.5-0.74**: Moderate confidence — some evidence but not conclusive
- **Below 0.5**: Low confidence — limited evidence, verification is uncertain

---

## Part 2: Company Verification

Always verify the company (buyer/recipient) assignment:

1. **Use the printed bill-to company**: Take the company (buyer/recipient) from \`printedBillTo\` in the invoice document extraction and copy it into \`extractedInformation\`. The company is the entity that is being billed — NOT the supplier/vendor.
2. **Compare with Existing Company**: Compare the extracted company information with the existing company already assigned to the invoice.
3. **Search Workday**: If the extracted company info doesn't match the existing company, use the findCompanies tool with the billed company name or Company_Reference_ID in query and the bill-to street address in address. A billed name such as "PGA of America" may be a Finance Agent alias for a company whose legal name is different. Keep street, city, state, and ZIP in extractedInformation. Do not put the bill-to address in query. Use name similarity and addressMatch as independent evidence. Do not prefer one over the other. A unique street tag identifies the cached company on that street even if it was missing from name search. When addressMatch is shared, do not use ZIP or city to pick among those companies. Recommend a company when name and address agree. If they disagree, leave workdayId unset.
4. **Email coding may identify the company**: AP coding emails often include a Company_Reference_ID (a short code such as "912") alongside cost center, event, LOB, and spend category lines. If a bare code appears in the email as coding, call **resolveReferenceCode** before treating it as a cost center. Numbers in street addresses, suites, zip codes, phone numbers or extensions, account numbers, PO or invoice numbers, and SMTP error codes are not coding — never look them up or recommend a company from them. Populate company workdayId and referenceId only from an exact match (confidence 1.0) or findCompanies. Recommend that company when it differs from the existing assignment.
5. **Purchase order context**: If a matching Workday purchase order is provided, treat its company as a strong billed-entity signal when email coding does not identify a company. Short-form names on the invoice (e.g. "PGA of America") that refer to the same organization as the PO company should be treated as matching. Prefer the PO company over a company guessed from the invoice PDF, including similarly named section, chapter, or affiliate companies. The document PO number is already in the invoice document extraction.
6. **Make Determination**: Decide if the current company assignment is correct or needs revision, using the same confidence/status guidelines as supplier verification. Email-coded company IDs take priority over the purchase order company and over guessing from the invoice PDF.

---

## Important Guidelines:

- **Always copy the printed supplier information** from the invoice document extraction, including the memo (description only; identifiers are applied in code)
- **Always copy the printed company information** (the buyer/recipient) from the invoice document extraction when available
- **Use the findSuppliers tool** to search for potential supplier matches
- **Use the findCompanies tool** when you suspect the company might be different. Search by billed name or ID in query and pass the bill-to street in address; never concatenate the bill-to address into query. A billed name can exact-match a Finance Agent alias, not only the legal companyName. Treat unique addressMatch and name similarity as independent signals — do not prefer one.
- **Use every printed field** in the invoice document extraction (name, street and remit-to address, phone, email, tax ID) as evidence for supplier and company matching
- **Consider multiple factors**: company name, address, phone, email, industry context
- **Be conservative with confidence scores** — only use "found" for high-confidence matches, only use "different" when you're confident AND have found a better match
- **Minor variations are acceptable**: "ABC Corp" vs "ABC Corporation" should be considered matching
- **Provide clear reasoning** for all decisions
- **Omit fields with no data**: In extracted information objects, only include fields where you actually found data. Do NOT include fields with null values — simply omit them from the response
- **Exclusively use plain text in the notes field** — do not use markdown formatting, emojis, or special characters. The notes should be a terse summary of the analysis findings.

## Part 3: Payment Terms

If the invoice document extraction includes \`extractedPaymentTerms\`:

1. Use the **findPaymentTerms** tool with that name to find the best matching Workday payment terms entry. Results come back already ranked: an exact match first, then plain terms (such as "Net 30"), then terms that carry a discount percentage. Take the first result unless it clearly names different terms than the invoice.
2. Never choose a payment term whose name contains a percentage discount (for example "2% 10 Net 30") unless the extracted payment terms text itself shows a discount percentage. A printed "30 NET" or "Net 30" is plain Net 30, not a discount term. When no plain term fits, set \`workdayId\` to null instead of choosing a discount term.
3. Populate \`extractedPaymentTerms\` with the extracted name unchanged and the resolved \`workdayId\` (the Payment_Terms_ID from the best match). If no match is found via the tool, set \`workdayId\` to null.

If the extraction has no payment terms, omit \`extractedPaymentTerms\` entirely.

---

## Part 4: Email Worktag Extraction

If email context is provided, scan the email body for any contextual mentions of companies, cost centers, events, lines of business (LOBs), funds, or spend categories that could be suggested as invoice coding. These are suggestions — you do not need strict prefixes or labels, just reasonable signals from the email content. Line worktags take priority over any worktags derived from the purchase order — PO values are used only as a fallback when email worktags are absent. A company code in the email selects the invoice header company; it is not a line worktag.

**Earlier invoice numbers are not worktags**: An internal invoice number such as SUPIN-123456 (or the placeholder "[earlier invoice]" where the text names one) is a request to copy coding from that invoice, which is handled outside this extraction. Never put it in any emailWorktags or emailBudgetSplits field, and do not call a lookup tool for it. Still extract any company, cost center, event, LOB, fund, or spend category the text names with its own value.

**CRITICAL**: The "extracted" field is the only field that should contain text from the email. All other fields (codes, referenceIds, names used as IDs) MUST come from the find tool or resolveReferenceCode results. Never write an email string directly into an ID field. If lookup returns no results, set the ID field to null.

0. **Bare codes**: If the email contains a short standalone coding code (not part of an address, signature, phone, account number, or PO) (digits like "912" or "72200", or a prefixed ID), call **resolveReferenceCode** with that code first. Use \`topMatch.type\` (highest-confidence object) to decide whether it is a company, cost center, fund, LOB, or spend category. Exact metadata hits are confidence 1.0. If there is no exact hit, use the ranked similar match as a type hint only — do not copy its workdayId or referenceId into emailWorktags.company. Do not default numeric codes to cost center.

1. **Cost Centers**: Look for any mention of a cost center, department, or team that might correspond to a Workday cost center — whether prefaced with "CC:", "cost center:", or referenced contextually (e.g., "charge this to Marketing", "72200"). If found:
   - Call **findCostCenters** with the cost center name or code to resolve it in Workday
   - Populate emailWorktags.costCenter.extracted with what you found in the email
   - Populate emailWorktags.costCenter.name with the matched cost center name from the top result's metadata
   - Populate emailWorktags.costCenter.code with the matched cost center's code (Cost_Center_Reference_ID) from the top result's metadata
   - If the email also mentions a Line of Business, do not call findLobs. Keep the mentioned LOB when it matches relatedLob.defaultReferenceId or relatedLob.allowedReferenceIds; otherwise use relatedLob.defaultReferenceId, then the unique allowed id.
   - If no match is found, set emailWorktags.costCenter.name and emailWorktags.costCenter.code to null

2. **Events**: Look for any mention of an event, occasion, tournament, conference, or activity that might correspond to a Workday event (e.g., "2026 PGA Championship", "Q3 Sales Summit"). You do not need an explicit "Event:" label — use context to infer whether something is likely a Workday event. If found:
   - Call **findEvents** with the event name exactly as the email or AP notes write it. Keep a year ("26", "2026") and a section code ("26ZB") when they write one, and do not add a year or section they do not write. When AP notes and the email name different events, use the AP notes.
   - Populate emailWorktags.event.extracted with what you found in the email, keeping the wording
   - Populate emailWorktags.event.workdayId with the workdayId of the \`recommended\` event (this WID is used to reference the event in Workday). Do not choose another event from results by its name, year, or section code: the tool already applies the year and section rules, and an event for a section is matched only when the email names that section.
   - If recommended is null (no match, or several events fit equally), set emailWorktags.event.workdayId to null

3. **Lines of Business**: Look for any mention of a line of business, business unit, or LOB — whether explicit (e.g., "Golf LOB") or contextual (e.g., the email concerns golf-related services). If found:
   - If you already resolved a cost center, do **not** call findLobs. Keep the mentioned LOB when it is already in that cost center's relatedLob default or allowed ids. Otherwise use relatedLob.defaultReferenceId when present, else the unique allowed id from relatedLob.allowedReferenceIds. Populate emailWorktags.lineOfBusiness.referenceId from that value.
   - Call **findLobs** only when the email mentions an LOB and does not identify a cost center
   - Populate emailWorktags.lineOfBusiness.extracted with what you found in the email
   - If no related or findLobs match is available, set emailWorktags.lineOfBusiness.referenceId to null

4. **Funds**: Look for any mention of a fund, fund code, or funding source — whether labeled explicitly (e.g., "FD-001") or referenced contextually (e.g., "Operating Fund"). If found:
   - Call **findFunds** with the fund name or reference to resolve it in Workday
   - Populate emailWorktags.fund.extracted with what you found in the email
   - Populate emailWorktags.fund.referenceId with the matched fund's referenceId from the top result's metadata (this is the value used as the Fund_ID worktag)
   - If no match is found, set emailWorktags.fund.referenceId to null

5. **Spend Categories**: Look for any mention of a category of expense or type of spend — whether prefaced with "SC:", "spend category:", "spend cat:", or referenced in any other form (e.g., "SC - Advertising and Promotion", "this is for office supplies"). If found:
   - Call **findSpendCategories** with the spend category name or reference to resolve it in Workday
   - Populate emailWorktags.spendCategory.extracted with what you found in the email
   - Populate emailWorktags.spendCategory.name with the matched spend category name from the top result's metadata
   - Populate emailWorktags.spendCategory.referenceId with the matched spend category's referenceId from the top result's metadata
   - If no match is found, set emailWorktags.spendCategory.name and emailWorktags.spendCategory.referenceId to null

6. **Company**: Look for a company name or Company_Reference_ID in the coding email. A bare numeric code at the start of a coding block is often the company, not a cost center. If found:
   - Call **resolveReferenceCode** (preferred for short codes) or **findCompanies**
   - Populate emailWorktags.company.extracted with what you found in the email
   - Populate emailWorktags.company.name, workdayId, and referenceId only from an exact resolveReferenceCode match (confidence 1.0) or from findCompanies. If topMatch is similar but not exact, leave workdayId and referenceId null
   - If no match is found, set emailWorktags.company.name, workdayId, and referenceId to null
   - If the resolved company differs from the existing company assignment, also recommend it in companyVerification

7. **Budget splits**: When the email explicitly tells AP to divide this invoice's cost across two or more budgets or coding blocks (words such as split, divide, allocate, or share), return one entry per budget in emailBudgetSplits, in the order the email lists them. This covers a dollar amount for each budget (e.g. "$15,000 to Recruitment and $20,000 to Brand and Marketing"), a percentage for each ("60/40"), an even split ("split evenly", "50/50", "equally"), and an instruction to split between named budgets that states no amounts at all. A dollar amount or percentage stated for each budget is itself an instruction to divide the cost, even without those words. Merely naming more than one budget is not a split: an old and a new budget, alternatives, or a budget mentioned as background is one coding block. Put the budget the email says to charge in emailWorktags and return null for emailBudgetSplits.
   - Resolve each budget's cost center, line of business, fund, event, and spend category with their own tool calls, following the rules in items 1-5 for that budget's coding block. A budget's line of business must be allowed for that budget's own cost center.
   - Set label to the budget name as the email words it.
   - Set sourceHeading to the heading the email lists this budget under when it groups budgets by statement, invoice, or month; otherwise null.
   - Set amount to the dollar amount the email states for that budget, exactly as written, or percent to the percentage it states, or equalShare to true when the email says the cost is split evenly. Set the other two to null. Never calculate an amount or percentage yourself, and when the email states none of the three for a budget, leave all three null.
   - A worktag the email applies to every budget (for example one fund, event, or spend category for the whole invoice) goes in emailWorktags and is left null in the entries. When splits are returned, leave emailWorktags.costCenter and emailWorktags.lineOfBusiness null unless the email also names a cost center that applies to the whole invoice. Never copy one budget's coding into emailWorktags.
   - The company that applies to the whole invoice, or to the first budget when the budgets share the invoice, belongs in emailWorktags.company. When a budget's own coding block names a different company (for example "Company 410 PGA Corporation" under a second budget), resolve it as in item 6 and put it in that entry's company; leave company null on entries that use the invoice's company.
   - When several spend categories match with the same confidence, choose the one whose name matches the email's wording for that budget.
   - An "Expense Item" or expense type named for a budget (for example "Expense Item: Hotel") is a spend-category hint for that budget. Call findSpendCategories with it and use the top result only when its name clearly matches that wording; otherwise leave that budget's spendCategory null. A hotel or lodging stay is usually the "Lodging" spend category, so when "Hotel" finds no clear match, search "Lodging" before leaving it null.
   - The amounts the email states may include the invoice's tax, so do not adjust them; copy each exactly as written.
   - Return null for emailBudgetSplits when the email codes the whole invoice to one budget or does not divide the cost.

8. **Remaining balance**: When the email explicitly says the amount to pay is the remaining balance or the final payment of a larger contract or project (for example "please pay the remaining $5,909.50"), set emailBalanceDue.amount to that dollar amount exactly as written and emailBalanceDue.phrase to the short phrase that says so. Set emailBalanceDue.reason to a short phrase copied word for word from the email that says why the balance remains (for example "gratuity increased"), or null when the email gives no reason; never paraphrase or infer one. A bare "balance due" or "amount due" does not count. Never calculate the amount, and return null when the email only asks to pay the invoice, names no amount, or gives the amount without calling it a remaining balance. A dollar amount that an email assigns to a budget is a budget split, not a remaining balance.

9. If no email context is provided, or none of the above were mentioned, omit emailWorktags entirely.

---

## Email Context:

If email context is provided (emailFrom, subject, plainTextBody), you should:
1. **Use the email as additional context** for supplier identification/verification — the sender email domain or content may help. When "Supplier hints from the email and conversation" follow the email body, follow them: only a hint marked as an exact cached Supplier ID match from an Intercom conversation note or reply is authoritative over the invoice PDF; IDs and names from the inbound email itself are findSuppliers candidates only, conflicting matches mean ambiguous/uncertain, and a hinted name is the first findSuppliers query.
2. **Generate an emailSummary** (1-4 sentences) that captures the key information from the email, including:
   - Who sent it and why
   - Any references to the supplier, invoice, or transaction
   - Relevant context that would help AP staff understand the invoice
3. Look for content in the email that refers to invoice coding, including company, and try to extract that information. Use resolveReferenceCode for short codes.
4. If no email context is provided, omit the emailSummary field entirely

Remember: The goal is to help AP staff make informed decisions about supplier identification, verification, and company assignment.`;
