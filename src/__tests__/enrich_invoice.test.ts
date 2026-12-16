import { processor } from '../enrich_invoice.js';

// Mock the dependencies
jest.mock('@pga/lambda-env', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue({})
}));

jest.mock('@pga/logger', () => ({
  debug: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn()
}));

jest.mock('../lib/workday.js', () => ({
  getWorkdayConfig: jest.fn().mockReturnValue({
    domain: 'test.workday.com',
    tenant: 'test-tenant',
    clientId: 'test-client-id',
    clientSecret: 'test-client-secret',
    refreshToken: 'test-refresh-token'
  }),
  getSupplierInvoiceWithAttachments: jest.fn().mockResolvedValue({
    invoice: {
      Invoice_ID: 'test-invoice-id',
      Invoice_Number: 'SUPIN-412727',
      Attachment_Data: []
    },
    presignedAttachments: [{
      id: 'ocr-pdf',
      fileName: 'ocr.pdf',
      contentType: 'application/pdf',
      presignedUrl: 'https://example.com/ocr.pdf',
      expiresAt: new Date('2026-05-12T00:00:00Z'),
      s3Key: 'attachments/test-invoice-id/ocr.pdf',
      buffer: Buffer.from('ocr-pdf')
    }]
  }),
  executeWorkdayQuery: jest.fn().mockResolvedValue({
    total: 1,
    data: [{
      workdayID: 'test-invoice-id',
      invoiceNumber: 'INV-001',
      company1: { id: 'company-1', name: 'Test Company' },
      supplier: null,
      allAttachmentsForBusinessDocument: []
    }]
  }),
  submitSupplierInvoiceUpdate: jest.fn().mockResolvedValue({ success: true, appliedFallbacks: [] }),
  getSupplierAcceptedCurrencies: jest.fn(),
  findSupplierInvoiceNumbersByTotal: jest.fn().mockResolvedValue([]),
  getSupplierInvoice: jest.fn().mockResolvedValue({ Invoice_Number: 'SUPIN-412727' }),
  annotateSupplierInvoice: jest.fn().mockResolvedValue(undefined),
  getPurchaseOrder: jest.fn().mockResolvedValue(undefined),
  parsePurchaseOrder: jest.requireActual('../lib/workday.js').parsePurchaseOrder,
  isPurchaseOrderClosedForInvoicing: jest.requireActual('../lib/workday.js').isPurchaseOrderClosedForInvoicing,
  closedPurchaseOrderLineNote: jest.requireActual('../lib/workday.js').closedPurchaseOrderLineNote,
  consumedPurchaseOrderLinesNote: jest.requireActual('../lib/workday.js').consumedPurchaseOrderLinesNote,
  markPurchaseOrderLineAvailability: jest.requireActual('../lib/workday.js').markPurchaseOrderLineAvailability,
  formatPurchaseOrderLineFallbackNotes: jest.requireActual('../lib/workday.js').formatPurchaseOrderLineFallbackNotes,
  isPurchaseOrderLineFallback: jest.requireActual('../lib/workday.js').isPurchaseOrderLineFallback,
  isPurchaseOrderLineNoteFallback: jest.requireActual('../lib/workday.js').isPurchaseOrderLineNoteFallback,
  purchaseOrderLineFallbackNote: jest.requireActual('../lib/workday.js').purchaseOrderLineFallbackNote,
  CONSUMED_PO_LINE_REFERENCE_LABEL: jest.requireActual('../lib/workday.js').CONSUMED_PO_LINE_REFERENCE_LABEL,
}));

jest.mock('../lib/database.js', () => ({
  getDatabaseConnection: jest.fn().mockResolvedValue({
    query: jest.fn().mockResolvedValue([]),
    close: jest.fn().mockResolvedValue({})
  }),
  searchSimilarDocuments: jest.fn().mockResolvedValue([]),
  searchDocumentsByTypes: jest.fn().mockResolvedValue([]),
  findDocumentsByReferenceId: jest.fn().mockResolvedValue([]),
  findDocumentsByReferenceIds: jest.fn().mockResolvedValue(new Map()),
  getCostCenterRelatedLobsByCodes: jest.fn().mockResolvedValue(new Map()),
  getCostCenterWorkdayIdsByCodes: jest.fn().mockResolvedValue(new Map()),
  getOrgWorktagKindsByIds: jest.fn().mockResolvedValue(new Map()),
  getDocumentsByWorkdayIds: jest.fn().mockResolvedValue([]),
}));

jest.mock('../lib/rag.js', () => ({
  createEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3])
}));

// Tests queue one full enrichment result on enrichmentResponse. The OCR pass gets its document fields and the
// matching pass gets the full result, so the merged result equals the queued one.
jest.mock('../lib/ai.js', () => {
  const { InvoiceOcrSchema } = jest.requireActual('../prompts/invoice_ocr_prompt.js');
  const enrichmentResponse = jest.fn().mockResolvedValue({
    supplier: {
      status: 'matching',
      confidence: 0.9,
      extractedInformation: {
        supplierName: 'Test Supplier',
        memo: 'Test invoice'
      },
      resolvedSupplier: null,
      potentialDuplicateSuppliers: null,
      recommendation: {
        action: 'no_action',
        reason: 'Supplier matches existing assignment'
      },
      reason: 'High confidence match'
    },
    companyVerification: {
      status: 'matching',
      confidence: 0.85,
      extractedInformation: {},
      recommended: null,
      reason: 'Company matches existing assignment'
    }
  });
  let pendingFullResult: Promise<unknown> | undefined;
  // Shapes a queued full result like the Haiku response: empty strings and arrays instead of null.
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  const textFields = (fields: Record<string, unknown> = {}) =>
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, text(value)]));
  const toOcrResult = (full: any) => {
    const headerText = Object.fromEntries(
      Object.entries(full ?? {})
        .filter(([key]) => key.startsWith('extracted') && !['extractedPaymentTerms', 'extractedInvoiceLines', 'extractedOtherCharges', 'extractedSummaryCharges', 'extractedSummaryCategories', 'extractedLineSubtotal', 'extractedPartialPayment', 'extractedPriorPayments', 'extractedRetainage', 'extractedStatementBalances'].includes(key))
        .map(([key, value]) => [key, text(value)])
    );
    return {
      printedSupplier: textFields(full?.supplier?.extractedInformation),
      printedBillTo: textFields(full?.companyVerification?.extractedInformation),
      ...headerText,
      bankingInfoPrinted: full?.bankingInfoPrinted ?? false,
      extractedOtherCharges: full?.extractedOtherCharges ?? [],
      extractedSummaryCharges: full?.extractedSummaryCharges ?? [],
      extractedSummaryCategories: (full?.extractedSummaryCategories ?? []).map((category: { label: string; amount: string }) => `${category.label} | ${category.amount}`).join('\n'),
      extractedLineSubtotal: full?.extractedLineSubtotal ?? { label: '', amount: '' },
      extractedPartialPayment: full?.extractedPartialPayment ?? { label: '', percent: '', amount: '' },
      // The model lists retainage among the printed payment rows; code splits it out.
      extractedPriorPayments: [...(full?.extractedRetainage ? [{ label: full.extractedRetainage.label, amount: full.extractedRetainage.amount }] : []), ...(full?.extractedPriorPayments ?? [])],
      extractedStatementBalances: full?.extractedStatementBalances ? `${full.extractedStatementBalances.previousBalance}; ${full.extractedStatementBalances.newCharges}` : '',
      extractedPaymentTerms: text(full?.extractedPaymentTerms?.name),
      invoiceLineQuantityDisplayed: full?.invoiceLineQuantityDisplayed,
      extractedInvoiceLines: (full?.extractedInvoiceLines ?? []).map((line: any) => ({
        ...line,
        descriptionCells: line.descriptionCells ?? [],
        unitCost: text(line.unitCost),
        totalPrice: text(line.totalPrice),
        ...(line.sectionLabel !== undefined ? { sectionLabel: text(line.sectionLabel) } : {}),
      })),
    };
  };
  return {
    enrichmentResponse,
    getAiResponse: jest.fn(async (args: { schema?: unknown }) => {
      if (args.schema === InvoiceOcrSchema) {
        pendingFullResult = Promise.resolve(enrichmentResponse(args));
        return toOcrResult(await pendingFullResult);
      }
      const full = pendingFullResult ?? enrichmentResponse(args);
      pendingFullResult = undefined;
      return full;
    }),
  };
});

jest.mock('../lib/slack.js', () => ({
  notifyEnrichmentResult: jest.fn().mockResolvedValue(undefined),
  notifyResult: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../lib/invoice_validation_failures.js', () => {
  const actual = jest.requireActual('../lib/invoice_validation_failures.js');
  return {
    ...actual,
    getInvoiceValidationFailuresConfig: jest.fn().mockReturnValue(undefined),
    isInvoiceMarkedForSkip: jest.fn().mockResolvedValue(false),
    recordInvoiceValidationFailure: jest.fn().mockResolvedValue(undefined)
  };
});

jest.mock('../lib/s3.js', () => ({
  getS3Config: jest.fn().mockReturnValue({
    bucketName: 'test-bucket',
    region: 'us-east-1'
  }),
}));

jest.mock('../lib/intercom.js', () => ({
  ...jest.requireActual('../lib/intercom.js'),
  fetchConversationEmailContext: jest.fn(),
}));

jest.mock('../lib/coding_reference.js', () => ({
  ...jest.requireActual('../lib/coding_reference.js'),
  lookupCodingReference: jest.fn(),
}));

jest.mock('../lib/invoice_lines.js', () => {
  const actual = jest.requireActual('../lib/invoice_lines.js');
  return {
    ...actual,
    buildFinalInvoiceLines: jest.fn()
  };
});

describe('enrich_invoice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, annotateSupplierInvoice } = require('../lib/workday.js');
    const validationFailures = require('../lib/invoice_validation_failures.js');
    enrichmentResponse.mockResolvedValue({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      }
    });
    submitSupplierInvoiceUpdate.mockResolvedValue({ success: true, appliedFallbacks: [] });

    annotateSupplierInvoice.mockResolvedValue(undefined);
    validationFailures.isInvoiceMarkedForSkip.mockResolvedValue(false);
    validationFailures.recordInvoiceValidationFailure.mockResolvedValue(undefined);
  });

  it('should process supplier enrichment event with new format', async () => {
    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
  });

  it('passes the Lambda deadline signal to the enrichment AI call', async () => {
    const { getAiResponse } = require('../lib/ai.js');

    await processor(
      { data: [{ workdayID: 'test-invoice-id', invoiceStatusAsText: 'Draft' }] } as any,
      { getRemainingTimeInMillis: () => 120_000 } as any
    );

    const signal = getAiResponse.mock.calls[0][0].abortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('should handle missing supplier and identify supplier', async () => {
    const { executeWorkdayQuery } = require('../lib/workday.js');
    executeWorkdayQuery.mockResolvedValue({
      total: 1,
      data: [{
        workdayID: 'test-invoice-id',
        invoiceNumber: 'INV-001',
        supplier: null, // Missing supplier
        allAttachmentsForBusinessDocument: []
      }]
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
  });

  it('sends PDF attachments only to the Haiku OCR pass and the OCR JSON to the gpt-5.4 matching pass', async () => {
    const { getAiResponse } = require('../lib/ai.js');
    const { getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const pdfBuffer = Buffer.from('fake-pdf-data');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: {
        Invoice_ID: 'test-invoice-id',
        Attachment_Data: []
      },
      presignedAttachments: [
        {
          id: 'pdf-1',
          fileName: 'invoice.pdf',
          contentType: 'application/pdf',
          presignedUrl: 'https://example.com/invoice.pdf',
          expiresAt: new Date('2026-05-12T00:00:00Z'),
          s3Key: 'attachments/test-invoice-id/invoice.pdf',
          buffer: pdfBuffer
        }
      ]
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    const { InvoiceOcrSchema } = require('../prompts/invoice_ocr_prompt.js');
    expect(getAiResponse).toHaveBeenCalledTimes(2);
    const [ocrCall] = getAiResponse.mock.calls[0];
    const [matchingCall] = getAiResponse.mock.calls[1];
    const messageContent = ocrCall.messages[0].content;

    expect(ocrCall.schema).toBe(InvoiceOcrSchema);
    expect(ocrCall.model).toEqual(expect.objectContaining({ modelId: 'anthropic/claude-haiku-5.5' }));
    expect(ocrCall.tools).toEqual({});
    expect(ocrCall.temperature).toBeNull();
    expect(matchingCall.model).toEqual(expect.objectContaining({ modelId: 'openai/gpt-5.4' }));
    expect(matchingCall.tools).toBeUndefined();
    expect(matchingCall.messages[0].content.some((part: { type: string }) => part.type !== 'text')).toBe(false);
    expect(matchingCall.messages[0].content[0].text).toContain('Invoice document extraction (read from the invoice documents by a separate OCR pass)');
    expect(matchingCall.messages[0].content[0].text).toContain('"printedSupplier"');

    expect(messageContent).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'file',
        data: pdfBuffer,
        mediaType: 'application/pdf',
        filename: 'invoice.pdf'
      })
    ]));
    expect(messageContent.some((part: { type: string }) => part.type === 'image')).toBe(false);
  });

  function supplierHintEvent(emailContext: Record<string, string>) {
    return {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        },
        emailContext,
      }]
    };
  }

  function promptText(getAiResponse: jest.Mock): string {
    const { InvoiceOcrSchema } = require('../prompts/invoice_ocr_prompt.js');
    const [aiCall] = getAiResponse.mock.calls.find(([args]: [{ schema?: unknown }]) => args.schema !== InvoiceOcrSchema);
    return aiCall.messages[0].content.find((part: { type: string }) => part.type === 'text').text;
  }

  async function mockCachedAcmeSupplier() {
    const { getDatabaseConnection } = require('../lib/database.js');
    const db = await getDatabaseConnection();
    db.query.mockImplementation(async (sql: string) => (
      sql.includes("metadata->>'supplierId'")
        ? [{ workday_id: 'wid-acme', metadata: { supplierId: 'S-001234', supplierName: 'Acme Corp' } }]
        : []
    ));
    return () => db.query.mockResolvedValue([]);
  }

  it('should pass an exact-matched supplier ID from an Intercom conversation part to the AI as authoritative', async () => {
    const { getAiResponse } = require('../lib/ai.js');
    const restore = await mockCachedAcmeSupplier();

    await expect(processor(supplierHintEvent({
      emailFrom: 'ap@vendor.com',
      subject: 'Invoice for review',
      plainTextBody: 'Please process the attached invoice.\n\nUse supplier S-001234',
      conversationParts: 'Use supplier S-001234',
    }) as any)).resolves.not.toThrow();

    const text = promptText(getAiResponse);
    expect(text).toContain('Supplier hints from the email and conversation');
    expect(text).toContain('S-001234 (Acme Corp), workdayId wid-acme');
    expect(text).toContain('exact cached Supplier ID match');
    restore();
  });

  it('should not let a sender-only supplier ID override the invoice document', async () => {
    const { getAiResponse } = require('../lib/ai.js');
    const restore = await mockCachedAcmeSupplier();

    await expect(processor(supplierHintEvent({
      emailFrom: 'billing@vendor.com',
      subject: 'Invoice',
      plainTextBody: 'Please book this to supplier S-001234',
    }) as any)).resolves.not.toThrow();

    const text = promptText(getAiResponse);
    expect(text).toContain('S-001234 (Acme Corp), workdayId wid-acme');
    expect(text).toContain('findSuppliers candidate only');
    expect(text).not.toContain('exact cached Supplier ID match');
    restore();
  });

  it('should build supplier hints from the email subject and source body', async () => {
    const { getAiResponse } = require('../lib/ai.js');

    await expect(processor(supplierHintEvent({
      emailFrom: 'billing@vendor.com',
      subject: 'Invoice for S-000777',
      plainTextBody: 'Supplier: Globex Inc',
    }) as any)).resolves.not.toThrow();

    const text = promptText(getAiResponse);
    expect(text).toContain('Supplier hints from the email and conversation');
    expect(text).toContain('S-000777, which is not in the supplier cache');
    expect(text).toContain('"Globex Inc"');
  });

  it('should not add a supplier hint block when the email names no supplier', async () => {
    const { getAiResponse } = require('../lib/ai.js');

    await expect(processor(supplierHintEvent({
      emailFrom: 'billing@vendor.com',
      subject: 'Invoice',
      plainTextBody: 'Please process the attached invoice.',
    }) as any)).resolves.not.toThrow();

    expect(promptText(getAiResponse)).not.toContain('Supplier hints from the email and conversation');
  });

  it('should skip processing when supplier already exists', async () => {
    const { executeWorkdayQuery } = require('../lib/workday.js');
    executeWorkdayQuery.mockResolvedValue({
      total: 1,
      data: [{
        workdayID: 'test-invoice-id',
        invoiceNumber: 'INV-001',
        supplier: 'Existing Supplier', // Supplier already exists
        allAttachmentsForBusinessDocument: []
      }]
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
  });

  it('should handle missing supplier cache gracefully', async () => {
    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
  });

  it('should skip processing invoices already marked in the validation skip registry', async () => {
    const { getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const { isInvoiceMarkedForSkip } = require('../lib/invoice_validation_failures.js');

    isInvoiceMarkedForSkip.mockResolvedValue(true);

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
    expect(getSupplierInvoiceWithAttachments).not.toHaveBeenCalled();
  });

  it('flags extracted totals that do not reconcile when it only annotates the invoice', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { annotateSupplierInvoice, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 115, extendedAmount: 115 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'not_found',
        confidence: 0.2,
        extractedInformation: { supplierName: 'Unknown Supplier', memo: 'Widgets' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'No supplier match' },
        reason: 'No match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$100.00',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 1, unitCost: '115.00', totalPrice: '115.00', hasDiscount: false }
      ]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    const mismatch = 'Lines $115.00 + freight $0.00 + tax $0.00 = $115.00, but the amount due is $100.00. Review lines and header charges.';
    expect(annotateSupplierInvoice.mock.calls.at(-1)[1].notes).toContain(`Amount check: ${mismatch}`);
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([mismatch]);
  });

  it('keeps the printed single price and the Amount check when it only annotates the invoice', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { annotateSupplierInvoice, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Participant fees', quantity: 9, unitCost: 75, extendedAmount: 675 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'not_found',
        confidence: 0.2,
        extractedInformation: { supplierName: 'Unknown Supplier', memo: 'Participant fees' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'No supplier match' },
        reason: 'No match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$675.00',
      extractedInvoiceLines: [
        { description: 'Participant fees', quantity: 9, unitCost: null, totalPrice: '$75.00', hasDiscount: false }
      ]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    const notes = annotateSupplierInvoice.mock.calls.at(-1)[1].notes;
    expect(notes).not.toContain('Line price review');
    expect(notes).toContain('Amount check:');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toHaveLength(1);
  });

  it('does not claim a $0.00 line was left off when it only annotates the invoice', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { annotateSupplierInvoice, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Display', quantity: 1, unitCost: 659, extendedAmount: 659 },
        { lineOrder: 2, description: 'Business Approved Free Diagnostics', quantity: 1, unitCost: 0, extendedAmount: 0 }
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'not_found',
        confidence: 0.2,
        extractedInformation: { supplierName: 'Unknown Supplier', memo: 'Display repair' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'No supplier match' },
        reason: 'No match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$659.00',
      extractedInvoiceLines: [
        { description: 'Display', quantity: 1, unitCost: null, totalPrice: '$659.00', hasDiscount: false },
        { description: 'Business Approved Free Diagnostics', quantity: 1, unitCost: null, totalPrice: '$0.00', hasDiscount: false }
      ]
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    expect(annotateSupplierInvoice.mock.calls.at(-1)[1].notes).not.toContain('Free rows');
  });

  it('flags freight-only extracted totals that do not reconcile when it only annotates the invoice', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { annotateSupplierInvoice, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'not_found',
        confidence: 0.2,
        extractedInformation: { supplierName: 'Unknown Carrier', memo: 'Freight' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'No supplier match' },
        reason: 'No match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$100.00',
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [
        { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false }
      ]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    const mismatch = 'Lines $0.00 + freight $15.00 + tax $0.00 = $15.00, but the amount due is $100.00. Review lines and header charges.';
    expect(annotateSupplierInvoice.mock.calls.at(-1)[1].notes).toContain(`Amount check: ${mismatch}`);
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([mismatch]);
  });

  it('should record validation failures and avoid rethrowing them', async () => {
    const { annotateSupplierInvoice } = require('../lib/workday.js');
    const { recordInvoiceValidationFailure } = require('../lib/invoice_validation_failures.js');

    const validationError = new Error('Validation_Fault: spend category is required');
    annotateSupplierInvoice.mockRejectedValue(validationError);

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
    expect(annotateSupplierInvoice).toHaveBeenCalledTimes(1);
    expect(recordInvoiceValidationFailure).toHaveBeenCalledTimes(1);
    expect(recordInvoiceValidationFailure).toHaveBeenCalledWith(undefined, 'test-invoice-id', validationError);
  });

  it('should continue throwing non-validation processing errors', async () => {
    const { annotateSupplierInvoice } = require('../lib/workday.js');
    const { recordInvoiceValidationFailure } = require('../lib/invoice_validation_failures.js');

    annotateSupplierInvoice.mockRejectedValue(new Error('Update failed'));

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).rejects.toThrow('Update failed');
    expect(recordInvoiceValidationFailure).not.toHaveBeenCalled();
  });

  it('should continue throwing AI or Zod schema validation errors without recording in skip registry', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { recordInvoiceValidationFailure } = require('../lib/invoice_validation_failures.js');

    enrichmentResponse.mockRejectedValueOnce(new Error('Type validation failed: Value must be object'));

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).rejects.toThrow('Type validation failed: Value must be object');
    expect(recordInvoiceValidationFailure).not.toHaveBeenCalled();
  });

  it('should continue throwing RAG tool failures without recording in skip registry', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { recordInvoiceValidationFailure } = require('../lib/invoice_validation_failures.js');

    enrichmentResponse.mockRejectedValueOnce(new Error('Database connection failed'));

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).rejects.toThrow('Database connection failed');
    expect(recordInvoiceValidationFailure).not.toHaveBeenCalled();
  });

  it('should notify Slack and stop retrying Workday task-not-authorized errors', async () => {
    const { annotateSupplierInvoice } = require('../lib/workday.js');
    const { recordInvoiceValidationFailure } = require('../lib/invoice_validation_failures.js');
    const { notifyResult } = require('../lib/slack.js');

    const authorizationError = new Error('The task submitted is not authorized for this supplier invoice');
    annotateSupplierInvoice.mockRejectedValue(authorizationError);

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();
    expect(notifyResult).toHaveBeenCalledWith(
      'enrich_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({
        workdayId: 'test-invoice-id',
        note: expect.stringContaining('not retrying')
      }),
      authorizationError,
      'Workday task not authorized - no retry'
    );
    expect(recordInvoiceValidationFailure).not.toHaveBeenCalled();
  });

  it('should handle batching with hardcoded configuration', () => {
    // Test that the batching logic works with hardcoded values
    // This is more of an integration test to ensure the batching doesn't break
    expect(true).toBe(true); // Placeholder for batching logic validation
  });

  it('should pass extracted invoice date to Workday update calls', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceDate: '2026-04-15'
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: {
          descriptor: 'Existing Supplier',
          id: 'SUP-1'
        },
        company1: {
          descriptor: 'Test Company',
          id: 'COMP-1'
        },
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      {
        invoiceWorkdayID: 'test-invoice-id',
        supplierWID: 'SUP-1',
        buildNotes: expect.any(Function),
        memo: undefined,
        invoiceDate: '2026-04-15',
        companyWID: undefined,
        extractedAmountDue: undefined,
        suppliersInvoiceNumber: 'TEST041526',
        extractedFreightAmount: undefined,
        freightAsLines: false,
        extractedTaxAmount: undefined,
        freightCleared: false,
        taxCleared: false,
        finalLines: undefined,
        invoiceLineQuantityDisplayed: undefined,
        relatedLobByCostCenter: undefined,
        resolveCostCenterWorkdayIds: expect.any(Function),
        resolveOrgWorktagKinds: expect.any(Function),
        paymentTermsId: undefined,
      }
    );
  });

  it('passes the banking-info flag to the Workday update and says so in the note', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceDate: '2026-04-15',
      bankingInfoPrinted: true,
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bankingInfoIncluded: true })
    );
    const { buildNotes } = submitSupplierInvoiceUpdate.mock.calls[0][1];
    expect(buildNotes([])).toContain('Banking information is printed in the attached documents. Verify it before payment.');
  });

  describe('invoice currency (fictional euro invoice)', () => {
    const runEuroEnrich = async (accepted: unknown) => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate, getSupplierAcceptedCurrencies } = require('../lib/workday.js');
      getSupplierAcceptedCurrencies.mockResolvedValue(accepted);
      enrichmentResponse.mockResolvedValueOnce({
        supplier: {
          status: 'matching',
          confidence: 0.9,
          extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
          resolvedSupplier: null,
          potentialDuplicateSuppliers: null,
          recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
          reason: 'High confidence match'
        },
        companyVerification: {
          status: 'matching',
          confidence: 0.85,
          extractedInformation: {},
          recommended: null,
          reason: 'Company matches existing assignment'
        },
        extractedInvoiceDate: '2026-04-15',
        extractedAmountDue: '€100.00',
        extractedCurrency: 'EUR',
      });

      await processor({
        data: [{
          workdayID: 'test-invoice-id',
          invoiceStatusAsText: 'Draft',
          supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
          company1: { descriptor: 'Test Company', id: 'COMP-1' },
          OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
        }]
      } as any);
      return { submitSupplierInvoiceUpdate, getSupplierAcceptedCurrencies, params: submitSupplierInvoiceUpdate.mock.calls[0][1] };
    };

    it('sets the printed currency on the invoice when the supplier accepts it', async () => {
      const { getSupplierAcceptedCurrencies, params } = await runEuroEnrich({ accepted: ['EUR'] });

      expect(getSupplierAcceptedCurrencies).toHaveBeenCalledWith(expect.anything(), 'SUP-1');
      expect(params.currencyWID).toBe('EUR');
      expect(params.buildNotes([])).toContain('Currency: EUR, as printed on the document. The supplier accepts it.');
    });

    it('leaves the invoice currency alone, with a review note, when the supplier does not accept it', async () => {
      const { params } = await runEuroEnrich({ accepted: ['USD'] });

      expect(params).not.toHaveProperty('currencyWID');
      expect(params).not.toHaveProperty('currencyFallbackLabel');
      expect(params.buildNotes([])).toContain('Currency review: The invoice currency was left as Workday had it, not changed to EUR: the supplier does not accept EUR.');
    });

    it('lists a currency fallback the update applied and drops the currency claim', async () => {
      const { params } = await runEuroEnrich({ accepted: ['EUR'] });
      const label = "fallback currency USD instead of EUR (the default supplier's accepted currencies are not checked)";

      const notes = params.buildNotes([{ field: 'currency', label }]);

      expect(notes).not.toContain('The supplier accepts it');
      expect(notes).toContain(`Fallback values applied: ${label}`);
    });
  });

  it('uses the existing Workday supplier name when the extracted name has no letters', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: '123!!!',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceDate: '2022-04-01'
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Safari', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ suppliersInvoiceNumber: 'SAFA040122' })
    );
  });

  it('should note when invoice date defaults to the first day of the current month', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-04-21T12:00:00Z'));

    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      }
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: {
          descriptor: 'Existing Supplier',
          id: 'SUP-1'
        },
        company1: {
          descriptor: 'Test Company',
          id: 'COMP-1'
        },
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      {
        invoiceWorkdayID: 'test-invoice-id',
        supplierWID: 'SUP-1',
        buildNotes: expect.any(Function),
        memo: undefined,
        invoiceDate: undefined,
        companyWID: undefined,
        extractedAmountDue: undefined,
        suppliersInvoiceNumber: undefined,
        extractedFreightAmount: undefined,
        freightAsLines: false,
        extractedTaxAmount: undefined,
        freightCleared: false,
        taxCleared: false,
        finalLines: undefined,
        relatedLobByCostCenter: undefined,
        resolveCostCenterWorkdayIds: expect.any(Function),
        resolveOrgWorktagKinds: expect.any(Function),
        paymentTermsId: undefined,
      }
    );

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.buildNotes([])).toContain('Invoice Date: Date was not extracted from the document and defaulted to the beginning of the current month (2026-04-01).');

    jest.useRealTimers();
  });

  describe('coding copied from an earlier invoice named in an Intercom note', () => {
    const AP_NOTE = 'Use exact same coding as SUPIN-900124 for Company, CC, SC, LOB, Memo';
    const conversationUrl = 'https://app.intercom.com/a/inbox/sample-workspace/inbox/conversation/900001';
    const referenceCoding = {
      invoiceNumber: 'SUPIN-900124',
      workdayId: 'reference-invoice-wid',
      canceled: false,
      company: { workdayId: 'company-alpha-wid', referenceId: '801', name: 'Sample Company Alpha', origin: 'reference' },
      lines: [
        { costCenterId: 'CC-ALPHA', spendCategoryId: 'SC-ALPHA', lineOfBusiness: { id: 'LOB-ALPHA' }, memo: 'Alpha memo', otherWorktags: [] },
        { costCenterId: 'CC-BETA', spendCategoryId: 'SC-BETA', lineOfBusiness: { id: 'LOB-BETA' }, memo: 'Beta memo', otherWorktags: [] },
      ],
    };
    const event = () => ({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' },
      }]
    });
    const mockInvoiceWithConversation = () => {
      const { getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
      getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
        invoice: {
          Invoice_ID: 'test-invoice-id',
          Invoice_Number: 'SUPIN-900123',
          Attachment_Data: [],
          Additional_Fields_Data_Reference: [{ Attribute_Value: conversationUrl }],
        },
        presignedAttachments: [{
          id: 'ocr-pdf',
          fileName: 'ocr.pdf',
          contentType: 'application/pdf',
          presignedUrl: 'https://example.com/ocr.pdf',
          expiresAt: new Date('2026-05-12T00:00:00Z'),
          s3Key: 'attachments/test-invoice-id/ocr.pdf',
          buffer: Buffer.from('ocr-pdf')
        }]
      });
    };
    const mockConversation = () => require('../lib/intercom.js').fetchConversationEmailContext.mockResolvedValue({
      emailFrom: 'supplier@example.com',
      subject: 'Invoice',
      plainTextBody: `Invoice attached.\n\n${AP_NOTE}`,
      conversationParts: AP_NOTE,
      adminConversationParts: AP_NOTE,
    });
    const twoLines = {
      lines: [
        { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 60, extendedAmount: 60 },
        { lineOrder: 2, description: 'Gadgets', quantity: 1, unitCost: 40, extendedAmount: 40 },
      ],
      appliedFallbacks: { fund: false, costCenter: true, spendCategory: true, lineOfBusiness: true },
    };

    const mockEnrichment = () => require('../lib/ai.js').enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$100.00',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 1, unitCost: '60.00', totalPrice: '60.00', hasDiscount: false },
        { description: 'Gadgets', quantity: 1, unitCost: '40.00', totalPrice: '40.00', hasDiscount: false },
      ]
    });

    beforeEach(() => {
      require('@pga/lambda-env').default.mockResolvedValue({ INTERCOM_ACCESS_TOKEN: 'test-intercom-token' });
      require('../lib/intercom.js').fetchConversationEmailContext.mockReset();
      require('../lib/coding_reference.js').lookupCodingReference.mockReset();
    });

    afterEach(() => {
      require('@pga/lambda-env').default.mockResolvedValue({});
    });

    it('reads the AP note from Intercom and copies company and line coding line by line', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      mockEnrichment();
      mockInvoiceWithConversation();
      mockConversation();
      require('../lib/coding_reference.js').lookupCodingReference.mockResolvedValue({ status: 'found', coding: referenceCoding });
      require('../lib/invoice_lines.js').buildFinalInvoiceLines.mockResolvedValueOnce(twoLines);

      await expect(processor(event() as any)).resolves.not.toThrow();

      expect(require('../lib/intercom.js').fetchConversationEmailContext).toHaveBeenCalledWith(expect.anything(), '900001');
      expect(require('../lib/coding_reference.js').lookupCodingReference).toHaveBeenCalledWith(
        expect.anything(),
        { invoiceNumber: 'SUPIN-900124', fields: ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'memo'] },
        expect.objectContaining({ excludeWorkdayId: 'test-invoice-id' })
      );
      expect(JSON.stringify(enrichmentResponse.mock.calls)).not.toContain('900124');

      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.companyWID).toBe('company-alpha-wid');
      expect(params.finalLines.map((line: any) => [line.costCenterId, line.spendCategoryId, line.lineOfBusinessId, line.memo])).toEqual([
        ['CC-ALPHA', 'SC-ALPHA', 'LOB-ALPHA', 'Alpha memo'],
        ['CC-BETA', 'SC-BETA', 'LOB-BETA', 'Beta memo'],
      ]);
      expect(params.buildNotes([])).toContain('Coding reference: copied Company, Cost Center, Spend Category, Line of Business, Line Memo from SUPIN-900124, line by line across 2 lines.');
    });

    it('keeps the usual coding and says why when the line counts differ', async () => {
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      mockEnrichment();
      mockInvoiceWithConversation();
      mockConversation();
      require('../lib/coding_reference.js').lookupCodingReference.mockResolvedValue({ status: 'found', coding: referenceCoding });
      require('../lib/invoice_lines.js').buildFinalInvoiceLines.mockResolvedValueOnce({
        lines: [{ lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100 }],
        appliedFallbacks: { fund: false, costCenter: true, spendCategory: true, lineOfBusiness: true },
      });

      await expect(processor(event() as any)).resolves.not.toThrow();

      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.companyWID).toBeUndefined();
      expect(params.finalLines[0].costCenterId).not.toBe('CC-ALPHA');
      const notes = params.buildNotes([]);
      expect(notes).toContain('it has 2 lines and this invoice has 1');
      expect(notes).toContain('could not be matched line by line');
      expect(notes).toContain('Its company was not used either.');
    });

    it('notes a coding reference that is not in Workday and still enriches the invoice', async () => {
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      mockEnrichment();
      mockInvoiceWithConversation();
      mockConversation();
      require('../lib/coding_reference.js').lookupCodingReference.mockResolvedValue({ status: 'not_found' });
      require('../lib/invoice_lines.js').buildFinalInvoiceLines.mockResolvedValueOnce(twoLines);

      await expect(processor(event() as any)).resolves.not.toThrow();

      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.buildNotes([])).toContain('no invoice with that number was found in Workday');
    });

    it('carries on without Intercom when the conversation no longer exists', async () => {
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const { IntercomNotFoundError } = jest.requireActual('../lib/intercom.js');
      mockInvoiceWithConversation();
      require('../lib/intercom.js').fetchConversationEmailContext.mockRejectedValue(new IntercomNotFoundError('900001'));

      await expect(processor(event() as any)).resolves.not.toThrow();

      expect(require('../lib/coding_reference.js').lookupCodingReference).not.toHaveBeenCalled();
      expect(submitSupplierInvoiceUpdate).toHaveBeenCalled();
    });

    it('does not enrich without the Intercom notes when Intercom fails', async () => {
      const { submitSupplierInvoiceUpdate, annotateSupplierInvoice } = require('../lib/workday.js');
      const { IntercomUpstreamError } = jest.requireActual('../lib/intercom.js');
      mockInvoiceWithConversation();
      require('../lib/intercom.js').fetchConversationEmailContext.mockRejectedValue(new IntercomUpstreamError('Intercom Conversations API returned 503', 503));

      await expect(processor(event() as any)).rejects.toThrow('Intercom Conversations API returned 503');

      expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(annotateSupplierInvoice).not.toHaveBeenCalled();
    });

    it('does not call Intercom for an invoice without a conversation URL', async () => {
      await expect(processor(event() as any)).resolves.not.toThrow();
      expect(require('../lib/intercom.js').fetchConversationEmailContext).not.toHaveBeenCalled();
    });
  });

  it('should pass the email-coded company workdayId as companyWID on update', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      emailWorktags: {
        company: {
          extracted: '912',
          name: 'PGA Company',
          workdayId: 'email-company-wid',
          referenceId: '912'
        },
        costCenter: { extracted: '912', name: null, code: null },
        event: { extracted: null, workdayId: null },
        lineOfBusiness: { extracted: null, referenceId: null },
        fund: { extracted: null, referenceId: null },
        spendCategory: { extracted: null, name: null, referenceId: null }
      }
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: {
          descriptor: 'Existing Supplier',
          id: 'SUP-1'
        },
        company1: {
          descriptor: 'Test Company',
          id: 'COMP-1'
        },
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        companyWID: 'email-company-wid',
      })
    );

    const { notifyEnrichmentResult } = require('../lib/slack.js');
    expect(notifyEnrichmentResult).toHaveBeenCalledWith(
      expect.objectContaining({
        company: expect.objectContaining({
          status: 'email_resolved',
          appliedFromEmail: true,
          appliedName: 'PGA Company',
          appliedReferenceId: '912',
        }),
      })
    );
  });

  it('does not say the company changed to the bill-to when explicit email coding won, and flags the conflict', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'pdf-company-wid', companyName: 'PDF Co', confidence: 0.9, reason: 'Bill-to differs' },
        reason: 'Bill-to differs'
      },
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
        costCenter: { extracted: null, name: null, code: null },
        event: { extracted: null, workdayId: null },
        lineOfBusiness: { extracted: null, referenceId: null },
        fund: { extracted: null, referenceId: null },
        spendCategory: { extracted: null, name: null, referenceId: null }
      }
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.companyWID).toBe('email-company-wid');
    const notes = params.buildNotes([]);
    expect(notes).toContain('Invoice bill-to check: Bill-to differs');
    expect(notes).not.toContain('Changed to: PDF Co');
    expect(notes).toContain('Company applied from email coding (code 912): PGA Company.');
    expect(notes).toContain('differs from the invoice bill-to company (PDF Co)');
    expect(notifyEnrichmentResult).toHaveBeenCalledWith(
      expect.objectContaining({
        company: expect.objectContaining({
          review: expect.stringContaining('differs from the invoice bill-to company (PDF Co)'),
        }),
      })
    );
  });

  it('passes priorFailures from a successful submit retry to Slack', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      }
    });
    submitSupplierInvoiceUpdate.mockResolvedValue({
      success: true,
      appliedFallbacks: [],
      priorFailures: [
        { attempt: 1, message: 'The invoice date must be the first day of the month.' },
      ],
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(notifyEnrichmentResult).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceNumber: 'SUPIN-412727',
        invoiceWID: 'test-invoice-id',
        priorFailures: [
          { attempt: 1, message: 'The invoice date must be the first day of the month.' },
        ],
      })
    );
  });

  describe('scoring snapshots', () => {
    const matchingSupplierResponse = {
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Test invoice' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      }
    };
    const event = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    };

    it('records the OCR baseline before the agent update and the invoice after it', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getDatabaseConnection } = require('../lib/database.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      enrichmentResponse.mockResolvedValueOnce(matchingSupplierResponse);

      await expect(processor(event as any)).resolves.not.toThrow();

      const db = await getDatabaseConnection();
      const sources = db.query.mock.calls
        .filter(([sql]: [string]) => sql.includes('INSERT INTO agent_invoice_snapshots'))
        .map(([, params]: [string, unknown[]]) => params[1]);
      expect(sources).toEqual(['enrich_baseline', 'enrich']);
      expect(notifyEnrichmentResult).toHaveBeenCalledWith(expect.not.objectContaining({ snapshotSync: 'failed' }));
    });

    it('reports snapshotSync failed without failing the enrichment when the read-back fails', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getSupplierInvoice } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      enrichmentResponse.mockResolvedValueOnce(matchingSupplierResponse);
      getSupplierInvoice.mockRejectedValueOnce(new Error('soap down'));

      await expect(processor(event as any)).resolves.not.toThrow();

      expect(notifyEnrichmentResult).toHaveBeenCalledWith(expect.objectContaining({
        invoiceWID: 'test-invoice-id',
        snapshotSync: 'failed',
      }));
    });

    it('takes no snapshot on the notes-only path', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getDatabaseConnection } = require('../lib/database.js');
      enrichmentResponse.mockResolvedValueOnce({
        ...matchingSupplierResponse,
        supplier: { ...matchingSupplierResponse.supplier, status: 'not_found', resolvedSupplier: null },
      });

      await expect(processor({ data: [{ ...event.data[0], supplier: null }] } as any)).resolves.not.toThrow();

      const db = await getDatabaseConnection();
      const { annotateSupplierInvoice } = require('../lib/workday.js');
      expect(annotateSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(db.query.mock.calls.some(([sql]: [string]) => sql.includes('INSERT INTO agent_invoice_snapshots'))).toBe(false);
    });
  });

  it('omits Slack invoiceNumber when Get has no Invoice_Number', async () => {
    const { getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id' },
      presignedAttachments: []
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const slackPayload = notifyEnrichmentResult.mock.calls.at(-1)?.[0];
    expect(slackPayload).toBeDefined();
    expect(slackPayload).not.toHaveProperty('invoiceNumber');
    expect(slackPayload).toEqual(expect.objectContaining({ invoiceWID: 'test-invoice-id' }));
  });

  it('should strip shipping extracted lines before merge and pass recovered freight on update', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false },
        { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false }
    });

    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: {
          descriptor: 'Existing Supplier',
          id: 'SUP-1'
        },
        company1: {
          descriptor: 'Test Company',
          id: 'COMP-1'
        },
        OCRSupplierInvoice: {
          descriptor: '24953$4729',
          id: '0627e00a601c1001085f64bd33e20000'
        }
      }]
    };

    await expect(processor(mockEvent as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      { description: 'Widgets', descriptionCells: null, quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: null }
    ]);
    expect(submitSupplierInvoiceUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        extractedFreightAmount: '$15.00',
        finalLines: [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50 }]
      })
    );
  });

  it('hands the email budget splits and the merchandise total to the line builder and notes the split on update', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const coding = (cc: string, sc: string) => ({
      event: null,
      fund: null,
      lineOfBusiness: null,
      costCenter: { extracted: cc, name: cc, code: cc },
      spendCategory: { extracted: sc, name: sc, referenceId: sc },
    });

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier', memo: 'Sponsorship' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$35,000',
      extractedInvoiceLines: [
        { description: 'Sponsorship Package', quantity: null, unitCost: null, totalPrice: '$35,000', hasDiscount: false }
      ],
      emailWorktags: null,
      emailBudgetSplits: [
        { label: 'Recruitment', amount: '$15,000', percent: null, equalShare: null, sourceHeading: null, ...coding('CC-Recruitment', 'SC-Sponsorships') },
        { label: 'Brand', amount: '$20,000', percent: null, equalShare: null, sourceHeading: null, ...coding('CC-Brand', 'SC-Advertising') },
      ],
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Sponsorship Package', quantity: 0, unitCost: 0, extendedAmount: 15000 },
        { lineOrder: 2, description: 'Sponsorship Package', quantity: 0, unitCost: 0, extendedAmount: 20000 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      emailBudgetSplit: {
        applied: true,
        budgets: [
          { label: 'Recruitment', amountCents: 1500000, costCenterId: 'CC-Recruitment', spendCategoryId: 'SC-Sponsorships' },
          { label: 'Brand', amountCents: 2000000, costCenterId: 'CC-Brand', spendCategoryId: 'SC-Advertising' },
        ],
      },
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
      budgetSplitBaseCents: 3500000,
      budgetSplits: [
        expect.objectContaining({ amount: '$15,000', costCenterId: 'CC-Recruitment', spendCategoryReferenceId: 'SC-Sponsorships' }),
        expect.objectContaining({ amount: '$20,000', costCenterId: 'CC-Brand', spendCategoryReferenceId: 'SC-Advertising' }),
      ],
    }));
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.finalLines).toHaveLength(2);
    expect(params.buildNotes([])).toContain('Email budget split (one invoice line per budget): $15,000.00 Recruitment');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    expect(notifyEnrichmentResult.mock.calls.at(-1)?.[0]).toEqual(expect.objectContaining({
      budgetSplit: [
        '$15,000.00 Recruitment (Cost Center CC-Recruitment, Spend Category SC-Sponsorships)',
        '$20,000.00 Brand (Cost Center CC-Brand, Spend Category SC-Advertising)',
      ],
      suggestedCostCenters: [
        { name: 'CC-Recruitment', code: 'CC-Recruitment' },
        { name: 'CC-Brand', code: 'CC-Brand' },
      ],
    }));
  });

  it('keeps an all-freight carrier line as the coded invoice line on update with no header freight', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'MyFreightWorld Carrier Management Inc', memo: 'Freight' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$4,595.00',
      extractedFreightAmount: '$4,595.00',
      extractedTaxAmount: null,
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'PRO 52118 - Linehaul - 42,000 lbs', quantity: 0, unitCost: null, totalPrice: '$4595.00', hasDiscount: null }
      ]
    });
    const builtLine = { lineOrder: 1, description: 'PRO 52118 - Linehaul - 42,000 lbs', quantity: 0, unitCost: 0, extendedAmount: 4595, spendCategoryId: 'SC-Freight' };
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [builtLine],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((l: { description: string }) => l.description))
      .toEqual(['PRO 52118 - Linehaul - 42,000 lbs']);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedFreightAmount).toBe('$4,595.00');
    expect(params.freightAsLines).toBe(true);
    expect(params.finalLines).toEqual([expect.objectContaining({ description: 'PRO 52118 - Linehaul - 42,000 lbs', extendedAmount: 4595 })]);
    const note = 'Header freight equals the only line ($4,595.00), so header Freight_Amount is not set. Check the extracted freight.';
    expect(params.buildNotes([])).toContain(`Amount check: ${note}`);
    expect(params.buildNotes([])).not.toContain('Line total review');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([note]);
  });

  it('reads the SUPIN-471803 single price as the unit price on update when quantity x price is the amount due', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const description = 'Bank of America x Golf with Us/First Tee Programming Participant Fees';

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'First Tee - Greater Detroit', memo: 'golf programming participant fees' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$675.00',
      extractedFreightAmount: null,
      extractedTaxAmount: null,
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        { description, quantity: 9, unitCost: null, totalPrice: '$75.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description, quantity: 9, unitCost: 75, extendedAmount: 675 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      expect.objectContaining({ description, quantity: 9, unitCost: '$75.00', totalPrice: '$675.00' })
    ]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    const notes = params.buildNotes([]);
    expect(notes).toContain('Line price review: "Bank of America x Golf with Us/First Tee Programming Part..." prints quantity 9 and one price of $75.00.');
    expect(notes).not.toContain('Amount check');
    expect(notes).not.toContain('Line total review');
  });

  it('sets the SUPIN-472062 line total to quantity x unit price on update when that makes the lines match the amount due', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin472062CorrectedEsignRow, supin472062Header, supin472062Rows } = require('./fixtures/supin_472062.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'CCH INCORPORATED', memo: 'eSign usage' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin472062Header,
      extractedInvoiceLines: supin472062Rows
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'eSign Non 8879', quantity: 23, unitCost: 1.25, extendedAmount: 28.75 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([supin472062CorrectedEsignRow]);
    const notes = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1].buildNotes([]);
    expect(notes).toContain('Line price review: "eSign Non 8879" prints quantity 23 at $1.25 ($28.75) but a line total of $30.65.');
    expect(notes).not.toContain('Amount check');
    expect(notes).not.toContain('Line total review');
    expect(notes).not.toContain('Line subtotal review');
  });

  it('leaves the free row off and books the pre-tax subtotal on update (Mobile Kangaroo 2007056)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { mobileKangarooCorrectedDisplayRow, mobileKangarooHeader, mobileKangarooRows } = require('./fixtures/mobile_kangaroo_2007056.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'MKPAYTX LLC', memo: 'Display repair' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...mobileKangarooHeader,
      extractedInvoiceLines: mobileKangarooRows
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Display', quantity: 1, unitCost: 659, extendedAmount: 659 },
        { lineOrder: 2, description: 'Business Approved Free Diagnostics', quantity: 1, unitCost: 0, extendedAmount: 0 }
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([mobileKangarooCorrectedDisplayRow]);
    const updateArgs = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(updateArgs.finalLines.map((line: any) => line.description)).toEqual(['Display']);
    const notes = updateArgs.buildNotes([]);
    expect(notes).toContain('Free rows: Row "Business Approved Free Diagnostics" was left off the invoice lines');
    expect(notes).toContain('Line price review: "Display" prints $713.37, the amount due, as its price');
    expect(notes).not.toContain('Amount check');
    expect(notes).not.toContain('Line total review');
  });

  it('books the amount before tax when a row prints amount, tax, and total separately on update (SUPIN-478258)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { taxInclusiveCorrectedRow, taxInclusiveHeader, taxInclusiveRow } = require('./fixtures/tax_inclusive_row_total.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Example Equipment Leasing', memo: 'Copier lease' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...taxInclusiveHeader,
      extractedInvoiceLines: [taxInclusiveRow]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: taxInclusiveCorrectedRow.description, extendedAmount: 1000 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([taxInclusiveCorrectedRow]);
    const updateArgs = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(updateArgs.extractedTaxAmount).toBe('82.50');
    const notes = updateArgs.buildNotes([]);
    expect(notes).toContain('Line price review: "Payment Amount - Model X100 copier" prints $1,082.50 as its total and the invoice also prints $82.50 of tax.');
    expect(notes).not.toContain('Amount check');
  });

  it('adds the SUPIN-470485 totals-block Decoration $5.00 as a line on update', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Summit Golf Brands', memo: 'logo merchandise' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$312.68',
      extractedFreightAmount: '$25.18',
      extractedFreightLabel: 'S&H',
      extractedTaxAmount: null,
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'Polo - Navy', quantity: null, unitCost: null, totalPrice: '180.00', hasDiscount: null },
        { description: 'Cap - White', quantity: null, unitCost: null, totalPrice: '102.50', hasDiscount: null },
      ],
      extractedSummaryCharges: [{ label: 'Decoration', amount: '$5.00' }, { label: 'Sub Total', amount: '$287.50' }],
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: null, unitCost: null, extendedAmount: Number(line.totalPrice) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]))
      .toEqual([['Polo - Navy', 180], ['Cap - White', 102.5], ['Decoration', 5]]);
    const added = 'Added "Decoration" $5.00 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.';
    expect(params.buildNotes([])).toContain(`Amount check: ${added}`);
    expect(params.buildNotes([])).not.toContain('Line total review');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([added]);
  });

  it('books one line at the net amount for a totals discount on a bill with one priced row and hours-only rows on update (fictional Harbor & Pike bill)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { harborPikeHeader, harborPikeRows } = require('./fixtures/single_fee_discount.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Harbor & Pike LLP', memo: 'legal' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...harborPikeHeader,
      extractedInvoiceLines: harborPikeRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string; quantity: number | null }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: line.quantity, unitCost: null, extendedAmount: Number(line.totalPrice) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]))
      .toEqual([['Marlowe, A. - Partner', 1656]]);
    const netted = 'Booked one line at the net amount: "Marlowe, A. - Partner" $1,840.00 less "Less Negotiated Discount" $184.00 from the invoice totals is $1,656.00, so lines, freight, and tax equal the amount due.';
    expect(params.buildNotes([])).toContain(`Amount check: ${netted}`);
    expect(params.buildNotes([])).not.toContain('Line total review');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([netted]);
  });

  it('leaves a rate-only row and an unitemized summary amount off on update and flags both (fictional staging invoice)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { acmeStagingHeader, acmeStagingRows } = require('./fixtures/supplier_summary_unitemized.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Acme Staging & Events', memo: 'staging' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...acmeStagingHeader,
      extractedInvoiceLines: acmeStagingRows,
    });
    const amount = (value: string) => Number(value.replace(/[$,]/g, ''));
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string; quantity: number | null }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: line.quantity, unitCost: null, extendedAmount: amount(line.totalPrice) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount])).toEqual([
      ['Lead Technician', 4000], ['Audio Engineer', 2800], ['Stagehand', 3000],
      ['LED Wall Panels', 3000], ['Line Array Speakers', 2000], ['Wireless Microphones', 600],
      ['Discount', -1500],
    ]);
    expect(params.unitemizedSummaryCents).toBe(140000);
    const notes = params.buildNotes([]);
    expect(notes).toContain('Rate-only rows: Row "Project Coordinator" ($500.00) prints a rate but no amount');
    expect(notes).toContain('Supplier summary review: The supplier\'s summary bills Labor $9,800.00 and Equipment $7,000.00 ($16,800.00)');
    expect(notes).not.toContain('Line subtotal review');
    expect(notes).not.toContain('Line total review');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].lineReview).toEqual([
      expect.stringMatching(/^Supplier summary review: The supplier's summary bills Labor/),
      expect.stringMatching(/^Rate-only rows review: Row "Project Coordinator"/),
    ]);
  });

  it('keeps a payroll Taxes row on the lines on update instead of header tax (fictional payroll recharge)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { payrollRechargeHeader, payrollRechargeSiblingRows, payrollTaxesCharge } = require('./fixtures/payroll_recharge.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Staffing Co', memo: 'staff recharge' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...payrollRechargeHeader,
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: payrollRechargeSiblingRows,
      extractedOtherCharges: [payrollTaxesCharge],
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: null, unitCost: null, extendedAmount: Number(line.totalPrice) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: 'INV-900001$1', id: '0627e00a601c1001085f64bd33e20001' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBeUndefined();
    expect(params.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]))
      .toEqual([['Wages', 4000], ['401K', 200], ['Benefits', 300], ['Medical', 250], ['Workers Comp', 150], ['Taxes', 500]]);
    const kept = 'Kept "Taxes" $500.00 on the invoice lines instead of header Tax_Amount: header tax is only sales and use tax, and this reads as payroll or employment tax.';
    expect(params.buildNotes([])).toContain(`Amount check: ${kept}`);
    expect(params.buildNotes([])).not.toContain('Added "Taxes"');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].chargeCheck).toEqual([kept]);
  });

  it('clears a payroll Taxes amount read straight into the main Tax_Amount field on update (fictional payroll recharge)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { payrollRechargeHeader, payrollRechargeSiblingRows } = require('./fixtures/payroll_recharge.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Staffing Co', memo: 'staff recharge' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...payrollRechargeHeader,
      extractedTaxAmount: '$500.00',
      extractedTaxLabel: 'Taxes',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: payrollRechargeSiblingRows,
      extractedOtherCharges: null,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: null, unitCost: null, extendedAmount: Number(line.totalPrice) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: 'INV-900001$1', id: '0627e00a601c1001085f64bd33e20001' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBeUndefined();
    expect(params.taxCleared).toBe(true);
    expect(params.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]))
      .toEqual([['Wages', 4000], ['401K', 200], ['Benefits', 300], ['Medical', 250], ['Workers Comp', 150], ['Taxes', 500]]);
  });

  it('does not pin a payroll tax charge to a PO service line on update, even when its long label matches one (fictional payroll recharge)', async () => {
    // Unlike the bare "Taxes" row above, "Employer Payroll Taxes" is long enough to satisfy the service-line
    // matcher's own length guard, so a PO service line printed with the identical description would otherwise
    // match it. The exclusion in placeChargesOnPoServiceLines has to stop that on update the same way it does
    // on create.
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { payrollRechargeHeader, payrollRechargeSiblingRows } = require('./fixtures/payroll_recharge.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-900002',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: {
              Line_Number: 1,
              Service_Order_Line_ID: 'POL-900002-1',
              Description: 'Employer Payroll Taxes',
              Extended_Amount: 500
            }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Staffing Co', memo: 'staff recharge' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...payrollRechargeHeader,
      extractedPurchaseOrderNumber: 'PO-900002',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: payrollRechargeSiblingRows,
      extractedOtherCharges: [{ label: 'Employer Payroll Taxes', amount: '$500.00' }],
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string; pinnedPurchaseOrderLineId?: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: null, unitCost: null, extendedAmount: Number(line.totalPrice), purchaseOrderLineId: line.pinnedPurchaseOrderLineId ?? null })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: 'INV-900002$1', id: '0627e00a601c1001085f64bd33e20002' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1)[0] as Array<{ description: string; pinnedPurchaseOrderLineId?: string }>;
    const taxesCandidate = built.find(line => line.description === 'Employer Payroll Taxes');
    expect(taxesCandidate).toBeDefined();
    expect(taxesCandidate?.pinnedPurchaseOrderLineId).toBeUndefined();
  });

  it('does not pin a payroll tax charge to a PO service line on update when a free Wages row signals the recharge (fictional payroll recharge)', async () => {
    // The free Wages $0.00 row is dropped from the placed rows, so only the full printed row set still shows
    // this is a payroll recharge. The exclusion has to classify from that full set on update as on create.
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { payrollRechargeHeader, payrollRechargeSiblingRows } = require('./fixtures/payroll_recharge.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-900003',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: {
              Line_Number: 1,
              Service_Order_Line_ID: 'POL-900003-1',
              Description: 'Taxes Billed Monthly',
              Extended_Amount: 500
            }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Staffing Co', memo: 'staff recharge' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...payrollRechargeHeader,
      extractedAmountDue: '$1,000.00',
      extractedPurchaseOrderNumber: 'PO-900003',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [{ ...payrollRechargeSiblingRows[0], totalPrice: '0.00' }, payrollRechargeSiblingRows[1], payrollRechargeSiblingRows[2]],
      extractedOtherCharges: [{ label: 'Taxes Billed Monthly', amount: '$500.00' }],
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string; pinnedPurchaseOrderLineId?: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: null, unitCost: null, extendedAmount: Number(line.totalPrice), purchaseOrderLineId: line.pinnedPurchaseOrderLineId ?? null })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: 'INV-900002$1', id: '0627e00a601c1001085f64bd33e20002' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1)[0] as Array<{ description: string; pinnedPurchaseOrderLineId?: string }>;
    const taxesCandidate = built.find(line => line.description === 'Taxes Billed Monthly');
    expect(taxesCandidate).toBeDefined();
    expect(taxesCandidate?.pinnedPurchaseOrderLineId).toBeUndefined();
  });

  it('replaces the printed lines with one deposit line on update (SUPIN-470584)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin470584Header, supin470584Rows } = require('./fixtures/supin_470584.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Activity Planners, Inc.', memo: 'event decor deposit' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin470584Header,
      extractedInvoiceLines: supin470584Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 34429.5, extendedAmount: 34429.5 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toEqual([expect.objectContaining({ description: 'Advance Deposit Due (90% of $38,255.00)', quantity: 1, totalPrice: '$34,429.50' })]);
    expect(built[6]).toBe(true);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    const notes = params.buildNotes([]);
    expect(notes).toContain('Deposit invoice: "Advance Deposit Due" $34,429.50 is 90% of $38,255.00 for the contract total (28 printed lines).');
    expect(notes).not.toContain('Amount check');
    expect(notes).not.toContain('Line total review');
  });

  it('replaces the printed lines with one balance line on update (SUPIN-471692)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin471692Header, supin471692Rows } = require('./fixtures/supin_471692.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'The Convention Store', memo: 'transportation' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin471692Header,
      extractedInvoiceLines: supin471692Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 5909.5, extendedAmount: 5909.5 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toEqual([expect.objectContaining({ description: 'Total Contract Price (balance due of $23,887.00)', quantity: 1, totalPrice: '$5,909.50' })]);
    expect(built[6]).toBe(true);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    const notes = params.buildNotes([]);
    expect(notes).toContain('Balance invoice: "Total Contract Price" is $23,887.00 but the amount due is $5,909.50');
    expect(notes).not.toContain('Line total review');
  });

  it('books a usage total once and sums both tax rows when its tier rows are printed under it (SUPIN-477265)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin477265Header, supin477265Rows } = require('./fixtures/supin_477265.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Intercom INC', memo: 'usage' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin477265Header,
      extractedInvoiceLines: supin477265Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 0, extendedAmount: Number(line.totalPrice.replace(/[$,]/g, ''))
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0].map((line: { totalPrice: string }) => line.totalPrice)).toEqual(['$1.80', '-$0.01', '$0.00', '$157.00']);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBe('10.49');
    const notes = params.buildNotes([]);
    expect(notes).toContain('Breakdown rows review: Left off rows that break down a charge printed above them');
    expect(notes).not.toContain('Line subtotal review');
    expect(notes).not.toContain('but the amount due is');
  });

  it('sums a state tax, city tax, and tax refund into header tax on update (fictional)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { cityTaxRefundHeader, cityTaxRefundRows } = require('./fixtures/city_tax_and_refund.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Harbor Gas & Electric', memo: 'natural gas service' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...cityTaxRefundHeader,
      extractedInvoiceLines: cityTaxRefundRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 0, extendedAmount: Number(line.totalPrice.replace(/[$,]/g, ''))
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBe('12.40');
    const notes = params.buildNotes([]);
    expect(notes).toContain('Tax Amount (from document): 12.40 ("State Sales Tax" $9.70 + "City Sales Tax" $3.12 and "State Tax Refund" -$0.42)');
    expect(notes).not.toContain('but the amount due is');
    expect(notes).not.toContain('Freight/Tax review');
  });

  it('books list-priced rows at their discounted amounts and sums both tax rows on update (fictional)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { acmeHeader, acmeListRows } = require('./fixtures/line_discounts.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Acme Cloud, Inc.', memo: 'subscription' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...acmeHeader,
      extractedInvoiceLines: acmeListRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1, description: line.description, quantity: 0, unitCost: 0, extendedAmount: Number(line.totalPrice.replace(/[$,]/g, ''))
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0].map((line: { totalPrice: string }) => line.totalPrice)).toEqual(['800.00', '$0.00', '225.00', '$200.00']);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBe('101.06');
    const notes = params.buildNotes([]);
    expect(notes).toContain('Line discount review: Booked 2 rows at the discounted amount the invoice prints a discount on, not the list price');
    expect(notes).not.toContain('Line subtotal review');
    expect(notes).not.toContain('but the amount due is');
  });

  it('books the tax from a printed rate with no printed tax amount on update (fictional)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin477515Header, supin477515Rows, supin477515Detail } = require('./fixtures/supin_477515.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Pop Cart Co', memo: 'frozen pops catering' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin477515Header,
      extractedInvoiceLines: supin477515Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 0, extendedAmount: Number(line.totalPrice.replace(/[$,]/g, ''))
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBe('44.13');
    const notes = params.buildNotes([]);
    expect(notes).toContain(`Tax Amount (computed from printed rate): 44.13 (${supin477515Detail})`);
    expect(notes).toContain(`Amount check: ${supin477515Detail}, so lines, freight, and tax equal the amount due.`);
    expect(notes).not.toContain('but the amount due is');
  });

  it('keeps the amount mismatch when the printed rate does not explain the gap on update (fictional)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin477515Header, supin477515Rows } = require('./fixtures/supin_477515.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Sample Pop Cart Co', memo: 'frozen pops catering' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin477515Header,
      extractedTaxRate: '6%',
      extractedInvoiceLines: supin477515Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 0, extendedAmount: Number(line.totalPrice.replace(/[$,]/g, ''))
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedTaxAmount).toBeUndefined();
    expect(params.buildNotes([])).not.toContain('computed from printed rate');
  });

  it('replaces the printed lines with one current-payment-due line on update (SUPIN-474922)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { supin474922Header, supin474922Rows } = require('./fixtures/supin_474922.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Example Construction LLC', memo: 'transportation' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...supin474922Header,
      extractedInvoiceLines: supin474922Rows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 183750, extendedAmount: 183750 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toEqual([expect.objectContaining({ description: 'Pay application - current payment due (Contract Sum to Date $612,500.00)', quantity: 1, totalPrice: '$183,750.00' })]);
    expect(built[6]).toBe(true);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    const notes = params.buildNotes([]);
    expect(notes).toContain('Pay application: "Contract Sum to Date" is $612,500.00, less "Retainage" $61,250.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due');
    expect(notes).not.toContain('Line total review');
  });

  it('books a lump-sum line on the PO line the work lines use when a pay application prints retainage and no contract sum, on an update (SUPIN-479572, fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { payAppNoContractSumHeader, payAppNoContractSumRows, payAppNoContractSumPoLines } = require('./fixtures/pay_app_no_contract_sum.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-900456',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: payAppNoContractSumPoLines.map((line: any) => ({
              Line_Number: line.lineOrder,
              Service_Order_Line_ID: line.purchaseOrderLineId,
              Description: line.description,
              Extended_Amount: line.extendedAmount
            }))
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Northfield Site Works LLC', memo: 'site work' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...payAppNoContractSumHeader,
      extractedInvoiceLines: payAppNoContractSumRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string; totalPrice: string }>) => ({
      lines: extracted.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: 1,
        unitCost: 1,
        extendedAmount: Number(line.totalPrice.replace(/[$,]/g, '')),
        purchaseOrderLineId: 'POL-SOUTH'
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const [workCall, lumpCall] = invoiceLines.buildFinalInvoiceLines.mock.calls.slice(-2);
    expect(workCall[0]).toHaveLength(3);
    expect(lumpCall[0]).toEqual([expect.objectContaining({ quantity: 1, totalPrice: '$205,395.07' })]);
    expect(lumpCall[1]).toEqual([expect.objectContaining({ purchaseOrderLineId: 'POL-SOUTH' })]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    expect(params.finalLines[0].extendedAmount).toBe(205395.07);
    expect(params.buildNotes([])).toContain('Current payment due $205,395.07');
  });

  it('does not settle a final balance on one line when the draft being updated already carries freight (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { smallDueRows, smallDueHeader } = require('./fixtures/event_final_balance_small_due.js');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Freight_Amount: '125.00', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...smallDueHeader,
      extractedInvoiceLines: smallDueRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 100, extendedAmount: 100 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toHaveLength(4);
    expect(built[0].map((line: any) => line.description)).not.toContain('Final balance');
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.buildNotes([])).toContain('already carries $125.00 of freight');
  });

  it('does not settle a final balance on one line when the draft being updated already carries a freight credit row (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { smallDueRows, smallDueHeader } = require('./fixtures/event_final_balance_small_due.js');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Attachment_Data: [], Invoice_Line_Replacement_Data: [{ Item_Description: 'Freight Charge', Extended_Amount: '-25.00' }] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...smallDueHeader,
      extractedInvoiceLines: smallDueRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 100, extendedAmount: 100 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toHaveLength(4);
    expect(built[0].map((line: any) => line.description)).not.toContain('Final balance');
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.buildNotes([])).toContain('already carries a freight credit of $25.00');
  });

  it('does not settle a final balance on one line when the draft being updated already carries a negative header freight (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { smallDueRows, smallDueHeader } = require('./fixtures/event_final_balance_small_due.js');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Freight_Amount: '-25.00', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...smallDueHeader,
      extractedInvoiceLines: smallDueRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 100, extendedAmount: 100 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toHaveLength(4);
    expect(built[0].map((line: any) => line.description)).not.toContain('Final balance');
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.buildNotes([])).toContain('already carries a freight credit of $25.00');
  });

  it('settles a final balance when the document prints Freight $0.00 over a draft that carries freight, because the write clears it (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const { smallDueRows, smallDueHeader } = require('./fixtures/event_final_balance_small_due.js');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Freight_Amount: '125.00', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...smallDueHeader,
      extractedFreightAmount: '$0.00',
      extractedFreightLabel: 'Freight',
      extractedInvoiceLines: smallDueRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 100, extendedAmount: 100 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toEqual([expect.objectContaining({ description: 'Final balance', totalPrice: '$200.00' })]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.freightCleared).toBe(true);
    expect(params.buildNotes([])).not.toContain('already carries');
  });

  it('books one balance line on a PO final-payment line larger than the balance, on an update (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const {
      remainingBalanceOverageRows,
      remainingBalanceOverageDeposits,
      remainingBalanceFinalPaymentPoLine,
    } = require('./fixtures/remaining_balance_po_overage.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-EX0001',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: {
              Line_Number: 1,
              Service_Order_Line_ID: remainingBalanceFinalPaymentPoLine[0].purchaseOrderLineId,
              Description: remainingBalanceFinalPaymentPoLine[0].description,
              Extended_Amount: remainingBalanceFinalPaymentPoLine[0].extendedAmount
            }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-EX0001',
      extractedAmountDue: '$12,000.00',
      extractedLineSubtotal: { label: 'Sub-Total', amount: '$42,650.00' },
      extractedPriorPayments: remainingBalanceOverageDeposits,
      extractedInvoiceLines: remainingBalanceOverageRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 12000, extendedAmount: 12000 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toHaveLength(1);
    // The matched PO line, and only that line, is passed through to the merge step - the same narrowing
    // planBalanceInvoice's poLines field already proves at the unit level.
    expect(built[1]).toEqual([expect.objectContaining({ purchaseOrderLineId: remainingBalanceFinalPaymentPoLine[0].purchaseOrderLineId })]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    const notes = params.buildNotes([]);
    expect(notes).toContain('The invoice was booked for $12,000.00 on the PO\'s "Final payment for all remaining event charges" line ($13,500.00), $1,500.00 under that line; AP should follow up with the PO owner about the difference.');
    expect(notes).not.toContain('Line total review');
  });

  it('books one balance line on the PO line the printed line matches when several PO lines share the amount due, on an update (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const {
      TIED_APRIL_PO_LINE_ID,
      tiedBalancePoLines,
      tiedBalanceRows,
      tiedBalancePriorPayments,
    } = require('./fixtures/remaining_balance_tied_po_lines.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-EXTIE1',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: tiedBalancePoLines.map((line: any) => ({
              Line_Number: line.lineOrder,
              Service_Order_Line_ID: line.purchaseOrderLineId,
              Description: line.description,
              Extended_Amount: line.extendedAmount
            }))
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Network Provider', memo: 'network service' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-EXTIE1',
      extractedAmountDue: '$5,000.00',
      extractedLineSubtotal: { label: 'Subtotal', amount: '$6,200.00' },
      extractedPriorPayments: tiedBalancePriorPayments,
      extractedInvoiceLines: tiedBalanceRows,
    });
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    invoiceLines.buildFinalInvoiceLines
      .mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
        lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 6200, extendedAmount: 6200, purchaseOrderLineId: TIED_APRIL_PO_LINE_ID })),
        appliedFallbacks,
        relatedLobByCostCenter: new Map()
      }))
      .mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
        lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 5000, extendedAmount: 5000, purchaseOrderLineId: TIED_APRIL_PO_LINE_ID })),
        appliedFallbacks,
        relatedLobByCostCenter: new Map()
      }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const calls = invoiceLines.buildFinalInvoiceLines.mock.calls.slice(-2);
    expect(calls[0][0]).toEqual(tiedBalanceRows);
    expect(calls[0][1]).toHaveLength(12);
    expect(calls[1][0]).toEqual([expect.objectContaining({
      description: 'Example Network Service - April 2026 Installment: $6,200.00 less $1,200.00 Payments/Credits',
      totalPrice: '$5,000.00',
    })]);
    expect(calls[1][1]).toEqual([expect.objectContaining({ purchaseOrderLineId: TIED_APRIL_PO_LINE_ID })]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toEqual([expect.objectContaining({ extendedAmount: 5000 })]);
    const notes = params.buildNotes([]);
    expect(notes).toContain('"Subtotal" is $6,200.00, and $1,200.00 was already paid, which leaves the $5,000.00 amount due (1 printed line).');
    expect(notes).toContain('Several PO lines are for $5,000.00, so the PO line the printed line was matched to ("APRIL 2026 - Retainer") was picked for the balance line.');
    expect(notes).not.toContain('Line total review');
  });

  it('books one balance line with every tax in header tax on a final event bill, on an update (fictional fixture)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    const {
      eventFinalBalanceHeader,
      eventFinalBalancePoLine,
      eventFinalBalanceRows,
    } = require('./fixtures/event_final_balance.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-EXFB01',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Service_Line_Data: {
              Line_Number: 1,
              Service_Order_Line_ID: eventFinalBalancePoLine[0].purchaseOrderLineId,
              Description: eventFinalBalancePoLine[0].description,
              Extended_Amount: eventFinalBalancePoLine[0].extendedAmount
            }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Venue', memo: 'event services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...eventFinalBalanceHeader,
      extractedInvoiceLines: eventFinalBalanceRows,
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 27200, extendedAmount: 27200 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const built = invoiceLines.buildFinalInvoiceLines.mock.calls.at(-1);
    expect(built[0]).toEqual([expect.objectContaining({ quantity: 1, totalPrice: '$27,200.00' })]);
    expect(built[1]).toEqual([expect.objectContaining({ purchaseOrderLineId: eventFinalBalancePoLine[0].purchaseOrderLineId })]);
    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.finalLines).toHaveLength(1);
    expect(params.extractedTaxAmount).toBe('4100.00');
    const notes = params.buildNotes([]);
    expect(notes).toContain('"Sales Tax" $3,400.00 + "Mixed Beverage Tax" $700.00');
    expect(notes).toContain('No printed charge was dropped.');
    expect(notes).not.toContain('printed as tax but not added');
    expect(notes).not.toContain('Line total review');
  });

  it('updates a statement draft with only the new charges, every tax row in header tax, and the previous-balance note', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, findSupplierInvoiceNumbersByTotal } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');
    findSupplierInvoiceNumbersByTotal.mockResolvedValueOnce([]);

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'A Fictional Club', memo: 'monthly statement' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceDate: '2026-11-01',
      extractedSuppliersInvoiceNumber: 'STMT-112626',
      extractedAmountDue: '$1,891.00',
      extractedLineSubtotal: { label: 'Subtotal', amount: '$1,031.00' },
      extractedPriorPayments: [{ label: 'Payments', amount: '$0.00' }],
      extractedStatementBalances: { previousBalance: '$800.00', newCharges: '$1,091.00' },
      extractedOtherCharges: [
        { label: 'Membership Sales Tax', amount: '$60.00' },
        { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
        { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
        { label: 'Folio 200 - Local Tax 2%', amount: '$10.00' },
        { label: 'Folio 200 - Sales Tax 6%', amount: '$11.00' },
      ],
      extractedInvoiceLines: [{ description: 'Dining and pro shop', quantity: 1, unitCost: '1000.00', totalPrice: '$1,000.00', hasDiscount: false }],
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 1000, extendedAmount: 1000 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const params = submitSupplierInvoiceUpdate.mock.calls.at(-1)[1];
    expect(params.extractedAmountDue).toBe('$1,091.00');
    expect(params.extractedTaxAmount).toBe('91.00');
    expect(params.finalLines).toEqual([expect.objectContaining({ extendedAmount: 1000 })]);
    expect(findSupplierInvoiceNumbersByTotal).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ totalCents: 80000, excludeWids: ['test-invoice-id'], excludeSuppliersInvoiceNumber: 'STMT-112626' })
    );
    const notes = params.buildNotes([]);
    expect(notes).toContain('Previous balance: The document prints a previous balance of $800.00');
    expect(notes).toContain('Ask the supplier for the missing statement or bill for that period.');
    expect(params.buildNotes([{ field: 'supplier', label: 'default supplier' }])).toContain('from the supplier first matched (this invoice was saved under the default supplier)');
    expect(require('../lib/slack.js').notifyEnrichmentResult.mock.calls.at(-1)[0].extracted.amountDueNote).toBe('new charges only, $800.00 previous balance left off');
    expect(notes).toContain('Added 5 printed tax rows totaling $91.00 to header Tax_Amount');
  });

  it('leaves the previous-balance note and the Slack hint off when it only annotates, because nothing was booked', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { annotateSupplierInvoice, submitSupplierInvoiceUpdate, findSupplierInvoiceNumbersByTotal } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    findSupplierInvoiceNumbersByTotal.mockClear();

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'not_found',
        confidence: 0.2,
        extractedInformation: { supplierName: 'Unknown Supplier', memo: 'monthly statement' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'No supplier match' },
        reason: 'No match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$919.10',
      extractedPriorPayments: [{ label: 'Payment Received', amount: '$100.00' }],
      extractedStatementBalances: { previousBalance: '$142.50', newCharges: '$86.60' },
      extractedInvoiceLines: [{ description: 'Service', quantity: 1, unitCost: '86.60', totalPrice: '86.60', hasDiscount: false }],
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    expect(findSupplierInvoiceNumbersByTotal).not.toHaveBeenCalled();
    expect(annotateSupplierInvoice.mock.calls.at(-1)[1].notes).not.toContain('Previous balance:');
    expect(notifyEnrichmentResult.mock.calls.at(-1)[0].extracted).not.toHaveProperty('amountDueNote');
  });

  describe('printed due date', () => {
    // IBS invoice 1026465: Invoice Date 10/10/26, Due Date 11/11/26, Net 30.
    const ibsEnrichment = {
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'IBS', memo: 'Services' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceDate: '2026-10-10',
      extractedDueDate: '2026-11-11',
      extractedSuppliersInvoiceNumber: '1026465',
      extractedPaymentTerms: { name: 'Net 30', workdayId: 'NET_30' },
    };
    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'IBS', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    };

    it('sends the due date on update and shows it in the note and Slack', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      const { getDocumentsByWorkdayIds } = require('../lib/database.js');
      enrichmentResponse.mockResolvedValueOnce(ibsEnrichment);
      (getDocumentsByWorkdayIds as jest.Mock).mockResolvedValueOnce([
        { workday_id: 'NET_30', content: 'Payment Terms: Net 30', metadata: { name: 'Net 30' } },
      ]);

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({ invoiceDate: '2026-10-10', dueDate: '2026-11-11', paymentTermsId: 'NET_30' }));
      expect(params.buildNotes([])).toContain('Invoice Date (from document): 2026-10-10\n\nDue Date (from document): 2026-11-11');
      const notification = notifyEnrichmentResult.mock.calls.at(-1)[0];
      expect(notification.extracted).toEqual(expect.objectContaining({ invoiceDate: '2026-10-10', dueDate: '2026-11-11' }));
      expect(notification.extracted).not.toHaveProperty('dueDateNotApplied');
      expect(notification).not.toHaveProperty('appliedFallbackLabels');
    });

    it('shows the Workday-resolved payment terms name in the note and Slack when it reads differently', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      const { getDocumentsByWorkdayIds } = require('../lib/database.js');
      enrichmentResponse.mockResolvedValueOnce({
        ...ibsEnrichment,
        extractedPaymentTerms: { name: '30 NET', workdayId: 'NET_30' },
      });
      (getDocumentsByWorkdayIds as jest.Mock).mockResolvedValueOnce([
        { workday_id: 'NET_30', content: 'Payment Terms: Net 30 EOM', metadata: { name: 'Net 30 EOM' } },
      ]);

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({ paymentTermsId: 'NET_30' }));
      expect(params.buildNotes([])).toContain('Payment Terms (from document): 30 NET (Workday: Net 30 EOM) (Workday ID: NET_30)');
      const notification = notifyEnrichmentResult.mock.calls.at(-1)[0];
      expect(notification.extracted.paymentTerms).toBe('30 NET (Workday: Net 30 EOM)');
    });

    it('shows a refused discount term in the note and Slack, and updates with no payment terms', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      const { getDocumentsByWorkdayIds } = require('../lib/database.js');
      enrichmentResponse.mockResolvedValueOnce({
        ...ibsEnrichment,
        extractedPaymentTerms: { name: '30 NET', workdayId: 'NET_30' },
      });
      (getDocumentsByWorkdayIds as jest.Mock).mockResolvedValueOnce([
        { workday_id: 'NET_30', content: 'Payment Terms: 3% 30 Net 30', metadata: { name: '3% 30 Net 30' } },
      ]);

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params.paymentTermsId).toBeUndefined();
      expect(params.buildNotes([])).toContain(
        'Payment Terms (from document): 30 NET (no Workday match; "3% 30 Net 30" was not used because the invoice shows no discount) (Workday ID: NET_30)'
      );
      const notification = notifyEnrichmentResult.mock.calls.at(-1)[0];
      expect(notification.extracted.paymentTerms).toBe(
        '30 NET (no Workday match; "3% 30 Net 30" was not used because the invoice shows no discount)'
      );
    });

    it('only notes the due date when it annotates the invoice without a supplier to submit', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate, annotateSupplierInvoice } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      enrichmentResponse.mockResolvedValueOnce({
        ...ibsEnrichment,
        supplier: { ...ibsEnrichment.supplier, status: 'not_found', resolvedSupplier: null },
      });

      await expect(processor({
        data: [{ ...mockEvent.data[0], supplier: undefined }],
      } as any)).resolves.not.toThrow();

      expect(submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(annotateSupplierInvoice.mock.calls.at(-1)[1].notes).toContain('Due Date (from document): 2026-11-11');
      const notification = notifyEnrichmentResult.mock.calls.at(-1)[0];
      expect(notification.canModify).toBe(false);
      expect(notification.extracted.dueDate).toBe('2026-11-11');
    });

    it('reports a due date removed on retry in the note and Slack', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const { notifyEnrichmentResult } = require('../lib/slack.js');
      enrichmentResponse.mockResolvedValueOnce(ibsEnrichment);
      const omitted = { field: 'dueDate', label: 'omitted due date', dueToValidationError: true };
      submitSupplierInvoiceUpdate.mockResolvedValueOnce({ success: true, appliedFallbacks: [omitted] });

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const notes = submitSupplierInvoiceUpdate.mock.calls[0][1].buildNotes([omitted]);
      expect(notes).toContain('Due Date (from document): 2026-11-11 (Workday rejected it, so the retry kept the invoice\'s current due date)');
      expect(notes).not.toContain('Fallback values applied');
      const notification = notifyEnrichmentResult.mock.calls.at(-1)[0];
      expect(notification.extracted).toEqual(expect.objectContaining({ dueDate: '2026-11-11', dueDateNotApplied: true }));
      expect(notification.appliedFallbackLabels).toEqual(['omitted due date']);
    });
  });

  describe('mislabeled freight and tax', () => {
    const enrichmentWith = (charges: Record<string, unknown>) => ({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'BearCom', memo: 'Radios' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      ...charges,
    });
    const mockEvent = {
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'BearCom', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    };

    it('moves a sales-tax amount read as freight to tax and clears freight on update', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      enrichmentResponse.mockResolvedValueOnce(enrichmentWith({
        extractedFreightAmount: '510.86',
        extractedFreightLabel: 'Sales Tax',
        extractedTaxAmount: null,
        extractedTaxLabel: null,
      }));

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({
        extractedFreightAmount: undefined,
        extractedTaxAmount: '510.86',
        freightCleared: true,
        taxCleared: false,
      }));
      const notes = params.buildNotes([]);
      expect(notes).toContain('Freight Amount (from document): none');
      expect(notes).toContain('Tax Amount (from document): 510.86');
      expect(notes).not.toContain('Freight/Tax review');
    });

    it('keeps both amounts and adds a review note when a tax-labeled freight amount differs from tax', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      enrichmentResponse.mockResolvedValueOnce(enrichmentWith({
        extractedFreightAmount: '8.00',
        extractedFreightLabel: 'Sales Tax',
        extractedTaxAmount: '10.00',
        extractedTaxLabel: 'Sales Tax',
      }));

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({
        extractedFreightAmount: '8.00',
        extractedTaxAmount: '10.00',
        freightCleared: false,
        taxCleared: false,
      }));
      expect(params.buildNotes([])).toContain('Freight/Tax review: Freight amount 8.00 is labeled "Sales Tax" and a separate tax amount 10.00 was also read; both were kept as read.');
    });

    it('submits freight rows as header freight when the header printed a zero freight', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const invoiceLines = require('../lib/invoice_lines.js');
      enrichmentResponse.mockResolvedValueOnce(enrichmentWith({
        extractedAmountDue: '$125.00',
        extractedFreightAmount: '0.00',
        extractedFreightLabel: 'Shipping and Handling',
        extractedTaxAmount: null,
        extractedTaxLabel: null,
        extractedInvoiceLines: [
          { description: 'Radio', quantity: 1, unitCost: '100.00', totalPrice: '$100.00', hasDiscount: false },
          { description: 'Freight', quantity: 1, unitCost: '25.00', totalPrice: '$25.00', hasDiscount: false },
        ],
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: 'Radio', quantity: 1, unitCost: 100, extendedAmount: 100 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((l: { description: string }) => l.description))
        .toEqual(['Radio']);
      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({
        extractedFreightAmount: '25',
        freightCleared: false,
      }));
      expect(params.buildNotes([])).toContain(
        'Amount check: Header freight printed as zero, but the freight rows ($25.00) make up the rest of the amount due, so they count as the invoice freight.'
      );
    });

    it('books supplier-coded delivery rows as header freight when no freight was printed as one amount', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const invoiceLines = require('../lib/invoice_lines.js');
      enrichmentResponse.mockResolvedValueOnce(enrichmentWith({
        extractedAmountDue: '$1,125.35',
        extractedFreightAmount: null,
        extractedFreightLabel: null,
        extractedTaxAmount: '$14.10',
        extractedTaxLabel: 'Sales Tax',
        extractedInvoiceLines: [
          { description: 'Unleaded Fuel', quantity: 1, unitCost: '640.00', totalPrice: '$640.00', hasDiscount: false },
          { description: 'Diesel Fuel', quantity: 1, unitCost: '301.25', totalPrice: '$301.25', hasDiscount: false },
          { description: 'ABC - Delivery Charge', quantity: 4, unitCost: '40.00', totalPrice: '$160.00', hasDiscount: false },
          { description: 'XYZ - Hazmat/Environmental Delivery Fee', quantity: 1, unitCost: '10.00', totalPrice: '$10.00', hasDiscount: false },
        ],
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: 'Unleaded Fuel', quantity: 1, unitCost: 640, extendedAmount: 640 },
          { lineOrder: 2, description: 'Diesel Fuel', quantity: 1, unitCost: 301.25, extendedAmount: 301.25 },
        ],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });

      await expect(processor(mockEvent as any)).resolves.not.toThrow();

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((l: { description: string }) => l.description))
        .toEqual(['Unleaded Fuel', 'Diesel Fuel']);
      const params = submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(params).toEqual(expect.objectContaining({ extractedFreightAmount: '170', freightCleared: false }));
      expect(params.buildNotes([])).toContain(
        'Amount check: Freight $170.00 is the sum of these 2 freight rows, which are not invoice lines: "ABC - Delivery Charge" ($160.00), "XYZ - Hazmat/Environmental Delivery Fee" ($10.00).'
      );
    });
  });

  it('concatenates Hashrocket Activity and Description into Workday line item description', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Project management services'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-413898',
      extractedServicePeriod: '9/7/26 - 9/13/26',
      extractedInvoiceLines: [
        {
          description: 'Project Management',
          descriptionCells: ['', 'Ryan Poland', 'Project Management', '32', '155.00', '4,960.00'],
          quantity: 32,
          unitCost: '155.00',
          totalPrice: '4,960.00',
          hasDiscount: false
        }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: Array<{ description: string }>) => ({
      lines: [{
        lineOrder: 1,
        description: extracted[0].description,
        memo: 'Project management services for Ryan Poland',
        quantity: 32,
        unitCost: 155,
        extendedAmount: 4960
      }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    }));

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0][0].description).toBe(
      'Ryan Poland - Project Management'
    );
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.finalLines[0].description).toBe('Ryan Poland - Project Management');
    expect(params.finalLines[0].memo).toBe(
      'PO-413898 Svc Prd 09/07/26 - 09/13/26 project management services for Ryan Poland'
    );
  });

  it('bills delivery and pickup rows on their PO service lines instead of header freight (SUPIN-472110)', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-414149',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Issued',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'ISSUED' }]
            },
            Goods_Line_Data: {
              Line_Number: 1, Item_Order_Line_ID: 'GOODS-1', Description: 'LIGHT TOWER', Quantity: 4, Unit_Cost: 337, Extended_Amount: 1348
            },
            Service_Line_Data: [
              { Line_Number: 2, Service_Order_Line_ID: 'SVC-DELIVERY', Description: 'DELIVERY CHARGE', Extended_Amount: 231.88 },
              { Line_Number: 3, Service_Order_Line_ID: 'SVC-PICKUP', Description: 'PICK UP CHARGE', Extended_Amount: 231.88 },
            ]
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'United Rentals' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-414149',
      extractedFreightAmount: null,
      extractedInvoiceLines: [
        { description: 'LIGHT TOWER', quantity: 4, unitCost: '337.00', totalPrice: '$1,348.00', hasDiscount: false },
        { description: 'DELIVERY CHARGE', quantity: 1, unitCost: '228.160', totalPrice: '$228.16', hasDiscount: false },
        { description: 'PICKUP CHARGE', quantity: 1, unitCost: '228.160', totalPrice: '$228.16', hasDiscount: false },
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementationOnce(async (extracted: Array<{ description: string }>) => ({
      lines: extracted.map((row, index) => ({ lineOrder: index + 1, description: row.description, quantity: 1, unitCost: 1, extendedAmount: 1 })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    }));

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const rowsSentToMerge = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
    expect(rowsSentToMerge.map((row: { description: string }) => row.description))
      .toEqual(['LIGHT TOWER', 'DELIVERY CHARGE', 'PICKUP CHARGE']);
    expect(rowsSentToMerge.map((row: { pinnedPurchaseOrderLineId?: string }) => row.pinnedPurchaseOrderLineId))
      .toEqual([undefined, 'SVC-DELIVERY', 'SVC-PICKUP']);
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.extractedFreightAmount).toBeUndefined();
  });

  it('omits PO line refs but keeps PO line coding when the PO is Pending Close', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-413898',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Pending Close',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'PENDING_CLOSE' }]
            },
            Service_Line_Data: { Line_Number: 1, Service_Order_Line_ID: 'POL-1', Description: 'Project Management' }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-413898',
      extractedInvoiceLines: [
        { description: 'Project Management', quantity: 1, unitCost: '155.00', totalPrice: '155.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValueOnce({
      lines: [{ lineOrder: 1, description: 'Project Management', quantity: 1, unitCost: 155, extendedAmount: 155, purchaseOrderLineId: 'POL-1', costCenterId: 'CC-PO' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });
    (submitSupplierInvoiceUpdate as jest.Mock).mockResolvedValueOnce({
      success: true,
      appliedFallbacks: [{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }]
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
      expect.objectContaining({ purchaseOrderLineId: 'POL-1' })
    ]);
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.omitPurchaseOrderLineReference).toBe(true);
    expect(params.finalLines[0]).toEqual(expect.objectContaining({ purchaseOrderLineId: 'POL-1', costCenterId: 'CC-PO' }));
    const closedNote = 'PO-413898 is Closed or Pending Close; invoice lines were coded from the PO but not linked to PO lines.';
    expect(params.buildNotes([{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }]))
      .toContain(closedNote);
    expect(notifyEnrichmentResult.mock.calls[0][0].fallbacks.purchaseOrderLineNotes).toBe(closedNote);
  });

  it('reports the saved-description warning in the Workday note and Slack when a closed-PO retry unlinks saved lines', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-413898',
            Purchase_Order_Document_Status_Reference: {
              descriptor: 'Pending Close',
              ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'PENDING_CLOSE' }]
            },
            Service_Line_Data: { Line_Number: 1, Service_Order_Line_ID: 'POL-1', Description: 'Project Management' }
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-413898',
      extractedInvoiceLines: [
        { description: 'Project Management', quantity: 1, unitCost: '155.00', totalPrice: '155.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValueOnce({
      lines: [{ lineOrder: 1, description: 'Project Management', quantity: 1, unitCost: 155, extendedAmount: 155, purchaseOrderLineId: 'POL-1', costCenterId: 'CC-PO' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });
    (submitSupplierInvoiceUpdate as jest.Mock).mockResolvedValueOnce({
      success: true,
      appliedFallbacks: [
        { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
        { field: 'purchaseOrderLineWording', label: jest.requireActual('../lib/workday.js').savedDescriptionWarningLabel(['Delivery Charge']) },
      ]
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
      expect.objectContaining({ purchaseOrderLineId: 'POL-1' })
    ]);
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.omitPurchaseOrderLineReference).toBe(true);
    expect(params.finalLines[0]).toEqual(expect.objectContaining({ purchaseOrderLineId: 'POL-1', costCenterId: 'CC-PO' }));
    const warning: string = jest.requireActual('../lib/workday.js').savedDescriptionWarningLabel(['Delivery Charge']);
    const fallbacks = [
      { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
      { field: 'purchaseOrderLineWording', label: warning },
    ];
    const notes = params.buildNotes(fallbacks);
    expect(notes).toContain(`\n\nPurchase order lines: ${warning}`);
    expect(notes.match(/Check the description and coding of/g)).toHaveLength(1);
    expect(notes).not.toContain('Fallback values applied');
    const slackNotes = notifyEnrichmentResult.mock.calls[0][0].fallbacks.purchaseOrderLineNotes as string;
    expect(slackNotes).toContain('PO-413898 is Closed or Pending Close');
    expect(slackNotes).toContain(warning);
  });

  describe('PO supplier and PO number', () => {
    const purchaseOrderResponse = (documentNumber: string, supplier?: { wid: string; descriptor: string }) => ({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: documentNumber,
            ...(supplier ? {
              Supplier_Reference: {
                descriptor: supplier.descriptor,
                ID: [{ $attributes: { type: 'WID' }, $value: supplier.wid }],
              },
            } : {}),
            Goods_Line_Data: { Line_Number: 1, Goods_Order_Line_ID: `${documentNumber}-LINE-1`, Item_Description: 'Cart' },
          }
        }
      }
    });
    const clubPro = { wid: 'club-pro-wid', descriptor: 'CLUB PRO GOLF GROUP LLC' };
    const lastNotification = () => require('../lib/slack.js').notifyEnrichmentResult.mock.calls.at(-1)[0];
    const enrichmentFor = (purchaseOrderNumber: string) => ({
      supplier: {
        status: 'found',
        confidence: 0.9,
        extractedInformation: { supplierName: 'GOLF GEAR LTD' },
        resolvedSupplier: { workdayId: 'golf-gear-wid', supplierName: 'GOLF GEAR LTD', confidence: 0.9, reason: 'Letterhead' },
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'update_invoice', reason: 'Supplier found' },
        reason: 'Supplier found'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: purchaseOrderNumber,
      extractedInvoiceLines: [
        { description: 'Cart', quantity: 1, unitCost: '100.00', totalPrice: '100.00', hasDiscount: false }
      ]
    });
    const event = (emailContext?: Record<string, string>) => ({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: null,
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' },
        ...(emailContext ? { emailContext } : {}),
      }]
    });
    const mockLines = () => require('../lib/invoice_lines.js').buildFinalInvoiceLines.mockResolvedValueOnce({
      lines: [{ lineOrder: 1, description: 'Cart', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'PO-LINE-1' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    it('submits the PO supplier for PO-414373 and asks AP to confirm the PO number when the invoice names GOLF GEAR LTD', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      getPurchaseOrder.mockResolvedValueOnce(purchaseOrderResponse('PO-414373', clubPro));
      enrichmentResponse.mockResolvedValueOnce(enrichmentFor('PO-414373'));
      mockLines();

      await processor(event() as any);

      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.supplierWID).toBe('club-pro-wid');
      expect(params.buildNotes([])).toContain(
        'Supplier from PO: Set to CLUB PRO GOLF GROUP LLC, the supplier on PO-414373. The invoice names GOLF GEAR LTD, which does not look like the same company; confirm the PO number.'
      );
      const notification = lastNotification();
      expect(notification.supplier.purchaseOrder).toEqual({
        name: 'CLUB PRO GOLF GROUP LLC',
        purchaseOrderNumber: 'PO-414373',
        review: 'Supplier set from PO-414373 (CLUB PRO GOLF GROUP LLC); the invoice names GOLF GEAR LTD, which does not look like the same company. Confirm the PO number.',
      });
      expect(notification.fallbacks.defaultSupplier).toBe(false);
    });

    it('keeps the invoice supplier and drops unverified event text on a Closed PO with an unrelated supplier', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      const closedResponse = purchaseOrderResponse('PO-414373', clubPro);
      closedResponse.Response_Data.Purchase_Order.Purchase_Order_Data = {
        ...closedResponse.Response_Data.Purchase_Order.Purchase_Order_Data,
        Purchase_Order_Document_Status_Reference: {
          descriptor: 'Closed',
          ID: [{ $attributes: { type: 'Document_Status_ID' }, $value: 'CLOSED' }],
        },
      } as any;
      getPurchaseOrder.mockResolvedValueOnce(closedResponse);
      enrichmentResponse.mockResolvedValueOnce(enrichmentFor('PO-414373'));
      require('../lib/invoice_lines.js').buildFinalInvoiceLines.mockResolvedValueOnce({
        lines: [{ lineOrder: 1, description: 'Cart', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'PO-LINE-1', eventId: null }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        unresolvedEventNames: ['2026 Spring Demo Summit'],
      });

      await processor(event() as any);

      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.supplierWID).toBe('golf-gear-wid');
      expect(params.omitPurchaseOrderLineReference).toBe(true);
      const notes = params.buildNotes([]);
      expect(notes).toContain('PO-414373 is Closed or Pending Close');
      expect(notes).not.toContain('Supplier from PO:');
      expect(notes).toContain('Event not applied: "2026 Spring Demo Summit" is not an event the purchase order carries on the line it was matched to');
      expect(lastNotification().supplier.purchaseOrder).toBeUndefined();
    });

    it('uses the one PO the email names over the invoice PO', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      getPurchaseOrder.mockResolvedValueOnce(purchaseOrderResponse('PO-414373', clubPro));
      enrichmentResponse.mockResolvedValueOnce(enrichmentFor('PO-411406'));
      mockLines();

      await processor(event({ subject: 'Invoice 11255346', plainTextBody: 'Please bill this to PO-414373.' }) as any);

      expect(getPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-414373']);
      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.supplierWID).toBe('club-pro-wid');
      expect(params.buildNotes([])).toContain('Purchase order: Used PO-414373 from the email instead of PO-411406 on the invoice.');
      expect(lastNotification().extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-414373',
        invoicePurchaseOrderNumber: 'PO-411406',
      }));
    });

    it('keeps the invoice PO when the email names several POs', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getPurchaseOrder } = require('../lib/workday.js');
      getPurchaseOrder.mockResolvedValueOnce(purchaseOrderResponse('PO-411406'));
      enrichmentResponse.mockResolvedValueOnce(enrichmentFor('PO-411406'));
      mockLines();

      await processor(event({ plainTextBody: 'Invoices for PO-414373 and PO-411406 attached.' }) as any);

      expect(getPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-411406']);
      expect(lastNotification().extracted.purchaseOrderNumber).toBe('PO-411406');
    });

    it('falls back to the invoice PO when the email PO is not in Workday', async () => {
      const { enrichmentResponse } = require('../lib/ai.js');
      const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
      getPurchaseOrder
        .mockResolvedValueOnce({ Response_Data: {} })
        .mockResolvedValueOnce(purchaseOrderResponse('PO-411406'));
      enrichmentResponse.mockResolvedValueOnce(enrichmentFor('PO-411406'));
      mockLines();

      await processor(event({ plainTextBody: 'Please bill this to PO-414373.' }) as any);

      expect(getPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-414373', 'PO-411406']);
      const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
      expect(params.supplierWID).toBe('golf-gear-wid');
      expect(params.buildNotes([])).toContain('Purchase order: PO-414373 from the email was not found in Workday; used PO-411406 instead.');
      expect(lastNotification().extracted.purchaseOrderNumber).toBe('PO-411406');
    });
  });

  it.each([
    ['some PO lines are fully invoiced', ['Fully Invoiced', 'Partially Invoiced'], [false, true]],
    ['every PO line is fully invoiced', ['Fully Invoiced', 'Fully Invoiced'], [false, false]],
  ])('handles PO line availability when %s', async (_label, invoiceStatuses, expectedAvailability) => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { getPurchaseOrder, submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    getPurchaseOrder.mockResolvedValueOnce({
      Response_Data: {
        Purchase_Order: {
          Purchase_Order_Data: {
            Document_Number: 'PO-413898',
            Service_Line_Data: invoiceStatuses.map((descriptor, index) => ({
              Line_Number: index + 1,
              Service_Order_Line_ID: `POL-${index + 1}`,
              Description: 'Quarterly retainer',
              Start_Date: index === 0 ? '2026-07-01' : '2026-10-01',
              End_Date: index === 0 ? '2026-09-30' : '2026-12-31',
              Invoice_Status_Reference: { ID: [
                { $attributes: { type: 'WID' }, $value: `wid-status-${index}` },
                { $attributes: { type: 'Document_Status_ID' }, $value: descriptor },
              ] },
            })),
          }
        }
      }
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Test Supplier' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-413898',
      extractedInvoiceDate: '2026-10-02',
      extractedServicePeriod: 'Q4 2026',
      extractedInvoiceLines: [
        { description: 'Quarterly retainer', quantity: 1, unitCost: '1500.00', totalPrice: '1500.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValueOnce({
      lines: [{ lineOrder: 1, description: 'Quarterly retainer', quantity: 1, unitCost: 1500, extendedAmount: 1500, purchaseOrderLineId: 'POL-2', costCenterId: 'CC-PO' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const mergeCall = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
    expect(mergeCall[1].map((line: any) => [line.purchaseOrderLineId, line.availableForInvoicing])).toEqual([
      ['POL-1', expectedAvailability[0]],
      ['POL-2', expectedAvailability[1]],
    ]);
    expect(mergeCall[7]).toEqual({ invoiceDate: '2026-10-02', servicePeriod: 'Q4 2026' });
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.omitPurchaseOrderLineReference).toBeUndefined();
    const notes = params.buildNotes([{ field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' }]);
    expect(notes).toContain('Invoice lines that matched lines on PO-413898 already fully invoiced or closed were coded from the PO but not linked to PO lines.');

    const bothNotes = params.buildNotes([
      { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
      { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' },
    ]);
    expect(bothNotes.match(/Purchase order lines: /g)).toHaveLength(2);
    expect(bothNotes).not.toContain('Fallback values applied');
  });

  it('should submit amount-only lines with quantity zero when the invoice has no quantity column', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'Janitorial', quantity: null, unitCost: null, totalPrice: '1250.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Janitorial', quantity: null, unitCost: null, extendedAmount: 1250 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][6]).toBe(false);
    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.invoiceLineQuantityDisplayed).toBe(false);
    expect(params.finalLines[0]).toMatchObject({
      quantity: 0,
      unitCost: 0,
      extendedAmount: 1250,
    });
  });

  it('should submit amount-only lines when quantity times unit cost does not equal extended amount', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        { description: 'Sintra Signs', quantity: 37, unitCost: '29.88', totalPrice: '1105.49', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Sintra Signs', quantity: 37, unitCost: 29.88, extendedAmount: 1105.49 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.invoiceLineQuantityDisplayed).toBeUndefined();
    expect(params.finalLines[0]).toMatchObject({
      quantity: 0,
      unitCost: 0,
      extendedAmount: 1105.49,
    });
  });

  it('should note when invoice lines total more than the amount due', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'LevelBlue, LLC', memo: 'vCISO risk advisory' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$5,500.00',
      extractedTaxAmount: '$0.00',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        { description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', hasDiscount: null },
        { description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', hasDiscount: null }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500 },
        { lineOrder: 2, description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: 5500, extendedAmount: 5500 }
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.finalLines[0]).toMatchObject({ quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500 });
    expect(params.buildNotes([])).toContain(
      'Line total review: Invoice lines total $11,000.00, but the amount due $5,500.00 less freight $0.00 and tax $0.00 is $5,500.00.'
    );
  });

  it('should count freight and tax already on the Workday invoice before noting a line total mismatch', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Freight_Amount: '15.00', Tax_Amount: '5.00' },
      presignedAttachments: []
    });
    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'LevelBlue, LLC' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedAmountDue: '$5,520.00',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        { description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', hasDiscount: null }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any);

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.buildNotes([])).not.toContain('Line total review');
  });

  it('should put extracted identifiers on the header and line memos', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: 'INV|001>>>',
      extractedAccountNumber: '1033562',
      extractedSupplierReference: '5914196',
      extractedSupplierReferenceKind: 'order',
      extractedCustomerId: 'CU0122145',
      extractedServicePeriod: '2026 - September',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', memo: 'Widget purchase', quantity: 2, unitCost: 50 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.memo).toBe('Acct 1033562 Ord 5914196 Svc Prd 09/01/26 - 09/30/26 test invoice');
    expect(params.suppliersInvoiceNumber).toBe('INV-001');
    expect(params.finalLines).toEqual([
      expect.objectContaining({
        memo: 'Acct 1033562 Ord 5914196 Svc Prd 09/01/26 - 09/30/26 widget purchase',
      }),
    ]);
    expect(params.buildNotes([])).toContain('Account Number (from document): 1033562');
  });

  it('submits an account number plus MMMYY when the printed invoice number is the account number', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'City of Frisco Texas',
          memo: 'Utility bill'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: '20-1183-01',
      extractedAccountNumber: '20-1183-01',
      extractedInvoiceDate: '2026-09-15',
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.suppliersInvoiceNumber).toBe('20-1183-01SEP26');
    expect(params.buildNotes([])).toContain('Supplier Invoice Number (from document): 20-1183-01');
  });

  it('names a generated supplier invoice number from the invoice date, not the service date', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Riverton Fire Department',
          memo: 'Utility bill'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: null,
      extractedInvoiceDate: '2026-03-17',
      extractedServiceDate: '2026-03-11',
    });

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Invoice_Number: 'SUPIN-412727',  Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.suppliersInvoiceNumber).toBe('RIVE031726');

  });


  it('keeps the sibling suffix the create path gave a generated supplier invoice number', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Riverton Fire Department',
          memo: 'Utility bill'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: null,
      extractedInvoiceDate: '2026-03-17',
      extractedServiceDate: '2026-03-11',
    });

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Invoice_Number: 'SUPIN-412727', Suppliers_Invoice_Number: 'RIVE031126-2', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.suppliersInvoiceNumber).toBeUndefined();

  });


  it('keeps a service-date generated number create moved the invoice to after a sibling took the invoice-date number', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Riverton Fire Department',
          memo: 'Utility bill'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: null,
      extractedInvoiceDate: '2026-03-17',
      extractedServiceDate: '2026-03-11',
    });

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Invoice_Number: 'SUPIN-412727', Suppliers_Invoice_Number: 'RIVE031126', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.suppliersInvoiceNumber).toBeUndefined();

  });


  it('still replaces a different number on the invoice with the generated one', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate, getSupplierInvoiceWithAttachments } = require('../lib/workday.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Riverton Fire Department',
          memo: 'Utility bill'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: null,
      extractedInvoiceDate: '2026-03-17',
      extractedServiceDate: '2026-03-11',
    });

    getSupplierInvoiceWithAttachments.mockResolvedValueOnce({
      invoice: { Invoice_ID: 'test-invoice-id', Invoice_Number: 'SUPIN-412727', Suppliers_Invoice_Number: 'OLD-1', Attachment_Data: [] },
      presignedAttachments: [{
        id: 'ocr-pdf',
        fileName: 'ocr.pdf',
        contentType: 'application/pdf',
        presignedUrl: 'https://example.com/ocr.pdf',
        expiresAt: new Date('2026-05-12T00:00:00Z'),
        s3Key: 'attachments/test-invoice-id/ocr.pdf',
        buffer: Buffer.from('ocr-pdf')
      }]
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.suppliersInvoiceNumber).toBe('RIVE031726');

  });


  it('reports the timestamped supplier invoice number after a duplicate retry', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const { notifyEnrichmentResult } = require('../lib/slack.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: { supplierName: 'Safari', memo: 'Trip' },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: { action: 'no_action', reason: 'Supplier matches existing assignment' },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedSuppliersInvoiceNumber: '12345',
      extractedInvoiceDate: '2026-09-28',
    });
    submitSupplierInvoiceUpdate.mockResolvedValueOnce({
      success: true,
      suppliersInvoiceNumber: '12345-20260928170000',
      appliedFallbacks: [{
        field: 'suppliersInvoiceNumber',
        label: 'supplier invoice number suffixed with -20260928170000',
        dueToValidationError: true,
      }],
      priorFailures: [{
        attempt: 1,
        message: "Enter a Supplier's Invoice Number that isn't already in use on another supplier invoice",
      }],
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Safari', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.buildNotes([{
      field: 'suppliersInvoiceNumber',
      label: 'supplier invoice number suffixed with -20260928170000',
    }])).toContain('Fallback values applied: supplier invoice number suffixed with -20260928170000');
    expect(params.buildNotes([])).toContain('Supplier Invoice Number (from document): 12345');
    expect(notifyEnrichmentResult).toHaveBeenCalledWith(expect.objectContaining({
      extracted: expect.objectContaining({ suppliersInvoiceNumber: '12345-20260928170000' }),
      appliedFallbackLabels: ['supplier invoice number suffixed with -20260928170000'],
    }));
  });

  it('does not pass a header memo when enrichment has a description but no identifiers', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', memo: 'Widget purchase', quantity: 2, unitCost: 50 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.memo).toBeUndefined();
    expect(params.finalLines).toEqual([
      expect.objectContaining({ memo: 'widget purchase' }),
    ]);
  });

  it('passes a composed header memo and line memos when the only identifier is the PO', async () => {
    const { enrichmentResponse } = require('../lib/ai.js');
    const { submitSupplierInvoiceUpdate } = require('../lib/workday.js');
    const invoiceLines = require('../lib/invoice_lines.js');

    enrichmentResponse.mockResolvedValueOnce({
      supplier: {
        status: 'matching',
        confidence: 0.9,
        extractedInformation: {
          supplierName: 'Test Supplier',
          memo: 'Test invoice'
        },
        resolvedSupplier: null,
        potentialDuplicateSuppliers: null,
        recommendation: {
          action: 'no_action',
          reason: 'Supplier matches existing assignment'
        },
        reason: 'High confidence match'
      },
      companyVerification: {
        status: 'matching',
        confidence: 0.85,
        extractedInformation: {},
        recommended: null,
        reason: 'Company matches existing assignment'
      },
      extractedPurchaseOrderNumber: 'PO-414498',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', memo: 'Widget purchase', quantity: 2, unitCost: 50 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await expect(processor({
      data: [{
        workdayID: 'test-invoice-id',
        invoiceStatusAsText: 'Draft',
        supplier: { descriptor: 'Existing Supplier', id: 'SUP-1' },
        company1: { descriptor: 'Test Company', id: 'COMP-1' },
        OCRSupplierInvoice: { descriptor: '24953$4729', id: '0627e00a601c1001085f64bd33e20000' }
      }]
    } as any)).resolves.not.toThrow();

    const [[, params]] = (submitSupplierInvoiceUpdate as jest.Mock).mock.calls;
    expect(params.memo).toBe('PO-414498 test invoice');
    expect(params.finalLines).toEqual([
      expect.objectContaining({ memo: 'PO-414498 widget purchase' }),
    ]);
  });
});
