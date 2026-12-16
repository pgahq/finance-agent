import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { debug } from '@pga/logger';
import { normalizePrintedDate } from './prompts/invoice_ocr_prompt.js';
import { throwIfDeadlineReached, withHandler, withProcessorHandler, type ProcessingContext } from './lib/handlers.js';
import {
  enrichInvoiceFromAttachments,
  formatAmountNotes,
  formatChargeReviewNotes,
  formatCompanyNotes,
  formatEmailCompanyNotes,
  describeEmailCompanyReview,
  formatEmailWorktagNotes,
  formatEmailBudgetSplitNotes,
  describeEmailBudgetSplit,
  suggestedBudgetCostCenters,
  formatFreightAmountNotes,
  formatInvoiceDateNotes,
  formatDueDateNotes,
  formatInvoiceLinesNotes,
  formatInvoiceNumberNotes,
  formatFreeRowsNotes,
  formatRateOnlyRowsNotes,
  formatSupplierSummaryNotes,
  formatBreakdownRowNotes,
  formatLineDiscountNotes,
  formatLinePriceReviewNotes,
  formatLineTotalReviewNotes,
  formatTotalsChargeReviewNotes,
  formatPoLineReviewNotes,
  formatPositivePoQuantityNotes,
  formatMemoIdentifierNotes,
  formatBankingInfoNotes,
  formatPaymentTermsNotes,
  formatPurchaseOrderNotes,
  formatSupplierNotes,
  formatTaxAmountNotes,
} from './lib/invoice_enrichment.js';
import { formatShipToStandInNotes } from './lib/ship_to_stand_in.js';
import { describePaymentTerms } from './lib/payment_terms_match.js';
import {
  applyInvoiceMemoIdentifiersToLines,
  composeInvoiceMemo,
  hasMemoIdentifiers,
  describeSuppliersInvoiceNumber,
  supplierNameForInvoiceNumber,
  memoIdentifiersFromEnrichment,
} from './lib/invoice_memo.js';
import { findSolePurchaseOrderNumber, normalizePurchaseOrderNumber } from './lib/purchase_order.js';
import { getCostCenterRelatedLobsByCodes, getCostCenterWorkdayIdsByCodes, getOrgWorktagKindsByIds } from './lib/database.js';
import {
  buildFinalInvoiceLines,
  unlinkedPoRowsNote,
  chargeReconciliationLogSummary,
  chargeReconciliationMessages,
  CHARGE_RECONCILIATION_FALLBACK_FIELD,
  extractedChargeCheck,
  extractedChargeReconciliation,
  formatAmountCheckNotes,
  mergeAmountCheckMessages,
  lineTotalMismatchNote,
  normalizeSupplierInvoiceLineAmounts,
  positivePoQuantityNote,
  unitCostFromLineTotalNote,
  overlaySharedPoWorktagsOnUnmatchedLines,
  prepareInvoiceCharges,
  resolveHeaderChargeAmounts,
  restoreClearedFreightFromRows,
  freeRowsNote,
  rateOnlyRowsNote,
  zeroAmountLinesNote,
  removeFreeRows,
  removeRateOnlyRows,
  removeZeroAmountLines,
  resolveInvoiceLineQuantityDisplayed,
  freightFromRowsMessage,
  savedInvoiceFreightAmount,
  splitFreightLines,
  withComposedLineDescriptions,
  type EmailBudgetSplitOutcome,
  type EmailWorktags,
  type FinalInvoiceLine,
  type LineFallbacks,
} from './lib/invoice_lines.js';
import { applyPrintedLineDiscounts, applyPrintedTaxCharges, deriveTaxFromPrintedRate, hasPrintedSettlement, removeBreakdownRows, isPayrollRechargeInvoice, isPayrollTaxCharge, mergePrintedTaxRows, placeChargesOnPoServiceLines, placePayrollTaxCharges, netSummaryCreditsIntoSingleLine, placeSummaryCharges, quantityOnlyRowCount, planSummaryTieOut, summaryCreditCents, reinterpretSinglePriceLinesForCharges, settlePlacedSummaryLines, type PlacedSummaryCharges } from './lib/header_charges.js';
import { earlierInvoiceWindow, statementAmountDueNote, statementLookupFor, statementNotesFor } from './lib/statement_balance.js';
import { hasPrintedRetainage, reviewAmountDueGapCents, subtotalFreightCents, formatLineSubtotalNotes, formatPartialPaymentNotes, lineSubtotalReviewNote, planBalanceInvoice, type BalanceInvoiceInput, planPartialPayment, poTotalReviewNote, resolveBalancePoLineTie, resolveLumpSumPoLine, secondReadRowsNote, verifiedBalanceReason } from './lib/partial_payment.js';
import type { RelatedLob } from './lib/related_worktags.js';
import { isInvoiceMarkedForSkip, isWorkdayTaskNotAuthorizedError, isWorkdayValidationError, recordInvoiceValidationFailure } from './lib/invoice_validation_failures.js';
import { notifyEnrichmentResult, notifyResult } from './lib/slack.js';
import type { InvoiceData } from './lib/types.js';
import type { AppliedFallback, PurchaseOrderLine, PurchaseOrderSupplier } from './lib/workday.js';
import { detectInvoiceCurrency, formatCurrencyNotes, resolveInvoiceCurrency, type InvoiceCurrencyDecision } from './lib/invoice_currency.js';
import { formatPurchaseOrderSupplierNotes, purchaseOrderSupplierReviewLine, resolvePurchaseOrderSupplier, supplierToSubmit } from './lib/po_supplier.js';
import { formatEventNotAppliedNotes, formatEventRejectedNotes } from './lib/event_worktag.js';
import { resolveCompanyFromEmail, type EmailCompanyMatch } from './lib/reference_ids.js';
import { detectCodingReference, redactCodingReferences } from './lib/coding_reference_text.js';
import { loadIntercomEmailContext, mergeEmailContext } from './lib/enrich_email_context.js';
import {
  applyCodingReference,
  debugCodingReference,
  explicitCoding,
  formatCodingReferenceNotes,
  lookupCodingReference,
  reconcileLineFallbacks,
  unappliedCodingReference,
  withCompanyOutcome,
  type CodingReferenceOutcome,
  type ReferenceInvoiceCoding,
} from './lib/coding_reference.js';
import { budgetCompanyOptions, budgetSplitOptions, buildEmailWorktags } from './lib/email_worktags.js';
import { emailCodingText } from './lib/email_coding_text.js';
import { invoiceAttachmentClusteringMode } from './lib/invoice_attachment_clustering_flag.js';
import { snapshotAgentWrite, snapshotEnrichBaseline } from './lib/invoice_snapshots.js';
import { annotateSupplierInvoice, executeWorkdayQuery, formatPurchaseOrderLineFallbackNotes, getInboundEmailsForOCRInvoices, getPurchaseOrder, findSupplierInvoiceNumbersByTotal, getSupplierAcceptedCurrencies, getSupplierInvoiceWithAttachments, getWorkQueueTagWIDs, isPurchaseOrderClosedForInvoicing, isPurchaseOrderLineNoteFallback, markPurchaseOrderLineAvailability, parsePurchaseOrder, purchaseOrderLineFallbackNote, submitSupplierInvoiceUpdate } from './lib/workday.js';

const MODIFIED_TAG_REF_ID = process.env.WORKDAY_AGENT_MODIFIED_TAG_REF_ID || 'FINAGENT-invoice-modified';
// Enrich has 300 seconds, so it reads again only when the first read was quick; a skipped second read costs a review note, a timeout costs the invoice.
const ENRICH_RETRY_MAX_FIRST_READ_MS = 30_000;
const DEFAULT_SUPPLIER_WID = process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
const INVOICE_MOD_ENABLED = process.env.INVOICE_MOD_ENABLED !== 'false'; // enabled by default

function invoiceNumberOf(invoice: { Invoice_Number?: unknown } | undefined): string | undefined {
  return typeof invoice?.Invoice_Number === 'string' && invoice.Invoice_Number ? invoice.Invoice_Number : undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function invoiceNumberText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function buildQuery(context: Parameters<typeof getWorkQueueTagWIDs>[0]): Promise<string> {
  const wids = await getWorkQueueTagWIDs(context, [MODIFIED_TAG_REF_ID]);

  const widList = wids.map(wid => `'${wid}'`).join(', ');

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().split('T')[0];

  return `
  SELECT
    workdayID,
    OCRSupplierInvoice,
    supplier,
    company1
  FROM supplierInvoices (dataSourceFilter = supplierInvoicesFilter)
  WHERE OCRSupplierInvoice is not empty
    AND workQueueTags not in (${widList})
    AND invoiceStatusAsText = 'Draft'
    AND isCanceled = false
    AND invoiceReceivedDate >= '${yesterdayStr}'
    AND invoiceIsPaid = false
    AND invoiceIsPartiallyPaid = false
  LIMIT 5
`;
}


// Query function - scheduled daily
export const handler = withHandler(async (context) => {
  const processorFunctionName = `${process.env.AWS_STACK_NAME}-EnrichInvoiceProcessor`;

  const [invoiceQuery, emailMap] = await Promise.all([
    buildQuery(context).then(query => executeWorkdayQuery(context.workdayConfig, query)),
    getInboundEmailsForOCRInvoices(context.workdayConfig),
  ]);

  const allData = invoiceQuery.data;
  if (!allData || !Array.isArray(allData) || allData.length === 0) {
    debug('No invoices found to process');
    return;
  }

  debug(`Found ${allData.length} invoices, ${emailMap.size} email mappings`);

  const lambda = new LambdaClient({ region: process.env.AWS_REGION });

  for (const invoice of allData) {
    const inv = invoice as any;
    const emailContext = emailMap.get(inv.workdayID) || undefined;
    debug(`Invoice ${inv.workdayID}: emailContext ${emailContext ? 'found' : 'not found'}`);
    if (emailContext) {
      debug(`Email context for ${inv.workdayID}:`, emailContext);
    }
    const enrichedInvoice = { ...inv, emailContext };

    await lambda.send(new InvokeCommand({
      FunctionName: processorFunctionName,
      InvocationType: 'Event',
      Payload: JSON.stringify({
        data: [enrichedInvoice],
        page: 1,
        totalPages: 1
      })
    }));
  }
});

// Processor function - invoked by query function
export const processor = withProcessorHandler(async (context, invoices, _event, options) => {
  // Process single invoice (invoices will be array with one item)
  const abortSignal = options?.abortSignal;
  for (const invoice of invoices) {
    await throwIfDeadlineReached(abortSignal);
    await processInvoice(context, invoice as InvoiceData, abortSignal);
  }
});
async function processInvoice(
  context: ProcessingContext,
  invoiceData: InvoiceData,
  abortSignal?: AbortSignal
): Promise<void> {
  const startTime = Date.now();

  if (await isInvoiceMarkedForSkip(context.invoiceValidationFailuresConfig, invoiceData.workdayID)) {
    debug(`Skipping invoice ${invoiceData.workdayID} because it is already marked in the validation skip registry`);
    return;
  }

  debug(`Processing invoice with workdayID: ${invoiceData.workdayID}`);

  try {
    // Get detailed invoice data with attachments using SOAP API
    const { invoice: detailedInvoice, presignedAttachments: processedAttachments } = await getSupplierInvoiceWithAttachments(
      context,
      invoiceData.workdayID
    );

    debug(`Successfully processed ${processedAttachments.length} attachments`);

    const canModifyInvoice = INVOICE_MOD_ENABLED;
    const rawEmailContext = mergeEmailContext(
      invoiceData.emailContext,
      await loadIntercomEmailContext(detailedInvoice, process.env, { failOpen: !canModifyInvoice })
    );
    // An invoice number named for coding is a request to copy that invoice's coding, not a worktag value, so the
    // matching model and every code lookup read the text without it.
    const codingReferenceDetection = detectCodingReference(rawEmailContext, { ownInvoiceNumber: invoiceNumberOf(detailedInvoice) });
    invoiceData = { ...invoiceData, emailContext: redactCodingReferences(rawEmailContext, codingReferenceDetection) };

    const existingSupplier = invoiceData.supplier?.descriptor
      ? { descriptor: invoiceData.supplier.descriptor, id: invoiceData.supplier.id }
      : undefined;

    const existingCompany = invoiceData.company1?.descriptor
      ? { descriptor: invoiceData.company1.descriptor, id: invoiceData.company1.id }
      : undefined;

    debug(existingSupplier ? 'Enriching invoice with existing supplier' : 'Enriching invoice - no supplier assigned');
    const result = await enrichInvoiceFromAttachments(
      detailedInvoice,
      processedAttachments,
      existingSupplier,
      existingCompany,
      invoiceData.emailContext,
      undefined,
      undefined,
      abortSignal,
      // An annotate-only run never submits lines, so a second read for missing rows would be wasted.
      { retryMissingRows: canModifyInvoice, retryMaxFirstReadMs: ENRICH_RETRY_MAX_FIRST_READ_MS }
    );
    debug('Enrichment result:', result);

    if (result.supplier.status === 'error') {
      throw new Error(`Invoice enrichment returned error status: ${result.supplier.reason}`);
    }

    const processingTime = Date.now() - startTime;
    const extractedInvoiceDate = result.extractedInvoiceDate || undefined;
    const extractedDueDate = normalizePrintedDate(result.extractedDueDate) ?? undefined;

    const resolvedSupplierWID = result.supplier.resolvedSupplier?.workdayId
      ?? (result.supplier.status === 'matching' ? existingSupplier?.id : undefined);
    const targetSupplierWID = resolvedSupplierWID ?? DEFAULT_SUPPLIER_WID;
    const recommendedCompanyWID = result.companyVerification?.status === 'different'
      ? result.companyVerification.recommended?.workdayId ?? undefined
      : undefined;
    const namedCompany = await resolveCompanyFromEmail({
      db: context.dbConnection,
      emailBody: invoiceData.emailContext?.plainTextBody,
      codingText: emailCodingText(invoiceData.emailContext),
      apNotes: invoiceData.emailContext?.adminConversationParts,
      emailCompany: result.emailWorktags?.company,
    });
    let codingReference: ReferenceInvoiceCoding | undefined;
    let codingReferenceOutcome: CodingReferenceOutcome | undefined;
    if (codingReferenceDetection.ambiguous) {
      codingReferenceOutcome = unappliedCodingReference('ambiguous_references', codingReferenceDetection);
    } else if (codingReferenceDetection.request && !canModifyInvoice) {
      codingReferenceOutcome = unappliedCodingReference('not_modifying', codingReferenceDetection);
    } else if (codingReferenceDetection.request) {
      const lookup = await lookupCodingReference(context, codingReferenceDetection.request, {
        resolveOrgWorktagKinds: (ids) => getOrgWorktagKindsByIds(context.dbConnection, ids),
        excludeWorkdayId: invoiceData.workdayID,
      });
      if (lookup.status === 'found') codingReference = lookup.coding;
      else codingReferenceOutcome = unappliedCodingReference(
        lookup.status === 'ambiguous' ? 'ambiguous_invoice' : 'not_found',
        codingReferenceDetection
      );
    }
    // A company the note or email names itself outranks the earlier invoice's company.
    const referenceCompany = !namedCompany && codingReference?.company && codingReferenceDetection.request?.fields.includes('company')
      ? codingReference.company
      : undefined;
    let emailCompany = namedCompany ?? referenceCompany;
    let companyWID = emailCompany?.workdayId ?? recommendedCompanyWID;
    const reviewOf = (company: EmailCompanyMatch | undefined) => company?.workdayId ? {
      appliedName: company.name,
      referenceId: company.referenceId,
      origin: company.origin,
      ...(recommendedCompanyWID && company.workdayId !== recommendedCompanyWID
        ? { conflictWith: 'bill_to' as const, conflictName: result.companyVerification?.recommended?.companyName }
        : {}),
    } : undefined;
    let emailCompanyReview = reviewOf(emailCompany);

    debug(`Supplier resolution: status=${result.supplier.status}, targetSupplierWID=${targetSupplierWID ?? 'none'}`);
    debug(`Company resolution: status=${result.companyVerification?.status}, emailCompany=${emailCompany?.referenceId ?? emailCompany?.workdayId ?? 'none'}, companyWID=${companyWID ?? '(none - keeping existing)'}`);

    const composedSuppliersInvoiceNumber = describeSuppliersInvoiceNumber({
      invoiceNumber: result.extractedSuppliersInvoiceNumber,
      accountNumber: result.extractedAccountNumber,
      invoiceDate: extractedInvoiceDate,
      supplierName: supplierNameForInvoiceNumber(
        result.supplier.extractedInformation?.supplierName,
        result.supplier.resolvedSupplier?.supplierName,
        result.supplier.status === 'matching' ? existingSupplier?.descriptor : undefined,
      ),
    });
    // Create makes up a number from the invoice date, moves to the service date when a sibling holds it, and
    // suffixes a remaining duplicate (RIVE111326-2). Enrich never reserves and can read a different date, so it
    // keeps any number already in that generated form for this supplier
    // prefix instead of renaming the invoice or colliding with a sibling. Account-number invoices keep a base-N suffix.
    const currentSuppliersInvoiceNumber = invoiceNumberText(detailedInvoice.Suppliers_Invoice_Number);
    const composedNumber = composedSuppliersInvoiceNumber.number;
    const generatedPattern = composedSuppliersInvoiceNumber.generated && composedNumber
      ? composedSuppliersInvoiceNumber.basis === 'account'
        ? new RegExp(`^${escapeRegExp(composedNumber)}(-\\d+)?$`)
        : composedNumber.length > 6
          ? new RegExp(`^${escapeRegExp(composedNumber.slice(0, -6))}\\d{6}(-\\d+)?$`)
          : undefined
      : undefined;
    const keepsSiblingSuffix = Boolean(
      generatedPattern && currentSuppliersInvoiceNumber && generatedPattern.test(currentSuppliersInvoiceNumber)
    );
    const extractedSuppliersInvoiceNumber = keepsSiblingSuffix ? undefined : composedSuppliersInvoiceNumber.number;
    const extractedAmountDue = result.extractedAmountDue ?? undefined;
    const currencyAmountTexts = [result.extractedAmountDue, result.extractedFreightAmount, result.extractedTaxAmount];
    const documentCurrency = detectInvoiceCurrency({ extractedCurrency: result.extractedCurrency, amountTexts: currencyAmountTexts }).code ?? undefined;
    let currencyDecision: InvoiceCurrencyDecision | undefined;
    const rawPurchaseOrderNumber = result.extractedPurchaseOrderNumber || undefined;
    const normalizedPurchaseOrderNumber = rawPurchaseOrderNumber
      ? `PO-${rawPurchaseOrderNumber.replace(/^[Pp][Oo]-?/, '')}`
      : undefined;
    const invoicePurchaseOrderNumber = /^PO-\w{6}$/.test(normalizedPurchaseOrderNumber ?? '')
      ? normalizedPurchaseOrderNumber
      : undefined;
    // The one PO the inbound email names wins over the invoice PO; an email naming several POs names none.
    const emailPurchaseOrderNumber = findSolePurchaseOrderNumber([
      invoiceData.emailContext?.subject,
      invoiceData.emailContext?.plainTextBody,
    ]);
    let extractedPurchaseOrderNumber: string | undefined = canModifyInvoice ? undefined : invoicePurchaseOrderNumber;
    let poLines: PurchaseOrderLine[] | undefined;
    let poSupplier: PurchaseOrderSupplier | undefined;
    let poClosedForInvoicing = false;
    let emailPurchaseOrderNotFound = false;
    const candidatePurchaseOrderNumbers = canModifyInvoice
      ? [...new Set([emailPurchaseOrderNumber, invoicePurchaseOrderNumber])].filter((po): po is string => Boolean(po))
      : [];
    for (const purchaseOrderNumber of candidatePurchaseOrderNumbers) {
      debug(`Fetching PO data for ${purchaseOrderNumber === emailPurchaseOrderNumber ? 'email' : 'extracted'} PO number: ${purchaseOrderNumber}`);
      try {
        const poResponse = await getPurchaseOrder(context, purchaseOrderNumber);
        debug(`PO response for ${purchaseOrderNumber}: ${JSON.stringify(poResponse)}`);
        const parsedPo = parsePurchaseOrder(poResponse);
        const parsedLines = parsedPo?.lines ?? [];
        debug(`Parsed ${parsedLines.length} line(s) from PO ${purchaseOrderNumber}`);
        const returnedPoNumber = parsedLines[0]?.purchaseOrderDocumentNumber;
        if (parsedLines.length === 0 || returnedPoNumber !== purchaseOrderNumber) {
          debug(`PO ${purchaseOrderNumber} not found in Workday (returned: ${returnedPoNumber ?? 'none'}) - skipping PO processing`);
        } else {
          extractedPurchaseOrderNumber = purchaseOrderNumber;
          poSupplier = parsedPo?.supplier;
          if (isPurchaseOrderClosedForInvoicing(parsedPo)) {
            poClosedForInvoicing = true;
            poLines = parsedLines;
            debug(`PO ${purchaseOrderNumber} is ${parsedPo?.documentStatus?.descriptor ?? parsedPo?.documentStatus?.id}; coding lines from the PO without Purchase_Order_Line_Reference`);
          } else {
            poLines = markPurchaseOrderLineAvailability(parsedLines);
          }
          break;
        }
      } catch (poError) {
        debug(`Failed to fetch PO ${purchaseOrderNumber} from Workday - skipping PO processing:`, poError);
      }
      if (purchaseOrderNumber === emailPurchaseOrderNumber) emailPurchaseOrderNotFound = true;
    }
    const purchaseOrderSupplier = await resolvePurchaseOrderSupplier(context.dbConnection, {
      purchaseOrderNumber: extractedPurchaseOrderNumber,
      purchaseOrderSupplier: poSupplier,
      invoiceSupplierWID: resolvedSupplierWID,
      invoiceSupplier: {
        resolvedName: result.supplier.resolvedSupplier?.supplierName
          ?? (result.supplier.status === 'matching' ? existingSupplier?.descriptor : undefined),
        extractedName: result.supplier.extractedInformation?.supplierName,
        phone: result.supplier.extractedInformation?.phone,
        email: result.supplier.extractedInformation?.email,
      },
      purchaseOrderClosed: poClosedForInvoicing,
    });
    const submitSupplierWID = supplierToSubmit(purchaseOrderSupplier, targetSupplierWID);
    const purchaseOrderSelectionNotes = formatEnrichPurchaseOrderSelectionNotes({
      emailPurchaseOrderNumber,
      emailPurchaseOrderNotFound,
      invoicePurchaseOrderNumber,
      usedPurchaseOrderNumber: extractedPurchaseOrderNumber,
    });

    // Annotate-only runs submit no lines, so they keep every printed row. Otherwise a row that bills nothing never
    // reaches the PO line match, and does not count as a row dropped from its table.
    const { rows: pricedRows, removed: freeRows } = canModifyInvoice && submitSupplierWID
      ? removeFreeRows(result.extractedInvoiceLines ?? [])
      : { rows: result.extractedInvoiceLines ?? [], removed: [] };
    if (freeRows.length) debug(`Free rows left off: ${freeRowsNote(freeRows)}`);
    const { rows: extractedRows, removed: rateOnlyRows } = canModifyInvoice && submitSupplierWID
      ? removeRateOnlyRows(pricedRows)
      : { rows: pricedRows, removed: [] };
    const rateOnlyRowsReview = rateOnlyRowsNote(rateOnlyRows);
    if (rateOnlyRowsReview) debug(`Rate-only rows left off: ${rateOnlyRowsReview}`);
    // A row or printed charge that names a PO service line (delivery, pickup, a surcharge) is billed on that line
    // instead of being folded into header freight or tax.
    // Payroll or employment tax is not sales or use tax, so it stays an invoice line instead of joining header tax.
    const payrollTaxCharges = placePayrollTaxCharges({
      lines: extractedRows.filter(l => l.description && (l.totalPrice || l.unitCost)),
      // Classify from every printed row, including one removeFreeRows or the amount filter above dropped: a
      // free or unpriced payroll category (`Wages $0.00`) still signals a payroll recharge for its Taxes row.
      classificationLines: result.extractedInvoiceLines ?? [],
      otherCharges: result.extractedOtherCharges,
      tax: result.extractedTaxAmount,
      taxLabel: result.extractedTaxLabel,
      poLines,
    });
    if (payrollTaxCharges.message) debug(payrollTaxCharges.message);
    const placedCharges = placeChargesOnPoServiceLines({
      lines: payrollTaxCharges.lines,
      otherCharges: payrollTaxCharges.otherCharges,
      freightAmount: result.extractedFreightAmount,
      freightLabel: result.extractedFreightLabel,
      taxAmount: result.extractedTaxAmount,
      poLines: canModifyInvoice && Boolean(submitSupplierWID) && !poClosedForInvoicing ? poLines : undefined,
      // Payroll or employment tax is coded like its sibling rows: never pinned to a PO service line, even a
      // long label (`Employer Payroll Taxes`) that would otherwise satisfy the matcher's length guard.
      excludeFromMatching: line => isPayrollTaxCharge(line.description, { lines: result.extractedInvoiceLines ?? payrollTaxCharges.lines, poLines }),
    });
    if (placedCharges.placed.length) debug('Placed on PO service lines', placedCharges.placed);
    const printedLines = placedCharges.lines;
    // A tax row printed in the totals block can come back as a totals row; it is a tax row wherever it printed.
    const printedTaxRows = mergePrintedTaxRows(placedCharges.otherCharges, result.extractedSummaryCharges);
    // Header amounts follow the printed labels first (tax read as freight, withheld or cleared values);
    // freight-as-lines and duplicate removal then work from those amounts.
    const {
      extractedFreightAmount: resolvedFreightAmount,
      extractedTaxAmount: resolvedHeaderTaxAmount,
      freightCleared: headerFreightCleared,
      taxCleared: resolvedHeaderTaxCleared,
      reviewNote: chargeReviewNote,
      chargeWithheld,
      freightFromRows: headerFreightFromRows,
    } = resolveHeaderChargeAmounts({
      extractedFreightAmount: placedCharges.freightAmount,
      extractedFreightLabel: placedCharges.freightLabel,
      extractedTaxAmount: result.extractedTaxAmount,
      extractedTaxLabel: result.extractedTaxLabel,
      freightAmountFromLines: canModifyInvoice ? splitFreightLines(printedLines).freightAmountFromLines : undefined,
    });
    // The main Tax_Amount field itself can be a misread payroll tax (placePayrollTaxCharges already moved it onto
    // the lines above); clear it here too so it never reaches header tax, the same as a printed $0.00 would.
    const headerTaxCleared = resolvedHeaderTaxCleared || payrollTaxCharges.taxCleared === true;
    const resolvedTaxAmount = headerTaxCleared ? undefined : resolvedHeaderTaxAmount;
    const settlementPrinted = hasPrintedSettlement({
      extractedPartialPayment: result.extractedPartialPayment,
      extractedPriorPayments: result.extractedPriorPayments,
      extractedRetainage: result.extractedRetainage,
      emailBalanceDue: result.emailBalanceDue,
    });
    // A row that prints a discount is booked at its discounted amount, and a charge printed with its own breakdown under
    // it (a usage total and its tier rows) is booked once, each at the level that matches the printed subtotal.
    // Annotate-only runs submit no lines, so they keep every printed row.
    const printedTotals = {
      lineSubtotal: result.extractedLineSubtotal,
      amountDue: extractedAmountDue,
      freight: headerFreightCleared ? undefined : resolvedFreightAmount,
      tax: resolvedTaxAmount,
      taxLabel: result.extractedTaxLabel,
      printedTaxCharges: printedTaxRows,
      settlementPrinted,
      poLines,
    };
    const lineDiscounts = canModifyInvoice && submitSupplierWID && !chargeWithheld
      ? applyPrintedLineDiscounts(printedLines, printedTotals)
      : { lines: printedLines, note: undefined };
    if (lineDiscounts.note) debug(`Line discounts: ${lineDiscounts.note}`);
    const breakdown = canModifyInvoice && submitSupplierWID && !chargeWithheld
      ? removeBreakdownRows(lineDiscounts.lines, printedTotals)
      : { lines: lineDiscounts.lines, removed: [] as typeof printedLines, note: undefined };
    if (breakdown.note) debug(`Breakdown rows: ${breakdown.note}`);
    const breakdownLines = breakdown.lines;
    const printedRowCount = extractedRows.length + payrollTaxCharges.addedLines + placedCharges.addedLines - breakdown.removed.length;
    // Hours-only detail rows under a priced row carry no amount, so their being left off is not a missing amount.
    // Only placing the totals rows looks past them; the tie-out and the unit-price reading keep the full count.
    const summaryRowCount = printedRowCount - quantityOnlyRowCount(extractedRows);
    // A quantity beside one price may be a unit price whose line total was left off, and a unit price beside a
    // line total that is not quantity x unit price may have a misread total; each is read that way only when
    // that is what makes the lines match the amount due. Annotate-only runs submit no lines, so they keep the
    // printed ones and the Amount check.
    const { lines: extractedLines, note: linePriceNote } = canModifyInvoice && submitSupplierWID ? reinterpretSinglePriceLinesForCharges(breakdownLines, {
      amountDue: extractedAmountDue,
      freight: resolvedFreightAmount,
      tax: resolvedTaxAmount,
      taxLabel: result.extractedTaxLabel,
      freightCleared: headerFreightCleared,
      taxCleared: headerTaxCleared,
      chargeWithheld,
      summaryChargesPlaceable: breakdownLines.length === printedRowCount,
      printedTaxCharges: printedTaxRows,
      printedSummaryCharges: result.extractedSummaryCharges,
      settlementPrinted,
      lineSubtotal: result.extractedLineSubtotal,
    }) : { lines: breakdownLines, note: undefined };
    if (linePriceNote) debug(`Line price review: ${linePriceNote}`);
    // Annotate-only runs submit nothing, so there is no header freight to restore.
    const restoredFreight = restoreClearedFreightFromRows(canModifyInvoice && submitSupplierWID ? extractedLines : [], {
      amountDue: extractedAmountDue,
      tax: resolvedTaxAmount,
      freightCleared: headerFreightCleared,
    });
    const freightCleared = headerFreightCleared && restoredFreight.freight == null;
    // A printed environmental or other tax-like charge joins header tax when it exactly explains the shortfall.
    const printedTaxCharges = applyPrintedTaxCharges({
      charges: printedTaxRows,
      amountDue: extractedAmountDue,
      lines: extractedLines,
      freight: restoredFreight.freight ?? resolvedFreightAmount,
      tax: resolvedTaxAmount,
      taxLabel: result.extractedTaxLabel,
      taxCleared: headerTaxCleared,
      chargeWithheld,
      poLines,
      lineSubtotal: result.extractedLineSubtotal,
      settlementPrinted,
    });
    // A printed rate without a printed tax amount gives the tax only when the amount due and the rate agree.
    const taxCharges = deriveTaxFromPrintedRate(printedTaxCharges, {
      rate: result.extractedTaxRate,
      amountDue: extractedAmountDue,
      lines: extractedLines,
      freight: restoredFreight.freight ?? resolvedFreightAmount,
      summaryCharges: result.extractedSummaryCharges,
      taxCharges: printedTaxRows,
      taxLabel: result.extractedTaxLabel,
      chargeWithheld,
      settlementPrinted,
      payrollTaxPlaced: payrollTaxCharges.addedLines > 0,
      classificationLines: result.extractedInvoiceLines ?? [],
      poLines,
    });
    const { taxAmount: extractedTaxAmount, taxCleared, computedFromRate: taxComputedFromRate } = taxCharges;
    const freightTaxReview = [chargeReviewNote, taxCharges.reviewNote].filter(Boolean).join(' ') || undefined;
    const extractedCharges = { amountDue: extractedAmountDue, freight: restoredFreight.freight ?? resolvedFreightAmount, tax: extractedTaxAmount };
    const submitsLines = canModifyInvoice && Boolean(submitSupplierWID);
    // Annotate-only runs never change lines, so both freight behaviors need a submit.
    const reconcilesFreight = submitsLines;
    const charges = prepareInvoiceCharges(
      canModifyInvoice ? extractedLines : [],
      extractedCharges,
      { allowFreightAsLines: reconcilesFreight, removeDuplicates: reconcilesFreight }
    );
    const { freightAmount: extractedFreightAmount, freightAsLines, reconciliation: chargeReconciliation } = charges;
    // Without a submit, buildSubmitInvoiceData never runs its amount check, so check the extracted totals here.
    const checkedReconciliation = submitsLines
      ? chargeReconciliation
      : extractedChargeReconciliation(extractedLines, extractedCharges);
    const freightRowsMessage = submitsLines && !restoredFreight.message && !freightAsLines ? freightFromRowsMessage(extractedLines, { freight: extractedFreightAmount, headerFreightRead: !headerFreightFromRows }) : undefined;
    let chargeCheck = [
      ...(restoredFreight.message ? [restoredFreight.message] : []),
      ...(freightRowsMessage ? [freightRowsMessage] : []),
      ...(payrollTaxCharges.message ? [payrollTaxCharges.message] : []),
      ...(taxCharges.message ? [taxCharges.message] : []),
      ...(submitsLines
        ? chargeReconciliationMessages(chargeReconciliation)
        : extractedChargeCheck(extractedLines, extractedCharges)),
    ];
    if (chargeCheck.length) {
      debug('Invoice amount check', { ...chargeReconciliationLogSummary(checkedReconciliation), annotateOnly: !submitsLines });
    }
    const composedLines = withComposedLineDescriptions(charges.lines);
    // A deposit invoice bills a printed amount smaller than its contract total, so one deposit line replaces the lines.
    // A document that prints retainage is a pay application, so the balance plan reconciles it (or flags unreadable figures), not the deposit plan.
    const depositPlan = !submitsLines || chargeWithheld || freightAsLines || result.extractedRetainage != null
      ? undefined
      : planPartialPayment({
        currency: documentCurrency,
        partialPayment: result.extractedPartialPayment,
        lineSubtotal: result.extractedLineSubtotal,
        amountDue: extractedAmountDue,
        freightAmount: extractedFreightAmount,
        taxAmount: extractedTaxAmount,
        lines: composedLines,
        poLines,
      });
    const depositApplied = Boolean(depositPlan?.applied);
    if (depositPlan) debug(`Deposit invoice: ${depositPlan.note}`);
    if (depositApplied) chargeCheck = [];
    const creditCents = summaryCreditCents(result.extractedSummaryCharges, charges.lines);
    const amountDueGap = depositApplied || chargeWithheld || freightAsLines || result.extractedPartialPayment || result.extractedPriorPayments?.length || hasPrintedRetainage(result.extractedRetainage)
      ? undefined
      : reviewAmountDueGapCents({
        lines: charges.lines,
        amountDue: extractedAmountDue,
        freight: freightCleared ? undefined : extractedFreightAmount,
        tax: taxCleared ? undefined : extractedTaxAmount,
        taxLabel: result.extractedTaxLabel,
        otherCharges: taxCharges.message ? undefined : printedTaxRows,
        summaryCharges: result.extractedSummaryCharges,
        creditCents,
      });
    const subtotalFreight = freightCleared ? 0 : subtotalFreightCents({
      subtotal: result.extractedLineSubtotal,
      amountDue: extractedAmountDue,
      // Only freight the document printed in its header: freight taken from a row is still one of the rows.
      freight: placedCharges.freightAmount ?? undefined,
      tax: taxCleared ? undefined : extractedTaxAmount,
      taxLabel: result.extractedTaxLabel,
      otherCharges: taxCharges.message ? undefined : printedTaxRows,
      creditCents,
    }) ?? 0;
    // A fee or discount printed only in the totals block becomes an invoice line when it exactly explains the gap.
    // A supplier summary that bills more than the rows itemize leaves that amount off and flags it, and places
    // the printed totals rows beside it.
    const summaryChargeInput = {
      charges: result.extractedSummaryCharges,
      amountDue: extractedAmountDue,
      lines: composedLines,
      freight: extractedFreightAmount,
      tax: extractedTaxAmount,
      freightCleared,
      taxCleared,
    };
    const hasPrintedSettlements = Boolean(result.extractedPartialPayment || result.extractedPriorPayments?.length || hasPrintedRetainage(result.extractedRetainage));
    const plannedSummaryCharges: PlacedSummaryCharges = !submitsLines || depositApplied || chargeWithheld || freightAsLines || extractedLines.length < summaryRowCount
      ? { lines: [] }
      : (hasPrintedSettlements || extractedLines.length < printedRowCount ? undefined : planSummaryTieOut({ ...summaryChargeInput, categories: result.extractedSummaryCategories }))
        ?? placeSummaryCharges(summaryChargeInput);
    const nettedSummary = netSummaryCreditsIntoSingleLine(plannedSummaryCharges, composedLines);
    const placedSummaryCharges = nettedSummary?.placed ?? plannedSummaryCharges;
    const billedRows = nettedSummary?.lines ?? composedLines;
    const subtotalMismatch = submitsLines && !placedSummaryCharges.unitemized
      ? lineSubtotalReviewNote(extractedLines, result.extractedLineSubtotal, amountDueGap, subtotalFreight, result.extractedSecondReadOutcome)
      : undefined;
    const lineSubtotalBaseNote = submitsLines
      ? [secondReadRowsNote(result.extractedRowsAddedOnSecondRead), subtotalMismatch].filter(Boolean).join(' ') || undefined
      : undefined;
    // A remaining-balance invoice prints the full contract but bills only what is still unpaid, so one balance line replaces the lines.
    const fallbackIds = {
      fundId: process.env.FALLBACK_FUND_ID,
      costCenterId: process.env.FALLBACK_COST_CENTER_ID,
      spendCategoryId: process.env.FALLBACK_SPEND_CATEGORY_ID,
      lineOfBusinessId: process.env.FALLBACK_LOB_ID,
    };
    const relatedLobLookup = (costCenterIds: string[]) => getCostCenterRelatedLobsByCodes(context.dbConnection, costCenterIds);
    const balanceInput: BalanceInvoiceInput = {
      currency: documentCurrency,
      priorPayments: result.extractedPriorPayments,
      retainage: result.extractedRetainage,
      emailBalanceDue: result.emailBalanceDue,
      balanceReason: verifiedBalanceReason(result.emailBalanceDue?.reason, invoiceData.emailContext?.plainTextBody),
      savedFreightAmount: freightCleared ? 0 : savedInvoiceFreightAmount(detailedInvoice),
      lineSubtotal: result.extractedLineSubtotal,
      amountDue: extractedAmountDue,
      freightAmount: extractedFreightAmount,
      taxAmount: extractedTaxAmount,
      lines: [...billedRows, ...placedSummaryCharges.lines],
      poLines,
      summaryCharges: result.extractedSummaryCharges,
      otherCharges: printedTaxRows,
      taxLabel: result.extractedTaxLabel,
      taxCleared,
      payrollInvoice: payrollTaxCharges.addedLines > 0 || isPayrollRechargeInvoice({ lines: result.extractedInvoiceLines ?? [], poLines }),
    };
    let balancePlan = !submitsLines || depositPlan || chargeWithheld || freightAsLines ? undefined : planBalanceInvoice(balanceInput);
    // Several PO lines for the balance amount are a tie the amount cannot break; the PO line the printed lines match decides it.
    balancePlan = await resolveBalancePoLineTie(
      balancePlan,
      balanceInput,
      (printedLines, printedPoLines) => buildFinalInvoiceLines(
        printedLines,
        printedPoLines,
        invoiceData.emailContext?.plainTextBody,
        fallbackIds,
        undefined,
        relatedLobLookup,
        resolveInvoiceLineQuantityDisplayed(result.invoiceLineQuantityDisplayed, printedLines),
        poClosedForInvoicing ? undefined : { invoiceDate: extractedInvoiceDate, servicePeriod: result.extractedServicePeriod },
        abortSignal
      ),
      abortSignal
    );
    const balanceApplied = Boolean(balancePlan?.applied);
    if (balancePlan) debug(`Balance invoice: ${balancePlan.note}`);
    if (balanceApplied) chargeCheck = [];
    // A final-balance bill books every printed tax in header Tax_Amount, so the header, the notes, and the budget split use that tax.
    const balanceTax = balanceApplied ? balancePlan?.headerTax : undefined;
    const billedTaxAmount = balanceTax ? (balanceTax.cleared ? undefined : balanceTax.amount) : extractedTaxAmount;
    const billedTaxCleared = balanceTax ? Boolean(balanceTax.cleared) : taxCleared;
    const summaryCharges: PlacedSummaryCharges = balanceApplied ? { lines: [] } : placedSummaryCharges;
    let billedPlan = depositPlan ?? balancePlan;
    const billedPlanApplied = depositApplied || balanceApplied;
    const lineSubtotalNote = [
      lineSubtotalBaseNote,
      subtotalMismatch && !billedPlanApplied && !chargeWithheld && !freightAsLines ? poTotalReviewNote(poLines, extractedAmountDue, extractedLines.length) : undefined,
    ].filter(Boolean).join(' ') || undefined;
    if (lineSubtotalNote) debug(`Line subtotal review: ${lineSubtotalNote}`);
    if (summaryCharges.lines.length || summaryCharges.netted || summaryCharges.reviewNote) {
      debug('Totals charges', { placed: summaryCharges.lines.length, netted: Boolean(summaryCharges.netted), reviewNote: Boolean(summaryCharges.reviewNote) });
    }
    const candidateLines = billedPlan?.line ? [billedPlan.line] : [...billedRows, ...summaryCharges.lines];

    // The deposit or balance line is a quantity 1 line at the billed amount, so it counts as one unit on its PO line.
    const invoiceLineQuantityDisplayed = billedPlanApplied
      ? true
      : resolveInvoiceLineQuantityDisplayed(result.invoiceLineQuantityDisplayed, candidateLines);

    let finalLines: FinalInvoiceLine[] | undefined;
    let emailBudgetSplit: EmailBudgetSplitOutcome | undefined;
    let poLineNote: string | undefined;
    let eventNotAppliedNotes = '';
    let lineFallbacks: LineFallbacks | undefined;
    let relatedLobByCostCenter: Map<string, RelatedLob> | undefined;
    let builtEmailWorktags: EmailWorktags | undefined;
    if (candidateLines.length > 0) {
      debug(`Building final invoice lines from ${candidateLines.length} extracted line(s)`);
      const budgetCompanies = await budgetCompanyOptions({
        db: context.dbConnection,
        result,
        emailBody: invoiceData.emailContext?.plainTextBody,
        codingText: emailCodingText(invoiceData.emailContext),
        apNotes: invoiceData.emailContext?.adminConversationParts,
        emailCompany,
        headerCompanyId: companyWID ?? existingCompany?.id,
        companyReferenceType: 'WID',
      });
      const emailWorktags = buildEmailWorktags(result, emailCompany, {
        ...budgetSplitOptions({
          charges: {
            amountDue: extractedAmountDue,
            freightAmount: extractedFreightAmount,
            taxAmount: billedTaxAmount,
            freightCleared,
            taxCleared: billedTaxCleared,
            currentFreightAmount: detailedInvoice.Freight_Amount,
            currentTaxAmount: detailedInvoice.Tax_Amount,
          },
          freightAsLines,
          chargeWithheld,
        }),
        ...budgetCompanies,
      });
      builtEmailWorktags = emailWorktags;
      if (balancePlan?.applied && balancePlan.lumpSum) {
        // The work lines are coded as they would have been, so the lump-sum line lands on the PO line they use.
        balancePlan = await resolveLumpSumPoLine(
          balancePlan,
          poLines,
          (workLines, workPoLines) => buildFinalInvoiceLines(
            workLines,
            workPoLines,
            invoiceData.emailContext?.plainTextBody,
            fallbackIds,
            emailWorktags,
            relatedLobLookup,
            resolveInvoiceLineQuantityDisplayed(result.invoiceLineQuantityDisplayed, workLines),
            poClosedForInvoicing ? undefined : { invoiceDate: extractedInvoiceDate, servicePeriod: result.extractedServicePeriod },
            abortSignal
          ),
          documentCurrency
        );
        billedPlan = depositPlan ?? balancePlan;
        debug(`Pay application PO line: ${balancePlan.note}`);
      }
      let built = await buildFinalInvoiceLines(
        candidateLines,
        billedPlan?.poLines ?? poLines,
        invoiceData.emailContext?.plainTextBody,
        fallbackIds,
        emailWorktags,
        relatedLobLookup,
        invoiceLineQuantityDisplayed,
        // A Closed or Pending Close PO omits every line reference, so it skips date-based selection.
        poClosedForInvoicing ? undefined : { invoiceDate: extractedInvoiceDate, servicePeriod: result.extractedServicePeriod },
        abortSignal
      );
      // An all-freight invoice must keep its coded freight line; if the PO merge returned none,
      // build it again without the PO.
      if (built.lines.length === 0 && freightAsLines) {
        debug('PO merge returned no lines for an all-freight invoice; rebuilding the freight line without the PO');
        const rebuilt = await buildFinalInvoiceLines(
          candidateLines,
          undefined,
          invoiceData.emailContext?.plainTextBody,
          fallbackIds,
          emailWorktags,
          relatedLobLookup,
          invoiceLineQuantityDisplayed
        );
        built = { ...rebuilt, lines: overlaySharedPoWorktagsOnUnmatchedLines(rebuilt.lines, poLines) };
      }
      finalLines = built.lines;
      emailBudgetSplit = built.emailBudgetSplit;
      lineFallbacks = built.appliedFallbacks;
      poLineNote = unlinkedPoRowsNote(built.unlinkedPoRows, poClosedForInvoicing ? undefined : built.modelUnlinkedPoRows);
      if (poLineNote) debug(`PO line review: ${poLineNote}`);
      eventNotAppliedNotes = formatEventNotAppliedNotes(built.unresolvedEventNames);
      relatedLobByCostCenter = built.relatedLobByCostCenter;
      debug(`Built ${finalLines.length} final invoice line(s)`);
    }
    const settledSummary = settlePlacedSummaryLines(finalLines ?? [], summaryCharges, candidateLines);
    if (finalLines) finalLines = settledSummary.lines;
    if (settledSummary.message) chargeCheck = [...chargeCheck, settledSummary.message];
    const totalsChargeReview = [summaryCharges.reviewNote, settledSummary.reviewNote].filter(Boolean).join(' ') || undefined;

    const memoIdentifiers = memoIdentifiersFromEnrichment(
      result,
      extractedPurchaseOrderNumber ?? normalizePurchaseOrderNumber(result.extractedPurchaseOrderNumber)
    );
    const memo = hasMemoIdentifiers(memoIdentifiers)
      ? composeInvoiceMemo({
          ...memoIdentifiers,
          description: result.supplier.extractedInformation?.memo,
        })
      : undefined;
    // Email budgets that total the amount due carry the header tax and freight in their lines, so the header
    // submits none; the notes still show what the document printed.
    const chargesInLines = Boolean(emailBudgetSplit?.headerChargesRolledIn);
    const submitFreightAmount = chargesInLines ? undefined : extractedFreightAmount;
    const submitTaxAmount = chargesInLines ? undefined : billedTaxAmount;
    const submitFreightCleared = chargesInLines || freightCleared;
    const submitTaxCleared = chargesInLines || billedTaxCleared;
    if (chargesInLines) chargeCheck = [];

    let poQuantityNote: string | undefined;
    let zeroAmountLines: FinalInvoiceLine[] = [];
    if (finalLines?.length) {
      finalLines = applyInvoiceMemoIdentifiersToLines(finalLines, memoIdentifiers);
      const printedLines = finalLines;
      finalLines = normalizeSupplierInvoiceLineAmounts(finalLines, invoiceLineQuantityDisplayed);
      poQuantityNote = [positivePoQuantityNote(printedLines, finalLines), unitCostFromLineTotalNote(finalLines)].filter(Boolean).join(' ') || undefined;
      if (poQuantityNote) debug(`PO line quantity: ${poQuantityNote}`);
      // A line that still bills nothing would need a PO quantity of its own, which Workday counts against the priced lines.
      if (submitsLines) ({ lines: finalLines, removed: zeroAmountLines } = removeZeroAmountLines(finalLines));
    }
    const freeRowsReview = [freeRowsNote(freeRows), zeroAmountLinesNote(zeroAmountLines)].filter(Boolean).join(' ') || undefined;
    if (zeroAmountLines.length) debug(`Free lines left off: ${zeroAmountLinesNote(zeroAmountLines)}`);

    if (codingReference && codingReferenceDetection.request) {
      const copy = !submitsLines
        ? unappliedCodingReference('not_modifying', codingReferenceDetection)
        : emailBudgetSplit?.applied
          ? unappliedCodingReference('budget_split', codingReferenceDetection)
          : undefined;
      const applied = copy || !finalLines?.length ? undefined : applyCodingReference({
        lines: finalLines,
        reference: codingReference,
        request: codingReferenceDetection.request,
        explicit: explicitCoding(builtEmailWorktags, namedCompany),
        relatedLobByCostCenter,
      });
      codingReferenceOutcome = copy ?? (applied ? withCompanyOutcome(applied.outcome, codingReferenceDetection.request, {
        copied: Boolean(referenceCompany),
        explicit: Boolean(namedCompany),
      }) : undefined)
        ?? unappliedCodingReference('line_count_mismatch', codingReferenceDetection, { lineCount: 0, referenceLineCount: codingReference.lines.length });
      if (applied && applied.outcome.status === 'applied' && finalLines) {
        finalLines = applied.lines;
        relatedLobByCostCenter = applied.relatedLobByCostCenter;
        if (lineFallbacks) lineFallbacks = reconcileLineFallbacks(lineFallbacks, finalLines);
      } else if (referenceCompany) {
        // The invoice cannot take the earlier invoice's coding, so it does not take its company either.
        emailCompany = namedCompany;
        companyWID = emailCompany?.workdayId ?? recommendedCompanyWID;
        emailCompanyReview = reviewOf(emailCompany);
        codingReferenceOutcome = { ...codingReferenceOutcome, companyDropped: true };
      }
    }
    debugCodingReference(codingReferenceOutcome);
    // A withheld charge leaves the submitted header unknown, and its own review note already asks AP to check it.
    // Freight sent as lines is not on the header; the submit-time Amount check reconciles that payload instead.
    const lineTotalReviewNote = finalLines && !chargeWithheld && !freightAsLines && !summaryCharges.unitemized ? lineTotalMismatchNote(finalLines, {
      amountDue: extractedAmountDue,
      freightAmount: submitFreightAmount,
      taxAmount: submitTaxAmount,
      freightCleared: submitFreightCleared,
      taxCleared: submitTaxCleared,
      currentFreightAmount: detailedInvoice.Freight_Amount,
      currentTaxAmount: detailedInvoice.Tax_Amount,
    }) : undefined;
    if (lineTotalReviewNote) debug(`Line total review: ${lineTotalReviewNote}`);

    const upfrontFallbacks = getUpfrontFallbacks(supplierToSubmit(purchaseOrderSupplier, resolvedSupplierWID), detailedInvoice, poLines, lineFallbacks);
    // The note says only the new charges were booked, which is true only when this run submits the invoice.
    const statementCarry = canModifyInvoice && submitSupplierWID ? result.extractedStatementCarryForward : undefined;
    const statementLookup = await statementLookupFor(statementCarry, {
      supplierWID: submitSupplierWID,
      defaultSupplierWID: DEFAULT_SUPPLIER_WID,
      find: (supplierWID, totalCents) => findSupplierInvoiceNumbersByTotal(context, {
        supplierWID,
        totalCents,
        ...earlierInvoiceWindow(extractedInvoiceDate),
        excludeWids: [invoiceData.workdayID],
        ...(extractedSuppliersInvoiceNumber ? { excludeSuppliersInvoiceNumber: extractedSuppliersInvoiceNumber } : {}),
      }),
    });
    const statementNotes = (submissionFallbacks: AppliedFallback[]) => statementNotesFor(statementCarry, statementLookup, {
      supplierChanged: submissionFallbacks.some((f) => f.field === 'supplier'),
    });
    const baseNotes = (submissionFallbacks: AppliedFallback[]) => formatSupplierNotes(result) + formatPurchaseOrderSupplierNotes(purchaseOrderSupplier) + formatCompanyNotes(result, existingCompany?.descriptor, { appliedRecommended: companyWID === recommendedCompanyWID, overriddenByEmail: Boolean(emailCompany?.workdayId) }) + (emailCompanyReview ? formatEmailCompanyNotes(emailCompanyReview) : '') + formatInvoiceDateNotes(result) + formatDueDateNotes(result, submissionFallbacks) + formatAmountNotes(result) + statementNotes(submissionFallbacks) + formatFreightAmountNotes(extractedFreightAmount, freightCleared) + formatTaxAmountNotes(billedTaxAmount, billedTaxCleared, balanceTax?.breakdown ?? taxCharges.breakdown, balanceTax ? undefined : taxCharges.computedFromRate, balanceTax?.settled) + formatChargeReviewNotes(balanceTax ? chargeReviewNote : freightTaxReview) + formatInvoiceNumberNotes(result) + formatPurchaseOrderNotes(result) + purchaseOrderSelectionNotes + formatMemoIdentifierNotes(result) + formatInvoiceLinesNotes(result, invoiceLineQuantityDisplayed) + formatPartialPaymentNotes(billedPlan?.note, billedPlan?.noteLabel) + formatLineSubtotalNotes(lineSubtotalNote) + formatLineDiscountNotes(lineDiscounts.note) + formatBreakdownRowNotes(breakdown.note) + formatTotalsChargeReviewNotes(totalsChargeReview) + formatFreeRowsNotes(freeRowsReview) + formatRateOnlyRowsNotes(rateOnlyRowsReview) + formatSupplierSummaryNotes(summaryCharges.unitemized?.note) + formatLinePriceReviewNotes(linePriceNote) + formatLineTotalReviewNotes(lineTotalReviewNote) + formatPoLineReviewNotes(poLineNote) + eventNotAppliedNotes + formatEventRejectedNotes(submissionFallbacks, finalLines) + formatPositivePoQuantityNotes(poQuantityNote) + formatPaymentTermsNotes(result) + formatBankingInfoNotes(result) + formatEmailWorktagNotes(result) + formatEmailBudgetSplitNotes(emailBudgetSplit) + formatCodingReferenceNotes(codingReferenceOutcome, submissionFallbacks);
    const buildNotes = (submissionFallbacks: AppliedFallback[]) => {
      const merged = mergeFallbacks(upfrontFallbacks, submissionFallbacks);
      const currencyFellBack = submissionFallbacks.some((fallback) => fallback.field === 'currency');
      const listedSubmissionFallbacks = submissionFallbacks
        .filter((fallback) => fallback.field === 'suppliersInvoiceNumber' || fallback.field === 'currency')
        .map((fallback) => fallback.label);
      return baseNotes(submissionFallbacks)
        + formatAmountCheckNotes(mergeAmountCheckMessages(chargeCheck, merged.chargeReconciliationLabels ?? []))
        + formatPurchaseOrderLineFallbackNotes(submissionFallbacks, extractedPurchaseOrderNumber)
        + formatShipToStandInNotes(submissionFallbacks, extractedPurchaseOrderNumber)
        + formatCurrencyNotes(currencyDecision, currencyFellBack)
        + formatFallbackNotes(merged)
        + (listedSubmissionFallbacks.length ? `\n\nFallback values applied: ${listedSubmissionFallbacks.join('; ')}` : '');
    };

    let fallbacks: Fallbacks;
    let priorFailures: Array<{ attempt: number; fallback?: string; message: string }> | undefined;
    let submittedSuppliersInvoiceNumber = extractedSuppliersInvoiceNumber;
    let invoiceNumberFallbackLabels: string[] = [];
    let dueDateFallbackLabels: string[] = [];
    let snapshotSyncFailed = false;
    if (canModifyInvoice && submitSupplierWID) {
      debug(`Setting supplier to WID=${submitSupplierWID}`);

      const paymentTermsId = result.extractedPaymentTerms?.workdayId ?? undefined;

      const baselineSaved = await snapshotEnrichBaseline(context.dbConnection, {
        workdayInvoiceWid: invoiceData.workdayID,
        invoice: detailedInvoice,
        ...(invoiceNumberOf(detailedInvoice) ? { workdayInvoiceNumber: invoiceNumberOf(detailedInvoice) } : {}),
      });
      currencyDecision = await resolveInvoiceCurrency({
        extractedCurrency: result.extractedCurrency,
        amountTexts: currencyAmountTexts,
        supplierWID: submitSupplierWID,
        defaultSupplierWID: DEFAULT_SUPPLIER_WID,
        existingInvoice: true,
        lookupSupplierCurrencies: (wid) => getSupplierAcceptedCurrencies(context, wid),
      });
      const updateOutcome = await submitSupplierInvoiceUpdate(context, {
        invoiceWorkdayID: invoiceData.workdayID,
        supplierWID: submitSupplierWID,
        ...(currencyDecision.currencyWID ? { currencyWID: currencyDecision.currencyWID } : {}),
        ...(currencyDecision.fallbackLabel ? { currencyFallbackLabel: currencyDecision.fallbackLabel } : {}),
        buildNotes,
        memo,
        invoiceDate: extractedInvoiceDate,
        dueDate: extractedDueDate,
        companyWID,
        extractedAmountDue,
        suppliersInvoiceNumber: extractedSuppliersInvoiceNumber,
        extractedFreightAmount: submitFreightAmount,
        freightAsLines,
        extractedTaxAmount: submitTaxAmount,
        freightCleared: submitFreightCleared,
        taxCleared: submitTaxCleared,
        ...(summaryCharges.unitemized ? { unitemizedSummaryCents: summaryCharges.unitemized.cents } : {}),
        finalLines,
        invoiceLineQuantityDisplayed: invoiceLineQuantityDisplayed ? undefined : false,
        relatedLobByCostCenter,
        resolveCostCenterWorkdayIds: (costCenterIds) =>
          getCostCenterWorkdayIdsByCodes(context.dbConnection, costCenterIds),
        resolveOrgWorktagKinds: (ids) => getOrgWorktagKindsByIds(context.dbConnection, ids),
        paymentTermsId,
        ...(poClosedForInvoicing ? { omitPurchaseOrderLineReference: true } : {}),
        ...(result.bankingInfoPrinted ? { bankingInfoIncluded: true } : {}),
      });
      if (!updateOutcome.success) {
        debug(`Skipping enrichment notification — Workday update failed: ${updateOutcome.message ?? '(no message)'}`);
        return;
      }
      const writeSaved = await snapshotAgentWrite(context, {
        workdayInvoiceWid: invoiceData.workdayID,
        source: 'enrich',
        previousInvoice: updateOutcome.previousInvoice,
        ...(invoiceNumberOf(detailedInvoice) ? { workdayInvoiceNumber: invoiceNumberOf(detailedInvoice) } : {}),
        clusteringMode: invoiceAttachmentClusteringMode(),
      });
      snapshotSyncFailed = !baselineSaved || !writeSaved;
      fallbacks = mergeFallbacks(upfrontFallbacks, updateOutcome.appliedFallbacks, extractedPurchaseOrderNumber);
      priorFailures = updateOutcome.priorFailures;
      submittedSuppliersInvoiceNumber = updateOutcome.suppliersInvoiceNumber ?? extractedSuppliersInvoiceNumber;
      invoiceNumberFallbackLabels = updateOutcome.appliedFallbacks
        .filter((fallback) => fallback.field === 'suppliersInvoiceNumber')
        .map((fallback) => fallback.label);
      dueDateFallbackLabels = updateOutcome.appliedFallbacks
        .filter((fallback) => fallback.field === 'dueDate')
        .map((fallback) => fallback.label);
    } else {
      debug('Invoice modification disabled or no supplier available - recording notes only');
      fallbacks = mergeFallbacks(upfrontFallbacks, []);
      await annotateSupplierInvoice(context, {
        invoiceWorkdayID: invoiceData.workdayID,
        notes: buildNotes([]),
        memo,
        ...(result.bankingInfoPrinted ? { bankingInfoIncluded: true } : {}),
      });
    }

    await notifyEnrichmentResult({
      processingTime,
      invoiceWID: invoiceData.workdayID,
      ...(typeof detailedInvoice.Invoice_Number === 'string' && detailedInvoice.Invoice_Number
        ? { invoiceNumber: detailedInvoice.Invoice_Number }
        : {}),
      canModify: canModifyInvoice && !!submitSupplierWID,
      supplier: {
        status: result.supplier.status,
        resolvedName: result.supplier.resolvedSupplier?.supplierName,
        existingName: existingSupplier?.descriptor,
        isDefault: fallbacks.defaultSupplier,
        ...(purchaseOrderSupplier?.submitWithInvoiceSupplier && purchaseOrderSupplierReviewLine(purchaseOrderSupplier)
          ? { review: purchaseOrderSupplierReviewLine(purchaseOrderSupplier) }
          : {}),
        ...(purchaseOrderSupplier && purchaseOrderSupplier.relation !== 'same' && !purchaseOrderSupplier.submitWithInvoiceSupplier ? {
          purchaseOrder: {
            name: purchaseOrderSupplier.descriptor,
            purchaseOrderNumber: purchaseOrderSupplier.purchaseOrderNumber,
            ...(purchaseOrderSupplierReviewLine(purchaseOrderSupplier) ? { review: purchaseOrderSupplierReviewLine(purchaseOrderSupplier) } : {}),
          },
        } : {}),
      },
      company: emailCompany?.workdayId ? {
        status: 'email_resolved',
        existingName: existingCompany?.descriptor,
        recommendedName: result.companyVerification?.recommended?.companyName,
        appliedFromEmail: true,
        emailOrigin: emailCompany.origin,
        ...(emailCompanyReview && describeEmailCompanyReview(emailCompanyReview).review
          ? { review: describeEmailCompanyReview(emailCompanyReview).review }
          : {}),
        appliedName: emailCompany.name,
        appliedReferenceId: emailCompany.referenceId,
      } : result.companyVerification ? {
        status: result.companyVerification.status,
        existingName: existingCompany?.descriptor,
        recommendedName: result.companyVerification.recommended?.companyName,
      } : undefined,
      extracted: {
        invoiceDate: extractedInvoiceDate,
        dueDate: extractedDueDate,
        ...(dueDateFallbackLabels.length ? { dueDateNotApplied: true } : {}),
        amountDue: extractedAmountDue,
        ...(statementCarry ? { amountDueNote: statementAmountDueNote(statementCarry) } : {}),
        suppliersInvoiceNumber: submittedSuppliersInvoiceNumber,
        freightAmount: extractedFreightAmount,
        taxAmount: billedTaxAmount,
        ...(taxComputedFromRate && !balanceTax ? { taxComputedFromRate } : {}),
        freightCleared,
        taxCleared: billedTaxCleared,
        purchaseOrderNumber: extractedPurchaseOrderNumber,
        ...(extractedPurchaseOrderNumber && extractedPurchaseOrderNumber === emailPurchaseOrderNumber
          && invoicePurchaseOrderNumber && invoicePurchaseOrderNumber !== emailPurchaseOrderNumber
          ? { invoicePurchaseOrderNumber }
          : {}),
        paymentTerms: result.extractedPaymentTerms ? describePaymentTerms(result.extractedPaymentTerms) : undefined,
      },
      poLineCount: poLines?.length,
      ...(chargeCheck.length || fallbacks.chargeReconciliationLabels?.length
        ? { chargeCheck: mergeAmountCheckMessages(chargeCheck, fallbacks.chargeReconciliationLabels ?? []) }
        : {}),
      ...(summaryCharges.unitemized || rateOnlyRowsReview
        ? { lineReview: [
          ...(summaryCharges.unitemized ? [`Supplier summary review: ${summaryCharges.unitemized.note}`] : []),
          ...(rateOnlyRowsReview ? [`Rate-only rows review: ${rateOnlyRowsReview}`] : []),
        ] }
        : {}),
      suggestedCostCenters: result.emailWorktags?.costCenter
        ? [{ name: result.emailWorktags.costCenter.name ?? result.emailWorktags.costCenter.extracted ?? '', code: result.emailWorktags.costCenter.code }]
        : suggestedBudgetCostCenters(result.emailBudgetSplits),
      ...(emailBudgetSplit?.applied ? { budgetSplit: describeEmailBudgetSplit(emailBudgetSplit) } : {}),
      ...(emailBudgetSplit?.review ? { budgetSplitReview: emailBudgetSplit.review } : {}),
      fallbacks: {
        defaultSupplier: fallbacks.defaultSupplier,
        fallbackFund: fallbacks.fund ? process.env.FALLBACK_FUND_ID : undefined,
        fallbackCostCenter: fallbacks.costCenter ? process.env.FALLBACK_COST_CENTER_ID : undefined,
        fallbackLineOfBusiness: fallbacks.lineOfBusiness ? process.env.FALLBACK_LOB_ID : undefined,
        fallbackPaymentTerms: fallbacks.paymentTerms || undefined,
        purchaseOrderLineNotes: fallbacks.purchaseOrderLineNotes.length
          ? fallbacks.purchaseOrderLineNotes.join(' ')
          : undefined,
      },
      ...(invoiceNumberFallbackLabels.length || dueDateFallbackLabels.length
        ? { appliedFallbackLabels: [...invoiceNumberFallbackLabels, ...dueDateFallbackLabels] }
        : {}),
      ...(priorFailures?.length ? { priorFailures } : {}),
      ...(snapshotSyncFailed ? { snapshotSync: 'failed' as const } : {}),
    });
  } catch (error) {
    const processingTime = Date.now() - startTime;
    debug('Error in supplier enrichment process:', error);
    const shouldSkipRetry = isWorkdayTaskNotAuthorizedError(error);

    await notifyResult(
      'enrich_invoice',
      'error',
      processingTime,
      {
        workdayId: invoiceData.workdayID,
        processingTime: `${processingTime}ms`,
        ...(shouldSkipRetry && {
          note: 'Workday returned "The task submitted is not authorized"; not retrying this Lambda invocation.'
        })
      },
      error,
      shouldSkipRetry ? 'Workday task not authorized - no retry' : undefined
    );

    if (shouldSkipRetry) {
      return;
    }

    if (isWorkdayValidationError(error)) {
      debug(`Validation failure detected for invoice ${invoiceData.workdayID} - recording in skip registry`);
      await recordInvoiceValidationFailure(context.invoiceValidationFailuresConfig, invoiceData.workdayID, error);
      return;
    }

    throw error;
  }
}

interface UpfrontFallbacks {
  defaultSupplier: boolean;
  fund: boolean;
  costCenter: boolean;
  spendCategory: boolean;
  lineOfBusiness: boolean;
}

interface Fallbacks extends UpfrontFallbacks {
  paymentTerms: boolean;
  purchaseOrderLineNotes: string[];
  poPassthroughWorktagsOmitted: boolean;
  duplicateWorktagsLabel?: string;
  chargeReconciliationLabels?: string[];
  omittedWorktags?: string[];
  validationErrorFields?: Set<string>;
}

function mergeFallbacks(upfront: UpfrontFallbacks, submissionFallbacks: AppliedFallback[], purchaseOrderNumber?: string): Fallbacks {
  const omittedWorktags: string[] = [];
  if (submissionFallbacks.some(f => f.field === 'worktag:event')) omittedWorktags.push('Event');
  if (submissionFallbacks.some(f => f.field === 'worktag:lob' && f.label.startsWith('omitted'))) {
    omittedWorktags.push('Line of Business');
  }
  const validationErrorFields = new Set(
    submissionFallbacks.filter(f => f.dueToValidationError).map(f => f.field)
  );
  return {
    defaultSupplier: upfront.defaultSupplier || submissionFallbacks.some(f => f.field === 'supplier'),
    fund: upfront.fund || submissionFallbacks.some(f => f.field === 'worktag:fund'),
    costCenter: upfront.costCenter || submissionFallbacks.some(f => f.field === 'worktag:costCenter'),
    spendCategory: upfront.spendCategory || submissionFallbacks.some(f => f.field === 'worktag:spendCategory'),
    lineOfBusiness: upfront.lineOfBusiness || submissionFallbacks.some(f => f.field === 'worktag:lob' && f.label.includes('fallback')),
    paymentTerms: submissionFallbacks.some(f => f.field === 'paymentTerms'),
    purchaseOrderLineNotes: [...new Set(submissionFallbacks
      .filter(isPurchaseOrderLineNoteFallback)
      .map(f => purchaseOrderLineFallbackNote(f.label, purchaseOrderNumber))
      .filter((note): note is string => !!note))],
    poPassthroughWorktagsOmitted: submissionFallbacks.some(f => f.field === 'poPassthroughWorktags'),
    duplicateWorktagsLabel: submissionFallbacks.find(f => f.field === 'duplicateWorktags')?.label,
    chargeReconciliationLabels: submissionFallbacks.filter(f => f.field === CHARGE_RECONCILIATION_FALLBACK_FIELD).map(f => f.label),
    omittedWorktags: omittedWorktags.length ? omittedWorktags : undefined,
    validationErrorFields: validationErrorFields.size ? validationErrorFields : undefined,
  };
}

function lineHasWorktag(line: any, type: string): boolean {
  const worktags = ([] as any[]).concat(line.worktagsReference ?? line.Worktags_Reference ?? []);
  return worktags.some((t: any) =>
    ([] as any[]).concat(t.ID ?? []).some((id: any) => id.$attributes?.type === type)
  );
}

function formatEnrichPurchaseOrderSelectionNotes(input: {
  emailPurchaseOrderNumber?: string;
  emailPurchaseOrderNotFound: boolean;
  invoicePurchaseOrderNumber?: string;
  usedPurchaseOrderNumber?: string;
}): string {
  const { emailPurchaseOrderNumber, emailPurchaseOrderNotFound, invoicePurchaseOrderNumber, usedPurchaseOrderNumber } = input;
  if (!emailPurchaseOrderNumber || emailPurchaseOrderNumber === invoicePurchaseOrderNumber) return '';
  if (emailPurchaseOrderNotFound) {
    return `\n\nPurchase order: ${emailPurchaseOrderNumber} from the email was not found in Workday; ${usedPurchaseOrderNumber ? `used ${usedPurchaseOrderNumber} instead` : 'no PO was loaded'}.`;
  }
  return usedPurchaseOrderNumber === emailPurchaseOrderNumber && invoicePurchaseOrderNumber
    ? `\n\nPurchase order: Used ${emailPurchaseOrderNumber} from the email instead of ${invoicePurchaseOrderNumber} on the invoice.`
    : '';
}

function getUpfrontFallbacks(
  resolvedSupplierWID: string | undefined,
  detailedInvoice: { [key: string]: unknown },
  poLines?: PurchaseOrderLine[],
  lineFallbacks?: LineFallbacks
): UpfrontFallbacks {
  if (lineFallbacks) {
    return {
      defaultSupplier: !resolvedSupplierWID && !!DEFAULT_SUPPLIER_WID,
      fund: lineFallbacks.fund,
      costCenter: lineFallbacks.costCenter,
      spendCategory: lineFallbacks.spendCategory,
      lineOfBusiness: lineFallbacks.lineOfBusiness,
    };
  }

  const usingPOLines = !!(poLines?.length);
  const effectiveLines: any[] = usingPOLines
    ? poLines!
    : ([] as any[]).concat((detailedInvoice as any).Invoice_Line_Replacement_Data ?? []);

  const fund = !!(process.env.FALLBACK_FUND_ID && effectiveLines.some(l => !lineHasWorktag(l, 'Fund_ID')));
  const costCenter = !!(process.env.FALLBACK_COST_CENTER_ID && effectiveLines.some(l => !lineHasWorktag(l, 'Cost_Center_Reference_ID')));
  // Spend category is only applied to raw invoice lines (not PO lines)
  const spendCategory = !usingPOLines && !!(process.env.FALLBACK_SPEND_CATEGORY_ID && effectiveLines.some(l => !l.Spend_Category_Reference && !l.Item_Reference));

  return {
    defaultSupplier: !resolvedSupplierWID && !!DEFAULT_SUPPLIER_WID,
    fund,
    costCenter,
    spendCategory,
    lineOfBusiness: false,
  };
}

function formatFallbackNotes(fallbacks: Fallbacks): string {
  const parts: string[] = [];
  const isValidationError = (field: string) => fallbacks.validationErrorFields?.has(field) ?? false;
  if (fallbacks.defaultSupplier && DEFAULT_SUPPLIER_WID) {
    const reason = isValidationError('supplier') ? 'applied during retry due to a validation error from workday' : 'no match found, default applied';
    parts.push(`Supplier: ${DEFAULT_SUPPLIER_WID} (${reason})`);
  }
  if (fallbacks.fund && process.env.FALLBACK_FUND_ID) {
    const reason = isValidationError('worktag:fund') ? 'applied during retry due to a validation error from workday' : 'applied to lines without an existing fund';
    parts.push(`Fund: ${process.env.FALLBACK_FUND_ID} (${reason})`);
  }
  if (fallbacks.costCenter && process.env.FALLBACK_COST_CENTER_ID) {
    const reason = isValidationError('worktag:costCenter') ? 'applied during retry due to a validation error from workday' : 'applied to lines without an existing cost center';
    parts.push(`Cost Center: ${process.env.FALLBACK_COST_CENTER_ID} (${reason})`);
  }
  if (fallbacks.spendCategory && process.env.FALLBACK_SPEND_CATEGORY_ID) {
    const reason = isValidationError('worktag:spendCategory') ? 'applied during retry due to a validation error from workday' : 'applied to lines without an existing spend category';
    parts.push(`Spend Category: ${process.env.FALLBACK_SPEND_CATEGORY_ID} (${reason})`);
  }
  if (fallbacks.lineOfBusiness && process.env.FALLBACK_LOB_ID) {
    const reason = isValidationError('worktag:lob') ? 'applied during retry due to a validation error from workday' : 'applied to lines without an existing line of business';
    parts.push(`Line of Business: ${process.env.FALLBACK_LOB_ID} (${reason})`);
  }
  if (fallbacks.paymentTerms && process.env.FALLBACK_PAYMENT_TERMS_ID) {
    parts.push(`Payment Terms: ${process.env.FALLBACK_PAYMENT_TERMS_ID} (applied during retry due to a validation error from workday)`);
  }
  if (fallbacks.omittedWorktags?.length) {
    parts.push(`${fallbacks.omittedWorktags.join(', ')} worktag(s) removed (no fallback available, validation error)`);
  }
  if (fallbacks.poPassthroughWorktagsOmitted) {
    parts.push('PO pass-through worktags removed, PO split rows kept (duplicate worktag type, validation error)');
  }
  if (fallbacks.duplicateWorktagsLabel) {
    parts.push(fallbacks.duplicateWorktagsLabel);
  }
  if (!parts.length) return '';
  return `\n\nFallback values applied: ${parts.join('; ')}`;
}


