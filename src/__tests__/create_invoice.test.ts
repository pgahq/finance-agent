import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
// create_invoice.ts reads WORKDAY_DEFAULT_COMPANY_NAME / WORKDAY_DEFAULT_SUPPLIER_WID /
// INVOICE_MOD_ENABLED as module-level constants at import time. Each test sets the env
// vars it needs, resets the module registry, and re-requires the module (and its mocked
// dependencies) fresh so those constants are re-evaluated against the current env.

import { supin471692Header, supin471692Payments, supin471692Rows } from './fixtures/supin_471692.js';
import { eventFinalBalanceHeader, eventFinalBalancePoLine, eventFinalBalanceRows } from './fixtures/event_final_balance.js';
import { smallDueConsumedPoLine, smallDueHeader, smallDueRows } from './fixtures/event_final_balance_small_due.js';
import { supin474922Header, supin474922PrintedHeader, supin474922Rows } from './fixtures/supin_474922.js';
import { payAppNoContractSumHeader, payAppNoContractSumPoLines, payAppNoContractSumRetainage, payAppNoContractSumRows, payAppNoContractSumSinglePoLine } from './fixtures/pay_app_no_contract_sum.js';
import {
  remainingBalanceAmbiguousPoLines,
  remainingBalanceFinalPaymentPoLine,
  remainingBalanceOverageHeader,
  remainingBalanceOverageRows,
  remainingBalanceShortPoLine,
  remainingBalanceUnlabeledSinglePoLine,
} from './fixtures/remaining_balance_po_overage.js';
import {
  TIED_APRIL_PO_LINE_ID,
  TIED_JANUARY_PO_LINE_ID,
  tiedBalanceHeader,
  tiedBalancePoLines,
  tiedBalanceRows,
} from './fixtures/remaining_balance_tied_po_lines.js';
import {
  DELIVERY_LINE,
  PICKUP_LINE,
  SURCHARGE_LINE,
  supin472110Header,
  supin472110PoLines,
  supin472110ProductionHeader,
  supin472110ProductionRows,
  supin472110Rows,
} from './fixtures/supin_472110.js';
import { supin472322Header, supin472322PoLines, supin472322ProductionRows, supin472322Rows } from './fixtures/supin_472322.js';
import { supin472108Header, supin472108PickupRow, supin472108ProductionRows, supin472108Rows } from './fixtures/supin_472108.js';
import { mobileKangarooCorrectedDisplayRow, mobileKangarooDisplayRow, mobileKangarooFreeRow, mobileKangarooHeader, mobileKangarooRows } from './fixtures/mobile_kangaroo_2007056.js';
import { preTaxRow, taxInclusiveCorrectedRow, taxInclusiveHeader, taxInclusiveRow } from './fixtures/tax_inclusive_row_total.js';
import { supin472062CorrectedEsignRow, supin472062EsignRow, supin472062Header, supin472062Rows } from './fixtures/supin_472062.js';
import { supin477265Header, supin477265Rows } from './fixtures/supin_477265.js';
import { creditMemoHeader, creditMemoOriginal, creditMemoRows } from './fixtures/credit_memo.js';
import { cityTaxRefundHeader, cityTaxRefundRefund, cityTaxRefundCityTax, cityTaxRefundRows } from './fixtures/city_tax_and_refund.js';
import { acmeHeader, acmeListRows, acmeNetRows } from './fixtures/line_discounts.js';
import { acmeStagingHeader, acmeStagingRows } from './fixtures/supplier_summary_unitemized.js';
import { harborPikeHeader, harborPikeRows, harborPikeTimekeeper } from './fixtures/single_fee_discount.js';
import { supin470584Header, supin470584PoLines, supin470584ProductionRows, supin470584Rows } from './fixtures/supin_470584.js';
import { payrollRechargeHeader, payrollRechargePoLine, payrollRechargeRows, payrollRechargeSiblingRows, payrollTaxesCharge } from './fixtures/payroll_recharge.js';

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
  getPurchaseOrder: jest.fn(),
  parsePurchaseOrderLines: jest.fn().mockReturnValue([]),
  parsePurchaseOrder: jest.fn(),
  loadPurchaseOrder: jest.fn().mockResolvedValue(undefined),
  isPurchaseOrderClosedForInvoicing: jest.requireActual('../lib/workday.js').isPurchaseOrderClosedForInvoicing,
  closedPurchaseOrderLineNote: jest.requireActual('../lib/workday.js').closedPurchaseOrderLineNote,
  consumedPurchaseOrderLinesNote: jest.requireActual('../lib/workday.js').consumedPurchaseOrderLinesNote,
  markPurchaseOrderLineAvailability: jest.requireActual('../lib/workday.js').markPurchaseOrderLineAvailability,
  formatPurchaseOrderLineFallbackNotes: jest.requireActual('../lib/workday.js').formatPurchaseOrderLineFallbackNotes,
  isPurchaseOrderLineFallback: jest.requireActual('../lib/workday.js').isPurchaseOrderLineFallback,
  isPurchaseOrderLineNoteFallback: jest.requireActual('../lib/workday.js').isPurchaseOrderLineNoteFallback,
  purchaseOrderLineFallbackNote: jest.requireActual('../lib/workday.js').purchaseOrderLineFallbackNote,
  CONSUMED_PO_LINE_REFERENCE_LABEL: jest.requireActual('../lib/workday.js').CONSUMED_PO_LINE_REFERENCE_LABEL,
  OMITTED_PO_LINE_REFERENCE_LABEL: jest.requireActual('../lib/workday.js').OMITTED_PO_LINE_REFERENCE_LABEL,
  submitNewSupplierInvoice: jest.fn().mockResolvedValue({ success: true, invoiceWID: 'new-invoice-wid', invoiceNumber: 'SUPIN-412727', appliedFallbacks: [] }),
  submitSupplierInvoiceUpdate: jest.fn().mockResolvedValue({ success: true, appliedFallbacks: [] }),
  getSupplierAcceptedCurrencies: jest.fn(),
  getSupplierInvoiceEditability: jest.fn(),
  getSupplierInvoiceSupplierWid: jest.fn().mockResolvedValue('supplier-wid-1'),
  getSupplierInvoiceAdjustmentStatus: jest.fn().mockResolvedValue({ found: false, isCanceled: false }),
  lookupOriginalInvoice: jest.fn().mockResolvedValue({ status: 'not_found' }),
  summarizeSoapError: jest.fn((error: any) => ({ name: error?.name, message: error?.message, statusCode: error?.response?.statusCode })),
  findSupplierInvoiceNumbersByTotal: jest.fn().mockResolvedValue([]),
}));

jest.mock('../lib/employees.js', () => ({
  ...jest.requireActual('../lib/employees.js'),
  getEmployeeWidByEmail: jest.fn().mockResolvedValue(undefined),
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
  findCompanyByName: jest.fn().mockResolvedValue({
    workdayId: 'pga-america-wid',
    companyName: 'The Professional Golfers Association of America'
  })
}));

jest.mock('../lib/rag.js', () => ({
  createEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3])
}));

jest.mock('../lib/s3.js', () => ({
  getS3Config: jest.fn().mockReturnValue({
    bucketName: 'test-bucket'
  }),
  getBinaryFromS3: jest.fn().mockResolvedValue(Buffer.from('fake-pdf-content')),
  getPresignedUrl: jest.fn().mockResolvedValue('https://example.com/invoice.pdf')
}));

jest.mock('../lib/slack.js', () => ({
  notifyResult: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../lib/invoice_validation_failures.js', () => ({
  getInvoiceValidationFailuresConfig: jest.fn().mockReturnValue(undefined)
}));

jest.mock('../lib/invoice_enrichment.js', () => {
  const actual = jest.requireActual('../lib/invoice_enrichment.js');
  return {
    ...actual,
    enrichInvoiceFromAttachments: jest.fn()
  };
});

jest.mock('../lib/coding_reference.js', () => {
  const actual = jest.requireActual('../lib/coding_reference.js');
  return {
    ...actual,
    lookupCodingReference: jest.fn()
  };
});

jest.mock('../lib/reimbursement_packet.js', () => {
  const actual = jest.requireActual('../lib/reimbursement_packet.js');
  return {
    ...actual,
    readReimbursementPacket: jest.fn(actual.readReimbursementPacket),
    decideReimbursement: jest.fn(actual.decideReimbursement),
  };
});

jest.mock('../lib/invoice_lines.js', () => {
  const actual = jest.requireActual('../lib/invoice_lines.js');
  return {
    ...actual,
    buildFinalInvoiceLines: jest.fn()
  };
});

jest.mock('../lib/invoice_attachment_clustering.js', () => {
  const actual = jest.requireActual('../lib/invoice_attachment_clustering.js');
  return {
    ...actual,
    isInvoiceAttachmentClusteringEnabled: jest.fn(
      (env: NodeJS.ProcessEnv = process.env) => env.INVOICE_ATTACHMENT_CLUSTERING_ENABLED === 'true'
    ),
    parseAndClusterInvoiceAttachments: jest.fn(),
  };
});

jest.mock('../lib/statement_series.js', () => {
  const actual = jest.requireActual('../lib/statement_series.js');
  return {
    ...actual,
    readStatementSeries: jest.fn(),
    lookupDoublePaymentLeads: jest.fn().mockResolvedValue(undefined),
  };
});

jest.mock('../lib/conversation_invoices.js', () => ({
  getConversationSupplierInvoice: jest.fn(),
  upsertConversationSupplierInvoice: jest.fn(),
  acquireConversationInvoiceClaim: jest.fn().mockResolvedValue(true),
  releaseConversationInvoiceClaim: jest.fn().mockResolvedValue(undefined),
  reserveGeneratedInvoiceNumber: jest.fn().mockImplementation(async (_db: unknown, params: { candidates: string[] }) => ({
    assignedNumber: params.candidates[0],
    reused: false,
    workdayInvoiceWid: null,
  })),
  settleGeneratedInvoiceNumber: jest.fn().mockImplementation(async (_db: unknown, params: { assignedNumber: string }) => ({
    assignedNumber: params.assignedNumber,
    moved: false,
  })),
  recordGeneratedInvoiceNumberInvoice: jest.fn().mockResolvedValue(undefined),
  findGeneratedInvoicesForDocument: jest.fn().mockResolvedValue([]),
  findGeneratedHoldersOfDocuments: jest.fn().mockResolvedValue([]),
  findLikelyDuplicatesOfGeneratedNumber: jest.fn().mockResolvedValue([]),
  findGeneratedNumberHoldersAcrossConversations: jest.fn().mockResolvedValue([]),
  findGeneratedInvoicesByBaseNumber: jest.fn().mockResolvedValue([]),
  releaseGeneratedInvoiceNumber: jest.fn().mockResolvedValue(undefined),
  generatedNumberAmountKey: jest.requireActual('../lib/conversation_invoices.js').generatedNumberAmountKey,
}));

jest.mock('../lib/invoice_cluster_plans.js', () => ({
  createInvoiceClusterPlan: jest.fn().mockResolvedValue(undefined),
  claimInvoiceCluster: jest.fn().mockResolvedValue(true),
  finishInvoiceCluster: jest.fn().mockResolvedValue(undefined),
  markInvoiceClusterUndispatched: jest.fn().mockResolvedValue(undefined),
  releaseInvoiceCluster: jest.fn().mockResolvedValue(undefined),
}));

const mockLambdaSend = jest.fn().mockResolvedValue({});
jest.mock('@aws-sdk/client-lambda', () => ({
  LambdaClient: jest.fn().mockImplementation(() => ({
    send: (...args: unknown[]) => mockLambdaSend(...args),
  })),
  InvokeCommand: jest.fn(),
}));

const baseEnrichmentResult = {
  supplier: {
    status: 'found',
    confidence: 0.9,
    extractedInformation: {
      supplierName: 'Test Supplier',
      memo: 'Office supplies'
    },
    resolvedSupplier: {
      workdayId: 'supplier-wid-1',
      supplierName: 'Test Supplier',
      confidence: 0.9,
      reason: 'Exact match'
    },
    potentialDuplicateSuppliers: null,
    recommendation: {
      action: 'update_invoice',
      reason: 'High confidence match'
    },
    reason: 'High confidence match'
  },
  companyVerification: {
    status: 'matching',
    confidence: 0.85,
    extractedInformation: {},
    recommended: null,
    reason: 'Company matches default assignment'
  },
  extractedInvoiceDate: '2026-01-15',
  extractedAmountDue: '$100.00',
  extractedSuppliersInvoiceNumber: 'INV-001',
  extractedFreightAmount: null,
  extractedTaxAmount: null,
  extractedPurchaseOrderNumber: null,
  extractedPaymentTerms: null,
  invoiceLineQuantityDisplayed: true,
  extractedInvoiceLines: [
    { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
  ],
  emailWorktags: null,
  emailBudgetSplits: null,
  emailSummary: null
};

const defaultFinalLines = {
  lines: [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50 }],
  appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
};

// Resets the module registry and re-requires create_invoice.js and its mocked dependencies,
// so module-level env constants (e.g. WORKDAY_DEFAULT_COMPANY_NAME) reflect the current env.
function freshRequire() {
  jest.resetModules();
  const { processor } = require('../create_invoice.js');
  return {
    processor,
    workday: require('../lib/workday.js'),
    employees: require('../lib/employees.js'),
    slack: require('../lib/slack.js'),
    invoiceEnrichment: require('../lib/invoice_enrichment.js'),
    invoiceLines: require('../lib/invoice_lines.js'),
    reimbursementPacket: require('../lib/reimbursement_packet.js'),
    codingReference: require('../lib/coding_reference.js'),
    database: require('../lib/database.js'),
    clustering: require('../lib/invoice_attachment_clustering.js'),
    statementSeries: require('../lib/statement_series.js'),
    s3: require('../lib/s3.js'),
    registry: require('../lib/conversation_invoices.js'),
    plans: require('../lib/invoice_cluster_plans.js'),
    lambda: require('@aws-sdk/client-lambda'),
    loadEnv: require('@pga/lambda-env').default,
  };
}

function attachmentRequest(s3Key: string, fileName = 'invoice.pdf') {
  return { s3Key, fileName, contentType: 'application/pdf' };
}

describe('create_invoice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.WORKDAY_DEFAULT_COMPANY_NAME;
    delete process.env.WORKDAY_DEFAULT_COMPANY_WID;
    delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
    delete process.env.INVOICE_MOD_ENABLED;
    delete process.env.INTERCOM_APP_ID;
    delete process.env.INVOICE_ATTACHMENT_CLUSTERING_ENABLED;
    delete process.env.AWS_STACK_NAME;
  });

  afterEach(() => {
    delete process.env.WORKDAY_DEFAULT_COMPANY_NAME;
    delete process.env.WORKDAY_DEFAULT_COMPANY_WID;
    delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
    delete process.env.INVOICE_MOD_ENABLED;
    delete process.env.INTERCOM_APP_ID;
    delete process.env.INVOICE_ATTACHMENT_CLUSTERING_ENABLED;
    delete process.env.AWS_STACK_NAME;
    delete process.env.FALLBACK_FUND_ID;
    delete process.env.FALLBACK_COST_CENTER_ID;
    delete process.env.FALLBACK_SPEND_CATEGORY_ID;
    delete process.env.FALLBACK_LOB_ID;
  });

  it('passes the Lambda deadline signal to enrichment and line building', async () => {
    process.env.INVOICE_MOD_ENABLED = 'true';
    const { processor, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

    await processor(
      { data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any,
      { getRemainingTimeInMillis: () => 120_000 } as any
    );

    const enrichSignal = invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][7];
    expect(enrichSignal).toBeInstanceOf(AbortSignal);
    expect(enrichSignal.aborted).toBe(false);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][8]).toBe(enrichSignal);
  });

  it('passes assigneeWID when the AP agent employee cache matches assigneeEmail', async () => {
    process.env.INVOICE_MOD_ENABLED = 'true';
    const { processor, workday, slack, invoiceEnrichment, invoiceLines, employees } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    employees.getEmployeeWidByEmail.mockResolvedValue({
      workdayId: 'wid-jcarey',
      name: 'Joseph A Carey Jr.',
      preferredName: 'Joe Carey',
    });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-1/invoice.pdf'),
        assigneeEmail: 'jcarey@pgahq.com',
      }],
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.assigneeWID).toBe('wid-jcarey');
    expect(employees.getEmployeeWidByEmail).toHaveBeenCalledWith(expect.anything(), 'jcarey@pgahq.com');
    expect(submitArgs.buildNotes([])).toContain('Work queue assignee: Joe Carey (jcarey@pgahq.com)');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        assigneeEmail: 'jcarey@pgahq.com',
        assigneeWorkdayId: 'wid-jcarey',
        assigneeName: 'Joe Carey',
      }),
    );
  });

  describe('invoice currency (fictional euro invoice)', () => {
    const euroEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      extractedAmountDue: '€100.00',
      extractedCurrency: 'EUR',
      ...overrides,
    });
    const run = async (enrichment: Record<string, unknown>, accepted?: unknown) => {
      const mocks = freshRequire();
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      if (accepted instanceof Error) mocks.workday.getSupplierAcceptedCurrencies.mockRejectedValue(accepted);
      else mocks.workday.getSupplierAcceptedCurrencies.mockResolvedValue(accepted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);
      return { ...mocks, submitArgs: mocks.workday.submitNewSupplierInvoice.mock.calls[0][1] };
    };

    it('sends the printed currency when the supplier accepts it, and says so in the note and Slack', async () => {
      const { workday, slack, submitArgs } = await run(euroEnrichment(), { accepted: ['USD', 'EUR'] });

      expect(workday.getSupplierAcceptedCurrencies).toHaveBeenCalledWith(expect.anything(), 'supplier-wid-1');
      expect(submitArgs.currencyWID).toBe('EUR');
      expect(submitArgs.currencyFallbackLabel).toBeUndefined();
      expect(submitArgs.buildNotes([])).toContain('Currency: EUR, as printed on the document. The supplier accepts it.');
      expect(slack.notifyResult.mock.calls[0][3].extracted.currency).toBe('EUR');
    });

    it('does not claim the currency when the submit retry fell back to USD', async () => {
      const { slack, submitArgs } = await run(euroEnrichment(), { accepted: ['EUR'] });
      const label = "fallback currency USD instead of EUR (the default supplier's accepted currencies are not checked)";

      const notes = submitArgs.buildNotes([{ field: 'currency', label }]);

      expect(notes).not.toContain('The supplier accepts it');
      expect(notes).toContain(`Fallback values applied: ${label}`);
      expect(slack.notifyResult).toHaveBeenCalledTimes(1);
    });

    it('falls back to USD and lists the fallback when the supplier does not accept the currency', async () => {
      const { submitArgs } = await run(euroEnrichment(), { accepted: ['USD'] });
      const label = 'fallback currency USD instead of EUR (the supplier does not accept EUR)';

      expect(submitArgs.currencyWID).toBe('USD');
      expect(submitArgs.currencyFallbackLabel).toBe(label);
      expect(submitArgs.buildNotes([{ field: 'currency', label }])).toContain(`Fallback values applied: ${label}`);
    });

    it('never stops the invoice when the accepted currencies cannot be read', async () => {
      const { workday, submitArgs } = await run(euroEnrichment(), new Error('The task submitted is not authorized'));

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(submitArgs.currencyWID).toBe('USD');
      expect(submitArgs.currencyFallbackLabel).toContain('could not be read from Workday');
    });

    it('does not check the default supplier, so an invoice with no matched supplier falls back to USD', async () => {
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      const { workday, submitArgs } = await run(euroEnrichment({
        supplier: { ...baseEnrichmentResult.supplier, status: 'not_found', resolvedSupplier: null },
      }), { accepted: ['EUR'] });

      expect(workday.getSupplierAcceptedCurrencies).not.toHaveBeenCalled();
      expect(submitArgs.supplierWID).toBe('default-supplier-wid');
      expect(submitArgs.currencyWID).toBe('USD');
      expect(submitArgs.currencyFallbackLabel).toContain('the default supplier is used');
    });

    it('sends no currency and looks nothing up for a plain dollar invoice', async () => {
      const { workday, submitArgs, slack } = await run({ ...baseEnrichmentResult, extractedCurrency: null }, { accepted: [] });

      expect(workday.getSupplierAcceptedCurrencies).not.toHaveBeenCalled();
      expect(submitArgs).not.toHaveProperty('currencyWID');
      expect(submitArgs).not.toHaveProperty('currencyFallbackLabel');
      expect(submitArgs.buildNotes([])).not.toContain('Currency');
      expect(slack.notifyResult.mock.calls[0][3].extracted).not.toHaveProperty('currency');
    });

    it('reads the currency from the printed amount when the model returned none', async () => {
      const { submitArgs } = await run(euroEnrichment({ extractedCurrency: null }), { accepted: ['EUR'] });

      expect(submitArgs.currencyWID).toBe('EUR');
    });

    it('falls back to USD when the printed signals disagree', async () => {
      const { workday, submitArgs } = await run(euroEnrichment({ extractedAmountDue: '$100.00' }), { accepted: ['EUR'] });

      expect(workday.getSupplierAcceptedCurrencies).not.toHaveBeenCalled();
      expect(submitArgs.currencyWID).toBe('USD');
      expect(submitArgs.currencyFallbackLabel).toContain('signals disagree');
    });
  });

  describe('expense reimbursement packet', () => {
    const reimbursement = {
      payee: { workdayId: 'wid-ellery', supplierName: 'MORGAN T ELLERY', supplierId: 'S-000123', nameOnForm: 'MORGAN T ELLERY', matchedBy: 'name' },
      amount: 1000,
      amountLabel: '$1,000.00',
      invoiceDate: '2026-11-02',
      invoiceDateSource: 'form',
      description: 'Hotel reimbursement - 2026 Sample Marathon Team',
    };
    const payeeEnrichment = {
      ...baseEnrichmentResult,
      supplier: {
        ...baseEnrichmentResult.supplier,
        extractedInformation: { supplierName: 'MORGAN T ELLERY', memo: null },
        resolvedSupplier: { workdayId: 'wid-ellery', supplierName: 'MORGAN T ELLERY', confidence: 1, reason: 'payee' },
        reason: 'Reimbursement payee MORGAN T ELLERY matched Workday supplier S-000123 MORGAN T ELLERY by exact name. The merchant on receipts or folios was not used as the supplier.',
      },
      extractedInvoiceDate: '2026-11-02',
      extractedAmountDue: '$1,000.00',
      extractedSuppliersInvoiceNumber: null,
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: reimbursement.description, quantity: null, unitCost: null, totalPrice: '$1,000.00', hasDiscount: false },
      ],
    };
    const reimbursementRequest = {
      ...attachmentRequest('new-invoices/req-reimb/packet.pdf', 'packet.pdf'),
      emailContext: {
        subject: 'Hotel reimbursement for Morgan Ellery',
        plainTextBody: 'Please reimburse Morgan for the hotel. Use PO-413821.',
        adminConversationParts: '<p>Use PO-413821</p>',
      },
    };

    it('invoices the payee at the approved amount, keeps the supplier, and ignores a named PO', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
      reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(payeeEnrichment);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
        appliedFallbacks: defaultFinalLines.appliedFallbacks,
      });

      await processor({ data: [reimbursementRequest] } as any);

      expect(workday.loadPurchaseOrder).not.toHaveBeenCalled();
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][5]).toBeUndefined();
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][9]).toEqual(reimbursement);
      // The full Intercom conversation reaches the payee lookup, not just the attachment's own message, so a
      // Supplier ID in an AP note can resolve a payee whose name alone is ambiguous between cached suppliers.
      expect(reimbursementPacket.decideReimbursement.mock.calls[0][2]).toMatchObject({
        emailContext: reimbursementRequest.emailContext,
      });
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs).toMatchObject({
        supplierWID: 'wid-ellery',
        extractedAmountDue: '$1,000.00',
        invoiceDate: '2026-11-02',
        keepSupplier: true,
      });
      expect(submitArgs.suppliersInvoiceNumber).toMatch(/^MORG/);
      expect(submitArgs.memo).toBe('hotel reimbursement - 2026 Sample Marathon Team');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('The merchant on receipts or folios was not used as the supplier.');
      expect(notes).toContain('Reimbursement packet: invoiced to S-000123 MORGAN T ELLERY for $1,000.00, the Amount to Pay on the reimbursement form.');
      expect(notes).not.toContain('Purchase order');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          supplier: expect.objectContaining({ status: 'found', resolvedName: 'MORGAN T ELLERY', isDefault: false }),
          reimbursement: expect.arrayContaining([expect.stringContaining('Payee: MORGAN T ELLERY (S-000123)')]),
        }),
      );
    });

    it('numbers a blank-dated form from the last day of the event, says so in the notes, and passes the conversation date', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      const eventReimbursement = { ...reimbursement, invoiceDate: '2026-11-06', invoiceDateSource: 'event_end', eventDatesText: 'NOVEMBER 3-6, 2026' };
      reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
      reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: eventReimbursement });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-06' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
        appliedFallbacks: defaultFinalLines.appliedFallbacks,
      });

      await processor({ data: [{ ...reimbursementRequest, conversationCreatedAt: '2026-11-20' }] } as any);

      expect(reimbursementPacket.decideReimbursement.mock.calls[0][2]).toMatchObject({ conversationCreatedAt: '2026-11-20' });
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs).toMatchObject({ invoiceDate: '2026-11-06', keepSupplier: true });
      expect(submitArgs.suppliersInvoiceNumber).toBe('MORG110626');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Invoice date: 2026-11-06 was set to the last day of the event, because the reimbursement form\'s date was blank.');
      expect(notes).not.toContain('Invoice Date (from document)');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          reimbursement: expect.arrayContaining([expect.stringContaining('Invoice date: 2026-11-06, the last day of the event')]),
        }),
      );
    });

    it('keeps the "from document" invoice date note when the date is the form\'s own', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
      reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(payeeEnrichment);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
        appliedFallbacks: defaultFinalLines.appliedFallbacks,
      });

      await processor({ data: [reimbursementRequest] } as any);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Invoice Date (from document): 2026-11-02');
      expect(notes).not.toContain('Invoice date: 2026-11-02 was set');
    });

    describe('an event-end invoice date and the duplicate checks', () => {
      const eventReimbursement = { ...reimbursement, invoiceDate: '2026-11-06', invoiceDateSource: 'event_end', eventDatesText: 'NOVEMBER 3-6, 2026' };
      const setup = () => {
        const mocks = freshRequire();
        mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
        mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: eventReimbursement });
        mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-06' });
        mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
          lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
          appliedFallbacks: defaultFinalLines.appliedFallbacks,
        });
        return mocks;
      };
      const request = { ...reimbursementRequest, conversationId: '1234567890' };

      it('tells the date decision how many claims the conversation holds', async () => {
        const { processor, reimbursementPacket, loadEnv } = setup();
        loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        await processor({
          data: [{
            conversationId: '1234567890',
            clustered: true,
            clusterCount: 2,
            emailContext: reimbursementRequest.emailContext,
            attachments: [reimbursementRequest],
          }],
        } as any);
        expect(reimbursementPacket.decideReimbursement.mock.calls[0][2]).toMatchObject({ claimCount: 2 });
      });

      it('passes no claim count for a per-PDF record, so a note cannot set its date', async () => {
        const { processor, reimbursementPacket } = setup();
        await processor({ data: [{ ...request, attachments: [reimbursementRequest] }] } as any);
        expect(reimbursementPacket.decideReimbursement.mock.calls[0][2]).not.toHaveProperty('claimCount');
      });

      describe('the identity of a grouped packet', () => {
        const hashOfPacket = async (files: Array<[string, string]>, formFileName: string | null) => {
          const { processor, registry, reimbursementPacket, loadEnv, s3 } = setup();
          loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
          reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement', formFileName });
          s3.getBinaryFromS3.mockImplementation(async (_config: unknown, key: string) => Buffer.from(`bytes:${key}`));
          await processor({
            data: [{
              conversationId: '1234567890',
              clustered: true,
              emailContext: reimbursementRequest.emailContext,
              attachments: files.map(([key, name]) => ({ ...attachmentRequest(key, name), emailContext: reimbursementRequest.emailContext })),
            }],
          } as any);
          return registry.reserveGeneratedInvoiceNumber.mock.calls[0][1].documentHash as string;
        };

        it('uses the form file, so a backup that changed between resends is still the same packet', async () => {
          const first = await hashOfPacket([['k/folio-a.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']], '2-form.pdf');
          const resent = await hashOfPacket([['k/folio-b.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']], '2-form.pdf');
          expect(resent).toBe(first);
        });

        it('does not tie two different forms that share the first attachment', async () => {
          const first = await hashOfPacket([['k/folio.pdf', 'folio.pdf'], ['k/form-a.pdf', 'form.pdf']], '2-form.pdf');
          const other = await hashOfPacket([['k/folio.pdf', 'folio.pdf'], ['k/form-b.pdf', 'form.pdf']], '2-form.pdf');
          expect(other).not.toBe(first);
        });

        describe('a draft booked before the form hash existed', () => {
          const sha = (text: string) => require('node:crypto').createHash('sha256').update(Buffer.from(text)).digest('hex');
          const runWithLegacyRow = async (legacyKey: string) => {
            const mocks = setup();
            mocks.loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
            mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement', formFileName: '2-form.pdf' });
            mocks.s3.getBinaryFromS3.mockImplementation(async (_config: unknown, key: string) => Buffer.from(`bytes:${key}`));
            const legacyHash = sha(`bytes:${legacyKey}`);
            mocks.registry.findGeneratedInvoicesForDocument.mockImplementation(async (_db: unknown, params: { documentHash: string }) =>
              params.documentHash === legacyHash ? [{ supplierWid: 'folio-supplier', assignedNumber: 'HOTE110626', workdayInvoiceWid: 'wid-folio-draft' }] : []);
            mocks.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
            await mocks.processor({
              data: [{
                conversationId: '1234567890',
                clustered: true,
                emailContext: reimbursementRequest.emailContext,
                attachments: [['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']].map(([key, name]) => ({ ...attachmentRequest(key, name), emailContext: reimbursementRequest.emailContext })),
              }],
            } as any);
            return mocks;
          };

          it('sends a live draft keyed on the first attachment, under another supplier, to AP', async () => {
            const { workday, registry, slack } = await runWithLegacyRow('k/folio.pdf');
            expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
            expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
            expect(slack.notifyResult).toHaveBeenCalledWith('create_invoice', 'success', expect.any(Number),
              expect.objectContaining({ skipped: true, invoiceWID: 'wid-folio-draft' }));
          });

          it('holds a retry for AP, asking AP to compare the forms, when the same payee already has a draft keyed on the first attachment (two different forms can share that backup), whatever amount was read', async () => {
            const mocks = setup();
            mocks.loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
            mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement', formFileName: '2-form.pdf' });
            mocks.s3.getBinaryFromS3.mockImplementation(async (_config: unknown, key: string) => Buffer.from(`bytes:${key}`));
            const legacyHash = sha('bytes:k/folio.pdf');
            mocks.registry.findGeneratedHoldersOfDocuments.mockImplementation(async (_db: unknown, params: { documentHashes: string[] }) =>
              params.documentHashes.includes(legacyHash) ? [{ assignedNumber: 'MORG111026', workdayInvoiceWid: 'wid-legacy', sharedFirstAttachment: true }] : []);
            mocks.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

            await mocks.processor({
              data: [{
                conversationId: '1234567890',
                clustered: true,
                emailContext: reimbursementRequest.emailContext,
                attachments: [['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']].map(([key, name]) => ({ ...attachmentRequest(key, name), emailContext: reimbursementRequest.emailContext })),
              }],
            } as any);

            expect(mocks.registry.findGeneratedHoldersOfDocuments).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ documentHashes: [legacyHash] }));
            expect(mocks.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
            expect(mocks.registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
            expect(slackReason(mocks.slack)).toContain('first attachment matches the one behind a claim already invoiced under supplier invoice number MORG111026');
            expect(slackReason(mocks.slack)).toContain('The forms may be different');
            expect(slackReason(mocks.slack)).not.toContain('same file');
          });

          it('names the exact-form draft, not the shared-backup one, when both are live', async () => {
            const mocks = setup();
            mocks.loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
            mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement', formFileName: '2-form.pdf' });
            mocks.registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-exact', sameDocument: true }]);
            mocks.registry.findGeneratedHoldersOfDocuments.mockResolvedValue([{ assignedNumber: 'MORG111026', workdayInvoiceWid: 'wid-shared', sharedFirstAttachment: true }]);
            mocks.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

            await mocks.processor({
              data: [{
                conversationId: '1234567890',
                clustered: true,
                emailContext: reimbursementRequest.emailContext,
                attachments: [['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']].map(([key, name]) => ({ ...attachmentRequest(key, name), emailContext: reimbursementRequest.emailContext })),
              }],
            } as any);

            expect(mocks.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
            expect(slackReason(mocks.slack)).toContain('is the same file as a claim already invoiced under supplier invoice number MORG110626');
            expect(slackReason(mocks.slack)).not.toContain('MORG111026');
          });

          it('books when no earlier draft is keyed on the first attachment', async () => {
            const { workday } = await runWithLegacyRow('k/other.pdf');
            expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          });
        });

        describe('a date from an AP note', () => {
          const noteReimbursement = { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'ap_note' };
          const run = async (formFileName: string | null, files: Array<[string, string]>) => {
            const mocks = setup();
            mocks.loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
            mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement', formFileName });
            mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: noteReimbursement });
            await mocks.processor({
              data: [{
                conversationId: '1234567890',
                clustered: true,
                emailContext: reimbursementRequest.emailContext,
                attachments: files.map(([key, name]) => ({ ...attachmentRequest(key, name), emailContext: reimbursementRequest.emailContext })),
              }],
            } as any);
            return mocks;
          };
          const packetFiles: Array<[string, string]> = [['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']];

          it('holds a packet of several attachments for AP when the reads cannot name the form', async () => {
            const { workday, registry, slack } = await run(null, packetFiles);
            expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
            expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
            expect(slackReason(slack)).toContain('could not tell which one is the reimbursement form');
          });

          it('books it when the reads name the form', async () => {
            const { workday } = await run('2-form.pdf', packetFiles);
            expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          });

          it('books a single attachment whatever the reads name', async () => {
            const { workday } = await run(null, [['k/form.pdf', 'form.pdf']]);
            expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          });
        });

        it.each([
          ['names no file', null],
          ['names a file that is not in the packet', '9-missing.pdf'],
        ])('uses the whole attachment set when the read %s, so only an identical packet matches', async (_name, formFileName) => {
          const first = await hashOfPacket([['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']], formFileName);
          const identical = await hashOfPacket([['k/folio.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']], formFileName);
          const changedBackup = await hashOfPacket([['k/folio-b.pdf', 'folio.pdf'], ['k/form.pdf', 'form.pdf']], formFileName);
          const sharedFirstFile = await hashOfPacket([['k/folio.pdf', 'folio.pdf'], ['k/form-b.pdf', 'form.pdf']], formFileName);
          expect(identical).toBe(first);
          expect(changedBackup).not.toBe(first);
          expect(sharedFirstFile).not.toBe(first);
        });
      });

      const slackReason = (slack: { notifyResult: { mock: { calls: unknown[][] } } }) =>
        (slack.notifyResult.mock.calls.find((call) => call[1] === 'success')?.[3] as { reimbursementManualEntry?: { reason: string } } | undefined)?.reimbursementManualEntry?.reason;

      it('stops with a manual-entry message, and reserves nothing, when the packet looks like another copy of a claim already invoiced', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-live' }]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [request] } as any);

        expect(registry.findLikelyDuplicatesOfGeneratedNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          conversationId: '1234567890',
          candidates: expect.arrayContaining(['MORG110626']),
          amountDue: '$1,000.00',
        }));
        expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice',
          'success',
          expect.any(Number),
          expect.objectContaining({
            reimbursementManualEntry: expect.objectContaining({
              reason: expect.stringContaining('looks like another copy of a claim already invoiced under supplier invoice number MORG110626'),
              payeeName: reimbursement.payee.nameOnForm,
              formAmount: '$1,000.00',
            }),
          }),
        );
      });

      it('stops a signed resend of a form first invoiced blank, although the new date gives it a different number', async () => {
        const { processor, workday, slack, registry, reimbursementPacket, invoiceEnrichment } = setup();
        reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'form' } });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-10' });
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-live' }]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [request] } as any);

        expect(registry.findLikelyDuplicatesOfGeneratedNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ candidates: ['MORG111026'], amountDue: '$1,000.00' }));
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('under supplier invoice number MORG110626');
      });

      it('says plainly when the holder is a reservation with no Workday invoice recorded yet', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: null }]);

        await processor({ data: [request] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('held by another run under supplier invoice number MORG110626, with no Workday invoice recorded for it yet');
        expect(slackReason(slack)).not.toContain('already invoiced');
      });

      it('books the packet when every earlier invoice with that number was canceled', async () => {
        const { processor, workday, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'old-wid' }]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: false, isCanceled: true, status: 'Canceled' });

        await processor({ data: [request] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      });

      it('does not let a canceled invoice hide a live replacement under the next suffix', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([
          { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-canceled' },
          { assignedNumber: 'MORG110626-2', workdayInvoiceWid: 'wid-live' },
        ]);
        workday.getSupplierInvoiceEditability.mockImplementation(async (_context: unknown, wid: string) =>
          wid === 'wid-canceled' ? { found: true, editable: false, isCanceled: true, status: 'Canceled' } : { found: true, editable: true, status: 'Draft' });

        await processor({ data: [request] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('already invoiced under supplier invoice number MORG110626-2');
      });

      it('gives its own reservation back and stops when a copy that ran at the same time took the number first', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ assignedNumber: 'MORG110626', workdayInvoiceWid: null }]);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'MORG110626-2',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'MORG110626',
          clashedAmountDue: '1000.00',
          suffixed: true,
        });

        await processor({ data: [request] } as any);

        expect(registry.findLikelyDuplicatesOfGeneratedNumber).toHaveBeenCalledTimes(2);
        expect(registry.releaseGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          conversationId: '1234567890',
          assignedNumber: 'MORG110626-2',
        }));
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('MORG110626');
      });

      it('keeps the hold, and says so, when the stored Workday invoice no longer resolves', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-gone' }]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: false, editable: false });

        await processor({ data: [request] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('with a Workday invoice that Workday did not return when looked up');
        expect(slackReason(slack)).not.toContain('already invoiced');
      });

      it('prefers a live holder over one Workday did not return', async () => {
        const { processor, workday, slack, registry } = setup();
        registry.findLikelyDuplicatesOfGeneratedNumber.mockResolvedValue([
          { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-gone' },
          { assignedNumber: 'MORG110626-2', workdayInvoiceWid: 'wid-live' },
        ]);
        workday.getSupplierInvoiceEditability.mockImplementation(async (_context: unknown, wid: string) =>
          wid === 'wid-gone' ? { found: false, editable: false } : { found: true, editable: true, status: 'Draft' });

        await processor({ data: [request] } as any);

        expect(slackReason(slack)).toContain('already invoiced under supplier invoice number MORG110626-2');
      });

      describe('a signed copy of a claim first sent blank in another conversation', () => {
        const signedReimbursement = { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'form', eventLastDay: '2026-11-06' };
        const signedSetup = () => {
          const mocks = setup();
          mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: signedReimbursement });
          mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-10' });
          return mocks;
        };

        it('looks for the event-based number across conversations and stops on a live draft under it', async () => {
          const { processor, workday, slack, registry } = signedSetup();
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-other-conversation' }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

          await processor({ data: [request] } as any);

          expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            numbers: ['MORG110626'],
            eventLastDay: '2026-11-06',
            amountDue: '$1,000.00',
          }));
          expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('already invoiced under supplier invoice number MORG110626');
        });

        it('holds an identical file whose amount read differently, and says it is the same file', async () => {
          const { processor, workday, slack, registry } = signedSetup();
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-other-conversation', sameDocument: true }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

          await processor({ data: [request] } as any);

          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('is the same file as a claim already invoiced under supplier invoice number MORG110626');
        });

        it('books the signed copy when no draft exists under the event-based number', async () => {
          const { processor, workday } = signedSetup();

          await processor({ data: [request] } as any);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
        });

        it('books the signed copy when the draft under the event-based number was canceled', async () => {
          const { processor, workday, registry } = signedSetup();
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-old' }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: false, isCanceled: true, status: 'Canceled' });

          await processor({ data: [request] } as any);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
        });

        it('still looks across conversations, with no event day, for a form that names no event', async () => {
          const { processor, registry, reimbursementPacket } = setup();
          reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'form' } });

          await processor({ data: [request] } as any);

          expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ numbers: [] }));
          expect(registry.findGeneratedNumberHoldersAcrossConversations.mock.calls[0][1].eventLastDay).toBeUndefined();
        });

        it('stores the event day with the reservation, so a copy that comes later can find this one', async () => {
          const { processor, registry } = signedSetup();

          await processor({ data: [request] } as any);

          expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            candidates: ['MORG111026'],
            eventLastDay: '2026-11-06',
          }));
        });
      });

      describe('a blank copy of a claim already invoiced from its signed copy in another conversation', () => {
        it('looks for the event day and stops on a live draft, even though that draft has a different number', async () => {
          const { processor, workday, slack, registry } = setup();
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG111026', workdayInvoiceWid: 'wid-signed' }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

          await processor({ data: [request] } as any);

          expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            numbers: ['MORG110626'],
            eventLastDay: '2026-11-06',
          }));
          expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('already invoiced under supplier invoice number MORG111026');
        });

        it('stores its event day with the reservation', async () => {
          const { processor, registry } = setup();

          await processor({ data: [request] } as any);

          expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ eventLastDay: '2026-11-06' }));
        });
      });

      it('asks the lookup for the base number and the event day, which the registry applies so a different claim whose signature date equals this event end is not held', async () => {
        const { processor, registry } = setup();

        await processor({ data: [request] } as any);

        expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          numbers: ['MORG110626'],
          eventLastDay: '2026-11-06',
        }));
      });

      it('finds a draft that took a suffix, because the lookup is by the number first tried', async () => {
        const { processor, workday, slack, registry, reimbursementPacket, invoiceEnrichment } = setup();
        reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'form', eventLastDay: '2026-11-06' } });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-10' });
        registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626-2', workdayInvoiceWid: 'wid-suffixed' }]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [request] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slackReason(slack)).toContain('MORG110626-2');
      });

      describe('copies of one claim running at the same time', () => {
        it('claims the payee and amount before checking, and gives the claim back when the run ends', async () => {
          const { processor, registry } = setup();

          await processor({ data: [request] } as any);

          expect(registry.acquireConversationInvoiceClaim).toHaveBeenCalledWith(
            expect.anything(),
            'reimbursement-claims',
            expect.stringMatching(/^.*:\$?1000/),
            expect.any(String),
          );
          expect(registry.releaseConversationInvoiceClaim).toHaveBeenCalledWith(
            expect.anything(),
            'reimbursement-claims',
            registry.acquireConversationInvoiceClaim.mock.calls[0][2],
            registry.acquireConversationInvoiceClaim.mock.calls[0][3],
          );
        });

        it('skips, checks nothing and submits nothing when another run holds the claim', async () => {
          const { processor, workday, slack, registry } = setup();
          registry.acquireConversationInvoiceClaim.mockResolvedValue(false);

          await processor({ data: [request] } as any);

          expect(registry.findLikelyDuplicatesOfGeneratedNumber).not.toHaveBeenCalled();
          expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(registry.releaseConversationInvoiceClaim).not.toHaveBeenCalled();
          expect(slack.notifyResult).toHaveBeenCalledWith('create_invoice', 'success', expect.any(Number), expect.objectContaining({
            skipped: true,
            inProgressElsewhere: true,
          }));
        });

        const runTogether = async (copies: any[], conversations: string[], sameFile = true) => {
          const { processor, workday, registry, reimbursementPacket, invoiceEnrichment, s3 } = setup();
          if (!sameFile) s3.getBinaryFromS3.mockImplementation(async (_config: unknown, key: string) => Buffer.from(`fake-pdf-content:${key}`));
          const later = () => new Promise<void>((resolve) => setImmediate(resolve));
          let decided = 0;
          reimbursementPacket.decideReimbursement.mockImplementation(async () => ({ outcome: 'apply', reimbursement: copies[decided++] }));
          invoiceEnrichment.enrichInvoiceFromAttachments.mockImplementation(async (...args: any[]) => ({
            ...payeeEnrichment,
            extractedInvoiceDate: args.find((arg) => arg && typeof arg === 'object' && 'invoiceDateSource' in arg)?.invoiceDate ?? '2026-11-06',
          }));

          const held = new Set<string>();
          const rows: Array<{ conversationId: string; assignedNumber: string; workdayInvoiceWid: string | null }> = [];
          registry.acquireConversationInvoiceClaim.mockImplementation(async (_db: unknown, conversation: string, key: string) => {
            if (held.has(`${conversation}|${key}`)) return false;
            held.add(`${conversation}|${key}`);
            return true;
          });
          registry.releaseConversationInvoiceClaim.mockImplementation(async (_db: unknown, conversation: string, key: string) => {
            held.delete(`${conversation}|${key}`);
          });
          registry.findLikelyDuplicatesOfGeneratedNumber.mockImplementation(async (_db: unknown, params: { conversationId: string; candidates: string[] }) => {
            const seen = rows.filter((row) => row.conversationId === params.conversationId && !params.candidates.includes(row.assignedNumber));
            await later();
            return seen;
          });
          registry.reserveGeneratedInvoiceNumber.mockImplementation(async (_db: unknown, params: { conversationId: string; candidates: string[] }) => {
            rows.push({ conversationId: params.conversationId, assignedNumber: params.candidates[0], workdayInvoiceWid: null });
            return { assignedNumber: params.candidates[0], reused: false, workdayInvoiceWid: null, suffixed: false };
          });
          workday.submitNewSupplierInvoice.mockImplementation(async () => {
            await later();
            return { workdayInvoiceWid: 'wid-created', appliedFallbacks: [] };
          });

          await Promise.all(conversations.map((conversationId, index) => processor({
            data: [{ ...request, conversationId, ...(sameFile ? {} : { s3Key: `new-invoices/req-${index}/packet.pdf` }) }],
          } as any)));
          return { workday, held };
        };
        const blankCopy = { ...reimbursement, invoiceDate: '2026-11-06', invoiceDateSource: 'event_end', eventDatesText: 'NOVEMBER 3-6, 2026' };
        const signedCopy = { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'form', eventLastDay: '2026-11-06' };

        it.each([
          ['one conversation', ['1234567890', '1234567890']],
          ['two conversations', ['1234567890', '9876543210']],
        ])('creates one draft when a blank copy and a signed copy, which get different numbers, run together in %s', async (_name, conversations) => {
          const { workday, held } = await runTogether([blankCopy, signedCopy], conversations);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(held.size).toBe(0);
        });

        it('creates both drafts when two separate events of one payee and amount run together in two conversations', async () => {
          const laterEvent = { ...reimbursement, invoiceDate: '2026-12-03', invoiceDateSource: 'event_end', eventDatesText: 'DECEMBER 1-3, 2026' };
          const { workday, held } = await runTogether([blankCopy, laterEvent], ['1234567890', '9876543210'], false);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(2);
          expect(held.size).toBe(0);
        });

        it('creates one draft when the same file gets its date from event dates in one conversation and from an AP note in the other, run together', async () => {
          const fromNote = { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'ap_note' };
          const { workday, held } = await runTogether([blankCopy, fromNote], ['1234567890', '9876543210']);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(held.size).toBe(0);
        });

        it('creates one draft when two packets with no event day, whose notes gave different dates, run together in two conversations', async () => {
          const noteDated = (invoiceDate: string) => ({ ...reimbursement, invoiceDate, invoiceDateSource: 'ap_note' });
          const { workday } = await runTogether([noteDated('2026-11-06'), noteDated('2026-11-10')], ['1234567890', '9876543210']);

          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
        });
      });

      describe('a packet the cross-conversation lookup cannot tie to an event', () => {
        it('stops identical bytes already held by another conversation under a number from a different AP note date', async () => {
          const { processor, workday, slack, registry, reimbursementPacket, invoiceEnrichment } = setup();
          reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: { ...reimbursement, invoiceDate: '2026-11-10', invoiceDateSource: 'ap_note' } });
          invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-10' });
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-other' }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

          await processor({ data: [request] } as any);

          expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            conversationId: '1234567890',
            numbers: [],
            documentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          }));
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('already invoiced under supplier invoice number MORG110626');
        });

        it('holds a reservation with no Workday invoice recorded in another conversation, as when Workday accepted a draft but the registry write failed', async () => {
          const { processor, workday, slack, registry } = setup();
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG111026', workdayInvoiceWid: null }]);

          await processor({ data: [request] } as any);

          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('held by another run under supplier invoice number MORG111026, with no Workday invoice recorded for it yet');
          expect(slackReason(slack)).toContain('Workday may have accepted its draft before it was recorded');
        });
      });

      describe('a form dated on the last day of the event', () => {
        const datedOnEventEnd = { ...reimbursement, invoiceDate: '2026-11-06', invoiceDateSource: 'form', eventLastDay: '2026-11-06' };

        it('still looks for a copy signed on another day, which holds a different number', async () => {
          const { processor, workday, slack, registry, reimbursementPacket, invoiceEnrichment } = setup();
          reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: datedOnEventEnd });
          invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-06' });
          registry.findGeneratedNumberHoldersAcrossConversations.mockResolvedValue([{ assignedNumber: 'MORG111026', workdayInvoiceWid: 'wid-signed' }]);
          workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

          await processor({ data: [request] } as any);

          expect(registry.findGeneratedNumberHoldersAcrossConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            numbers: ['MORG110626'],
            eventLastDay: '2026-11-06',
          }));
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(slackReason(slack)).toContain('MORG111026');
        });

        it('stores the event day, so a copy signed on another day finds it later', async () => {
          const { processor, registry, reimbursementPacket, invoiceEnrichment } = setup();
          reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: datedOnEventEnd });
          invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...payeeEnrichment, extractedInvoiceDate: '2026-11-06' });

          await processor({ data: [request] } as any);

          expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            candidates: ['MORG110626'],
            eventLastDay: '2026-11-06',
          }));
        });
      });

      it('keeps the suffixed number when the clash is with a claim for a different amount', async () => {
        const { processor, workday, registry } = setup();
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'MORG110626-2',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'MORG110626',
          clashedAmountDue: '250.00',
          suffixed: true,
        });

        await processor({ data: [request] } as any);

        expect(registry.releaseGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].suppliersInvoiceNumber).toBe('MORG110626-2');
      });

      it('books the packet when no earlier claim holds the number, and leaves other invoices alone', async () => {
        const { processor, workday, registry } = setup();
        await processor({ data: [request] } as any);
        expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ candidates: ['MORG110626'] }));
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].suppliersInvoiceNumber).toBe('MORG110626');
      });

      it('does not say the number uses the chosen date when a retry kept a number reserved from another date', async () => {
        const { processor, workday, registry } = setup();
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: 'MORG111026', reused: true, workdayInvoiceWid: null });

        await processor({ data: [request] } as any);

        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('MORG111026');
        const notes = submitArgs.buildNotes([]);
        expect(notes).toContain('Invoice date: 2026-11-06 was set to the last day of the event');
        expect(notes).toContain('The supplier invoice number MORG111026 was reserved for this document in an earlier run and is kept, so it is not built from 2026-11-06.');
        expect(notes).not.toContain('The generated supplier invoice number uses this date.');
      });

      it('still says the number uses the chosen date for a suffixed number built from it', async () => {
        const { processor, workday, registry } = setup();
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'MORG110626-2', reused: false, workdayInvoiceWid: null, clashedNumber: 'MORG110626', clashedAmountDue: '250.00', suffixed: true,
        });

        await processor({ data: [request] } as any);

        const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
        expect(notes).toContain('The generated supplier invoice number uses this date.');
        expect(notes).not.toContain('is kept, so it is not built from');
      });

      it('says the date was tried, not used, in the Workday note and the Slack post when Workday replaced it', async () => {
        const { processor, workday, slack } = setup();
        workday.submitNewSupplierInvoice.mockResolvedValueOnce({
          success: true,
          invoiceWID: 'new-invoice-wid',
          invoiceNumber: 'SUPIN-412727',
          appliedFallbacks: [{ field: 'invoiceDate', label: 'default invoice date' }],
        });

        await processor({ data: [request] } as any);

        const buildNotes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes;
        expect(buildNotes([])).toContain('The generated supplier invoice number uses this date.');
        const replacedNotes = buildNotes([{ field: 'invoiceDate', label: 'default invoice date' }]);
        expect(replacedNotes).toContain('but Workday did not accept it, so the invoice was submitted with the default invoice date instead.');
        expect(replacedNotes).not.toContain('The generated supplier invoice number uses this date.');
        const slackLines = (slack.notifyResult.mock.calls.find((call: unknown[]) => call[1] === 'success')?.[3] as { reimbursement: string[] }).reimbursement;
        expect(slackLines).toContainEqual(expect.stringContaining('was tried because the form\'s date was blank, but Workday did not accept it and the default invoice date was used'));
        expect(slackLines.join('\n')).not.toContain('because the form\'s date was blank\n');
      });

      it('names the date plainly in the Slack post when Workday accepted it', async () => {
        const { processor, slack } = setup();
        await processor({ data: [request] } as any);
        const slackLines = (slack.notifyResult.mock.calls.find((call: unknown[]) => call[1] === 'success')?.[3] as { reimbursement: string[] }).reimbursement;
        expect(slackLines).toContainEqual('Invoice date: 2026-11-06, the last day of the event ("NOVEMBER 3-6, 2026"), because the form\'s date was blank');
      });
    });

    describe('the coding the form prints', () => {
      const formReimbursement = {
        ...reimbursement,
        formCoding: { codingValue: '410', costCenter: 'Sample Programs', lineOfBusiness: 'SPR', spendCategory: null },
      };
      const company = (referenceId: string, workdayId: string) => ({
        workday_id: workdayId,
        type: 'company',
        content: `Sample Company ${referenceId}`,
        metadata: { companyReferenceId: referenceId, companyName: `Sample Company ${referenceId}` },
      });
      const request = (plainTextBody: string, adminConversationParts?: string) => ({
        ...attachmentRequest('new-invoices/req-form-coding/packet.pdf', 'packet.pdf'),
        emailContext: { subject: 'Hotel reimbursement for Morgan Ellery', plainTextBody, ...(adminConversationParts ? { adminConversationParts } : {}) },
      });
      const run = async (email: ReturnType<typeof request>, claimed: string, cache: Map<string, unknown[]>) => {
        const mocks = freshRequire();
        const { findDocumentsByReferenceIds } = require('../lib/database.js');
        findDocumentsByReferenceIds.mockImplementation((_db: unknown, codes: string[]) =>
          Promise.resolve(new Map(codes.map((code) => [code, cache.get(code) ?? []]))));
        mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
        mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'apply', reimbursement: formReimbursement });
        mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
          ...payeeEnrichment,
          emailWorktags: {
            company: { extracted: claimed, name: `Sample Company ${claimed}`, workdayId: `wid-company-${claimed}`, referenceId: claimed },
            costCenter: { extracted: 'Sample Programs', name: 'Sample Programs', code: '72200' },
          },
        });
        mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
          lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
          appliedFallbacks: defaultFinalLines.appliedFallbacks,
        });
        await mocks.processor({ data: [email] } as any);
        const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
        return { ...mocks, submitArgs, notes: submitArgs.buildNotes([]) as string, lookups: findDocumentsByReferenceIds.mock.calls };
      };

      it('submits the company the form codes when the email names none, and says so in the note', async () => {
        const { submitArgs, notes, invoiceLines, slack } = await run(
          request('Please reimburse Morgan for the hotel.'),
          '410',
          new Map([['410', [company('410', 'wid-company-410')]]])
        );
        expect(submitArgs.companyWID).toBe('wid-company-410');
        expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({ costCenterId: '72200' }));
        expect(notes).toContain('Reimbursement form coding: the form prints (whitespace and quote marks normalized) coding "410", cost center "Sample Programs", LOB "SPR".');
        expect(notes).toContain("The company came from the form's coding.");
        expect(notes).not.toContain('none of this coding was used');
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice',
          'success',
          expect.any(Number),
          expect.objectContaining({
            company: expect.objectContaining({ appliedFrom: 'email', emailOrigin: 'form', appliedReferenceId: '410' }),
          }),
        );
      });

      it('lets a company in the AP notes win over the form company', async () => {
        const { submitArgs, notes, lookups } = await run(
          request('Please reimburse Morgan for the hotel.', '<p>Coding: company 912</p>'),
          '912',
          new Map([['410', [company('410', 'wid-company-410')]], ['912', [company('912', 'wid-company-912')]]])
        );
        expect(submitArgs.companyWID).toBe('wid-company-912');
        expect(lookups.flatMap((call: unknown[]) => call[1])).not.toContain('410');
        expect(notes).not.toContain("The company came from the form's coding.");
        expect(notes).toContain("The company did not come from the form's coding.");
        expect(notes).toContain('when they name different coding, the email text and AP notes win');
      });

      it('resolves a company the form names without a code, and tags it as coming from the form', async () => {
        const mocks = freshRequire();
        mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
        mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({
          outcome: 'apply',
          reimbursement: { ...formReimbursement, formCoding: { codingValue: 'Sample Company Alpha', costCenter: null, lineOfBusiness: null, spendCategory: null } },
        });
        mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
          ...payeeEnrichment,
          emailWorktags: { company: { extracted: 'Sample Company Alpha', name: 'Sample Company Alpha', workdayId: 'wid-company-alpha', referenceId: null } },
        });
        mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
          lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
          appliedFallbacks: defaultFinalLines.appliedFallbacks,
        });
        await mocks.processor({ data: [request('Please reimburse Morgan for the hotel.')] } as any);
        const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.companyWID).toBe('wid-company-alpha');
        const notes = submitArgs.buildNotes([]) as string;
        expect(notes).toContain("Company applied from the reimbursement form's coding: Sample Company Alpha.");
        expect(notes).not.toContain('Company applied from email coding');
      });

      it('looks up no form company when the form prints only a cost center, LOB, or spend category', async () => {
        const mocks = freshRequire();
        const { findDocumentsByReferenceIds } = require('../lib/database.js');
        findDocumentsByReferenceIds.mockImplementation((_db: unknown, codes: string[]) =>
          Promise.resolve(new Map(codes.map((code) => [code, code === '72200' ? [company('72200', 'wid-company-72200')] : []]))));
        mocks.reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
        mocks.reimbursementPacket.decideReimbursement.mockResolvedValue({
          outcome: 'apply',
          reimbursement: { ...formReimbursement, formCoding: { codingValue: null, costCenter: '72200', lineOfBusiness: null, spendCategory: null } },
        });
        mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
          ...payeeEnrichment,
          emailWorktags: { company: { extracted: '72200', name: 'Sample Company 72200', workdayId: 'wid-company-72200', referenceId: '72200' } },
        });
        mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
          lines: [{ lineOrder: 1, description: reimbursement.description, extendedAmount: 1000 }],
          appliedFallbacks: defaultFinalLines.appliedFallbacks,
        });
        await mocks.processor({ data: [request('Please reimburse Morgan for the hotel.')] } as any);
        const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.companyWID).not.toBe('wid-company-72200');
        expect(findDocumentsByReferenceIds.mock.calls.flatMap((call: unknown[]) => call[1])).not.toContain('72200');
      });

      it('never takes a company the cache finds for a code other than the one the model claimed', async () => {
        const { submitArgs, notes } = await run(
          request('Please reimburse Morgan for the hotel.'),
          '999',
          new Map([['410', [company('410', 'wid-company-410')]]])
        );
        expect(submitArgs.companyWID).not.toBe('wid-company-410');
        expect(notes).toContain('so the default coding was applied and none of this coding was used.');
      });

      it('does not trust a company the model claimed from the form when the company cache does not confirm it', async () => {
        const { submitArgs, notes } = await run(request('Please reimburse Morgan for the hotel.'), '410', new Map());
        expect(submitArgs.companyWID).not.toBe('wid-company-410');
        expect(notes).toContain('so the default coding was applied and none of this coding was used.');
      });
    });

    it('creates nothing and posts a manual-entry stop when the payee or amount is not confident', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      const manual = { reason: 'the reimbursement form prints no Amount to Pay', payeeName: 'MORGAN T ELLERY' };
      reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'reimbursement' });
      reimbursementPacket.decideReimbursement.mockResolvedValue({ outcome: 'manual_entry', manual });

      await processor({ data: [reimbursementRequest] } as any);

      expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
      expect(invoiceLines.buildFinalInvoiceLines).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledTimes(1);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ reimbursementManualEntry: manual }),
      );
    });

    it('books an ordinary invoice as before when the packet is not a reimbursement', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      reimbursementPacket.readReimbursementPacket.mockResolvedValue({ kind: 'supplier_invoice' });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({ data: [reimbursementRequest] } as any);

      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][9]).toBeUndefined();
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1]).not.toHaveProperty('keepSupplier');
      expect(workday.loadPurchaseOrder).toHaveBeenCalledWith(expect.anything(), 'PO-413821');
    });
  });

  describe('IBS invoice 1026465 printed due date', () => {
    // Invoice Date 10/10/26, Due Date 11/11/26, PO-413821, Net 30.
    const ibsEnrichmentResult = {
      ...baseEnrichmentResult,
      extractedInvoiceDate: '2026-10-10',
      extractedDueDate: '2026-11-11',
      extractedSuppliersInvoiceNumber: '1026465',
      extractedPurchaseOrderNumber: 'PO-413821',
      extractedPaymentTerms: { name: 'Net 30', workdayId: 'NET_30' },
    };

    it('sends the due date with the invoice date and payment terms, and shows it in the note and Slack', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(ibsEnrichmentResult);

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs).toMatchObject({ invoiceDate: '2026-10-10', dueDate: '2026-11-11', paymentTermsId: 'NET_30' });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Invoice Date (from document): 2026-10-10\n\nDue Date (from document): 2026-11-11');
      expect(notes).toContain('Payment Terms (from document): Net 30');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          extracted: expect.objectContaining({ invoiceDate: '2026-10-10', dueDate: '2026-11-11', paymentTerms: 'Net 30' }),
        }),
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted).not.toHaveProperty('dueDateNotApplied');
    });

    it('shows the Workday-resolved payment terms name in the note and Slack when it reads differently', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...ibsEnrichmentResult,
        extractedPaymentTerms: { name: '30 NET', resolvedName: 'Net 30 EOM', workdayId: 'NET_30' },
      });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs).toMatchObject({ paymentTermsId: 'NET_30' });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Payment Terms (from document): 30 NET (Workday: Net 30 EOM) (Workday ID: NET_30)');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          extracted: expect.objectContaining({ paymentTerms: '30 NET (Workday: Net 30 EOM)' }),
        }),
      );
    });

    it('shows a refused discount term in the note and Slack, and sends no payment terms', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...ibsEnrichmentResult,
        extractedPaymentTerms: { name: '30 NET', workdayId: null, rejectedDiscountTerm: '3% 30 Net 30', candidateWorkdayId: 'DISC_30' },
      });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.paymentTermsId).toBeUndefined();
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(
        'Payment Terms (from document): 30 NET (no Workday match; "3% 30 Net 30" was not used because the invoice shows no discount) (Workday ID: DISC_30)'
      );
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          extracted: expect.objectContaining({
            paymentTerms: '30 NET (no Workday match; "3% 30 Net 30" was not used because the invoice shows no discount)',
          }),
        }),
      );
    });

    it('notes a due date removed on retry once, not again under fallback values, and marks it in Slack', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(ibsEnrichmentResult);
      const omitted = { field: 'dueDate', label: 'omitted due date', dueToValidationError: true };
      workday.submitNewSupplierInvoice.mockResolvedValueOnce({
        success: true,
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-470100',
        appliedFallbacks: [omitted],
      });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([omitted]);
      expect(notes).toContain('Due Date (from document): 2026-11-11 (Workday rejected it, so the retry kept the invoice\'s current due date)');
      expect(notes).not.toContain('Fallback values applied: omitted due date');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          extracted: expect.objectContaining({ dueDate: '2026-11-11', dueDateNotApplied: true }),
          appliedFallbacks: ['omitted due date'],
        }),
      );
    });

    it('notes a due date earlier than the invoice date as not applied', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...ibsEnrichmentResult, extractedDueDate: '2026-10-01' });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([
        { field: 'dueDate', label: 'due date not applied (2026-10-01 is earlier than invoice date 2026-10-10)' },
      ]);
      expect(notes).toContain('Due Date (from document): 2026-10-01 (not sent because it is earlier than the invoice date)');
      expect(notes).not.toContain('Fallback values applied');
    });

    it('validates the due date before sending or noting it', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...ibsEnrichmentResult, extractedDueDate: '2026-02-30' });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.dueDate).toBeUndefined();
      expect(submitArgs.buildNotes([])).toContain('Due Date (from document): unreadable, not sent');
      expect(slack.notifyResult.mock.calls[0][3].extracted.dueDate).toBeUndefined();
    });

    it('tells AP when the printed dates only make sense read day/month/year', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...ibsEnrichmentResult,
        extractedInvoiceDate: '2026-05-10',
        extractedDueDate: '2026-04-11',
      });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([
        { field: 'dueDate', label: 'due date not applied (2026-04-11 is earlier than invoice date 2026-05-10)' },
      ]);
      expect(notes).toContain('not sent because it is earlier than the invoice date) The printed dates may be day/month/year: read that way, the invoice date is 2026-10-05 and the due date is 2026-11-04. Check the invoice.');
      const ordinary = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(ordinary).toContain('Due Date (from document): 2026-04-11 The printed dates may be day/month/year');
    });

    it('sends no due date when none is printed', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...ibsEnrichmentResult, extractedDueDate: null });

      await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.dueDate).toBeUndefined();
      expect(submitArgs.buildNotes([])).not.toContain('Due Date');
    });
  });

  it('uses legal name on Slack when preferredName is not cached', async () => {
    process.env.INVOICE_MOD_ENABLED = 'true';
    const { processor, slack, invoiceEnrichment, invoiceLines, employees } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    employees.getEmployeeWidByEmail.mockResolvedValue({
      workdayId: 'wid-jcarey',
      name: 'Joseph A Carey Jr.',
    });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-1/invoice.pdf'),
        assigneeEmail: 'jcarey@pgahq.com',
      }],
    } as any);

    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        assigneeName: 'Joseph A Carey Jr.',
      }),
    );
  });

  it('should create a new supplier invoice from an uploaded attachment', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    const emailContext = {
      emailFrom: 'ap@vendor.com',
      subject: 'Please process',
      plainTextBody: 'Invoice attached',
    };
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      emailWorktags: {
        costCenter: { extracted: 'Technology', name: 'Technology', code: '72200' },
        event: { extracted: 'Championship', workdayId: 'event-wid' },
        lineOfBusiness: { extracted: 'Championships', referenceId: 'lob-id' },
        fund: { extracted: 'General', referenceId: 'fund-id' },
        spendCategory: { extracted: 'Services', name: 'Services', referenceId: 'spend-id' },
      },
    });
    const event = {
      data: [{
        ...attachmentRequest('new-invoices/req-1/invoice.pdf'),
        emailContext,
      }]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    expect(invoiceEnrichment.enrichInvoiceFromAttachments).toHaveBeenCalledTimes(1);
    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][4]).toEqual(emailContext);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][2]).toBe('Invoice attached');
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toBeUndefined();

    expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.supplierWID).toBe('supplier-wid-1');
    expect(submitArgs.companyWID).toBe('Default_OCR_Company');
    expect(submitArgs.companyReferenceType).toBe('Company_Reference_ID');
    expect(submitArgs.attachments).toEqual([{
      fileName: 'invoice.pdf',
      contentType: 'application/pdf',
      base64Content: Buffer.from('fake-pdf-content').toString('base64')
    }]);
    expect(submitArgs.assigneeWID).toBeUndefined();

    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-412727',
        attachment: {
          fileName: 'invoice.pdf',
          contentType: 'application/pdf',
          sizeBytes: Buffer.byteLength('fake-pdf-content'),
          includedInline: true,
        }
      })
    );
  });

  it('snapshots the created invoice for scoring from the read-back create already did', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines, database } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    workday.submitNewSupplierInvoice.mockResolvedValueOnce({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [],
      createdInvoice: {
        Invoice_Number: 'SUPIN-412727',
        Supplier_Reference: { ID: [{ $attributes: { type: 'Supplier_ID' }, $value: 'S-1' }] },
        Control_Amount_Total: '100',
      },
    });

    await processor({ data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: 'conv-1' }] } as any);

    const db = await database.getDatabaseConnection();
    const insert = db.query.mock.calls.find(([sql]: [string]) => sql.includes('INSERT INTO agent_invoice_snapshots'));
    expect(insert).toBeDefined();
    const params = insert[1];
    expect(params[0]).toBe('new-invoice-wid');
    expect(params[1]).toBe('create');
    expect(params[2]).toBe('SUPIN-412727');
    expect(JSON.parse(params[3])).toEqual({ supplier: 'Supplier_ID=S-1', controlTotal: 100, lines: [] });
    expect(params[4]).toBe('conv-1');
    expect(JSON.parse(params[5])).toEqual(['new-invoices/req-1/invoice.pdf']);
    expect(params[8]).toBe('off');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.not.objectContaining({ snapshotSync: 'failed' }),
    );
  });

  it('still reports the created invoice when the scoring snapshot cannot be saved', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines, database } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    workday.submitNewSupplierInvoice.mockResolvedValueOnce({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [],
      createdInvoice: { Invoice_Number: 'SUPIN-412727' },
    });
    const db = await database.getDatabaseConnection();
    db.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO agent_invoice_snapshots')) throw new Error('db down');
      return [];
    });

    await expect(processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any)).resolves.not.toThrow();

    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({ invoiceWID: 'new-invoice-wid', snapshotSync: 'failed' }),
    );
    db.query.mockReset();
    db.query.mockResolvedValue([]);
  });

  describe('Word and Excel attachments', () => {
    const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    async function workbookBuffer(): Promise<Buffer> {
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Hours').addRow(['Golfer', 'Hours']);
      return Buffer.from(await workbook.xlsx.writeBuffer());
    }

    it('attaches an Excel upload to Workday as the original file and hands enrichment the same bytes', async () => {
      const { processor, workday, s3, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const original = await workbookBuffer();
      s3.getBinaryFromS3.mockResolvedValue(original);

      await processor({
        data: [{ s3Key: 'new-invoices/req-xlsx/1-Timesheet.xlsx', fileName: 'Timesheet.xlsx', contentType: xlsxType }],
      } as any);

      const enrichmentAttachments = invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][1];
      expect(enrichmentAttachments[0]).toMatchObject({ fileName: 'Timesheet.xlsx', contentType: xlsxType });
      expect(enrichmentAttachments[0].buffer).toBe(original);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.attachments).toEqual([{
        fileName: 'Timesheet.xlsx',
        contentType: xlsxType,
        base64Content: original.toString('base64'),
      }]);
    });

    it('creates the invoice from a reimbursement workbook that has blank merged cells', async () => {
      const { processor, workday, s3, invoiceEnrichment, invoiceLines, reimbursementPacket } = freshRequire();
      reimbursementPacket.readReimbursementPacket.mockResolvedValue(undefined);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Reimbursement');
      sheet.getCell('A1').value = 'Hotel - Courtyard Marriott - 10/29 - 11/2';
      sheet.getCell('B1').value = 1000;
      sheet.getCell('A3').value = 'Notes';
      sheet.mergeCells('B3:E5');
      const original = Buffer.from(await workbook.xlsx.writeBuffer());
      s3.getBinaryFromS3.mockResolvedValue(original);

      await processor({
        data: [{ s3Key: 'new-invoices/req-merged/1-Vogel Reimbursement.xlsx', fileName: 'Vogel Reimbursement.xlsx', contentType: xlsxType }],
      } as any);

      expect(invoiceEnrichment.enrichInvoiceFromAttachments).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].attachments).toEqual([{
        fileName: 'Vogel Reimbursement.xlsx',
        contentType: xlsxType,
        base64Content: original.toString('base64'),
      }]);
    });

    it('stops with an error and creates nothing when the Excel invoice file is corrupt', async () => {
      const { processor, workday, s3, invoiceEnrichment } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      s3.getBinaryFromS3.mockResolvedValue(Buffer.from('not a workbook'));

      await expect(processor({
        data: [{ s3Key: 'new-invoices/req-bad-xlsx/1-Vogel Reimbursement.xlsx', fileName: 'Vogel Reimbursement.xlsx', contentType: xlsxType }],
      } as any)).rejects.toThrow('Vogel Reimbursement.xlsx could not be opened');

      expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
    });

    it('stops with an error and creates nothing when the invoice file cannot be opened', async () => {
      const { processor, workday, slack, invoiceEnrichment } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await expect(processor({
        data: [{ s3Key: 'new-invoices/req-docx/1-Invoice.docx', fileName: 'Invoice.docx', contentType: docxType }],
      } as any)).rejects.toThrow('Invoice.docx could not be opened');

      expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'error',
        expect.any(Number),
        expect.anything(),
        expect.objectContaining({ message: expect.stringContaining('Invoice.docx could not be opened') }),
      );
    });

    it('still creates the invoice when only a backup file cannot be opened and names it in Slack', async () => {
      const { processor, workday, slack, s3, clustering, invoiceEnrichment, invoiceLines, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      s3.getBinaryFromS3.mockImplementation(async (_config: unknown, key: string) =>
        key.endsWith('.docx') ? Buffer.from('not a docx') : Buffer.from('fake-pdf-content')
      );
      const invoice = { s3Key: 'new-invoices/req-1/1-invoice.pdf', fileName: 'invoice.pdf', contentType: 'application/pdf', kind: 'supplier_invoice', confidence: 0.9 };
      const backup = { s3Key: 'new-invoices/req-1/2-backup.docx', fileName: 'backup.docx', contentType: docxType, kind: 'supporting', confidence: 0 };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoice, backup],
        clustering: { clusters: [{ primary: invoice, supporting: [backup], fallback: false }], unrelated: [] },
      });

      await processor({ data: [{ conversationId: '1234567890', attachments: [invoice, backup] }] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['invoice.pdf', 'backup.docx']);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ unreadableAttachments: ['backup.docx'] }),
      );
    });
  });

  it('attaches the conversation transcript without sending it to enrichment', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    const transcriptName = 'pga_corp_accounts_payable_2026_09_21_215476033237026.pdf';

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-transcript/invoice.pdf'),
        conversationPdf: {
          s3Key: 'new-invoices/req-transcript/pga_corp_accounts_payable_2026_09_21_215476033237026.pdf',
          fileName: transcriptName,
        },
      }],
    } as any);

    const enrichmentAttachments = invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][1];
    expect(enrichmentAttachments).toHaveLength(1);
    expect(enrichmentAttachments[0].fileName).toBe('invoice.pdf');

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.attachments).toEqual([
      {
        fileName: 'invoice.pdf',
        contentType: 'application/pdf',
        base64Content: Buffer.from('fake-pdf-content').toString('base64'),
      },
      {
        fileName: transcriptName,
        contentType: 'application/pdf',
        base64Content: Buffer.from('fake-pdf-content').toString('base64'),
      },
    ]);
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({ conversationTranscriptFileName: transcriptName }),
    );
  });

  it('should create one invoice for each processor record', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [
        attachmentRequest('new-invoices/req-1/invoice.pdf'),
        attachmentRequest('new-invoices/req-1/support.pdf', 'support.pdf'),
      ]
    } as any);

    expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(2);
  });

  it('concatenates Hashrocket Activity and Description into Workday line item description', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$4,960.00',
      extractedPurchaseOrderNumber: 'PO-413898',
      extractedServicePeriod: '9/7/26 - 9/13/26',
      extractedInvoiceLines: [
        {
          description: 'Project Management',
          descriptionCells: ['', 'Ryan Poland', 'Project Management', '32', '155.00', '4,960.00'],
          quantity: 32,
          unitCost: '155.00',
          totalPrice: '4,960.00',
          hasDiscount: false,
        }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockImplementation(async (extracted: typeof baseEnrichmentResult.extractedInvoiceLines) => ({
      lines: [{
        lineOrder: 1,
        description: extracted[0].description,
        memo: 'Project management services for Ryan Poland',
        quantity: 32,
        unitCost: 155,
        extendedAmount: 4960,
      }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map(),
    }));

    await processor({
      data: [attachmentRequest('new-invoices/req-hashrocket/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0][0].description).toBe(
      'Ryan Poland - Project Management'
    );
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.finalLines[0].description).toBe('Ryan Poland - Project Management');
    expect(submitArgs.finalLines[0].memo).toBe(
      'PO-413898 Svc Prd 09/07/26 - 09/13/26 project management services for Ryan Poland'
    );
    expect(submitArgs.finalLines[0].description).not.toContain('PO-413898');
  });

  it('should exclude freight/shipping extracted lines from merge and still submit Freight_Amount', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$115.00',
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false },
        { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [attachmentRequest('new-invoices/req-freight/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
    ]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('$15.00');
  });

  it('classifies freight from the original Description column before composing row text', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$115.00',
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false },
        {
          description: 'Shipping',
          descriptionCells: ['Ryan Poland', 'Shipping'],
          quantity: 1,
          unitCost: '15.00',
          totalPrice: '15.00',
          hasDiscount: false,
        }
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [attachmentRequest('new-invoices/req-freight-cells/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false }
    ]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('$15.00');
  });

  it('should submit amount-only lines with quantity zero when the invoice has no quantity column', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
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

    await processor({
      data: [attachmentRequest('new-invoices/req-no-qty/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][6]).toBe(false);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.invoiceLineQuantityDisplayed).toBe(false);
    expect(submitArgs.finalLines[0]).toMatchObject({
      quantity: 0,
      unitCost: 0,
      extendedAmount: 1250,
    });
  });

  it('should submit amount-only lines when quantity times unit cost does not equal extended amount', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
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

    await processor({
      data: [attachmentRequest('new-invoices/req-qty-mismatch/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.invoiceLineQuantityDisplayed).toBeUndefined();
    expect(submitArgs.finalLines[0]).toMatchObject({
      quantity: 0,
      unitCost: 0,
      extendedAmount: 1105.49,
    });
  });

  it('should round the LevelBlue unit cost, keep the line total, and note the doubled line sum', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$5,500.00',
      extractedTaxAmount: '$0.00',
      extractedTaxLabel: 'Tax',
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
      data: [attachmentRequest('new-invoices/req-levelblue/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedAmountDue).toBe('$5,500.00');
    expect(submitArgs.finalLines[0]).toMatchObject({ quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500 });
    expect(submitArgs.buildNotes([])).toContain(
      'Line total review: Invoice lines total $11,000.00, but the amount due $5,500.00 less freight $0.00 and tax $0.00 is $5,500.00. Check for a duplicated or summary line, or a payment, credit, or discount applied outside the lines, before approving.'
    );
  });

  describe('SUPIN-471803 single price beside a quantity', () => {
    const participants = {
      description: 'Bank of America x Golf with Us/First Tee Programming Participant Fees',
      quantity: 9,
      unitCost: null,
      totalPrice: '$75.00',
      hasDiscount: false
    };
    const built = {
      lines: [{ lineOrder: 1, description: participants.description, quantity: 9, unitCost: 75, extendedAmount: 675 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    };

    it('books the price as the unit cost when quantity x price is the amount due', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$675.00',
        extractedInvoiceLines: [participants]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-single-price/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
        { ...participants, unitCost: '$75.00', totalPrice: '$675.00' }
      ]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines[0]).toMatchObject({ quantity: 9, unitCost: 75, extendedAmount: 675 });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line price review: "Bank of America x Golf with Us/First Tee Programming Part..." prints quantity 9 and one price of $75.00.');
      expect(notes).toContain('Qty: 9 | Total: $75.00');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([expect.stringContaining('Line price review:')]);
      expect(slackDetails.chargeCheck).toBeUndefined();
    });

    it('keeps the line total when it is the amount due', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$75.00',
        extractedInvoiceLines: [participants]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-single-price-total/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([participants]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Line price review');
    });

    it('keeps the amount mismatch when neither reading reconciles', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$700.00',
        extractedInvoiceLines: [participants]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-single-price-neither/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([participants]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Line price review');
    });
  });

  describe('free $0.00 row beside a priced row whose total includes tax (Mobile Kangaroo 2007056)', () => {
    const builtLine = (lineOrder: number, description: string, quantity: number, unitCost: number, extendedAmount: number) => ({
      lineOrder, description, quantity, unitCost, extendedAmount, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-30291'
    });
    const built = (lines: any[]) => ({
      lines,
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...mobileKangarooHeader,
      extractedInvoiceLines: mobileKangarooRows,
      ...overrides
    });

    it('leaves the free row off and books Display at the pre-tax subtotal', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([builtLine(1, 'Display', 1, 659, 659)]));

      await processor({ data: [attachmentRequest('new-invoices/req-free-row/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([mobileKangarooCorrectedDisplayRow]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(1);
      expect(submitArgs.finalLines[0]).toMatchObject({ description: 'Display', quantity: 1, unitCost: 659, extendedAmount: 659 });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Free rows: Row "Business Approved Free Diagnostics" was left off the invoice lines');
      expect(notes).toContain('Line price review: "Display" prints $713.37, the amount due, as its price, but the invoice prints "Before taxes" $659.00 and $54.37 of tax');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');
    });

    it('sets the pre-tax subtotal when the OCR gives Display no unit price', async () => {
      const { processor, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedInvoiceLines: [mobileKangarooFreeRow, { ...mobileKangarooDisplayRow, unitCost: null }]
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([builtLine(1, 'Display', 1, 659, 659)]));

      await processor({ data: [attachmentRequest('new-invoices/req-free-row-no-unit/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([{ ...mobileKangarooCorrectedDisplayRow, unitCost: null }]);
    });

    it('takes the tax out of the price when no pre-tax subtotal is printed', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({ extractedLineSubtotal: null }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([builtLine(1, 'Display', 1, 659, 659)]));

      await processor({ data: [attachmentRequest('new-invoices/req-free-row-no-subtotal/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([mobileKangarooCorrectedDisplayRow]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Free rows:');
      expect(notes).toContain('Line price review: "Display" prints $713.37 as its total and the invoice also prints $54.37 of tax.');
      expect(notes).not.toContain('Amount check');
    });

    it.each([
      ['a prior payment', { extractedPriorPayments: [{ label: 'Payments Received', amount: '$5.00' }] }],
      ['an email balance due', { emailBalanceDue: '$713.37' }],
    ])('keeps the printed Display price when %s is printed', async (_name, overrides) => {
      const { processor, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment(overrides));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([builtLine(1, 'Display', 1, 713.37, 713.37)]));

      await processor({ data: [attachmentRequest('new-invoices/req-free-row-settlement/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([mobileKangarooDisplayRow]);
    });

    it('leaves off a merged line that still bills nothing so it does not take PO quantity', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedInvoiceLines: [mobileKangarooCorrectedDisplayRow, { ...mobileKangarooFreeRow, unitCost: '$50.00' }],
        extractedAmountDue: '$713.37'
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([
        builtLine(1, 'Display', 1, 659, 659),
        builtLine(2, 'Business Approved Free Diagnostics', 1, 50, 0)
      ]));

      await processor({ data: [attachmentRequest('new-invoices/req-free-line/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.description)).toEqual(['Display']);
      expect(submitArgs.buildNotes([])).toContain('Free rows: Line "Business Approved Free Diagnostics" bills $0.00 as read, so it was left off the invoice lines.');
    });
  });

  describe('row printing amount, tax, and total as separate figures (SUPIN-478258)', () => {
    const built = (extendedAmount: number) => ({
      lines: [{ lineOrder: 1, description: taxInclusiveCorrectedRow.description, extendedAmount }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...taxInclusiveHeader,
      extractedInvoiceLines: [taxInclusiveRow],
      ...overrides
    });

    it('books the amount before tax and keeps the tax once as header tax', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built(1000));

      await processor({ data: [attachmentRequest('new-invoices/req-tax-inclusive-row/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([taxInclusiveCorrectedRow]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(1);
      expect(submitArgs.finalLines[0]).toMatchObject({ extendedAmount: 1000 });
      expect(submitArgs.extractedTaxAmount).toBe('82.50');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line price review: "Payment Amount - Model X100 copier" prints $1,082.50 as its total and the invoice also prints $82.50 of tax.');
      expect(notes).not.toContain('Amount check');
    });

    it('leaves a line that already prints the amount before tax alone', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({ extractedInvoiceLines: [preTaxRow] }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built(1000));

      await processor({ data: [attachmentRequest('new-invoices/req-pre-tax-row/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([preTaxRow]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Line price review');
    });
  });

  describe('SUPIN-472062 line total read as the tax-inclusive amount due', () => {
    const esign = supin472062EsignRow;
    const built = {
      lines: [{ lineOrder: 1, description: esign.description, quantity: 23, unitCost: 1.25, extendedAmount: 28.75 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    };
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...supin472062Header,
      extractedInvoiceLines: supin472062Rows,
      ...overrides
    });

    it('sets the line total to quantity x unit price so the lines and tax match the amount due', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-esign-total/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([supin472062CorrectedEsignRow]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines[0]).toMatchObject({ quantity: 23, unitCost: 1.25, extendedAmount: 28.75 });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line price review: "eSign Non 8879" prints quantity 23 at $1.25 ($28.75) but a line total of $30.65.');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([expect.stringContaining('Line price review:')]);
      expect(slackDetails.chargeCheck).toBeUndefined();
    });

    it('keeps the printed line total when a deposit or payment is printed', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedPriorPayments: [{ label: 'Payments Received', amount: '$5.00' }]
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-esign-payments/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([supin472062EsignRow]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Line price review');
    });

    it('keeps the amount mismatch when quantity x unit price does not reconcile either', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({ extractedAmountDue: '$40.00' }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-esign-neither/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([supin472062EsignRow]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Line price review');
    });
  });

  describe('state tax, city tax, and a tax refund printed beside lines (fictional)', () => {
    const built = {
      lines: cityTaxRefundRows.map((row, index) => ({ lineOrder: index + 1, description: row.description, quantity: 0, unitCost: 0, extendedAmount: Number(row.totalPrice.replace(/[$,]/g, '')) })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    };
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...cityTaxRefundHeader,
      extractedInvoiceLines: cityTaxRefundRows,
      ...overrides
    });

    it('sums the state tax, city tax, and refund into header tax and reports no amount mismatch', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-city-tax-refund/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('12.40');
      expect(submitArgs.extractedAmountDue).toBe('$172.88');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Tax Amount (from document): 12.40 ("State Sales Tax" $9.70 + "City Sales Tax" $3.12 and "State Tax Refund" -$0.42)');
      expect(notes).not.toContain('but the amount due is');
      expect(notes).not.toContain('Freight/Tax review');
      expect(notes).not.toContain('Line total review');
      expect(slack.notifyResult.mock.calls[0][3].amountMismatch).toBeUndefined();
    });

    it('reads the same tax rows when OCR lists them as totals-block rows', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedOtherCharges: null,
        extractedSummaryCharges: [cityTaxRefundCityTax, cityTaxRefundRefund],
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-city-tax-refund-summary/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('12.40');
      expect(submitArgs.buildNotes([])).not.toContain('but the amount due is');
    });

    it('keeps the line total review and names the tax rows when they do not make the invoice tie', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({ extractedAmountDue: '$175.00' }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built);

      await processor({ data: [attachmentRequest('new-invoices/req-city-tax-refund-gap/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('$9.70');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Freight/Tax review: "City Sales Tax" $3.12 and "State Tax Refund" -$0.42 were printed as tax but not added to header Tax_Amount');
      expect(notes).toContain('Line total review: Invoice lines total $160.48, but the amount due $175.00 less freight $0.00 and tax $9.70 is $165.30.');
    });
  });

  describe('SUPIN-477265 usage total printed with its tier rows and two tax rows', () => {
    const built = (rows: Array<{ description: string; extendedAmount: number }>) => ({
      lines: rows.map((row, index) => ({ lineOrder: index + 1, description: row.description, quantity: 0, unitCost: 0, extendedAmount: row.extendedAmount })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...supin477265Header,
      extractedInvoiceLines: supin477265Rows,
      ...overrides
    });

    it('books the usage once, adds both tax rows to header tax, and reconciles to the amount due', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([
        { description: 'Remaining time on Phone Numbers Activated US', extendedAmount: 1.8 },
        { description: 'Unused time on Phone Numbers Activated US', extendedAmount: -0.01 },
        { description: 'SMS Sent/Received US - Oct 21–Nov 21, 2026', extendedAmount: 157 },
      ]));

      await processor({ data: [attachmentRequest('new-invoices/req-intercom-tiers/invoice.pdf')] } as any);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      expect(candidates.map((line: { totalPrice: string }) => line.totalPrice)).toEqual(['$1.80', '-$0.01', '$0.00', '$157.00']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('10.49');
      expect(submitArgs.extractedAmountDue).toBe('$169.28');
      expect(submitArgs.finalLines.map((line: { extendedAmount: number }) => line.extendedAmount)).toEqual([1.8, -0.01, 157]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Breakdown rows review: Left off rows that break down a charge printed above them: "SMS Sent/Received US - Oct 21–Nov 21, 2026" $157.00 is already the sum of "Flat fee for next 6,001 to 7,500" $33.00');
      expect(notes).toContain('Tax Amount (from document): 10.49 ("TX STATE TAX - TEXAS (6.25% on $127.03)" $7.94 + "TX CITY TAX - FRISCO (2% on $127.03)" $2.55)');
      expect(notes).not.toContain('Line subtotal review');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('but the amount due is');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([expect.stringMatching(/^Breakdown rows review: Left off rows that break down/)]);
      expect(slackDetails.amountMismatch).toBeUndefined();
    });

    it('keeps every row and the amount check when the tier rows do not reconcile to the printed subtotal', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedLineSubtotal: { label: 'Total excluding tax', amount: '$100.00' },
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([{ description: 'Usage', extendedAmount: 315.79 }]));

      await processor({ data: [attachmentRequest('new-invoices/req-intercom-tiers-off/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(9);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).not.toContain('Breakdown rows review');
    });

    it('adds the city tax from the printed subtotal even when the lines are wrong, and still flags the lines', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment({
        extractedAmountDue: '$134,979.27',
        extractedTaxAmount: '$6,331.12',
        extractedLineSubtotal: { label: 'Subtotal', amount: '$126,622.20' },
        extractedOtherCharges: [{ label: 'TX CITY TAX - FRISCO (2% on $101,297.76)', amount: '$2,025.95' }],
        extractedInvoiceLines: [{ description: 'Seats', quantity: null, unitCost: null, totalPrice: '$194,364.00', hasDiscount: false, tableNumber: 1, sectionLabel: null }],
      }));
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(built([{ description: 'Seats', extendedAmount: 194364 }]));

      await processor({ data: [attachmentRequest('new-invoices/req-intercom-discounts/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('8357.07');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('so the printed "Subtotal" $126,622.20, freight, and tax equal the amount due. The invoice lines did not match that subtotal and are checked separately.');
      expect(notes).toContain('Line subtotal review');
    });
  });

  describe('rows that print their own discounts (fictional subscription invoice)', () => {
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')) || undefined,
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')) || 0,
        hasDiscount: line.hasDiscount,
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });
    const run = async (rows: unknown[], overrides: Record<string, unknown> = {}) => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...acmeHeader, extractedInvoiceLines: rows, ...overrides });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-acme-discounts/invoice.pdf')] } as any);
      return { ...mocks, submitArgs: mocks.workday.submitNewSupplierInvoice.mock.calls[0][1] };
    };

    it('submits rows OCR read at their discounted amounts, keeps the $0.00 row, and sums both tax rows', async () => {
      const { submitArgs, slack } = await run(acmeNetRows);

      expect(submitArgs.finalLines.map((line: { extendedAmount: number }) => line.extendedAmount)).toEqual([800, 0, 225, 200]);
      expect(submitArgs.extractedTaxAmount).toBe('101.06');
      const notes = submitArgs.buildNotes([]);
      expect(notes).not.toContain('Line discount review');
      expect(notes).not.toContain('Line subtotal review');
      expect(notes).not.toContain('but the amount due is');
      expect(slack.notifyResult.mock.calls[0][3].amountMismatch).toBeUndefined();
    });

    it('nets rows OCR left at list price beside a printed discount, and says so in the notes and in Slack', async () => {
      const { submitArgs, slack, invoiceLines } = await run(acmeListRows);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: { totalPrice: string }) => line.totalPrice)).toEqual(['800.00', '$0.00', '225.00', '$200.00']);
      expect(submitArgs.finalLines.map((line: { extendedAmount: number }) => line.extendedAmount)).toEqual([800, 0, 225, 200]);
      expect(submitArgs.extractedTaxAmount).toBe('101.06');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line discount review: Booked 2 rows at the discounted amount the invoice prints a discount on, not the list price: list $1,250.00 less discounts $225.00 is $1,025.00.');
      expect(notes).not.toContain('Line subtotal review');
      expect(notes).not.toContain('but the amount due is');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([expect.stringMatching(/^Line discount review: Booked 2 rows/)]);
      expect(slackDetails.amountMismatch).toBeUndefined();
    });

    it('still flags the invoice when OCR gave no discount to net the list-priced rows with, and still sums both tax rows', async () => {
      const { submitArgs, slack } = await run(acmeListRows.map(row => ({ ...row, lineDiscount: null })));

      expect(submitArgs.finalLines.map((line: { extendedAmount: number }) => line.extendedAmount)).toEqual([1000, 0, 250, 200]);
      expect(submitArgs.extractedTaxAmount).toBe('101.06');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line subtotal review: The extracted lines total $1,450.00, but the document prints $1,225.00 as "Subtotal".');
      expect(notes).not.toContain('Line discount review');
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual(expect.arrayContaining([expect.stringMatching(/^Line subtotal review/)]));
    });

    it('does not net rows whose discounted amounts miss the printed subtotal', async () => {
      const { submitArgs } = await run(acmeListRows, { extractedLineSubtotal: { label: 'Subtotal', amount: '$1,300.00' } });

      expect(submitArgs.finalLines.map((line: { extendedAmount: number }) => line.extendedAmount)).toEqual([1000, 0, 250, 200]);
      expect(submitArgs.buildNotes([])).not.toContain('Line discount review');
    });

    it('books a discount printed only in the totals block as a negative line, with no row discounts to net', async () => {
      const rows = [
        { description: 'Platform Seats (Pro)', descriptionCells: null, quantity: 10, unitCost: '$100.00', totalPrice: '$1,000.00', hasDiscount: false, lineDiscount: null, tableNumber: 1, sectionLabel: null },
        { description: 'Support Add-on', descriptionCells: null, quantity: 1, unitCost: '$200.00', totalPrice: '$200.00', hasDiscount: false, lineDiscount: null, tableNumber: 1, sectionLabel: null },
      ];
      const { submitArgs } = await run(rows, {
        extractedAmountDue: '$1,100.00',
        extractedTaxAmount: null,
        extractedTaxLabel: null,
        extractedOtherCharges: null,
        extractedLineSubtotal: { label: 'Subtotal', amount: '$1,200.00' },
        extractedSummaryCharges: [{ label: 'Discount', amount: '-$100.00' }],
      });

      expect(submitArgs.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]))
        .toEqual([['Platform Seats (Pro)', 1000], ['Support Add-on', 200], ['Discount', -100]]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Added "Discount" -$100.00 from the invoice totals as an invoice line');
      expect(notes).not.toContain('Line discount review');
    });
  });

  describe('a supplier summary that bills more than the rows itemize (fictional staging invoice)', () => {
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')) || undefined,
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')) || 0,
        hasDiscount: line.hasDiscount,
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });
    const run = async (overrides: Record<string, unknown> = {}) => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...acmeStagingHeader, extractedInvoiceLines: acmeStagingRows, ...overrides });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-acme-staging-summary/invoice.pdf')] } as any);
      return { ...mocks, submitArgs: mocks.workday.submitNewSupplierInvoice.mock.calls[0][1] };
    };
    const submitted = (submitArgs: any) => submitArgs.finalLines.map((line: { description: string; extendedAmount: number }) => [line.description, line.extendedAmount]);

    it('leaves the rate-only row and the unitemized amount off, books the printed discount, and flags both for AP', async () => {
      const { submitArgs, invoiceLines, slack } = await run();

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: { description: string }) => line.description)).not.toContain('Project Coordinator');
      expect(submitted(submitArgs)).toEqual([
        ['Lead Technician', 4000], ['Audio Engineer', 2800], ['Stagehand', 3000],
        ['LED Wall Panels', 3000], ['Line Array Speakers', 2000], ['Wireless Microphones', 600],
        ['Discount', -1500],
      ]);
      expect(submitArgs.unitemizedSummaryCents).toBe(140000);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Rate-only rows: Row "Project Coordinator" ($500.00) prints a rate but no amount');
      expect(notes).toContain('Supplier summary review: The supplier\'s summary bills Labor $9,800.00 and Equipment $7,000.00 ($16,800.00), but the rows printed on the invoice add up to $15,400.00, so $1,400.00 is not itemized on any row.');
      expect(notes).toContain('Confirm the $1,400.00 with the supplier before approving.');
      expect(notes).toContain('Added "Discount" -$1,500.00 from the invoice totals as an invoice line.');
      expect(notes).not.toContain('Line subtotal review');
      expect(notes).not.toContain('Line total review');
      const lineReview = slack.notifyResult.mock.calls[0][3].lineReview;
      expect(lineReview).toEqual(expect.arrayContaining([
        expect.stringMatching(/^Supplier summary review: The supplier's summary bills/),
        expect.stringMatching(/^Rate-only rows review: Row "Project Coordinator"/),
      ]));
      expect(lineReview.join(' ')).not.toMatch(/Line subtotal review|Line total review/);
    });

    it('keeps the tie-out off when an hours-only row is printed beside the priced rows', async () => {
      const hoursOnly = { description: 'Setup crew hours', descriptionCells: null, quantity: 3, unitCost: null, totalPrice: null, hasDiscount: null, lineDiscount: null, tableNumber: 1, sectionLabel: null };
      const { submitArgs } = await run({ extractedInvoiceLines: [hoursOnly, ...acmeStagingRows] });

      expect(submitArgs.unitemizedSummaryCents).toBeUndefined();
      expect(submitted(submitArgs).map(([description]: [string]) => description)).not.toContain('Discount');
      expect(submitArgs.buildNotes([])).not.toContain('Supplier summary review');
    });

    it('hands submit the unitemized amount so the amount check can point at it', async () => {
      const { submitArgs } = await run();

      expect(submitArgs.extractedAmountDue).toBe('$16,600.00');
      expect(submitArgs.unitemizedSummaryCents).toBe(140000);
    });

    it('keeps today\'s behavior, row and discount included, when no summary categories were read', async () => {
      const { submitArgs, slack } = await run({ extractedSummaryCategories: null });

      expect(submitArgs.unitemizedSummaryCents).toBeUndefined();
      expect(submitted(submitArgs).map(([description]: [string]) => description)).not.toContain('Discount');
      const notes = submitArgs.buildNotes([]);
      expect(notes).not.toContain('Supplier summary review');
      expect(slack.notifyResult.mock.calls[0][3].lineReview.join(' ')).not.toContain('Supplier summary review');
    });

    it('does not flag a summary that the rows already itemize', async () => {
      const { submitArgs } = await run({
        extractedSummaryCategories: [{ label: 'Labor', amount: '$9,800.00' }, { label: 'Equipment', amount: '$5,600.00' }],
        extractedAmountDue: '$15,200.00',
        extractedSummaryCharges: [{ label: 'Discount', amount: '$1,500.00' }],
      });

      expect(submitArgs.unitemizedSummaryCents).toBeUndefined();
      expect(submitArgs.buildNotes([])).not.toContain('Supplier summary review');
    });
  });

  it('should not add a line total review note when lines match the amount due', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$5,500.00',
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
      data: [attachmentRequest('new-invoices/req-levelblue-single/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.buildNotes([])).not.toContain('Line total review');
  });

  it('should drop the LevelBlue table that repeats the charge and keep the Sep\'26 row (SUPIN-465991)', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
    const monthly = { description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', hasDiscount: null, tableNumber: 2 };
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$5,500.00',
      extractedTaxAmount: '$0.00',
      extractedTaxLabel: 'Tax',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        { description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', hasDiscount: null, tableNumber: 1 },
        monthly,
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: monthly.description, quantity: 1, unitCost: 5500, extendedAmount: 5500 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-levelblue-repeat/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([monthly]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.finalLines).toHaveLength(1);
    const notes = submitArgs.buildNotes([]);
    expect(notes).toContain(
      'Repeated line review: Removed line "PSO-RISK-ADVISORY - Consultant" ($5,500.00) because table 1 repeats the charges in table 2: each table totals $5,500.00, the amount due less freight and tax. Kept table 2 because its lines state the service period.'
    );
    expect(notes).not.toContain('Line total review');
    expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual([
      expect.stringMatching(/^Repeated line review: Removed line "PSO-RISK-ADVISORY - Consultant"/),
    ]);
  });

  describe('a one-row timekeeper summary tied with the service row', () => {
    const serviceRow = { description: 'Fixed Fee: Annual compliance filing fee (December - November)', quantity: 1, unitCost: '$4,200.00', totalPrice: '$4,200.00', hasDiscount: false, tableNumber: 1 };
    const timekeeperRow = { description: 'Alex Rivera - Managing Partner', quantity: 1, unitCost: '$4,200.00', totalPrice: '$4,200.00', hasDiscount: false, tableNumber: 2 };
    const mergedService = { lineOrder: 1, description: serviceRow.description, quantity: 1, unitCost: 4200, extendedAmount: 4200 };

    function arrange(extractedInvoiceLines: unknown[]) {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$4,200.00',
        extractedLineSubtotal: { label: 'Services Subtotal', amount: '$4,200.00' },
        invoiceLineQuantityDisplayed: true,
        extractedInvoiceLines,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [mergedService],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });
      return mocks;
    }

    it('submits the service row, drops the timekeeper row, and names it in the Workday note', async () => {
      const { processor, workday, invoiceLines, slack } = arrange([serviceRow, timekeeperRow]);

      await processor({ data: [attachmentRequest('new-invoices/req-legal-tie/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([serviceRow]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(
        'Repeated line review: Removed line "Alex Rivera - Managing Partner" ($4,200.00) because table 2 repeats the charges in table 1: each table totals $4,200.00, the amount due less freight and tax. Kept table 1 because table 2 is a timekeeper summary (each row is a timekeeper name and title) that bills the same amounts as the lines that describe the work.'
      );
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual([
        expect.stringMatching(/^Repeated line review: Removed line "Alex Rivera - Managing Partner"/),
      ]);
    });

    it('keeps both rows and warns AP when neither row is clearly the timekeeper summary', async () => {
      const plain = { ...timekeeperRow, description: 'Annual Compliance Retainer' };
      const { processor, workday, invoiceLines } = arrange([serviceRow, plain]);

      await processor({ data: [attachmentRequest('new-invoices/req-legal-tie-unclear/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([serviceRow, plain]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Repeated line review');
    });
  });

  describe('SUPIN-471364 timekeeper summary beside the time entries', () => {
    const summaryRows = [
      { description: 'Deutsch, Ben', quantity: 0.9, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 1 },
      { description: 'Oram, Jon', quantity: 0.3, unitCost: '2,525.00', totalPrice: null, hasDiscount: false, tableNumber: 1 },
    ];
    const entryRows = [
      { description: '09/09/26 - Deutsch, Ben - Update meeting.', quantity: 0.4, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
      { description: '09/09/26 - Oram, Jon - Conf call with working group', quantity: 0.3, unitCost: '2,525.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
      { description: '09/15/26 - Deutsch, Ben - Review of partner add-on deck.', quantity: 0.5, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
    ];
    const mergedEntries = [
      { lineOrder: 1, description: entryRows[0].description, quantity: 0.4, unitCost: 1828, extendedAmount: 731.2 },
      { lineOrder: 2, description: entryRows[1].description, quantity: 0.3, unitCost: 2525, extendedAmount: 757.5 },
      { lineOrder: 3, description: entryRows[2].description, quantity: 0.5, unitCost: 1828, extendedAmount: 914 },
    ];

    function arrange(extractedInvoiceLines: unknown[], extractedLineSubtotal = { label: 'Total Legal Fees', amount: '$2,402.70' }) {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$2,402.70',
        extractedLineSubtotal,
        invoiceLineQuantityDisplayed: true,
        extractedInvoiceLines,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: mergedEntries,
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });
      return mocks;
    }

    it('submits only the dated time entries and explains the removed summary rows', async () => {
      const { processor, workday, invoiceLines, slack } = arrange([...summaryRows, ...entryRows]);

      await processor({ data: [attachmentRequest('new-invoices/req-law-firm/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(entryRows);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(
        'Repeated line review: Removed lines "Deutsch, Ben" ($1,645.20), "Oram, Jon" ($757.50) because table 1 repeats the charges in table 2: each table totals $2,402.70, the amount due less freight and tax. Kept table 2 because its lines state the service period.'
      );
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual([
        expect.stringMatching(/^Repeated line review: Removed lines "Deutsch, Ben"/),
      ]);
    });

    it('keeps the undated time entries on the same hours at the same rates', async () => {
      const undated = entryRows.map(row => ({ ...row, description: row.description.replace(/^\d\d\/\d\d\/\d\d - /, '') }));
      const { processor, workday, invoiceLines } = arrange([...summaryRows, ...undated]);

      await processor({ data: [attachmentRequest('new-invoices/req-law-firm-undated/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(undated);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(
        'Kept table 2 because its rows itemize the same hours at the same rates as table 1.'
      );
    });

    it.each([
      ['dated', (row: { description: string }) => row],
      ['undated', (row: { description: string }) => ({ ...row, description: row.description.replace(/^\d\d\/\d\d\/\d\d - /, '') })],
    ])('keeps every line and warns AP when the printed line total disagrees with %s time entries', async (_label, toEntry) => {
      const entries = entryRows.map(toEntry);
      const { processor, workday, invoiceLines } = arrange(
        [...summaryRows, ...entries],
        { label: 'Total Legal Fees', amount: '$4,805.40' }
      );
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [...mergedEntries, { lineOrder: 4, description: 'Deutsch, Ben', quantity: 0.9, unitCost: 1828, extendedAmount: 1645.2 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });

      await processor({ data: [attachmentRequest('new-invoices/req-law-firm-subtotal/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([...summaryRows, ...entries]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).not.toContain('Repeated line review');
      expect(notes).toContain('Line total review:');
    });

    it('submits only the priced summary when the time entries print no rate or amount', async () => {
      const unpriced = entryRows.map(row => ({ ...row, unitCost: null, totalPrice: null }));
      const { processor, workday, invoiceLines } = arrange([...summaryRows, ...unpriced]);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: 'Deutsch, Ben', quantity: 0.9, unitCost: 1828, extendedAmount: 1645.2 },
          { lineOrder: 2, description: 'Oram, Jon', quantity: 0.3, unitCost: 2525, extendedAmount: 757.5 },
        ],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });

      await processor({ data: [attachmentRequest('new-invoices/req-law-firm-unpriced/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(summaryRows);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Repeated line review');
    });
  });

  it('should keep both LevelBlue tables when extraction dropped a row without an amount', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const consultantRow = { description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', hasDiscount: null, tableNumber: 1 };
    const monthly = { description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', hasDiscount: null, tableNumber: 2 };
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$5,500.00',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: [
        consultantRow,
        { description: 'Travel', quantity: null, unitCost: null, totalPrice: null, hasDiscount: null, tableNumber: 1 },
        monthly,
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: consultantRow.description, quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500 },
        { lineOrder: 2, description: monthly.description, quantity: 1, unitCost: 5500, extendedAmount: 5500 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-levelblue-dropped-row/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([consultantRow, monthly]);
    const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
    expect(notes).not.toContain('Repeated line review');
    expect(notes).toContain('Line total review: Invoice lines total $11,000.00');
  });

  it('should keep every line of a valid multi-line invoice from one table', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
    const extracted = [
      { description: 'Router', quantity: 2, unitCost: '250.00', totalPrice: '500.00', hasDiscount: null, tableNumber: 1 },
      { description: 'Install', quantity: 1, unitCost: '100.00', totalPrice: '100.00', hasDiscount: null, tableNumber: 1 },
    ];
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$600.00',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: extracted,
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Router', quantity: 2, unitCost: 250, extendedAmount: 500 },
        { lineOrder: 2, description: 'Install', quantity: 1, unitCost: 100, extendedAmount: 100 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-multi-line/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(extracted);
    const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
    expect(notes).not.toContain('Repeated line review');
    expect(notes).not.toContain('Line total review');
    expect(slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('lineReview');
  });

  it('should create the invoice with every line and flag AP when the line total cannot be reconciled', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
    const extracted = [
      { description: 'Consulting', quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', hasDiscount: null, tableNumber: 1 },
      { description: 'Out-of-scope work', quantity: 1, unitCost: '1,250.00', totalPrice: '1,250.00', hasDiscount: null, tableNumber: 2 },
    ];
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$5,000.00',
      invoiceLineQuantityDisplayed: true,
      extractedInvoiceLines: extracted,
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Consulting', quantity: 1, unitCost: 5500, extendedAmount: 5500 },
        { lineOrder: 2, description: 'Out-of-scope work', quantity: 1, unitCost: 1250, extendedAmount: 1250 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-unreconciled/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(extracted);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.finalLines).toHaveLength(2);
    const notes = submitArgs.buildNotes([]);
    expect(notes).not.toContain('Repeated line review');
    expect(notes).toContain('Line total review: Invoice lines total $6,750.00, but the amount due $5,000.00');
    expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual([
      expect.stringMatching(/^Line total review: Invoice lines total \$6,750\.00/),
    ]);
  });

  it('submits a freight-only invoice as a coded freight line with no header freight', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const shipping = { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false };
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$15.00',
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [shipping]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15, spendCategoryId: 'SC-Freight' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-freight-only/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(1);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([shipping]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('$15.00');
    expect(submitArgs.freightAsLines).toBe(true);
    expect(submitArgs.finalLines).toEqual([
      expect.objectContaining({ description: 'Shipping', extendedAmount: 15 })
    ]);
  });

  it('withholds an unparseable extracted freight instead of submitting the freight row as the line', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const shipping = { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false };
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$15.00',
      extractedFreightAmount: 'n/a',
      extractedInvoiceLines: [shipping]
    });
    invoiceLines.buildFinalInvoiceLines
      .mockResolvedValueOnce({ lines: [], appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }, relatedLobByCostCenter: new Map() })
      .mockResolvedValueOnce({
        lines: [{ lineOrder: 1, description: 'Invoice', quantity: 1, unitCost: 15, extendedAmount: 15 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map()
      });

    await processor({
      data: [attachmentRequest('new-invoices/req-freight-na/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.freightAsLines).toBe(false);
    expect(submitArgs.extractedFreightAmount).toBeUndefined();
    expect(submitArgs.buildNotes([])).toContain('Freight/Tax review');
  });

  it('submits header-only freight as a synthesized freight line when no rows were extracted', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$4,595.00',
      extractedFreightAmount: '$4,595.00',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: null
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Freight', quantity: null, unitCost: null, extendedAmount: 4595 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-freight-header-only/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      { description: 'Freight', quantity: null, unitCost: null, totalPrice: '4595', hasDiscount: null }
    ]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('$4,595.00');
    expect(submitArgs.freightAsLines).toBe(true);
  });

  describe('header freight already on an invoice line', () => {
    const myFreightWorldEnrichment = {
      ...baseEnrichmentResult,
      extractedAmountDue: '$4,595.00',
      extractedSuppliersInvoiceNumber: 'FRN52118INV2',
      extractedFreightAmount: '$4,595.00',
      extractedTaxAmount: null,
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: null, totalPrice: '$4595.00', hasDiscount: null }
      ]
    };
    const carrierLine = {
      lines: [{ lineOrder: 1, description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: 0, extendedAmount: 4595, spendCategoryId: 'SC-Freight' }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map()
    };
    const allFreightNote = 'All-freight invoice: freight $4,595.00 submitted as an invoice line so it carries the line coding; header Freight_Amount is not set.';

    it('submits the MyFreightWorld carrier invoice (SUPIN-465729) as one coded freight line with no header freight', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(myFreightWorldEnrichment);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(carrierLine);

      await processor({
        data: [attachmentRequest('new-invoices/req-myfreightworld/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(1);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual(myFreightWorldEnrichment.extractedInvoiceLines);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedAmountDue).toBe('$4,595.00');
      expect(submitArgs.extractedFreightAmount).toBe('$4,595.00');
      expect(submitArgs.freightAsLines).toBe(true);
      expect(submitArgs.finalLines).toEqual([
        expect.objectContaining({ description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', extendedAmount: 4595 })
      ]);
      expect(submitArgs.buildNotes([])).toContain(`Amount check: ${allFreightNote}`);
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([allFreightNote]);
    });

    it('rebuilds the coded freight line without the PO when the PO merge returns none', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(myFreightWorldEnrichment);
      invoiceLines.buildFinalInvoiceLines
        .mockResolvedValueOnce({ lines: [], appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }, relatedLobByCostCenter: new Map() })
        .mockResolvedValueOnce(carrierLine);

      await processor({
        data: [attachmentRequest('new-invoices/req-myfreightworld-empty-merge/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][0]).toEqual(myFreightWorldEnrichment.extractedInvoiceLines);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][1]).toBeUndefined();
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.freightAsLines).toBe(true);
      expect(submitArgs.finalLines).toEqual([
        expect.objectContaining({ description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', extendedAmount: 4595 })
      ]);
    });

    it('drops the freight-as-line sentence when submit reports the header-freight fallback', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(myFreightWorldEnrichment);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(carrierLine);

      await processor({
        data: [attachmentRequest('new-invoices/req-myfreightworld-fallback/invoice.pdf')]
      } as any);

      const fallback = {
        field: 'chargeReconciliation',
        label: 'Freight could not be submitted as the invoice line after merge, so it was submitted as header Freight_Amount.',
      };
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([fallback]);
      expect(notes).toContain(`Amount check: ${fallback.label}`);
      expect(notes).not.toContain(allFreightNote);
    });

    it('keeps an unrecognized single carrier line that equals header freight as the freight line', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      const linehaul = { description: 'PRO 52118 - Linehaul - 42,000 lbs', quantity: 0, unitCost: null, totalPrice: '$4595.00', hasDiscount: null };
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...myFreightWorldEnrichment,
        extractedInvoiceLines: [linehaul]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        ...carrierLine,
        lines: [{ ...carrierLine.lines[0], description: linehaul.description }]
      });

      await processor({
        data: [attachmentRequest('new-invoices/req-linehaul/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([linehaul]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedFreightAmount).toBe('$4,595.00');
      expect(submitArgs.freightAsLines).toBe(true);
      expect(submitArgs.buildNotes([])).toContain(
        'Header freight equals the only line ($4,595.00), so header Freight_Amount is not set. Check the extracted freight.'
      );
      expect(submitArgs.buildNotes([])).not.toContain('Removed invoice line');
      expect(submitArgs.buildNotes([])).not.toContain('Line total review');
    });

    it('keeps header freight and drops a tax row that repeats header tax on a goods invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$121.00',
        extractedFreightAmount: '$15.00',
        extractedTaxAmount: '$6.00',
        extractedInvoiceLines: [
          { description: 'Widgets', quantity: 2, unitCost: '50.00', totalPrice: '100.00', hasDiscount: false },
          { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false },
          { description: 'Sales Tax', quantity: null, unitCost: null, totalPrice: '6.00', hasDiscount: false }
        ]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [attachmentRequest('new-invoices/req-mixed-duplicate/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((l: { description: string }) => l.description))
        .toEqual(['Widgets']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedFreightAmount).toBe('$15.00');
      expect(submitArgs.extractedTaxAmount).toBe('$6.00');
      expect(submitArgs.freightAsLines).toBe(false);
      const removal = 'Removed invoice line "Sales Tax" ($6.00): that amount is already on the header Tax_Amount.';
      expect(submitArgs.buildNotes([])).toContain(`Amount check: ${removal}`);
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([removal]);
    });

    it('reports the submit-time amount check under Amount check instead of fallbacks', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      const mismatch = 'Lines $4,695.00 + freight $4,595.00 + tax $0.00 = $9,290.00, but the amount due is $4,695.00. Review lines and header charges.';
      const amountCheck = { field: 'chargeReconciliation', label: mismatch };
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$4,695.00',
        extractedFreightAmount: '$4,595.00',
        extractedInvoiceLines: [
          { description: 'Widgets', quantity: 1, unitCost: '4595.00', totalPrice: '4595.00', hasDiscount: false },
          { description: 'Gadgets', quantity: 1, unitCost: '100.00', totalPrice: '100.00', hasDiscount: false }
        ]
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      workday.submitNewSupplierInvoice.mockResolvedValueOnce({
        success: true, invoiceWID: 'new-invoice-wid', invoiceNumber: 'SUPIN-412727', appliedFallbacks: [amountCheck]
      });

      await processor({
        data: [attachmentRequest('new-invoices/req-unreconciled/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((l: { description: string }) => l.description))
        .toEqual(['Widgets', 'Gadgets']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedFreightAmount).toBe('$4,595.00');
      expect(submitArgs.buildNotes([])).not.toContain('Amount check');
      const notes = submitArgs.buildNotes([amountCheck]);
      expect(notes).toContain(`Amount check: ${mismatch}`);
      expect(notes).not.toContain('Fallback values applied');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.chargeCheck).toEqual([mismatch]);
      expect(slackDetails.appliedFallbacks).toEqual([]);
    });
  });

  it('should synthesize a merchandise remainder on create when shipping is the only extracted line and amount due is larger', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$115.00',
      extractedFreightAmount: '$15.00',
      extractedInvoiceLines: [
        { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines
      .mockResolvedValueOnce({
        lines: [],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false }
      })
      .mockResolvedValueOnce({
        lines: [{ lineOrder: 1, description: 'Office supplies', quantity: 1, unitCost: 100 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false }
      });

    await processor({
      data: [attachmentRequest('new-invoices/req-freight-remainder/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([]);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][0]).toEqual([{
      description: 'Invoice',
      quantity: 1,
      unitCost: '100',
      totalPrice: '100',
      hasDiscount: null,
    }]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('$15.00');
    expect(submitArgs.finalLines).toEqual([
      expect.objectContaining({ lineOrder: 1, description: 'Office supplies', quantity: 1, unitCost: 100 })
    ]);
  });

  describe('SUPIN-467011 printed environmental charge', () => {
    const incidentLines = [
      { description: 'KING tickets', quantity: null, unitCost: '180.50', totalPrice: '180.50', hasDiscount: false },
      { description: 'KARLESKNT tickets', quantity: null, unitCost: '162.00', totalPrice: '162.00', hasDiscount: false },
    ];
    const incidentFinalLines = {
      lines: [
        { lineOrder: 1, description: 'KING tickets', quantity: 0, unitCost: 0, extendedAmount: 180.5 },
        { lineOrder: 2, description: 'KARLESKNT tickets', quantity: 0, unitCost: 0, extendedAmount: 162 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    };
    const incident = {
      extractedAmountDue: '$387.76',
      extractedTaxAmount: '$28.26',
      extractedTaxLabel: 'Sales Tax',
      extractedInvoiceLines: incidentLines,
    };

    it('adds the EnvChg Tax row to header tax so lines + freight + tax equal the amount due', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...incident,
        extractedOtherCharges: [{ label: 'EnvChg Tax', amount: '$17.00' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(incidentFinalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-envchg/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('45.26');
      expect(submitArgs.taxCleared).toBe(false);
      expect(submitArgs.extractedAmountDue).toBe('$387.76');
      const added = 'Added "EnvChg Tax" $17.00 to header Tax_Amount so lines, freight, and tax equal the amount due.';
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Tax Amount (from document): 45.26 ("Sales Tax" $28.26 + "EnvChg Tax" $17.00)');
      expect(notes).toContain(`Amount check: ${added}`);
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('but the amount due is');
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([added]);
      expect(slack.notifyResult.mock.calls[0][3].amountMismatch).toBeUndefined();
    });

    it('keeps tax at 28.26 and flags the $17.00 gap when no charge explains it', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      const mismatch = 'Lines $342.50 + freight $0.00 + tax $28.26 = $370.76, but the amount due is $387.76. Review lines and header charges.';
      const amountCheck = { field: 'chargeReconciliation', label: mismatch };
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...incident, extractedOtherCharges: null });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(incidentFinalLines);
      workday.submitNewSupplierInvoice.mockResolvedValueOnce({
        success: true, invoiceWID: 'new-invoice-wid', invoiceNumber: 'SUPIN-467011', appliedFallbacks: [amountCheck]
      });

      await processor({ data: [attachmentRequest('new-invoices/req-envchg-missing/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('$28.26');
      const notes = submitArgs.buildNotes([amountCheck]);
      expect(notes.startsWith(`Amount check: ${mismatch}`)).toBe(true);
      expect(notes.match(/Amount check:/g)).toHaveLength(1);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.chargeCheck).toEqual([mismatch]);
      expect(slackDetails.amountMismatch).toBe(true);
    });

    it('leaves the gap alone when the printed charge is not the missing amount', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...incident,
        extractedOtherCharges: [{ label: 'EnvChg Tax', amount: '$17.13' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(incidentFinalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-envchg-rate/invoice.pdf')] } as any);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].extractedTaxAmount).toBe('$28.26');
    });
  });

  describe('printed tax rate with no printed tax amount (fictional)', () => {
    const { supin477515Header, supin477515Rows, supin477515Tax, supin477515Detail } = require('./fixtures/supin_477515.js');
    const finalLines = {
      lines: [
        { lineOrder: 1, description: 'Assorted frozen pops with toppings', quantity: 120, unitCost: 3.5, extendedAmount: 420 },
        { lineOrder: 2, description: 'Setup and serving fees', quantity: 1, unitCost: 140, extendedAmount: 140 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    };

    it('books the tax from the printed rate as header Tax_Amount, with a note and no amount mismatch', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin477515Header,
        extractedInvoiceLines: supin477515Rows,
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(finalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-rate-tax/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe(supin477515Tax);
      expect(submitArgs.taxCleared).toBe(false);
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([420, 140]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(`Tax Amount (computed from printed rate): ${supin477515Tax} (${supin477515Detail})`);
      expect(notes).toContain(`Amount check: ${supin477515Detail}, so lines, freight, and tax equal the amount due.`);
      expect(notes).not.toContain('Tax Amount (from document)');
      expect(notes).not.toContain('but the amount due is');
      expect(notes).not.toContain('Line total review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.amountMismatch).toBeUndefined();
      expect(slackDetails.extracted.taxAmount).toBe(supin477515Tax);
      expect(slackDetails.extracted.taxComputedFromRate).toBe(true);
    });

    it('keeps the amount mismatch when the printed rate does not explain the gap', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin477515Header,
        extractedTaxRate: '6%',
        extractedInvoiceLines: supin477515Rows,
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(finalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-rate-mismatch/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.buildNotes([])).not.toContain('computed from printed rate');
    });

    it('keeps a printed tax amount over the rate', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin477515Header,
        extractedTaxAmount: '$44.13',
        extractedTaxLabel: 'Sales Tax',
        extractedInvoiceLines: supin477515Rows,
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(finalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-rate-printed/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('$44.13');
      expect(submitArgs.buildNotes([])).toContain('Tax Amount (from document): $44.13');
    });
  });

  describe('payroll recharge invoice (fictional)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const mergeAsExtracted = (lines: Array<{ description: string; totalPrice: string | null }>) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: 0,
        unitCost: 0,
        extendedAmount: Number(line.totalPrice),
      })),
      appliedFallbacks,
    });
    const keptMessage = 'Kept "Taxes" $500.00 on the invoice lines instead of header Tax_Amount: header tax is only sales and use tax, and this reads as payroll or employment tax.';

    it('keeps a Taxes row read as a separate charge on the lines and header tax at $0.00', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeSiblingRows,
        extractedOtherCharges: [payrollTaxesCharge],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.finalLines.map((line: any) => [line.description, line.extendedAmount])).toEqual([
        ['Wages', 4000], ['401K', 200], ['Benefits', 300], ['Medical', 250], ['Workers Comp', 150], ['Taxes', 500],
      ]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(`Amount check: ${keptMessage}`);
      expect(notes).not.toContain('Added "Taxes"');
      expect(notes).not.toContain('but the amount due is');
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([keptMessage]);
      expect(slack.notifyResult.mock.calls[0][3].amountMismatch).toBeUndefined();
    });

    it('leaves a Taxes row the extractor already read as a line alone, with header tax at $0.00', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeRows,
        extractedOtherCharges: null,
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-line/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.finalLines).toHaveLength(6);
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck ?? []).toEqual([]);
    });

    it('clears a payroll Taxes amount the extractor read straight into the main Tax_Amount field', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        extractedTaxAmount: '$500.00',
        extractedTaxLabel: 'Taxes',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeSiblingRows,
        extractedOtherCharges: null,
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-main-tax/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.finalLines.map((line: any) => [line.description, line.extendedAmount])).toEqual([
        ['Wages', 4000], ['401K', 200], ['Benefits', 300], ['Medical', 250], ['Workers Comp', 150], ['Taxes', 500],
      ]);
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([keptMessage]);
    });

    it('moves a payroll charge onto the lines as an ordinary row when a real PO is loaded, not pinned to a tax-specific service line', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-900001',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: payrollRechargePoLine.purchaseOrderLineId, purchaseOrderDocumentNumber: payrollRechargePoLine.purchaseOrderDocumentNumber, quantity: 1, unitCost: 5400, extendedAmount: 5400 }],
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        extractedPurchaseOrderNumber: 'PO-900001',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeSiblingRows,
        extractedOtherCharges: [payrollTaxesCharge],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-po/invoice.pdf')] } as any);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      const taxesCandidate = candidates.find((line: any) => line.description === 'Taxes');
      expect(taxesCandidate).toBeDefined();
      expect(taxesCandidate.pinnedPurchaseOrderLineId).toBeUndefined();
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.finalLines.map((line: any) => line.description)).toContain('Taxes');
    });

    it('does not pin a payroll tax charge to a PO service line even when its long printed label matches one', async () => {
      // Unlike the bare "Taxes" row above, "Employer Payroll Taxes" is long enough to satisfy the service-line
      // matcher's own length guard, so a PO service line printed with the identical description would otherwise
      // match it. The exclusion in placeChargesOnPoServiceLines has to stop that, not the matcher's length check.
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-900002',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-900002-1', purchaseOrderDocumentNumber: 'PO-900002', description: 'Employer Payroll Taxes', extendedAmount: 500 }],
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        extractedPurchaseOrderNumber: 'PO-900002',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeSiblingRows,
        extractedOtherCharges: [{ label: 'Employer Payroll Taxes', amount: '$500.00' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-service-line/invoice.pdf')] } as any);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      const taxesCandidate = candidates.find((line: any) => line.description === 'Employer Payroll Taxes');
      expect(taxesCandidate).toBeDefined();
      expect(taxesCandidate.pinnedPurchaseOrderLineId).toBeUndefined();
    });

    it('does not pin a payroll tax charge to a PO service line when a free Wages row signals the recharge', async () => {
      // The free Wages $0.00 row is dropped from the placed rows, so only the full printed row set still shows
      // this is a payroll recharge. The exclusion has to classify from that full set, the way placement does.
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      const freeWagesRows = [{ ...payrollRechargeSiblingRows[0], totalPrice: '0.00' }, payrollRechargeSiblingRows[1], payrollRechargeSiblingRows[2]];
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-900003',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-900003-1', purchaseOrderDocumentNumber: 'PO-900003', description: 'Taxes Billed Monthly', extendedAmount: 500 }],
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        extractedAmountDue: '$1,000.00',
        extractedPurchaseOrderNumber: 'PO-900003',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: freeWagesRows,
        extractedOtherCharges: [{ label: 'Taxes Billed Monthly', amount: '$500.00' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-free-wages/invoice.pdf')] } as any);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      const taxesCandidate = candidates.find((line: any) => line.description === 'Taxes Billed Monthly');
      expect(taxesCandidate).toBeDefined();
      expect(taxesCandidate.pinnedPurchaseOrderLineId).toBeUndefined();
    });

    it('does not repeat a Taxes row that the extractor returned both as a line and as a charge', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...payrollRechargeHeader,
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: payrollRechargeRows,
        extractedOtherCharges: [payrollTaxesCharge],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-payroll-both/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.finalLines).toHaveLength(6);
    });

    it('still adds an environmental tax row to header tax when no payroll signal is printed', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$5,417.00',
        extractedTaxAmount: '$0.00',
        extractedTaxLabel: 'Sales Tax Amount',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: [{ description: 'Catering service', quantity: null, unitCost: null, totalPrice: '5400.00', hasDiscount: null }],
        extractedOtherCharges: [{ label: 'EnvChg Tax', amount: '$17.00' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-envchg-nopayroll/invoice.pdf')] } as any);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].extractedTaxAmount).toBe('17.00');
    });
  });

  describe('a totals discount on a bill with one priced row (fictional Harbor & Pike legal bill)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    // The line merge folds the hours-only rows into the priced timekeeper row, as it did on the production bill.
    const mergeFoldingHoursRows = (lines: Array<{ description: string; quantity: number | null; unitCost: string | null; totalPrice: string | null }>) => Promise.resolve({
      lines: lines.filter(line => line.totalPrice).map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: line.unitCost ? Number(line.unitCost.replace(/[$,]/g, '')) : undefined,
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        costCenterId: 'CC-Legal_Dept',
        spendCategoryId: 'SC-Legal',
      })),
      appliedFallbacks,
      relatedLobByCostCenter: new Map(),
    });
    const run = async (enrichment: Record<string, unknown> = {}, mergeImpl: (lines: any[]) => Promise<unknown> = mergeFoldingHoursRows) => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...harborPikeHeader, extractedInvoiceLines: harborPikeRows, ...enrichment });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeImpl);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-harbor-pike/invoice.pdf')] } as any);
      return { ...mocks, submitArgs: mocks.workday.submitNewSupplierInvoice.mock.calls[0][1] };
    };
    const netted = 'Booked one line at the net amount: "Marlowe, A. - Partner" $1,840.00 less "Less Negotiated Discount" $184.00 from the invoice totals is $1,656.00, so lines, freight, and tax equal the amount due.';

    it('books one fee line at the net amount, and no separate negative line', async () => {
      const { submitArgs, invoiceLines, slack } = await run();

      // The hours-only time entries have no amount, so they never reach the line merge; the priced row carries the net.
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: any) => [line.description, line.totalPrice, line.hasDiscount]))
        .toEqual([['Marlowe, A. - Partner', '1656.00', true]]);
      expect(submitArgs.finalLines).toHaveLength(1);
      expect(submitArgs.finalLines[0]).toMatchObject({ description: 'Marlowe, A. - Partner', extendedAmount: 1656 });
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(`Amount check: ${netted}`);
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Totals charge review');
      expect(notes).not.toContain('Added "Less Negotiated Discount"');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.chargeCheck).toEqual([netted]);
      expect(slackDetails.amountMismatch).toBeUndefined();
    });

    it('applies the email budget split to the net amount', async () => {
      const mocks = freshRequire();
      const { findDocumentsByReferenceIds } = require('../lib/database.js');
      findDocumentsByReferenceIds.mockResolvedValue(new Map([
        ['310', [{ workday_id: 'email-company-wid', type: 'company', content: 'PGA Company', metadata: { companyReferenceId: '310', companyName: 'PGA Company' } }]],
      ]));
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...harborPikeHeader,
        extractedInvoiceLines: harborPikeRows,
        emailWorktags: {
          event: null, lineOfBusiness: null, fund: null, costCenter: null, spendCategory: null,
          company: { extracted: '310', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '310' },
        },
        emailBudgetSplits: [
          {
            label: 'Legal Budget', amount: '$1,000', percent: null, equalShare: null, event: null, fund: null,
            costCenter: { extracted: 'Legal', name: 'CC-Legal_Dept', code: 'CC-Legal_Dept' },
            lineOfBusiness: null, spendCategory: { extracted: 'Legal', name: 'Legal', referenceId: 'SC-Legal' },
          },
          {
            label: 'Brand Budget', amount: '$656', percent: null, equalShare: null, event: null, fund: null,
            costCenter: { extracted: 'Brand', name: 'CC-Brand', code: 'CC-Brand' },
            lineOfBusiness: null, spendCategory: { extracted: 'Legal', name: 'Legal', referenceId: 'SC-Legal' },
          },
        ],
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: 'Marlowe, A. - Partner', quantity: 0, unitCost: 0, extendedAmount: 1000, costCenterId: 'CC-Legal_Dept', spendCategoryId: 'SC-Legal' },
          { lineOrder: 2, description: 'Marlowe, A. - Partner', quantity: 0, unitCost: 0, extendedAmount: 656, costCenterId: 'CC-Brand', spendCategoryId: 'SC-Legal' },
        ],
        appliedFallbacks,
        relatedLobByCostCenter: new Map(),
        emailBudgetSplit: {
          applied: true,
          budgets: [
            { label: 'Legal Budget', amountCents: 100000, costCenterId: 'CC-Legal_Dept', spendCategoryId: 'SC-Legal' },
            { label: 'Brand Budget', amountCents: 65600, costCenterId: 'CC-Brand', spendCategoryId: 'SC-Legal' },
          ],
        },
      });

      await mocks.processor({
        data: [{
          ...attachmentRequest('new-invoices/req-harbor-pike-budgets/invoice.pdf'),
          emailContext: { emailFrom: 'ap@example.test', subject: 'Legal bill', plainTextBody: 'Company 310. Split $1,000 / $656.' },
        }]
      } as any);

      expect(mocks.invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].at(-1)).toMatchObject({ totalPrice: '1656.00' });
      expect(mocks.invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
        budgetSplitBaseCents: 165600,
        budgetSplitBlockedReason: null,
      }));
      const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([1000, 656]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Booked the net amount, submitted as 2 lines that total it: "Marlowe, A. - Partner" $1,840.00 less "Less Negotiated Discount" $184.00');
      expect(notes).not.toContain('Line total review');
    });

    it('keeps a separate negative line when the bill prints a second priced row', async () => {
      const second = { ...harborPikeTimekeeper, description: 'Pike, B. - Associate', quantity: 1, unitCost: '$500.00', totalPrice: '$500.00' };
      const { submitArgs } = await run({ extractedInvoiceLines: [...harborPikeRows, second], extractedAmountDue: '$2,156.00', extractedLineSubtotal: { label: 'Fees', amount: '$2,340.00' } });

      expect(submitArgs.finalLines.map((line: any) => [line.description, line.extendedAmount]))
        .toEqual([['Marlowe, A. - Partner', 1840], ['Pike, B. - Associate', 500], ['Less Negotiated Discount', -184]]);
      expect(submitArgs.buildNotes([])).toContain('Added "Less Negotiated Discount" -$184.00 from the invoice totals as an invoice line');
    });

    it('does not net, and adds no line, when the discount would take the bill to zero', async () => {
      const { submitArgs } = await run({ extractedAmountDue: '$0.00', extractedSummaryCharges: [{ label: 'Less Negotiated Discount', amount: '($1,840.00)' }], extractedLineSubtotal: null });

      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([1840]);
      expect(submitArgs.buildNotes([])).not.toContain('Booked one line at the net amount');
    });
  });

  describe('totals-block charges (SUPIN-470485, SUPIN-467235)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const mergeAsExtracted = (lines: Array<{ description: string; totalPrice: string | null }>) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: null,
        unitCost: null,
        extendedAmount: Number(line.totalPrice),
      })),
      appliedFallbacks,
    });
    // Summit Golf Brands 1654146: Merchandise $282.50, Decoration $5.00, S&H $25.18, TOTAL $312.68.
    const summit = {
      extractedAmountDue: '$312.68',
      extractedFreightAmount: '$25.18',
      extractedFreightLabel: 'S&H',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'Polo - Navy', quantity: null, unitCost: null, totalPrice: '180.00', hasDiscount: null },
        { description: 'Cap - White', quantity: null, unitCost: null, totalPrice: '102.50', hasDiscount: null },
      ],
      extractedSummaryCharges: [
        { label: 'Merchandise', amount: '$282.50' },
        { label: 'Decoration', amount: '$5.00' },
        { label: 'Sub Total', amount: '$287.50' },
        { label: 'TOTAL', amount: '$312.68' },
      ],
    };

    it('submits the SUPIN-470485 Decoration $5.00 as a line so the draft totals $312.68', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...summit });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-summit/invoice.pdf')] } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: any) => [line.description, line.totalPrice]))
        .toEqual([['Polo - Navy', '180.00'], ['Cap - White', '102.50'], ['Decoration', '5.00']]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => [line.description, line.extendedAmount]))
        .toEqual([['Polo - Navy', 180], ['Cap - White', 102.5], ['Decoration', 5]]);
      expect(submitArgs.extractedFreightAmount).toBe('$25.18');
      const added = 'Added "Decoration" $5.00 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.';
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(`Amount check: ${added}`);
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Totals charge review');
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([added]);
      expect(slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('lineReview');
    });

    it('still names the Decoration row when two email budgets rewrite the lines', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, ...summit });
      // applyEmailBudgetSplits replaces the lines with one line per budget once they total the $287.50 budget base.
      const combined = 'Polo - Navy, Cap - White, Decoration';
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: combined, quantity: null, unitCost: null, extendedAmount: 150, costCenterId: 'CC-Recruitment' },
          { lineOrder: 2, description: combined, quantity: null, unitCost: null, extendedAmount: 137.5, costCenterId: 'CC-Brand' },
        ],
        appliedFallbacks,
      });

      await processor({ data: [attachmentRequest('new-invoices/req-summit-budgets/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([150, 137.5]);
      const added = 'Added "Decoration" $5.00 from the invoice totals so lines, freight, and tax equal the amount due. "Decoration" $5.00 is included in the submitted lines but not as a separate line.';
      expect(submitArgs.buildNotes([])).toContain(`Amount check: ${added}`);
      expect(slack.notifyResult.mock.calls[0][3].chargeCheck).toEqual([added]);
    });

    it('submits the SUPIN-467235 Merchandise Discount as a -$13.80 line when the credit makes $70.20', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$70.20',
        extractedFreightAmount: '$10.00',
        extractedFreightLabel: 'Freight',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: [
          { description: 'Towel - Tri-fold', quantity: null, unitCost: null, totalPrice: '69.00', hasDiscount: null },
          { description: 'Decoration', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null },
        ],
        extractedSummaryCharges: [{ label: 'Decoration', amount: '$5.00' }, { label: 'Merchandise Discount', amount: '$13.80' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-summit-discount/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => [line.description, line.extendedAmount]))
        .toEqual([['Towel - Tri-fold', 69], ['Decoration', 5], ['Merchandise Discount', -13.8]]);
      expect(submitArgs.buildNotes([])).toContain('Added "Merchandise Discount" -$13.80 from the invoice totals as an invoice line');
    });

    it('submits the lines as read and gives both readings when only the charge reading adds up', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$97.80',
        extractedFreightAmount: '$10.00',
        extractedFreightLabel: 'Freight',
        invoiceLineQuantityDisplayed: false,
        extractedInvoiceLines: [
          { description: 'Towel - Tri-fold', quantity: null, unitCost: null, totalPrice: '74.00', hasDiscount: null },
        ],
        extractedSummaryCharges: [{ label: 'Merchandise Discount', amount: '$13.80' }],
      });
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({ data: [attachmentRequest('new-invoices/req-summit-ambiguous/invoice.pdf')] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(1);
      const review = '"Merchandise Discount" $13.80 was not added: as a credit, lines, freight, and tax would total $70.20; as a charge, $97.80, which matches the amount due. Check which it is before approving.';
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(`Totals charge review: ${review}`);
      expect(notes).toContain('Line total review');
      expect(notes).not.toContain('from the invoice totals as an invoice line');
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual(expect.arrayContaining([`Totals charge review: ${review}`]));
    });
  });

  it('moves a mislabeled sales-tax amount from freight to tax before submit', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$9,025.24',
      extractedFreightAmount: '510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '0',
      extractedInvoiceLines: [
        { description: 'Widgets', quantity: 1, unitCost: '3913.54', totalPrice: '3913.54', hasDiscount: false },
        { description: 'Gadgets', quantity: 1, unitCost: '3625.00', totalPrice: '3625.00', hasDiscount: false },
        { description: 'Accessories', quantity: 1, unitCost: '975.84', totalPrice: '975.84', hasDiscount: false },
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 3913.54 },
        { lineOrder: 2, description: 'Gadgets', quantity: 1, unitCost: 3625.00 },
        { lineOrder: 3, description: 'Accessories', quantity: 1, unitCost: 975.84 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-sales-tax-as-freight/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBeUndefined();
    expect(submitArgs.extractedTaxAmount).toBe('510.86');
    expect(submitArgs.freightCleared).toBe(true);
    expect(submitArgs.taxCleared).toBe(false);
  });

  it('submits freight rows as header freight when the header printed a zero freight', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$125.00',
      extractedFreightAmount: '0.00',
      extractedFreightLabel: 'Shipping and Handling',
      extractedInvoiceLines: [
        { description: 'Radio', quantity: 1, unitCost: '100.00', totalPrice: '$100.00', hasDiscount: false },
        { description: 'Freight', quantity: 1, unitCost: '25.00', totalPrice: '$25.00', hasDiscount: false },
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Radio', quantity: 1, unitCost: 100 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-zero-header-freight/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([
      expect.objectContaining({ description: 'Radio' })
    ]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('25');
    expect(submitArgs.freightCleared).toBe(false);
    expect(submitArgs.freightAsLines).toBeFalsy();
    expect(submitArgs.buildNotes([])).toContain(
      'Amount check: Header freight printed as zero, but the freight rows ($25.00) make up the rest of the amount due, so they count as the invoice freight.'
    );
  });

  it('books supplier-coded delivery rows as header freight when no freight was printed as one amount', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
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
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Unleaded Fuel', quantity: 1, unitCost: 640 },
        { lineOrder: 2, description: 'Diesel Fuel', quantity: 1, unitCost: 301.25 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-coded-delivery-rows/invoice.pdf')]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: any) => line.description)).toEqual(['Unleaded Fuel', 'Diesel Fuel']);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('170');
    expect(submitArgs.extractedTaxAmount).toBe('$14.10');
    expect(submitArgs.freightAsLines).toBeFalsy();
    expect(submitArgs.buildNotes([])).toContain(
      'Amount check: Freight $170.00 is the sum of these 2 freight rows, which are not invoice lines: "ABC - Delivery Charge" ($160.00), "XYZ - Hazmat/Environmental Delivery Fee" ($10.00).'
    );
  });

  it('still names the delivery rows when the freight header read was moved out to tax', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$1,125.35',
      extractedFreightAmount: '$14.10',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: null,
      extractedTaxLabel: null,
      extractedInvoiceLines: [
        { description: 'Unleaded Fuel', quantity: 1, unitCost: '640.00', totalPrice: '$640.00', hasDiscount: false },
        { description: 'Diesel Fuel', quantity: 1, unitCost: '301.25', totalPrice: '$301.25', hasDiscount: false },
        { description: 'ABC - Delivery Charge', quantity: 4, unitCost: '40.00', totalPrice: '$160.00', hasDiscount: false },
        { description: 'XYZ - Hazmat/Environmental Delivery Fee', quantity: 1, unitCost: '10.00', totalPrice: '$10.00', hasDiscount: false },
      ]
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [
        { lineOrder: 1, description: 'Unleaded Fuel', quantity: 1, unitCost: 640 },
        { lineOrder: 2, description: 'Diesel Fuel', quantity: 1, unitCost: 301.25 },
      ],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-coded-delivery-rows-tax-moved/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.extractedFreightAmount).toBe('170');
    expect(submitArgs.buildNotes([])).toContain('Amount check: Freight $170.00 is the sum of these 2 freight rows');
  });

  it('does not attach a PO line id or splits to a synthesized remainder line', async () => {
    const venue = {
      ID: [
        { $attributes: { type: 'WID' }, $value: 'wid-VENU-Contestant_Indirect' },
        { $attributes: { type: 'Organization_Reference_ID' }, $value: 'VENU-Contestant_Indirect' }
      ]
    };
    const fundA = {
      ID: [
        { $attributes: { type: 'WID' }, $value: 'wid-FUND-A' },
        { $attributes: { type: 'Fund_ID' }, $value: 'FUND-A' }
      ]
    };
    const fundB = {
      ID: [
        { $attributes: { type: 'WID' }, $value: 'wid-FUND-B' },
        { $attributes: { type: 'Fund_ID' }, $value: 'FUND-B' }
      ]
    };
    const parsedPo = {
      documentNumber: 'PO-414498',
      company: {
        workdayId: 'pga-company-wid',
        descriptor: 'The Professional Golfers Association of America'
      },
      lines: [
        {
          lineOrder: 1,
          purchaseOrderLineId: 'POL-1',
          purchaseOrderDocumentNumber: 'PO-414498',
          description: 'Summit ENG',
          worktagsReference: [venue, fundA],
          lineLevelWorktagsReference: [venue, fundA],
          splitLineData: [{ extendedAmount: 100, worktagReference: [fundA] }]
        },
        {
          lineOrder: 2,
          purchaseOrderLineId: 'POL-2',
          purchaseOrderDocumentNumber: 'PO-414498',
          description: 'Hospitality',
          worktagsReference: [venue, fundB],
          lineLevelWorktagsReference: [venue, fundB],
          splitLineData: []
        }
      ]
    };

    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue(parsedPo);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedAmountDue: '$115.00',
      extractedFreightAmount: '$15.00',
      extractedPurchaseOrderNumber: 'PO-414498',
      extractedInvoiceLines: [
        { description: 'Shipping', quantity: 1, unitCost: '15.00', totalPrice: '15.00', hasDiscount: false }
      ]
    });
    invoiceLines.buildFinalInvoiceLines
      .mockResolvedValueOnce({
        lines: [],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
      })
      .mockResolvedValueOnce({
        lines: [{
          lineOrder: 1,
          description: 'Invoice',
          quantity: 1,
          unitCost: 100,
          purchaseOrderLineId: 'POL-1',
          supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [fundA] }]
        }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
      });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-freight-remainder-po/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-414498' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][1]).toBeUndefined();
    const remainderSubmitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(remainderSubmitArgs.finalLines).toEqual([
      expect.objectContaining({
        lineOrder: 1,
        description: 'Invoice',
        purchaseOrderLineId: null,
        poPassthroughWorktagsReference: [venue]
      })
    ]);
    expect(remainderSubmitArgs.finalLines[0].supplierInvoiceSplitLineData).toBeUndefined();
  });

  it('should fall back to the default supplier WID when none is resolved', async () => {
    process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';

    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      supplier: { ...baseEnrichmentResult.supplier, status: 'not_found', resolvedSupplier: null }
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    const event = {
      data: [attachmentRequest('new-invoices/req-2/invoice.pdf')]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.supplierWID).toBe('default-supplier-wid');
  });

  it('should synthesize a single invoice line when none can be extracted or matched to a PO', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedInvoiceLines: null
    });
    invoiceLines.buildFinalInvoiceLines
      .mockResolvedValueOnce({ lines: [], appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false } })
      .mockResolvedValueOnce({
        lines: [{ lineOrder: 1, description: 'Office supplies', quantity: 1, unitCost: 100 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false }
      });

    const event = {
      data: [attachmentRequest('new-invoices/req-3/invoice.pdf')]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][0]).toEqual([{
      description: 'Invoice',
      quantity: 1,
      unitCost: '100',
      totalPrice: '100',
      hasDiscount: null,
    }]);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.finalLines).toEqual([
      expect.objectContaining({ lineOrder: 1, description: 'Office supplies', quantity: 1, unitCost: 100 })
    ]);
  });

  it('should notify an error and not submit when enrichment returns an error status', async () => {
    const { processor, workday, slack, invoiceEnrichment } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      supplier: { ...baseEnrichmentResult.supplier, status: 'error', reason: 'AI failure' }
    });

    const event = {
      data: [attachmentRequest('new-invoices/req-4/invoice.pdf')]
    };

    await expect(processor(event as any)).rejects.toThrow('Invoice enrichment returned error status');

    expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({ s3Key: 'new-invoices/req-4/invoice.pdf' }),
      expect.any(Error)
    );
  });

  it('names the person who triggered a failed create on the Slack error', async () => {
    const { processor, slack, invoiceEnrichment, employees } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      supplier: { ...baseEnrichmentResult.supplier, status: 'error', reason: 'AI failure' }
    });
    employees.getEmployeeWidByEmail.mockResolvedValue({
      workdayId: 'wid-jcarey',
      name: 'Joseph A Carey Jr.',
      preferredName: 'Joe Carey',
    });

    await expect(processor({
      data: [{ ...attachmentRequest('new-invoices/req-4/invoice.pdf'), assigneeEmail: 'jcarey@pgahq.com' }]
    } as any)).rejects.toThrow('Invoice enrichment returned error status');

    expect(employees.getEmployeeWidByEmail).toHaveBeenCalledWith(expect.anything(), 'jcarey@pgahq.com');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({ triggeredByEmail: 'jcarey@pgahq.com', triggeredByName: 'Joe Carey' }),
      expect.any(Error)
    );
  });

  it('still Slacks the create error with the trigger email when the employee query fails', async () => {
    const { processor, slack, invoiceEnrichment, employees, database } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      supplier: { ...baseEnrichmentResult.supplier, status: 'error', reason: 'AI failure' }
    });
    employees.getEmployeeWidByEmail.mockImplementation(jest.requireActual('../lib/employees.js').getEmployeeWidByEmail);
    const query = jest.fn((sql: string) => sql.includes("type = 'employee'")
      ? Promise.reject(new Error('database unavailable'))
      : Promise.resolve([]));
    database.getDatabaseConnection.mockResolvedValue({ query, close: jest.fn().mockResolvedValue({}) });

    await expect(processor({
      data: [{ ...attachmentRequest('new-invoices/req-4/invoice.pdf'), assigneeEmail: 'jcarey@pgahq.com' }]
    } as any)).rejects.toThrow('Invoice enrichment returned error status');

    expect(query).toHaveBeenCalledWith(expect.stringContaining("type = 'employee'"), ['jcarey@pgahq.com']);
    expect(slack.notifyResult).toHaveBeenCalledTimes(1);
    const details = slack.notifyResult.mock.calls[0][3];
    expect(details).toMatchObject({ triggeredByEmail: 'jcarey@pgahq.com' });
    expect(details).not.toHaveProperty('triggeredByName');
  });

  it('reuses the assignee lookup for the trigger name when the create fails after it', async () => {
    process.env.INVOICE_MOD_ENABLED = 'true';
    const { processor, workday, slack, invoiceEnrichment, invoiceLines, employees } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    employees.getEmployeeWidByEmail.mockResolvedValue({ workdayId: 'wid-jcarey', preferredName: 'Joe Carey' });
    workday.submitNewSupplierInvoice.mockRejectedValue(new Error('Workday down'));

    await expect(processor({
      data: [{ ...attachmentRequest('new-invoices/req-4/invoice.pdf'), assigneeEmail: 'jcarey@pgahq.com' }]
    } as any)).rejects.toThrow('Workday down');

    expect(employees.getEmployeeWidByEmail).toHaveBeenCalledTimes(1);
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({ triggeredByEmail: 'jcarey@pgahq.com', triggeredByName: 'Joe Carey' }),
      expect.any(Error)
    );
  });

  it('includes conversation link and priorFailures on Slack success details', async () => {
    process.env.INTERCOM_APP_ID = 'c722leqk';
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    workday.submitNewSupplierInvoice.mockResolvedValue({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [],
      priorFailures: [
        { attempt: 1, message: "Enter a Supplier's Invoice Number that isn't already in use..." },
      ],
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-conv/invoice.pdf'),
        conversationId: '1234567890',
        intercomAppId: 'sandbox-app',
      }]
    } as any)).resolves.not.toThrow();

    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-412727',
        conversationId: '1234567890',
        conversationUrl: 'https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/1234567890',
        priorFailures: [
          { attempt: 1, message: "Enter a Supplier's Invoice Number that isn't already in use..." },
        ],
      })
    );
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.conversationUrl).toBe('https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/1234567890');
    expect(submitArgs.conversationUrl).toBe(slack.notifyResult.mock.calls[0][3].conversationUrl);
  });

  it('does not pass a conversation URL to Workday without a conversationId', async () => {
    process.env.INTERCOM_APP_ID = 'c722leqk';
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({ data: [attachmentRequest('new-invoices/req-no-conv/invoice.pdf')] } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs).not.toHaveProperty('conversationUrl');
  });

  it('forwards conversationCreatedAt as invoiceReceivedDate to Workday submit', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-received/invoice.pdf'),
        conversationId: '1234567890',
        conversationCreatedAt: '2024-03-15',
      }]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.invoiceReceivedDate).toBe('2024-03-15');
  });

  it('includes conversationId on Slack error details', async () => {
    process.env.INTERCOM_APP_ID = 'c722leqk';
    const { processor, slack, invoiceEnrichment } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      supplier: { ...baseEnrichmentResult.supplier, status: 'error', reason: 'AI failure' }
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-conv-err/invoice.pdf'),
        conversationId: '1234567890',
        intercomAppId: 'sandbox-app',
      }]
    } as any)).rejects.toThrow('Invoice enrichment returned error status');

    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({
        s3Key: 'new-invoices/req-conv-err/invoice.pdf',
        conversationId: '1234567890',
        conversationUrl: 'https://app.intercom.com/a/inbox/c722leqk/inbox/conversation/1234567890',
      }),
      expect.any(Error)
    );
  });

  it('should not submit when invoice modification is disabled', async () => {
    process.env.INVOICE_MOD_ENABLED = 'false';

    const { processor, workday, slack } = freshRequire();

    const event = {
      data: [attachmentRequest('new-invoices/req-5/invoice.pdf')]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'error',
      expect.any(Number),
      expect.objectContaining({ s3Key: 'new-invoices/req-5/invoice.pdf' }),
      expect.any(Error)
    );
  });

  it('should use the recommended company WID (type WID) when company verification finds a different company', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'company-wid-1', companyName: 'Real Company', confidence: 0.9, reason: 'Better match' },
        reason: 'Extracted company differs from the default placeholder'
      }
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    const event = {
      data: [attachmentRequest('new-invoices/req-6/invoice.pdf')]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('company-wid-1');
    expect(submitArgs.companyReferenceType).toBe('WID');
  });

  it('should use Default OCR Company when no PO is present', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, database } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    const event = {
      data: [attachmentRequest('new-invoices/req-7/invoice.pdf')]
    };

    await expect(processor(event as any)).resolves.not.toThrow();

    expect(database.findCompanyByName).not.toHaveBeenCalled();
    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][3]).toEqual({
      descriptor: 'Default OCR Company',
      id: 'Default_OCR_Company'
    });
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('Default_OCR_Company');
    expect(submitArgs.companyReferenceType).toBe('Company_Reference_ID');
  });

  it('should fetch a PO from email before enrichment and use the PO company', async () => {
    const parsedPo = {
      documentNumber: 'PO-414498',
      company: {
        workdayId: 'pga-company-wid',
        descriptor: 'The Professional Golfers Association of America'
      },
      lines: [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-1',
        purchaseOrderDocumentNumber: 'PO-414498',
        description: 'Summit ENG'
      }]
    };

    const { processor, workday, invoiceEnrichment, invoiceLines, database } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue(parsedPo);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        ...baseEnrichmentResult.companyVerification,
        status: 'matching',
        reason: 'Bill-to matches the PO company'
      },
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-8/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-414498' }
      }]
    } as any);

    expect(workday.loadPurchaseOrder).toHaveBeenCalledWith(expect.anything(), 'PO-414498');
    expect(workday.loadPurchaseOrder.mock.invocationCallOrder[0])
      .toBeLessThan(invoiceEnrichment.enrichInvoiceFromAttachments.mock.invocationCallOrder[0]);
    expect(database.findCompanyByName).not.toHaveBeenCalled();
    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][3]).toEqual({
      descriptor: 'The Professional Golfers Association of America',
      id: 'pga-company-wid'
    });
    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][5]).toEqual({
      documentNumber: 'PO-414498',
      company: {
        workdayId: 'pga-company-wid',
        name: 'The Professional Golfers Association of America'
      },
      lines: [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-1',
        description: 'Summit ENG',
        memo: undefined
      }]
    });
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual(
      parsedPo.lines.map((line) => ({ ...line, availableForInvoicing: true }))
    );

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
    expect(submitArgs.omitPurchaseOrderLineReference).toBeUndefined();
  });

  describe('delivery and pickup rows inside the printed subtotal (SUPIN-472108)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')) || undefined,
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')) || 0,
      })),
      appliedFallbacks,
    });
    const run = async (rows: any[], overrides: Record<string, unknown> = {}) => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin472108Header,
        extractedInvoiceLines: rows,
        ...overrides,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-united-rentals/invoice.pdf')] } as any);
      return mocks;
    };
    const readTwiceReview = 'Check for a row that was read twice or a charge that is not a line.';

    it('submits lines that reconcile to $4,045.99 once the second read adds delivery and pickup', async () => {
      const { workday, slack } = await run(supin472108Rows, {
        extractedRowsAddedOnSecondRead: [
          { description: 'DELIVERY CHARGE', totalPrice: '208.66' },
          { description: 'PICKUP CHARGE', totalPrice: '208.66' },
        ],
      });

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedAmountDue).toBe('$4,045.99');
      expect(submitArgs.extractedFreightAmount).toBe('208.66');
      const lineTotal = submitArgs.finalLines
        .filter((line: any) => line.description !== 'DELIVERY CHARGE')
        .reduce((total: number, line: any) => total + line.extendedAmount, 0);
      expect(Math.round((lineTotal + 208.66 + 298.11) * 100) / 100).toBe(4045.99);
      const secondRead = 'A second read of the document added 2 rows the first read missed: "DELIVERY CHARGE" 208.66, "PICKUP CHARGE" 208.66. Check them against the PDF.';
      expect(submitArgs.buildNotes([])).toContain(`Line subtotal review: ${secondRead}`);
      expect(submitArgs.buildNotes([])).not.toContain(readTwiceReview);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([`Line subtotal review: ${secondRead}`]);
      expect(slackDetails).not.toHaveProperty('chargeCheck');
      expect(slackDetails).not.toHaveProperty('amountMismatch');
    });

    it('says delivery or pickup was probably not read, with the true $417.32 gap, when the rows are still missing', async () => {
      const { workday, slack } = await run(supin472108ProductionRows);

      const review = 'The extracted lines total $3,330.56, but the document prints $3,591.67 as "Agreement Subtotal".'
        + ' Lines, freight, and tax are $417.32 short of the amount due, so charges that the document prints (for example delivery, pickup, or other rows) were probably not read.';
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.buildNotes([])).toContain(`Line subtotal review: ${review}`);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual(expect.arrayContaining([`Line subtotal review: ${review}`]));
      expect(slackDetails.lineReview).toEqual(expect.arrayContaining([expect.stringContaining('$3,747.88')]));
    });

    it('adds nothing when delivery is already the header freight and pickup is a row', async () => {
      const { workday, slack } = await run([...supin472108ProductionRows, supin472108PickupRow], {
        extractedFreightAmount: '$208.66',
        extractedFreightLabel: 'Delivery Charge',
      });

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].extractedFreightAmount).toBe('$208.66');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails).not.toHaveProperty('chargeCheck');
      expect(slackDetails).not.toHaveProperty('amountMismatch');
      expect(slackDetails).not.toHaveProperty('lineReview');
    });

    it('does not say rows were missed when a totals-block fee that gets placed explains the gap', async () => {
      const { workday, slack } = await run(
        [{ description: 'Setup', quantity: 1, unitCost: '100.00', totalPrice: '100.00', hasDiscount: null, descriptionCells: [], tableNumber: 1, sectionLabel: '' }],
        {
          extractedAmountDue: '$125.00',
          extractedFreightAmount: null,
          extractedFreightLabel: null,
          extractedTaxAmount: null,
          extractedTaxLabel: null,
          extractedLineSubtotal: { label: 'Subtotal', amount: '120.00' },
          extractedSummaryCharges: [{ label: 'Service Fee', amount: '25.00' }],
        }
      );

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([100, 25]);
      expect(submitArgs.buildNotes([])).not.toContain('probably not read');
      expect(JSON.stringify(slack.notifyResult.mock.calls[0][3].lineReview ?? [])).not.toContain('probably not read');
    });
  });

  describe('freight inside the printed subtotal and an unlined discount (SUPIN-472322)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')) || undefined,
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')) || 0,
      })),
      appliedFallbacks,
    });
    const run = async (rows: any[], overrides: Record<string, unknown> = {}) => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin472322Header,
        extractedInvoiceLines: rows,
        ...overrides,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-nmr-events/invoice.pdf')] } as any);
      return mocks;
    };

    it('adds the unsigned $8,866.66 discount as a negative line once the second read recovers the rows', async () => {
      const { workday, slack } = await run(supin472322Rows, {
        extractedRowsAddedOnSecondRead: [
          { description: 'Synthetic recovered row (A)', totalPrice: '1000.00' },
          { description: 'Synthetic recovered row (B)', totalPrice: '388.00' },
        ],
      });

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      const amounts = submitArgs.finalLines.map((line: any) => line.extendedAmount);
      expect(amounts).toHaveLength(62);
      expect(amounts[amounts.length - 1]).toBe(-8866.66);
      const lineTotal = amounts.reduce((total: number, amount: number) => total + amount, 0);
      expect(Math.round((lineTotal + 2000 + 2354.16) * 100) / 100).toBe(41590.16);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview.join(' ')).not.toContain('3,388');
      expect(slackDetails.lineReview.join(' ')).not.toContain('2,000.00 difference');
    });

    it('still says a row was not read when a delivery row is a line and the subtotal includes it', async () => {
      const row = (description: string, amount: string) => ({ description, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, descriptionCells: [], tableNumber: 1, sectionLabel: '' });
      const { workday } = await run(
        [row('Tent', '950.00'), row('Delivery', '100.00')],
        {
          extractedAmountDue: '$1,100.00',
          extractedFreightAmount: null,
          extractedFreightLabel: null,
          extractedTaxAmount: null,
          extractedTaxLabel: null,
          extractedLineSubtotal: { label: 'Subtotal', amount: '1,100.00' },
          extractedSummaryCharges: null,
        }
      );

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('The $50.00 difference may be a row that was not read.');
      expect(notes).not.toContain('read twice');
      expect(notes).not.toContain('freight it includes');
    });

    it('places both a discount and a fee from the totals block, with no missed-row note', async () => {
      const row = { description: 'Rental', quantity: 1, unitCost: '1,000.00', totalPrice: '1,000.00', hasDiscount: null, descriptionCells: [], tableNumber: 1, sectionLabel: '' };
      const { workday, slack } = await run([row], {
        extractedAmountDue: '$850.00',
        extractedFreightAmount: null,
        extractedFreightLabel: null,
        extractedTaxAmount: null,
        extractedTaxLabel: null,
        extractedLineSubtotal: { label: '', amount: '' },
        extractedSummaryCharges: [{ label: 'Discount', amount: '200.00' }, { label: 'Service Fee', amount: '50.00' }],
      });

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([1000, -200, 50]);
      expect(submitArgs.buildNotes([])).not.toContain('not read');
      expect(JSON.stringify(slack.notifyResult.mock.calls[0][3].lineReview ?? [])).not.toContain('not read');
    });

    const printedSubtotalReview = 'The extracted lines total $44,714.66, but the document prints $48,102.66 as "Subtotal", $46,102.66 without the $2,000.00 freight it includes.';
    const poTotalSentence = "The PO's 6 lines total $41,590.16, which is the amount due, so the supplier may have billed what the PO lists rather than the 59 rows read from the PDF.";

    it('submits the 59 printed rows with freight and tax in the header when no row carries the $1,388.00', async () => {
      const { workday } = await run(supin472322ProductionRows, { extractedSecondReadOutcome: 'rejected' });

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(59);
      expect(submitArgs.finalLines.some((line: any) => line.extendedAmount < 0)).toBe(false);
      expect(submitArgs.extractedFreightAmount).toBe('2000.00');
      expect(submitArgs.extractedTaxAmount).toBe('2354.16');
    });

    it('passes the banking-info flag to the new invoice and notes it for AP only when bank details are printed', async () => {
      const printed = await run(supin472322ProductionRows, { bankingInfoPrinted: true });
      const printedArgs = printed.workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(printedArgs.bankingInfoIncluded).toBe(true);
      expect(printedArgs.buildNotes([])).toContain('Banking information is printed in the attached documents. Verify it before payment.');

      const absent = await run(supin472322ProductionRows, { bankingInfoPrinted: false });
      const absentArgs = absent.workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(absentArgs).not.toHaveProperty('bankingInfoIncluded');
      expect(absentArgs.buildNotes([])).not.toContain('Banking information');
    });

    it('says $1,388.00 is not carried by any row after a second read finds none, not $3,388.00', async () => {
      const { workday, slack } = await run(supin472322ProductionRows, { extractedSecondReadOutcome: 'rejected' });

      const review = `${printedSubtotalReview} A second read of the document found no row that makes up the $1,388.00, so the document's own totals may not agree (a section or summary total that is higher than its rows).`
        + ' Check the PDF; if no row carries the $1,388.00, it is not missing from the lines.';
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.buildNotes([])).toContain(`Line subtotal review: ${review}`);
      expect(submitArgs.buildNotes([])).not.toContain('3,388');
      expect(submitArgs.buildNotes([])).not.toContain('may be a row that was not read');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual(expect.arrayContaining([`Line subtotal review: ${review}`]));
    });

    it('keeps the "may not have been read" wording when a second read changed rows but did not close the gap', async () => {
      const { workday } = await run(supin472322ProductionRows, { extractedSecondReadOutcome: 'inconclusive' });

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(`${printedSubtotalReview} The $1,388.00 difference may be a row that was not read. A second read changed or added rows but did not make up the difference, so it was not used.`);
      expect(notes).not.toContain('found no row');
    });

    it('still says a row may not have been read when no second read ran', async () => {
      const { workday } = await run(supin472322ProductionRows);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(`Line subtotal review: ${printedSubtotalReview} The $1,388.00 difference may be a row that was not read.`);
      expect(notes).not.toContain('found no row');
    });

    it('notes that the PO lists six lines totaling the amount due, without changing the 59 lines', async () => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-414792',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: supin472322PoLines,
      });
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin472322Header,
        extractedInvoiceLines: supin472322ProductionRows,
        extractedSecondReadOutcome: 'rejected',
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-nmr-events/invoice.pdf')] } as any);

      const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain(poTotalSentence);
      expect(notes).toContain('The invoice lines were not changed to match the PO; AP may need to book one line per PO line.');
      expect(submitArgs.finalLines).toHaveLength(59);
    });

    it('does not mention the PO total when the recovered rows reconcile the invoice', async () => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-414792',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: supin472322PoLines,
      });
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin472322Header,
        extractedInvoiceLines: supin472322Rows,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-nmr-events/invoice.pdf')] } as any);

      expect(mocks.workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain("The PO's");
    });
  });

  describe('deposit invoice (SUPIN-470584)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const parsedPo = (lines: any[] = supin470584PoLines) => ({
      documentNumber: 'PO-414712',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines,
    });
    const depositEnrichment = (rows: any[]) => ({
      ...baseEnrichmentResult,
      ...supin470584Header,
      extractedInvoiceLines: rows,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        ...(lines.length === 1 ? { purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29976' } : {}),
      })),
      appliedFallbacks,
    });
    const run = async (rows: any[], po: any = parsedPo()) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(po);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(depositEnrichment(rows));
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-deposit/invoice.pdf')] } as any);
      return mocks;
    };

    it('submits one $34,429.50 line on the deposit PO line, with no amount mismatch', async () => {
      const { workday, invoiceLines, slack } = await run(supin470584Rows);

      const [candidates, poLines, , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Advance Deposit Due (90% of $38,255.00)',
        quantity: 1,
        unitCost: '$34,429.50',
        totalPrice: '$34,429.50',
      })]);
      expect(poLines.map((line: any) => line.purchaseOrderLineId)).toEqual(['ITEM_ORDER_LINE-3-29976']);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({
        description: 'Advance Deposit Due (90% of $38,255.00)',
        quantity: 1,
        unitCost: 34429.5,
        extendedAmount: 34429.5,
        purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29976',
      })]);
      expect(submitArgs.extractedAmountDue).toBe('$34,429.50');
      expect(submitArgs.extractedFreightAmount).toBeUndefined();

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Deposit invoice: "Advance Deposit Due" $34,429.50 is 90% of $38,255.00 for the contract total (28 printed lines).');
      expect(notes).toContain('Invoice Lines (from document)');
      expect(notes).toContain('Fresh Cut Floral Centerpieces');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.deposit).toEqual(['Advance Deposit Due: $34,429.50 is 90% of $38,255.00. Submitted as one deposit line, not the printed lines.']);
      expect(slackDetails.extracted.amountDueNote).toBe('90% deposit of $38,255.00');
      expect(slackDetails).not.toHaveProperty('chargeCheck');
      expect(slackDetails).not.toHaveProperty('amountMismatch');
      expect(slackDetails).not.toHaveProperty('lineReview');
      expect(slackDetails.lineCount).toBe(1);
    });

    it('still bills the deposit when the model dropped the repeated floral row, and asks AP to check the lines', async () => {
      const { workday, invoiceLines, slack } = await run(supin470584ProductionRows);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(1);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(1);
      const review = 'The extracted lines total $34,205.00, but the document prints $38,255.00 as "Total Cost of Contracted Services".'
        + ' The $4,050.00 difference equals "Fresh Cut Floral Centerpieces"; check whether that row is printed more than once.';
      expect(submitArgs.buildNotes([])).toContain(`Line subtotal review: ${review}`);
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual([`Line subtotal review: ${review}`]);
    });

    it('tells AP which rows a second OCR read added', async () => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(parsedPo());
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...depositEnrichment(supin470584Rows),
        extractedPartialPayment: null,
        extractedAmountDue: '$38,255.00',
        extractedRowsAddedOnSecondRead: [{ description: 'Fresh Cut Floral Centerpieces', totalPrice: '$4,050.00' }],
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await mocks.processor({ data: [attachmentRequest('new-invoices/req-second-read/invoice.pdf')] } as any);

      const note = 'A second read of the document added a row the first read missed: "Fresh Cut Floral Centerpieces" $4,050.00. Check it against the PDF.';
      expect(mocks.workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(`Line subtotal review: ${note}`);
      expect(mocks.slack.notifyResult.mock.calls[0][3].lineReview).toEqual([`Line subtotal review: ${note}`]);
    });

    it('submits the printed lines unchanged and says why when no PO line is the deposit', async () => {
      const { workday, invoiceLines, slack } = await run(supin470584Rows, parsedPo([supin470584PoLines[1]]));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(28);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(28);
      const reason = 'no PO line is for $34,429.50';
      expect(submitArgs.buildNotes([])).toContain(`Deposit invoice: "Advance Deposit Due" looks like a deposit or partial payment, but ${reason}, so the printed lines were submitted unchanged.`);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.deposit).toEqual([`Deposit or partial payment not applied: ${reason}.`]);
      expect(slackDetails.extracted).not.toHaveProperty('amountDueNote');
    });

    it('keeps two identical rows printed under different headings when the invoice is not a deposit', async () => {
      const mocks = freshRequire();
      const rows = [
        { description: 'Fresh Cut Floral Centerpieces', quantity: 30, unitCost: '$135.00', totalPrice: '$4,050.00', hasDiscount: null, tableNumber: 1, sectionLabel: 'Tuesday' },
        { description: 'Fresh Cut Floral Centerpieces', quantity: 30, unitCost: '$135.00', totalPrice: '$4,050.00', hasDiscount: null, tableNumber: 1, sectionLabel: 'Wednesday' },
      ];
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedAmountDue: '$8,100.00',
        extractedLineSubtotal: { label: 'Total', amount: '$8,100.00' },
        extractedPartialPayment: null,
        extractedInvoiceLines: rows,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await mocks.processor({ data: [attachmentRequest('new-invoices/req-twin-rows/invoice.pdf')] } as any);

      expect(mocks.invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(2);
      const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([4050, 4050]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).not.toContain('Deposit invoice');
      expect(notes).not.toContain('Line subtotal review');
      expect(mocks.slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('deposit');
    });
  });

  describe('PO service lines (SUPIN-472110)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const parsedPo = {
      documentNumber: 'PO-414149',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines: supin472110PoLines,
    };
    const enrichment = (header: Record<string, unknown>, rows: any[]) => ({
      ...baseEnrichmentResult,
      ...header,
      extractedInvoiceLines: rows,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost ?? line.totalPrice).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        ...(line.pinnedPurchaseOrderLineId ? { purchaseOrderLineId: line.pinnedPurchaseOrderLineId, pinnedPurchaseOrderLineId: line.pinnedPurchaseOrderLineId } : {}),
      })),
      appliedFallbacks,
    });
    const run = async (header: Record<string, unknown>, rows: any[]) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(parsedPo);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment(header, rows));
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-service-lines/invoice.pdf')] } as any);
      return mocks;
    };

    it('bills delivery, pickup, and the surcharge on their PO lines with no header freight and untouched header tax', async () => {
      const { workday, invoiceLines, slack } = await run(supin472110Header, supin472110Rows);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      expect(candidates).toHaveLength(11);
      expect(Object.fromEntries(candidates.filter((line: any) => line.pinnedPurchaseOrderLineId).map((line: any) => [line.description, line.pinnedPurchaseOrderLineId]))).toMatchObject({
        'DELIVERY CHARGE': DELIVERY_LINE,
        'PICKUP CHARGE': PICKUP_LINE,
        'PROPERTY TAX SURCHARGE [DRSURAZ/MCI]': SURCHARGE_LINE,
      });

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(11);
      expect(submitArgs.finalLines.find((line: any) => line.description === 'DELIVERY CHARGE')).toMatchObject({ purchaseOrderLineId: DELIVERY_LINE, extendedAmount: 228.16 });
      expect(submitArgs.extractedFreightAmount).toBeUndefined();
      expect(submitArgs.extractedTaxAmount).toBe('$156.95');
      const notes = submitArgs.buildNotes([]);
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line subtotal review');
      expect(slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('chargeCheck');
    });

    it('places the surcharge OCR read as a tax row on its PO line and keeps freight and tax untouched', async () => {
      const { workday, invoiceLines } = await run(supin472110ProductionHeader, supin472110ProductionRows);

      const candidates = invoiceLines.buildFinalInvoiceLines.mock.calls[0][0];
      expect(candidates).toHaveLength(9);
      expect(candidates[candidates.length - 1]).toMatchObject({
        description: 'PROPERTY TAX SURCHARGE [DRSURAZ/MCI]',
        totalPrice: '$20.22',
        pinnedPurchaseOrderLineId: SURCHARGE_LINE,
      });
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('$156.95');
      expect(submitArgs.extractedFreightAmount).toBe('$456.32');
      const notes = submitArgs.buildNotes([]);
      expect(notes).not.toContain('Added "PROPERTY TAX SURCHARGE');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('may be a row that was not read');
    });

    it('keeps a supplier-coded delivery row on its PO service line and sends the coded hazmat delivery fee to header freight', async () => {
      const { workday, invoiceLines } = await run(
        { ...supin472110Header, extractedAmountDue: '$816.00', extractedTaxAmount: '$6.00', extractedLineSubtotal: null },
        [
          { description: 'Unleaded Fuel', quantity: 1, unitCost: '640.00', totalPrice: '$640.00', hasDiscount: false },
          { description: 'ABC - Delivery Charge', quantity: 4, unitCost: '40.00', totalPrice: '$160.00', hasDiscount: false },
          { description: 'XYZ - Hazmat/Environmental Delivery Fee', quantity: 1, unitCost: '10.00', totalPrice: '$10.00', hasDiscount: false },
        ]
      );

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0].map((line: any) => line.description)).toEqual(['Unleaded Fuel', 'ABC - Delivery Charge']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.find((line: any) => line.description === 'ABC - Delivery Charge')).toMatchObject({ purchaseOrderLineId: DELIVERY_LINE, extendedAmount: 160 });
      expect(submitArgs.finalLines).toHaveLength(2);
      expect(submitArgs.extractedFreightAmount).toBe('10');
      expect(submitArgs.freightAsLines).toBeFalsy();
      expect(submitArgs.extractedTaxAmount).toBe('$6.00');
      expect(submitArgs.buildNotes([])).not.toContain('is the sum of these');
    });
  });

  describe('remaining-balance invoice (SUPIN-471692)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const balanceEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...supin471692Header,
      extractedInvoiceLines: supin471692Rows,
      ...overrides,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
      })),
      appliedFallbacks,
    });
    const run = async (enrichment: Record<string, unknown>, po?: any) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(po);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-balance/invoice.pdf')] } as any);
      return mocks;
    };

    it('submits one $5,909.50 line as a draft instead of the $23,887.00 contract lines', async () => {
      const { workday, invoiceLines, slack } = await run(balanceEnrichment());

      const [candidates, , , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Total Contract Price (balance due of $23,887.00)',
        quantity: 1,
        totalPrice: '$5,909.50',
      })]);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 5909.5 })]);
      expect(submitArgs.extractedAmountDue).toBe('$5,909.50');

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Balance invoice: "Total Contract Price" is $23,887.00 but the amount due is $5,909.50, and the email calls $5,909.50 the remaining balance (3 printed lines).');
      expect(notes).toContain('Invoice Lines (from document)');
      expect(notes).not.toContain('Deposit invoice');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice).toEqual(['Total Contract Price: $23,887.00 contract total, $5,909.50 due (remaining balance per the email). Submitted as one balance line, not the printed lines.']);
      expect(slackDetails.extracted.amountDueNote).toBe('remaining balance of $23,887.00');
      expect(slackDetails).not.toHaveProperty('chargeCheck');
      expect(slackDetails.lineCount).toBe(1);
    });

    it('applies from printed payments that account for the gap, with no email signal', async () => {
      const { workday, invoiceLines } = await run(balanceEnrichment({ emailBalanceDue: null, extractedPriorPayments: supin471692Payments }));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain('Balance invoice: "Total Contract Price" is $23,887.00, and $17,977.50 was already paid');
    });

    it('leaves the printed lines alone with no payment or email signal', async () => {
      const { workday, invoiceLines, slack } = await run(balanceEnrichment({ emailBalanceDue: null }));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).not.toContain('Balance invoice');
      expect(slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('balanceInvoice');
    });

    it('does not add the PO-total note to a balance invoice that replaces the lines with one balance line', async () => {
      const po = {
        documentNumber: 'PO-472750',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'L1', purchaseOrderDocumentNumber: 'PO-472750', quantity: 1, unitCost: 5909.5, extendedAmount: 5909.5 }],
      };
      const { workday, invoiceLines } = await run(balanceEnrichment({
        extractedPurchaseOrderNumber: 'PO-472750',
        extractedLineSubtotal: { label: 'Total Contract Price', amount: '$24,887.00' },
      }), po);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(1);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Balance invoice:');
      expect(notes).toContain('Line subtotal review:');
      expect(notes).not.toContain("The PO's");
    });

    it('submits the printed lines and says why when the PO has several lines and none is the balance or a final payment', async () => {
      const po = {
        documentNumber: 'PO-472750',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: [
          { lineOrder: 1, purchaseOrderLineId: 'L1', purchaseOrderDocumentNumber: 'PO-472750', quantity: 1, unitCost: 23887 },
          { lineOrder: 2, purchaseOrderLineId: 'L2', purchaseOrderDocumentNumber: 'PO-472750', quantity: 1, unitCost: 100 },
        ],
      };
      const { workday, invoiceLines, slack } = await run(balanceEnrichment({ extractedPurchaseOrderNumber: 'PO-472750' }), po);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain('Balance invoice: This looks like a remaining-balance invoice, but no PO line is for $5,909.50, so the printed lines were submitted unchanged.');
      expect(slack.notifyResult.mock.calls[0][3].balanceInvoice).toEqual(['Remaining-balance invoice not applied: no PO line is for $5,909.50.']);
    });

    it('does not use the sole-line fallback when the signal is the email, not printed payments', async () => {
      // The sole-line fallback (and every non-exact match) is gated to the signal where printed deposits
      // reconcile the gap; this fixture's trigger is the email alone (extractedPriorPayments is null), so a
      // PO with one line that is not an exact amount match is left unmatched rather than guessed at.
      const po = {
        documentNumber: 'PO-472750',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        lines: remainingBalanceUnlabeledSinglePoLine.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-472750' })),
      };
      const { workday, invoiceLines } = await run(balanceEnrichment({ extractedPurchaseOrderNumber: 'PO-472750' }), po);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('no PO line is for $5,909.50');
    });

    it('still books the balance when the PO could not be loaded', async () => {
      const { invoiceLines } = await run(balanceEnrichment({ extractedPurchaseOrderNumber: 'PO-472750' }), undefined);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ totalPrice: '$5,909.50' })]);
    });

    it('does not apply to a deposit invoice, which keeps its own plan', async () => {
      const { workday } = await run(balanceEnrichment({
        extractedAmountDue: '$21,498.30',
        extractedPartialPayment: { label: 'Deposit Due', percent: '90%', amount: '$21,498.30' },
        emailBalanceDue: { amount: '$21,498.30', phrase: 'remaining balance' },
      }));
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Deposit invoice:');
      expect(notes).not.toContain('Balance invoice');
    });
  });

  describe('statement that carries a previous balance forward (fictional fixture)', () => {
    // previous balance $800.00 + payments $0.00 + new charges $1,091.00 = balance due $1,891.00. The OCR pass already
    // replaced the amount due with the new charges; the tax rows are the membership tax and the folio taxes.
    const statementEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      extractedInvoiceDate: '2026-11-01',
      extractedSuppliersInvoiceNumber: 'STMT-112626',
      extractedAmountDue: '$1,091.00',
      extractedTaxAmount: null,
      extractedLineSubtotal: { label: 'Subtotal', amount: '$1,031.00' },
      extractedPriorPayments: null,
      extractedOtherCharges: [
        { label: 'Membership Sales Tax', amount: '$60.00' },
        { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
        { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
        { label: 'Folio 200 - Local Tax 2%', amount: '$10.00' },
        { label: 'Folio 200 - Sales Tax 6%', amount: '$11.00' },
      ],
      extractedStatementCarryForward: {
        previousBalance: '$800.00',
        previousBalanceCents: 80000,
        payments: '$0.00',
        paymentsCents: 0,
        newCharges: '$1,091.00',
        newChargesCents: 109100,
        printedBalanceDue: '$1,891.00',
      },
      extractedInvoiceLines: [{ description: 'Dining and pro shop', quantity: 1, unitCost: '1000.00', totalPrice: '$1,000.00', hasDiscount: false }],
      ...overrides,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
      })),
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
    });
    const run = async (enrichment: Record<string, unknown>, earlierInvoices: string[] = []) => {
      const mocks = freshRequire();
      mocks.workday.findSupplierInvoiceNumbersByTotal.mockResolvedValue(earlierInvoices);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-statement/invoice.pdf')] } as any);
      return mocks;
    };

    it('submits the new charges with every tax row in header tax, as a draft, and names the earlier bill as a lead to confirm', async () => {
      const { workday, slack } = await run(statementEnrichment(), ['SUPIN-100001']);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedAmountDue).toBe('$1,091.00');
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 1000 })]);
      expect(submitArgs.extractedTaxAmount).toBe('91.00');
      expect(submitArgs).not.toHaveProperty('submit');
      expect(workday.findSupplierInvoiceNumbersByTotal).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ supplierWID: 'supplier-wid-1', totalCents: 80000, onOrBefore: '2026-11-01', excludeSuppliersInvoiceNumber: 'STMT-112626' })
      );

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Previous balance: The document prints a previous balance of $800.00');
      expect(notes).toContain('SUPIN-100001 from this supplier has the same total ($800.00) and is probably the bill for that period; confirm it covers the previous balance.');
      expect(notes).not.toContain('Ask the supplier');
      expect(submitArgs.buildNotes([{ field: 'supplier', label: 'default supplier' }])).toContain('SUPIN-100001 from the supplier first matched (this invoice was saved under the default supplier) has the same total');
      expect(notes).toContain('Amount check: Added 5 printed tax rows totaling $91.00 to header Tax_Amount so lines, freight, and tax equal the amount due. $31.00 of that is already inside the printed "Subtotal" $1,031.00');
      expect(notes).not.toContain('Review lines and header charges');
      expect(notes).not.toContain('Line subtotal review');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.extracted.amountDue).toBe('$1,091.00');
      expect(slackDetails.extracted.amountDueNote).toBe('new charges only, $800.00 previous balance left off');
    });

    it('tells AP to ask the supplier for the missing statement when no earlier invoice has that total', async () => {
      const { workday } = await run(statementEnrichment(), []);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('No earlier invoice from this supplier with a total of $800.00 was found in Workday');
      expect(notes).toContain('Ask the supplier for the missing statement or bill for that period.');
    });

    it('still books the new charges and asks for the statement when the Workday search fails', async () => {
      const mocks = freshRequire();
      mocks.workday.findSupplierInvoiceNumbersByTotal.mockRejectedValue(new Error('SOAP fault'));
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(statementEnrichment());
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-statement/invoice.pdf')] } as any);

      const submitArgs = mocks.workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedAmountDue).toBe('$1,091.00');
      expect(submitArgs.buildNotes([])).toContain('Workday was not searched for an earlier invoice');
    });

    it('adds nothing for a bill that carried no balance forward', async () => {
      const { workday, slack } = await run(statementEnrichment({ extractedStatementCarryForward: null }));

      expect(workday.findSupplierInvoiceNumbersByTotal).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Previous balance:');
      expect(slack.notifyResult.mock.calls[0][3].extracted).not.toHaveProperty('amountDueNote');
    });
  });

  describe('construction pay application with retainage (SUPIN-474922)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const supin474922Printed = { extractedLineSubtotal: supin474922PrintedHeader.extractedLineSubtotal, extractedRetainage: supin474922PrintedHeader.extractedRetainage };
    const payAppEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...supin474922Header,
      extractedInvoiceLines: supin474922Rows,
      ...overrides,
    });
    const poLine = (overrides: Record<string, unknown> = {}) => ({
      lineOrder: 1,
      purchaseOrderLineId: 'L1',
      purchaseOrderDocumentNumber: 'PO-900123',
      quantity: 1,
      unitCost: 612500,
      extendedAmount: 612500,
      ...overrides,
    });
    const po = (lines: any[]) => ({
      documentNumber: 'PO-900123',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines,
    });
    const run = async (enrichment: Record<string, unknown>, purchaseOrder?: any) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(purchaseOrder);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation((lines: any[]) => Promise.resolve({
        lines: lines.map((line, index) => ({
          lineOrder: index + 1,
          description: line.description,
          quantity: line.quantity,
          unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
          extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        })),
        appliedFallbacks,
      }));
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-pay-app/Pay App 3.pdf')] } as any);
      return mocks;
    };

    it('books the PDF as printed: $183,750.00 from the $551,250.00 completed to date, with $0.00 retainage', async () => {
      const { workday, invoiceLines } = await run(payAppEnrichment(supin474922Printed), po([poLine()]));

      const [candidates, poLines] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({ quantity: 1, totalPrice: '$183,750.00' })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'L1' })]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 183750 })]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Pay application: "Total Completed and Stored to Date" is $551,250.00, less "Total retainage" $0.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due');
      expect(notes).not.toContain('Amount check');
    });

    it('books the $183,750.00 current payment due on the PO line, not the $612,500.00 contract sum', async () => {
      const { workday, invoiceLines, slack } = await run(payAppEnrichment(), po([poLine()]));

      const [candidates, poLines, , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Pay application - current payment due (Contract Sum to Date $612,500.00)',
        quantity: 1,
        totalPrice: '$183,750.00',
      })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'L1' })]);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 183750 })]);
      expect(submitArgs.extractedAmountDue).toBe('$183,750.00');

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Pay application: "Contract Sum to Date" is $612,500.00, less "Retainage" (10%) $61,250.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due (1 printed line).');
      expect(notes).not.toContain('Balance invoice');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Line subtotal review');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice).toEqual(['Contract Sum to Date: $612,500.00 to date, less $61,250.00 retainage, less $367,500.00 previous payments, $183,750.00 current payment due. Submitted as one pay-application line, not the printed lines.']);
      expect(slackDetails.extracted.amountDueNote).toBe('pay application, $612,500.00 to date');
      expect(slackDetails.lineCount).toBe(1);
    });

    it('still books the current payment due when the PO could not be loaded', async () => {
      const { invoiceLines } = await run(payAppEnrichment(), undefined);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ totalPrice: '$183,750.00' })]);
    });

    it('keeps the printed lines and flags them when the figures do not reconcile', async () => {
      const { workday, invoiceLines, slack } = await run(payAppEnrichment({
        extractedRetainage: { label: 'Retainage', percent: '10%', amount: '$61,250.01' },
      }), po([poLine()]));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ description: 'Contract Sum to Date', totalPrice: '$612,500.00' })]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Pay application: This looks like a construction pay application, but the $612,500.00 contract total less $61,250.01 retainage and $367,500.00 in previous payments is $183,749.99, not the current payment due $183,750.00, so the printed lines were submitted unchanged.');
      expect(slack.notifyResult.mock.calls[0][3].balanceInvoice).toEqual(['Pay application not applied: the $612,500.00 contract total less $61,250.01 retainage and $367,500.00 in previous payments is $183,749.99, not the current payment due $183,750.00.']);
    });

    it.each([
      ['an unreadable retainage amount', { label: 'Retainage', percent: '10%', amount: 'TBD' }, 'the printed retainage "TBD" is not a readable amount'],
      ['a row that is not labeled retainage', { label: 'Tax', percent: '', amount: '$61,250.00' }, 'the printed row "Tax" is not labeled as retainage held'],
    ])('keeps the printed lines, flags the invoice, and keeps the amount check with %s', async (_name, extractedRetainage, reason) => {
      const { workday, invoiceLines, slack } = await run(payAppEnrichment({ extractedRetainage }), po([poLine()]));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ description: 'Contract Sum to Date', totalPrice: '$612,500.00' })]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(`Pay application: This looks like a construction pay application, but ${reason}`);
      expect(slack.notifyResult.mock.calls[0][3].balanceInvoice).toEqual([expect.stringContaining('Pay application not applied')]);
    });

    it('reconciles a deposit-like row beside retainage as a pay application, not a deposit', async () => {
      const { workday, invoiceLines } = await run(payAppEnrichment({
        extractedPartialPayment: { label: 'Progress Payment', percent: '', amount: '$183,750.00' },
      }), po([poLine()]));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ totalPrice: '$183,750.00' })]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Pay application: "Contract Sum to Date" is $612,500.00, less "Retainage" (10%) $61,250.00');
      expect(notes).not.toContain('Deposit invoice');
    });

    it('does not turn a retainage row read as a totals charge into an invoice line', async () => {
      const { invoiceLines } = await run(payAppEnrichment({
        extractedRetainage: null,
        extractedPriorPayments: null,
        extractedSummaryCharges: [{ label: 'Retainage', amount: '($61,250.00)' }],
      }), po([poLine()]));
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toEqual([expect.objectContaining({ description: 'Contract Sum to Date' })]);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(1);
    });
  });

  describe('pay application with retainage and no contract sum (SUPIN-479572, fictional fixture)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const enrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...payAppNoContractSumHeader,
      extractedInvoiceLines: payAppNoContractSumRows,
      ...overrides,
    });
    const po = (lines: any[]) => ({
      documentNumber: 'PO-900456',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines,
    });
    // Codes each row to `poLineIdFor(row)` the way the line merge links rows to PO lines.
    const run = async (result: Record<string, unknown>, purchaseOrder: any, poLineIdFor: (line: any) => string | null = () => 'POL-SOUTH', emailContext?: Record<string, string>) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(purchaseOrder);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(result);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation((lines: any[]) => Promise.resolve({
        lines: lines.map((line, index) => ({
          lineOrder: index + 1,
          description: line.description,
          quantity: line.quantity,
          unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
          extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
          purchaseOrderLineId: poLineIdFor(line),
        })),
        appliedFallbacks,
      }));
      await mocks.processor({ data: [{ ...attachmentRequest('new-invoices/req-pay-app-no-sum/Invoice 2210.pdf'), ...(emailContext ? { emailContext } : {}) }] } as any);
      return mocks;
    };

    it('codes the work lines first, then books one lump-sum line on the PO line they use', async () => {
      const { workday, invoiceLines, slack } = await run(enrichment(), po(payAppNoContractSumPoLines));

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
      const [workLines, workPoLines] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(workLines).toHaveLength(3);
      expect(workPoLines).toHaveLength(2);
      const [lumpLines, lumpPoLines] = invoiceLines.buildFinalInvoiceLines.mock.calls[1];
      expect(lumpLines).toEqual([expect.objectContaining({ quantity: 1, totalPrice: '$205,395.07' })]);
      expect(lumpPoLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'POL-SOUTH' })]);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 205395.07, purchaseOrderLineId: 'POL-SOUTH' })]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Pay application: The document prints no contract sum or completed-to-date total. Its 3 work lines total $216,205.34, less "5% Retainage" $10,810.27 is $205,395.07');
      expect(notes).toContain('3. "Services - P3 BASE COURSE W/ GEOGRID" $210,000.00\n"5% Retainage" -$10,810.27\nCurrent payment due $205,395.07');
      expect(notes).not.toContain('Amount check');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice).toEqual(['3 work lines $216,205.34, less $10,810.27 retainage, $205,395.07 current payment due (no contract sum printed). Submitted as one pay-application line, not the printed lines.']);
      expect(slackDetails.extracted.amountDueNote).toBe('pay application, $216,205.34 work less retainage');
      expect(slackDetails.amountMismatch).toBeUndefined();
    });

    it('leaves the PO line to the merge, with a warning, when the work lines are coded to several PO lines', async () => {
      const { workday, invoiceLines } = await run(enrichment(), po(payAppNoContractSumPoLines), (line) => (line.description.includes('P1') ? 'POL-NORTH' : 'POL-SOUTH'));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][1]).toHaveLength(2);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('The work lines were coded to several PO lines, so no single PO line could be picked for the $205,395.07 line and it was left to the line merge; check the PO line coding before approving.');
    });

    it('does not code the work lines first when the PO has one line', async () => {
      const { invoiceLines } = await run(enrichment(), po(payAppNoContractSumSinglePoLine));
      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(1);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([expect.objectContaining({ purchaseOrderLineId: 'POL-ONLY' })]);
    });

    it('keeps the AP note PO line: the note-named line takes the lump sum without coding the work lines first', async () => {
      const note = '<p>Use PO-900456 Line 1</p>';
      const { invoiceLines } = await run(enrichment(), po(payAppNoContractSumPoLines), () => 'POL-SOUTH', { subject: 'Invoice 2210', plainTextBody: 'Invoice attached', conversationParts: note, adminConversationParts: note });
      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(1);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([expect.objectContaining({ lineOrder: 1, purchaseOrderLineId: 'POL-NORTH' })]);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][2]).toContain('Invoice attached');
    });

    it('keeps the printed lines, flags the amount, and shows the arithmetic when the figures do not tie to the cent', async () => {
      const { workday, invoiceLines } = await run(enrichment({ extractedRetainage: { ...payAppNoContractSumRetainage, amount: '-10,810.28' } }), po(payAppNoContractSumPoLines));

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(1);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Pay application: This looks like a construction pay application, but the document prints no contract sum or completed-to-date total to reconcile the figures against, and the 3 printed lines ($216,205.34) less $10,810.28 retainage is $205,395.06');
      expect(notes).toContain('Line total review: Invoice lines total $216,205.34, but the amount due $205,395.07');
    });
  });

  describe('remaining-balance invoice, PO line larger than the balance (fictional fixture)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const overageEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...remainingBalanceOverageHeader,
      extractedInvoiceLines: remainingBalanceOverageRows,
      ...overrides,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
      })),
      appliedFallbacks,
    });
    const run = async (enrichment: Record<string, unknown>, po?: any) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(po);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-balance-overage/invoice.pdf')] } as any);
      return mocks;
    };
    const poWithFinalPaymentLine = {
      documentNumber: 'PO-EX0001',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines: remainingBalanceFinalPaymentPoLine.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EX0001' })),
    };

    it('books one $12,000.00 line on the final-payment PO line, netting the deposits and noting the amount it came in under', async () => {
      const { workday, invoiceLines, slack } = await run(overageEnrichment(), poWithFinalPaymentLine);

      const [candidates, poLines, , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Sub-Total (balance due of $42,650.00)',
        quantity: 1,
        totalPrice: '$12,000.00',
      })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'PL-EX1' })]);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 12000 })]);
      expect(submitArgs.extractedAmountDue).toBe('$12,000.00');

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('"Sub-Total" is $42,650.00, and $30,650.00 was already paid, which leaves the $12,000.00 amount due (3 printed lines).');
      expect(notes).toContain('The invoice was booked for $12,000.00 on the PO\'s "Final payment for all remaining event charges" line ($13,500.00), $1,500.00 under that line; AP should follow up with the PO owner about the difference.');
      expect(notes).not.toContain('check before approving');
      // A reconciled balance booking is intentionally reduced to one due line, so it must clear the printed-vs-due
      // mismatch rather than leaving it flagged alongside a note that says the line was already handled.
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Amount check');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice).toContainEqual(
        'Booked $12,000.00 on the PO\'s "Final payment for all remaining event charges" line ($13,500.00), $1,500.00 under that line.'
      );
      expect(slackDetails.lineCount).toBe(1);
      expect(slackDetails).not.toHaveProperty('lineReview');
      expect(slackDetails).not.toHaveProperty('chargeCheck');
    });

    it('falls back to the printed lines when several PO lines could be the final payment', async () => {
      const po = {
        ...poWithFinalPaymentLine,
        lines: remainingBalanceAmbiguousPoLines.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EX0001' })),
      };
      const { workday, invoiceLines, slack } = await run(overageEnrichment(), po);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('2 PO lines could be the remaining-balance line; check which one applies');
      // A rejected candidate must not clear the printed-vs-due mismatch: it stays flagged for review, not
      // silently booked as though the balance line had been applied.
      expect(notes).toContain('Line total review: Invoice lines total $42,650.00, but the amount due $12,000.00');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice).toEqual([
        'Remaining-balance invoice not applied: 2 PO lines could be the remaining-balance line; check which one applies.',
      ]);
      expect(slackDetails.lineReview).toEqual([
        'Line total review: Invoice lines total $42,650.00, but the amount due $12,000.00 less freight $0.00 and tax $0.00 is $12,000.00.'
        + ' Check for a duplicated or summary line, or a payment, credit, or discount applied outside the lines, before approving.',
      ]);
    });

    it('falls back to the printed lines when the only final-payment PO line is smaller than the balance', async () => {
      const po = {
        ...poWithFinalPaymentLine,
        lines: remainingBalanceShortPoLine.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EX0001' })),
      };
      const { workday, invoiceLines } = await run(overageEnrichment(), po);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(3);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain("the PO's final-payment line is only $9,000.00, less than the $12,000.00 amount due");
    });
  });

  describe('remaining-balance invoice, several PO lines for the amount due (fictional fixture)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const tiedEnrichment = () => ({
      ...baseEnrichmentResult,
      ...tiedBalanceHeader,
      extractedInvoiceLines: tiedBalanceRows,
    });
    const tiedPo = {
      documentNumber: 'PO-EXTIE1',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines: tiedBalancePoLines.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EXTIE1' })),
    };
    const mergeAsExtracted = (lines: any[], poLines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        ...(poLines?.length === 1 ? { purchaseOrderLineId: poLines[0].purchaseOrderLineId } : {}),
      })),
      appliedFallbacks,
    });
    // The first merge call codes the printed line; the pre-pass reads only its PO line.
    const codeTo = (purchaseOrderLineId: string | null) => (lines: any[], poLines: any[]) => poLines.length > 1
      ? Promise.resolve({ lines: lines.map((line, index) => ({ lineOrder: index + 1, description: line.description, quantity: 1, unitCost: 6200, extendedAmount: 6200, ...(purchaseOrderLineId ? { purchaseOrderLineId } : {}) })), appliedFallbacks })
      : mergeAsExtracted(lines, poLines);
    const run = async (codeAs: string | null) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(tiedPo);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(tiedEnrichment());
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(codeTo(codeAs));
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-tied-balance/invoice.pdf')] } as any);
      return mocks;
    };

    it('books one amount-due line on the PO line the printed line was coded to, with the subtotal less payments in the note', async () => {
      const { workday, invoiceLines, slack } = await run(TIED_APRIL_PO_LINE_ID);

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
      const [printed, printedPoLines] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(printed).toEqual(tiedBalanceRows);
      expect(printedPoLines).toHaveLength(12);
      const [candidates, poLines, , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[1];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Example Network Service - April 2026 Installment: $6,200.00 less $1,200.00 Payments/Credits',
        quantity: 1,
        totalPrice: '$5,000.00',
      })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: TIED_APRIL_PO_LINE_ID })]);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 5000, purchaseOrderLineId: TIED_APRIL_PO_LINE_ID })]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('"Subtotal" is $6,200.00, and $1,200.00 was already paid, which leaves the $5,000.00 amount due (1 printed line).');
      expect(notes).toContain('Several PO lines are for $5,000.00, so the PO line the printed line was matched to ("APRIL 2026 - Retainer") was picked for the balance line.');
      expect(notes).not.toContain('check before approving');
      expect(notes).not.toContain('Line total review');
      expect(slack.notifyResult.mock.calls[0][3].balanceInvoice).toContain(
        'Several PO lines are for $5,000.00, so the PO line the printed line was matched to ("APRIL 2026 - Retainer") was picked for the balance line.'
      );
    });

    it.each([
      ['a consumed PO line', TIED_JANUARY_PO_LINE_ID, 'which is already fully invoiced or closed'],
      ['no PO line', null, 'the printed line matched no PO line'],
    ])('keeps the printed line and says so when it is coded to %s', async (_name, codeAs, why) => {
      const { workday, invoiceLines } = await run(codeAs);

      expect(invoiceLines.buildFinalInvoiceLines).toHaveBeenCalledTimes(2);
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[1][0]).toEqual([expect.objectContaining({ totalPrice: '6,200.00' })]);
      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain(`several PO lines are for $5,000.00, and`);
      expect(notes).toContain(why);
      expect(notes).toContain('Line total review');
    });
  });

  describe('final event bill with a service fee, two taxes, and payments received (fictional fixture)', () => {
    const appliedFallbacks = { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false };
    const finalBillEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...eventFinalBalanceHeader,
      extractedInvoiceLines: eventFinalBalanceRows,
      ...overrides,
    });
    const mergeAsExtracted = (lines: any[]) => Promise.resolve({
      lines: lines.map((line, index) => ({
        lineOrder: index + 1,
        description: line.description,
        quantity: line.quantity,
        unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
        extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
      })),
      appliedFallbacks,
    });
    const po = {
      documentNumber: 'PO-EXFB01',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      lines: eventFinalBalancePoLine.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EXFB01' })),
    };
    const run = async (enrichment: Record<string, unknown>) => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue(po);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichment);
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-final-balance/invoice.pdf')] } as any);
      return mocks;
    };

    it('books one line for the amount due less tax, puts both taxes in the header, and drops no charge', async () => {
      const { workday, invoiceLines, slack } = await run(finalBillEnrichment());

      const [candidates, poLines, , , , , quantityDisplayed] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Final balance due after payments received of $20,000.00 ("Charges" $41,300.00 + "Administratve Fee" $5,900.00; taxes $4,100.00 in header tax)',
        quantity: 1,
        totalPrice: '$27,200.00',
      })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'PL-FB1' })]);
      expect(quantityDisplayed).toBe(true);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 27200 })]);
      expect(submitArgs.extractedAmountDue).toBe('$31,300.00');
      expect(submitArgs.extractedTaxAmount).toBe('4100.00');
      expect(submitArgs.taxCleared).toBeFalsy();

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('total $51,300.00, and $20,000.00 was already paid, which leaves the $31,300.00 amount due (5 printed lines).');
      expect(notes).toContain('"Sales Tax" $3,400.00 + "Mixed Beverage Tax" $700.00');
      expect(notes).toContain('No printed charge was dropped.');
      expect(notes).not.toContain('printed as tax but not added');
      expect(notes).not.toContain('Line total review');
      expect(notes).not.toContain('Amount check');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.extracted.taxAmount).toBe('4100.00');
      expect(slackDetails.extracted.amountDueNote).toBe('final balance after $20,000.00 paid');
      expect(slackDetails.lineCount).toBe(1);
      expect(slackDetails).not.toHaveProperty('lineReview');
      expect(slackDetails).not.toHaveProperty('chargeCheck');
    });

    it('clears the header tax when a printed refund cancels it, so the draft is not billed above the amount due', async () => {
      const { workday, slack } = await run(finalBillEnrichment({
        extractedAmountDue: '$6,500.00',
        extractedTaxAmount: '$800.00',
        extractedLineSubtotal: { label: 'Charges', amount: '$10,000.00' },
        extractedInvoiceLines: [eventFinalBalanceRows[3]].map(line => ({ ...line, unitCost: '$10,000.00', totalPrice: '$10,000.00' })),
        extractedPriorPayments: [{ label: 'Payments Received', amount: '($4,000.00)' }],
        extractedSummaryCharges: [{ label: 'Service Charge', amount: '$500.00' }],
        extractedOtherCharges: [{ label: 'Sales Tax Refund', amount: '-$800.00' }],
      }));

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 6500 })]);
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('"Sales Tax" $800.00 + "Sales Tax Refund" -$800.00');
      expect(notes).not.toContain('Amount check');
      expect(slack.notifyResult.mock.calls[0][3]).not.toHaveProperty('chargeCheck');
    });

    it('books a balance smaller than the printed taxes as one line with no header tax, coded from a fully invoiced PO line without linking it', async () => {
      const mocks = freshRequire();
      mocks.workday.loadPurchaseOrder.mockResolvedValue({
        ...po,
        documentNumber: 'PO-EXFB02',
        lines: smallDueConsumedPoLine.map((line: any) => ({ ...line, purchaseOrderDocumentNumber: 'PO-EXFB02' })),
      });
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(finalBillEnrichment({
        ...smallDueHeader,
        extractedInvoiceLines: smallDueRows,
        emailBalanceDue: { amount: '$200', phrase: 'a remaining $200', reason: 'gratuity increased' },
      }));
      mocks.invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-small-due/invoice.pdf')] } as any);
      const { workday, invoiceLines, slack } = mocks;

      const [candidates, poLines] = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
      expect(candidates).toEqual([expect.objectContaining({
        description: 'Final balance',
        quantity: 1,
        totalPrice: '$200.00',
        pinnedPurchaseOrderLineId: 'PL-SD1',
      })]);
      expect(poLines).toEqual([expect.objectContaining({ purchaseOrderLineId: 'PL-SD1' })]);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 200 })]);
      expect(submitArgs.extractedAmountDue).toBe('$200.00');
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);

      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Tax Amount: none billed (the printed taxes "Sales Tax" $2,400.00 + "Mixed Beverage Tax" $600.00 are not billed on this final balance)');
      expect(notes).toContain('which leaves the $200.00 amount due (4 printed lines).');
      expect(notes).toContain('The printed taxes are not booked on this invoice.');
      expect(notes).not.toContain('No printed charge was dropped');
      expect(notes).not.toContain('Amount check');
      expect(notes).not.toContain('Line total review');

      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.extracted).not.toHaveProperty('taxAmount', expect.anything());
      expect(slackDetails.extracted.amountDueNote).toBe('final balance after $36,800.00 paid');
      expect(slackDetails.lineCount).toBe(1);
      expect(slackDetails).not.toHaveProperty('chargeCheck');
    });

    it('does not claim one line in the notes or Slack when an email budget split turns the balance into several lines', async () => {
      const mocks = freshRequire();
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(finalBillEnrichment({
        ...smallDueHeader,
        extractedInvoiceLines: smallDueRows,
      }));
      const share = (lineOrder: number) => ({
        lineOrder, description: 'Final balance', quantity: 1, unitCost: 100, extendedAmount: 100,
      });
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [share(1), share(2)],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map(),
      });
      await mocks.processor({ data: [attachmentRequest('new-invoices/req-small-due-split/invoice.pdf')] } as any);
      const { workday, slack } = mocks;

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines).toHaveLength(2);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('the invoice bills only the $200.00 balance with no header tax or freight');
      expect(notes).not.toMatch(/as one line|one \$200\.00 balance line/);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineCount).toBe(2);
      expect(slackDetails.balanceInvoice.join(' ')).not.toMatch(/one \$200\.00 balance line/);
    });

    it('hands an email budget split the balance line total and the amount due, not the printed tax', async () => {
      const { processor, invoiceEnrichment, invoiceLines, workday } = freshRequire();
      const { findDocumentsByReferenceIds } = require('../lib/database.js');
      findDocumentsByReferenceIds.mockResolvedValue(new Map([
        ['310', [{ workday_id: 'email-company-wid', type: 'company', content: 'PGA Company', metadata: { companyReferenceId: '310', companyName: 'PGA Company' } }]],
      ]));
      workday.loadPurchaseOrder.mockResolvedValue(po);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(finalBillEnrichment({
        emailWorktags: {
          event: null, lineOfBusiness: null, fund: null, costCenter: null, spendCategory: null,
          company: { extracted: '310', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '310' },
        },
        emailBudgetSplits: [
          {
            label: 'Events Budget', amount: '$13,600.00', percent: null, equalShare: null, event: null, fund: null,
            costCenter: { extracted: 'Events', name: 'CC-Events', code: 'CC-Events' },
            lineOfBusiness: { extracted: 'Events', referenceId: 'LOB-Events' },
            spendCategory: { extracted: 'Catering', name: 'Catering', referenceId: 'SC-Catering' },
          },
          {
            label: 'Hospitality Budget', amount: '$13,600.00', percent: null, equalShare: null, event: null, fund: null,
            costCenter: { extracted: 'Hospitality', name: 'CC-Hospitality', code: 'CC-Hospitality' },
            lineOfBusiness: { extracted: 'Hospitality', referenceId: 'LOB-Hospitality' },
            spendCategory: { extracted: 'Catering', name: 'Catering', referenceId: 'SC-Catering' },
          },
        ],
      }));
      invoiceLines.buildFinalInvoiceLines.mockImplementation(mergeAsExtracted);

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-final-balance-budget/invoice.pdf'), emailContext: { plainTextBody: 'Company 310.' } }]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
        budgetSplitBaseCents: 2720000,
        budgetSplitGrossCents: 3130000,
      }));
    });

    it('keeps the printed lines and the amount check when the payments do not tie', async () => {
      const { workday, invoiceLines, slack } = await run(finalBillEnrichment({ extractedPriorPayments: [{ label: 'Payments Received', amount: '$12,000.00' }] }));

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][0]).toHaveLength(5);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBe('$3,400.00');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('counting every printed charge and tax ($10,000.00 beyond the contract total) as well leaves $39,300.00, which is not the amount due either');
      expect(notes).toContain('Line total review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.balanceInvoice[0]).toContain('Remaining-balance invoice not applied');
      expect(slackDetails.lineReview).toBeDefined();
    });
  });

  describe('PO supplier', () => {
    const poWithSupplier = {
      documentNumber: 'PO-414373',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      supplier: { workdayId: 'club-pro-wid', descriptor: 'CLUB PRO GOLF GROUP LLC' },
      lines: [{ lineOrder: 1, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143', purchaseOrderDocumentNumber: 'PO-414373', description: 'Cart' }],
    };
    const poLinkedLines = [{ lineOrder: 1, description: 'Cart', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143' }];
    const enrichmentFor = (supplierName: string) => ({
      ...baseEnrichmentResult,
      supplier: {
        ...baseEnrichmentResult.supplier,
        extractedInformation: { supplierName, memo: 'Carts' },
        resolvedSupplier: { workdayId: 'golf-gear-wid', supplierName: 'GOLF GEAR LTD', confidence: 0.9, reason: 'Letterhead' },
      },
      extractedPurchaseOrderNumber: 'PO-414373',
    });
    const run = async (supplierName: string) => {
      const loaded = freshRequire();
      loaded.workday.loadPurchaseOrder.mockResolvedValue(poWithSupplier);
      loaded.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(enrichmentFor(supplierName));
      loaded.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({ lines: poLinkedLines, appliedFallbacks: {}, relatedLobByCostCenter: new Map() });
      return loaded;
    };

    const submitted = (workday: any) => workday.submitNewSupplierInvoice.mock.calls[0][1];

    it('submits the PO supplier up front when the invoice names the same company', async () => {
      const { processor, workday } = await run('Club Pro Golf Group');

      await processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(submitted(workday).supplierWID).toBe('club-pro-wid');
      expect(submitted(workday).buildNotes([])).toContain(
        'Supplier from PO: Set to CLUB PRO GOLF GROUP LLC, the supplier on PO-414373. The invoice names GOLF GEAR LTD (name "Club Pro Golf Group" matches "CLUB PRO GOLF GROUP LLC").'
      );
    });

    it('submits the PO supplier for PO-414373 and asks AP to confirm the PO number when the invoice names an unrelated company', async () => {
      const { processor, workday, slack } = await run('GOLF GEAR LTD');

      await processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-2/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

      expect(submitted(workday).supplierWID).toBe('club-pro-wid');
      expect(submitted(workday).buildNotes([])).toContain(
        'The invoice names GOLF GEAR LTD, which does not look like the same company; confirm the PO number.'
      );
      const details = slack.notifyResult.mock.calls.find((call: any[]) => call[1] === 'success')?.[3];
      expect(details.supplier).toEqual({
        status: 'po',
        resolvedName: 'CLUB PRO GOLF GROUP LLC',
        isDefault: false,
        purchaseOrderNumber: 'PO-414373',
        review: 'Supplier set from PO-414373 (CLUB PRO GOLF GROUP LLC); the invoice names GOLF GEAR LTD, which does not look like the same company. Confirm the PO number.',
      });
    });

    it('submits the PO supplier when the invoice supplier was not resolved', async () => {
      const loaded = await run('Club Pro Golf');
      loaded.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...enrichmentFor('Club Pro Golf'),
        supplier: { ...enrichmentFor('Club Pro Golf').supplier, status: 'not_found', resolvedSupplier: undefined },
      });

      await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-3/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

      expect(submitted(loaded.workday).supplierWID).toBe('club-pro-wid');
      const details = loaded.slack.notifyResult.mock.calls.find((call: any[]) => call[1] === 'success')?.[3];
      expect(details.supplier).toEqual(expect.objectContaining({ status: 'po', isDefault: false }));
    });

    it('adds no supplier note when the invoice already resolved to the PO supplier', async () => {
      const loaded = await run('Club Pro Golf Group');
      loaded.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...enrichmentFor('Club Pro Golf Group'),
        supplier: {
          ...enrichmentFor('Club Pro Golf Group').supplier,
          resolvedSupplier: { workdayId: 'club-pro-wid', supplierName: 'CLUB PRO GOLF GROUP LLC', confidence: 0.9, reason: 'Letterhead' },
        },
      });

      await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-4/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

      expect(submitted(loaded.workday).supplierWID).toBe('club-pro-wid');
      expect(submitted(loaded.workday).buildNotes([])).not.toContain('Supplier from PO');
    });

    describe('on a Closed PO', () => {
      const closedPo = { ...poWithSupplier, documentStatus: { id: 'CLOSED', descriptor: 'Closed' } };
      const runClosed = async (supplierName: string) => {
        const loaded = await run(supplierName);
        loaded.workday.loadPurchaseOrder.mockResolvedValue(closedPo);
        return loaded;
      };

      it('submits under the invoice supplier, unlinked from PO lines, with the PO coding and an event note', async () => {
        const loaded = await runClosed('GOLF GEAR LTD');
        loaded.invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
          lines: [{ ...poLinkedLines[0], costCenterId: 'CC-PO', eventId: null }],
          appliedFallbacks: {},
          relatedLobByCostCenter: new Map(),
          unresolvedEventNames: ['2026 Spring Demo Summit'],
        });

        await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-closed/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

        const args = submitted(loaded.workday);
        expect(args.supplierWID).toBe('golf-gear-wid');
        expect(args.omitPurchaseOrderLineReference).toBe(true);
        expect(args.finalLines[0]).toEqual(expect.objectContaining({ costCenterId: 'CC-PO', eventId: null }));
        const notes = args.buildNotes([]);
        expect(notes).toContain('PO-414373 is Closed or Pending Close');
        expect(notes).not.toContain('Supplier from PO:');
        expect(notes).toContain('Event not applied: "2026 Spring Demo Summit" is not an event the purchase order carries on the line it was matched to');
        const details = loaded.slack.notifyResult.mock.calls.find((call: any[]) => call[1] === 'success')?.[3];
        expect(details.supplier.status).not.toBe('po');
        expect(details.supplier.review).toContain('PO-414373');
      });

      it('submits under the default supplier, not the PO supplier, when the invoice supplier is not resolved', async () => {
        process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
        try {
          const loaded = await runClosed('Fairway Event Services');
          loaded.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
            ...enrichmentFor('Fairway Event Services'),
            supplier: { ...enrichmentFor('Fairway Event Services').supplier, status: 'not_found', resolvedSupplier: undefined },
          });

          await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-closed-2/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

          expect(submitted(loaded.workday).supplierWID).not.toBe('club-pro-wid');
          expect(submitted(loaded.workday).supplierWID).toBe('default-supplier-wid');
        } finally {
          delete process.env.WORKDAY_DEFAULT_SUPPLIER_WID;
        }
      });

      it('treats Pending Close the same way', async () => {
        const loaded = await runClosed('GOLF GEAR LTD');
        loaded.workday.loadPurchaseOrder.mockResolvedValue({ ...poWithSupplier, documentStatus: { id: 'PENDING_CLOSE', descriptor: 'Pending Close' } });

        await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-closed-4/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

        expect(submitted(loaded.workday).supplierWID).toBe('golf-gear-wid');
        expect(submitted(loaded.workday).omitPurchaseOrderLineReference).toBe(true);
      });

      it('still submits the PO supplier when the invoice names the same company', async () => {
        const loaded = await runClosed('Club Pro Golf Group');

        await loaded.processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-closed-3/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

        expect(submitted(loaded.workday).supplierWID).toBe('club-pro-wid');
      });
    });

    it('keeps the invoice supplier when the PO is not found in Workday', async () => {
      const { processor, workday } = await run('GOLF GEAR LTD');
      workday.loadPurchaseOrder.mockResolvedValue(undefined);

      await processor({ data: [{ ...attachmentRequest('new-invoices/req-po-supplier-5/invoice.pdf'), emailContext: { plainTextBody: 'PO-414373' } }] } as any);

      expect(submitted(workday).supplierWID).toBe('golf-gear-wid');
      expect(submitted(workday).buildNotes([])).not.toContain('Supplier from PO');
    });
  });

  it('should keep PO company and line coding but omit PO line refs for a Closed PO', async () => {
    const parsedPo = {
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      documentStatus: { id: 'CLOSED', descriptor: 'Closed' },
      lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-1', purchaseOrderDocumentNumber: 'PO-414498', description: 'Summit ENG' }]
    };
    const poCodedLines = [{
      lineOrder: 1,
      description: 'Summit ENG',
      quantity: 1,
      unitCost: 100,
      extendedAmount: 100,
      purchaseOrderLineId: 'POL-1',
      costCenterId: 'CC-PO',
      spendCategoryId: 'SC-PO',
    }];

    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue(parsedPo);
    workday.submitNewSupplierInvoice.mockResolvedValue({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }],
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({ lines: poCodedLines, appliedFallbacks: {}, relatedLobByCostCenter: new Map() });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-closed-po/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-414498' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual(parsedPo.lines);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-414498');
    expect(submitArgs.omitPurchaseOrderLineReference).toBe(true);
    expect(submitArgs.finalLines[0]).toEqual(expect.objectContaining({
      purchaseOrderLineId: 'POL-1',
      costCenterId: 'CC-PO',
      spendCategoryId: 'SC-PO',
    }));

    const closedNote = 'PO-414498 is Closed or Pending Close; invoice lines were coded from the PO but not linked to PO lines.';
    const closedNotes = submitArgs.buildNotes([{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }]);
    expect(closedNotes).toContain(closedNote);
    expect(closedNotes).not.toContain('omitted PO line reference');
    expect(submitArgs.buildNotes([])).not.toContain('Closed or Pending Close');
    expect(slack.notifyResult.mock.calls[0][3].appliedFallbacks).toEqual([closedNote]);
  });

  it('reports the saved-description warning once in the Workday note and in Slack after a closed-PO retry', async () => {
    const parsedPo = {
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
      documentStatus: { id: 'CLOSED', descriptor: 'Closed' },
      lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-1', purchaseOrderDocumentNumber: 'PO-414498', description: 'Summit ENG' }]
    };
    const poCodedLines = [{
      lineOrder: 1,
      description: 'Summit ENG',
      quantity: 1,
      unitCost: 100,
      extendedAmount: 100,
      purchaseOrderLineId: 'POL-1',
      costCenterId: 'CC-PO',
      spendCategoryId: 'SC-PO',
    }];

    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue(parsedPo);
    workday.submitNewSupplierInvoice.mockResolvedValue({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [
        { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
        { field: 'purchaseOrderLineWording', label: jest.requireActual('../lib/workday.js').savedDescriptionWarningLabel(['Delivery Charge']) },
      ],
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({ lines: poCodedLines, appliedFallbacks: {}, relatedLobByCostCenter: new Map() });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-closed-po/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-414498' }
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual(parsedPo.lines);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-414498');
    expect(submitArgs.omitPurchaseOrderLineReference).toBe(true);
    expect(submitArgs.finalLines[0]).toEqual(expect.objectContaining({
      purchaseOrderLineId: 'POL-1',
      costCenterId: 'CC-PO',
      spendCategoryId: 'SC-PO',
    }));

    const warning: string = jest.requireActual('../lib/workday.js').savedDescriptionWarningLabel(['Delivery Charge']);
    const notes = submitArgs.buildNotes([
      { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
      { field: 'purchaseOrderLineWording', label: warning },
    ]);
    expect(notes).toContain(`\n\nPurchase order lines: ${warning}`);
    expect(notes.match(/Check the description and coding of/g)).toHaveLength(1);
    expect(notes).not.toContain('Fallback values applied');
    expect(slack.notifyResult.mock.calls[0][3].appliedFallbacks).toContain(warning);
    expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNotLinked).toBe(true);
  });

  const monthlyPoLines = (fullyInvoicedThrough: number) => Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const mm = String(month).padStart(2, '0');
    return {
      lineOrder: month,
      purchaseOrderLineId: `POL-${mm}`,
      purchaseOrderDocumentNumber: 'PO-414498',
      description: 'Monthly retainer',
      startDate: `2026-${mm}-01`,
      endDate: `2026-${mm}-28`,
      ...(month <= fullyInvoicedThrough ? { invoiceStatus: { id: 'FULLY_INVOICED', descriptor: 'Fully Invoiced' } } : {}),
    };
  });

  it('should send every PO line, flagged by availability, with the invoice date and service period, to the line merge', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: monthlyPoLines(8),
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-414498',
      extractedInvoiceDate: '2026-09-05',
      extractedServicePeriod: 'September 2026',
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{ ...attachmentRequest('new-invoices/req-monthly-po/invoice.pdf'), emailContext: { subject: 'PO-414498' } }]
    } as any);

    const mergeCall = invoiceLines.buildFinalInvoiceLines.mock.calls[0];
    expect(mergeCall[1]).toHaveLength(12);
    expect(mergeCall[1].filter((line: any) => line.availableForInvoicing).map((line: any) => line.purchaseOrderLineId))
      .toEqual(['POL-09', 'POL-10', 'POL-11', 'POL-12']);
    expect(mergeCall[7]).toEqual({ invoiceDate: '2026-09-05', servicePeriod: 'September 2026' });
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.omitPurchaseOrderLineReference).toBeUndefined();
  });

  it('should keep every line of a Closed PO as coding context and skip date-based selection', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const lines = monthlyPoLines(8);
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      documentStatus: { id: 'CLOSED', descriptor: 'Closed' },
      lines,
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-414498',
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{ ...attachmentRequest('new-invoices/req-closed-consumed-po/invoice.pdf'), emailContext: { subject: 'PO-414498' } }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual(lines);
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][7]).toBeUndefined();
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.omitPurchaseOrderLineReference).toBe(true);
    expect(submitArgs.buildNotes([{ field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' }]))
      .toContain('PO-414498 is Closed or Pending Close');

    const bothNotes = submitArgs.buildNotes([
      { field: 'purchaseOrderLine', label: 'omitted PO line reference (PO closed or pending close)' },
      { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' },
    ]);
    expect(bothNotes.match(/Purchase order lines: /g)).toHaveLength(2);
    expect(bothNotes).toContain('PO-414498 is Closed or Pending Close');
    expect(bothNotes).toContain('Invoice lines that matched lines on PO-414498 already fully invoiced');
    expect(bothNotes).not.toContain('Fallback values applied');
  });

  it('should keep consumed PO lines for coding and report the dropped references by their own note', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    const allInvoiced = monthlyPoLines(12);
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: allInvoiced,
    });
    const consumedFallback = { field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' };
    workday.submitNewSupplierInvoice.mockResolvedValue({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
      appliedFallbacks: [consumedFallback],
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-414498',
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{ ...attachmentRequest('new-invoices/req-consumed-po/invoice.pdf'), emailContext: { subject: 'PO-414498' } }]
    } as any);

    const mergedPoLines = invoiceLines.buildFinalInvoiceLines.mock.calls[0][1];
    expect(mergedPoLines.map((line: any) => line.purchaseOrderLineId)).toEqual(allInvoiced.map((line) => line.purchaseOrderLineId));
    expect(mergedPoLines.every((line: any) => line.availableForInvoicing === false)).toBe(true);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.omitPurchaseOrderLineReference).toBeUndefined();
    const consumedNote = 'Invoice lines that matched lines on PO-414498 already fully invoiced or closed were coded from the PO but not linked to PO lines.';
    const notes = submitArgs.buildNotes([consumedFallback]);
    expect(notes).toContain(consumedNote);
    expect(notes).not.toContain('Closed or Pending Close');
    expect(notes).not.toContain('Fallback values applied');
    expect(slack.notifyResult.mock.calls[0][3].appliedFallbacks).toEqual([consumedNote]);
  });

  describe('PO named in an Intercom note', () => {
    const arrowNote = "<p>Don't use the PO on the invoice. use PO-413672 Line 7</p>";
    const notePo = {
      documentNumber: 'PO-413672',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: Array.from({ length: 8 }, (_, index) => ({
        lineOrder: index + 1,
        purchaseOrderLineId: `POL-413672-${index + 1}`,
        purchaseOrderDocumentNumber: 'PO-413672',
        description: 'Pest control service',
      })),
    };
    const invoicePo = {
      documentNumber: 'PO-411406',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-411406-1',
        purchaseOrderDocumentNumber: 'PO-411406',
        description: 'Pest control service',
        invoiceStatus: { id: 'FULLY_INVOICED', descriptor: 'Fully Invoiced' },
      }],
    };
    const loadArrowPos = (workday: any, available: Record<string, unknown> = { 'PO-413672': notePo, 'PO-411406': invoicePo }) => {
      workday.loadPurchaseOrder.mockImplementation(async (_ctx: unknown, poNumber: string) => available[poNumber]);
    };
    const arrowRequest = (key: string, emailContext: Record<string, string>) => ({
      ...attachmentRequest(`new-invoices/${key}/invoice.pdf`),
      emailContext: { subject: 'ARROW EXTERMINATORS INC invoice 69962682', plainTextBody: 'Invoice attached', ...emailContext },
    });

    it('uses the note PO and line over the stale invoice PO (Arrow Exterminators)', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: '411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-arrow-note-po', { conversationParts: arrowNote, adminConversationParts: arrowNote })]
      } as any);

      expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-413672']);
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][5]).toEqual(
        expect.objectContaining({ documentNumber: 'PO-413672' })
      );
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
        expect.objectContaining({ lineOrder: 7, purchaseOrderLineId: 'POL-413672-7' })
      ]);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: Used PO-413672 Line 7 from the Intercom note instead of PO-411406 on the invoice.'
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderSource: 'note',
        purchaseOrderLine: 7,
        invoicePurchaseOrderNumber: 'PO-411406',
      }));
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNotLinked).toBeUndefined();
    });

    it('uses the note PO when the note also names the invoice PO it rejects', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'Not PO 411406 — use PO-413672';

      await processor({
        data: [arrowRequest('req-note-rejects-invoice-po', { conversationParts: note, adminConversationParts: note })]
      } as any);

      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toHaveLength(8);
    });

    it('uses the note PO tied to this invoice when the note covers several invoices', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: '69962682',
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'PO 413672 Line 7 for invoice 69962682; PO-411406 for invoice 69962699';

      await processor({
        data: [arrowRequest('req-note-po-for-this-invoice', { conversationParts: note, adminConversationParts: note })]
      } as any);

      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
        expect.objectContaining({ lineOrder: 7, purchaseOrderLineId: 'POL-413672-7' })
      ]);
      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderSource: 'note',
        purchaseOrderLine: 7,
      }));
    });

    it('keeps the invoice PO for an invoice the note does not name', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: '69962699',
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'Invoice 69962682: use PO-413672 Line 7';

      await processor({
        data: [arrowRequest('req-note-names-other-invoice', { conversationParts: note, adminConversationParts: note })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: The Intercom note names PO-413672 for invoice 69962682, not this invoice (69962699); kept PO-411406.'
      );
    });

    it('says the note PO was for another invoice when the invoice number was not read', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: null,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'use PO-413672 Line 7 for invoice 69962682';

      await processor({
        data: [arrowRequest('req-note-invoice-number-unread', { conversationParts: note, adminConversationParts: note })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: The Intercom note names PO-413672 for invoice 69962682, not this invoice; kept PO-411406.'
      );
    });

    it('keeps the invoice PO when the note confirms it for this invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: '69962699',
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'PO 413672 Line 7 for invoice 69962682; PO-411406 for invoice 69962699';

      await processor({
        data: [arrowRequest('req-note-confirms-invoice-po', { conversationParts: note, adminConversationParts: note })]
      } as any);

      expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-411406']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).not.toContain('Intercom note');
    });

    describe('one PO with a different line for each invoice (Clean Scapes)', () => {
      const cleanScapesPo = {
        documentNumber: 'PO-413785',
        company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
        lines: Array.from({ length: 19 }, (_, index) => ({
          lineOrder: index + 1,
          purchaseOrderLineId: `POL-413785-${index + 1}`,
          purchaseOrderDocumentNumber: 'PO-413785',
          description: 'Landscaping Maintenance',
        })),
      };
      const tristanNote = '<p>Both invoices go to PO-413785 - make invoice 101535 go to line 8, make invoice 101547 go to line 15</p>';
      const processInvoice = async (invoiceNumber: string, note: string, key: string) => {
        const modules = freshRequire();
        modules.workday.loadPurchaseOrder.mockImplementation(async (_ctx: unknown, poNumber: string) => (
          poNumber === 'PO-413785' ? cleanScapesPo : undefined
        ));
        modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
          ...baseEnrichmentResult,
          extractedSuppliersInvoiceNumber: invoiceNumber,
          extractedPurchaseOrderNumber: null,
        });
        modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        await modules.processor({
          data: [{
            ...attachmentRequest(`new-invoices/${key}/invoice.pdf`),
            emailContext: {
              subject: `Clean Scapes invoice ${invoiceNumber}`,
              plainTextBody: 'Invoice attached',
              conversationParts: note,
              adminConversationParts: note,
            },
          }]
        } as any);
        return modules;
      };

      it.each([['101535', 8], ['101547', 15]])('gives invoice %s PO-413785 line %i from the same note', async (invoiceNumber, line) => {
        const { workday, slack, invoiceEnrichment, invoiceLines } = await processInvoice(invoiceNumber, tristanNote, `req-both-${invoiceNumber}`);

        expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-413785']);
        expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][5]).toEqual(
          expect.objectContaining({ documentNumber: 'PO-413785' })
        );
        expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
          expect.objectContaining({ lineOrder: line, purchaseOrderLineId: `POL-413785-${line}` })
        ]);
        expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
          purchaseOrderNumber: 'PO-413785',
          purchaseOrderSource: 'note',
          purchaseOrderLine: line,
        }));
        const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
        expect(notes).toContain(`Purchase order: Used PO-413785 Line ${line} from the Intercom note.`);
        expect(notes).not.toContain('not this invoice');
      });

      it('uses the PO for an invoice whose number was not read when the note gives it to both invoices', async () => {
        const { slack } = await processInvoice('', tristanNote, 'req-both-unread');

        expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413785');
      });

      it('says no line was pinned when the note gives this invoice conflicting lines', async () => {
        const note = 'Invoice 101535: use PO-413785 Line 8, not Line 9';
        const { workday, invoiceLines, slack } = await processInvoice('101535', note, 'req-conflicting-lines');

        expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toHaveLength(19);
        expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderLine).toBeUndefined();
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(
          'Purchase order: Used PO-413785 from the Intercom note. The note gives this invoice conflicting PO lines, so no line was pinned and every PO line was considered.'
        );
      });

      it('names the missing line when the invoice line is not on the PO', async () => {
        const { workday, invoiceLines } = await processInvoice('101547', 'Invoice 101547: PO-413785 Line 40', 'req-line-not-on-po');

        expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toHaveLength(19);
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(
          'The note names Line 40, which is not on PO-413785, so every PO line was considered.'
        );
      });
    });

    it('uses the PO named in the supplier reply that carried the invoice over the invoice PO', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-supplier-reply-po', {
          plainTextBody: 'Invoice attached\n\nPlease use PO-413672',
          conversationParts: 'Please use PO-413672',
          messageBody: '<p>Please use PO-413672</p>',
        })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: Used PO-413672 from the email or conversation instead of PO-411406 on the invoice.'
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderSource: 'conversation',
        invoicePurchaseOrderNumber: 'PO-411406',
      }));
    });

    it('keeps the invoice PO when only an older message in the thread names another PO', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const olderReply = 'Please reference PO-413672 on future invoices';

      await processor({
        data: [arrowRequest('req-older-message-po', {
          plainTextBody: `Invoice attached\n\n${olderReply}\n\nNew invoice attached`,
          conversationParts: `${olderReply}\n\nNew invoice attached`,
          messageBody: 'New invoice attached',
        })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).not.toContain('from the email or conversation');
    });

    it('ignores the thread subject for an invoice attached to a later reply', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-413672',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-stale-subject-po', {
          subject: 'Re: Invoice 1182, PO-411406',
          plainTextBody: 'Invoice 1182 attached\n\nOctober invoice attached',
          conversationParts: 'October invoice attached',
          messageBody: 'October invoice attached',
        })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(submitArgs.buildNotes([])).not.toContain('from the email or conversation');
    });

    it('uses the PO in the subject of the source email that carried the invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-source-subject-po', {
          subject: 'Invoice 69962682 for PO-413672',
          messageSubject: 'Invoice 69962682 for PO-413672',
          messageBody: '',
        })]
      } as any);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(
        'Purchase order: Used PO-413672 from the email or conversation instead of PO-411406 on the invoice.'
      );
    });

    it('keeps the invoice PO when the email and conversation name several POs', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-supplier-reply-two-pos', {
          plainTextBody: 'Invoices attached for PO-411406 and PO-413672\n\nThanks',
          conversationParts: 'Thanks',
        })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).not.toContain('from the email or conversation');
    });

    it('falls back to the invoice PO when the conversation PO is not in Workday', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday, { 'PO-411406': invoicePo });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-supplier-reply-po-missing', {
          plainTextBody: 'Invoice attached\n\nPlease use PO-413672',
          conversationParts: 'Please use PO-413672',
          messageBody: 'Please use PO-413672',
        })]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: PO-413672 from the email or conversation was not found in Workday; used PO-411406 instead.'
      );
    });

    it('falls back to the invoice PO when the note PO is not in Workday', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday, { 'PO-411406': invoicePo });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-note-po-missing', { conversationParts: arrowNote, adminConversationParts: arrowNote })]
      } as any);

      expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-413672', 'PO-411406']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: PO-413672 from the Intercom note was not found in Workday; used PO-411406 instead.'
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderSource).toBeUndefined();
    });

    it('falls back to the subject PO when the note PO is not in Workday and the PDF has no PO', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      loadArrowPos(workday, { 'PO-411406': invoicePo });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-note-po-missing-subject-po', {
          subject: 'ARROW EXTERMINATORS INC invoice 69962682 PO-411406',
          conversationParts: arrowNote,
          adminConversationParts: arrowNote,
        })]
      } as any);

      expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-413672', 'PO-411406']);
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][5]).toEqual(
        expect.objectContaining({ documentNumber: 'PO-411406' })
      );
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-411406');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: PO-413672 from the Intercom note was not found in Workday; used PO-411406 instead.'
      );
    });

    it('picks the note PO that is not the subject PO when the PDF has no PO', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'use PO-413672, not PO 411406';

      await processor({
        data: [arrowRequest('req-note-two-pos-subject-po', {
          subject: 'ARROW EXTERMINATORS INC invoice 69962682 PO-411406',
          conversationParts: note,
          adminConversationParts: note,
        })]
      } as any);

      expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-413672']);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderNumber).toBe('PO-413672');
      expect(submitArgs.buildNotes([])).toContain(
        'Purchase order: Used PO-413672 from the Intercom note instead of PO-411406 in the email.'
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-413672',
        emailPurchaseOrderNumber: 'PO-411406',
      }));
    });

    it('does not read note text as the supplier PO when the source body boundary is missing', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'use PO-413672, not PO 411406';

      await processor({
        data: [arrowRequest('req-note-two-pos-no-boundary', {
          plainTextBody: `PO 411406 per AP: ${note}`,
          conversationParts: note,
          adminConversationParts: note,
        })]
      } as any);

      expect(workday.loadPurchaseOrder).not.toHaveBeenCalled();
    });

    it('loads neither PO when a note names two and the invoice and email name none', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'not PO 411406, use PO-413672';

      await processor({
        data: [arrowRequest('req-note-two-pos-no-invoice-po', {
          plainTextBody: `Invoice attached\n\n${note}`,
          conversationParts: note,
          adminConversationParts: note,
        })]
      } as any);

      expect(workday.loadPurchaseOrder).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).not.toContain('Intercom note');
    });

    it('does not claim the note line when the default company codes no PO lines', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      const { company: _company, ...notePoWithoutCompany } = notePo;
      loadArrowPos(workday, { 'PO-413672': notePoWithoutCompany, 'PO-411406': invoicePo });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-note-po-default-company', { conversationParts: arrowNote, adminConversationParts: arrowNote })]
      } as any);

      const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
      expect(notes).toContain('Purchase order: Used PO-413672 from the Intercom note instead of PO-411406 on the invoice.');
      expect(notes).not.toContain('Line 7');
      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderSource: 'note',
      }));
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderLine).toBeUndefined();
    });

    it('matches against every note PO line when the named line is not on the PO', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      const note = 'use PO-413672 Line 12';

      await processor({
        data: [arrowRequest('req-note-line-missing', { conversationParts: note, adminConversationParts: note })]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toHaveLength(8);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([])).toContain(
        'Purchase order: Used PO-413672 from the Intercom note instead of PO-411406 on the invoice. The note names Line 12, which is not on PO-413672, so every PO line was considered.'
      );
      expect(slack.notifyResult.mock.calls[0][3].extracted.purchaseOrderLine).toBeUndefined();
    });

    it('flags the Slack PO as not linked when the note PO line is consumed', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      loadArrowPos(workday);
      workday.submitNewSupplierInvoice.mockResolvedValue({
        success: true,
        invoiceWID: 'new-invoice-wid',
        invoiceNumber: 'SUPIN-465824',
        appliedFallbacks: [{ field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' }],
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-411406',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [arrowRequest('req-note-line-consumed', { conversationParts: arrowNote, adminConversationParts: arrowNote })]
      } as any);

      expect(slack.notifyResult.mock.calls[0][3].extracted).toEqual(expect.objectContaining({
        purchaseOrderNumber: 'PO-413672',
        purchaseOrderNotLinked: true,
      }));
    });
  });

  it('should keep the PO company over a recommended PDF company', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: []
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'section-wid', companyName: 'Tennessee Section PGA of America', confidence: 0.9, reason: 'Bill-to is the section' },
        reason: 'Invoice bills a different company than the PO'
      },
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-9/invoice.pdf'),
        emailContext: { subject: 'PO-414498' }
      }]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
    expect(submitArgs.buildNotes([])).not.toContain('Changed to:');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        company: expect.objectContaining({
          appliedFrom: 'po',
          appliedId: 'pga-company-wid',
          appliedName: 'PGA of America',
        }),
      })
    );
  });

  it('should use a PO extracted during enrichment when email and filename have none', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: []
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        ...baseEnrichmentResult.companyVerification,
        status: 'uncertain',
        recommended: null
      },
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [attachmentRequest('new-invoices/req-10/invoice.pdf')]
    } as any);

    expect(workday.loadPurchaseOrder).toHaveBeenCalledWith(expect.anything(), 'PO-414498');
    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.invocationCallOrder[0])
      .toBeLessThan(workday.loadPurchaseOrder.mock.invocationCallOrder[0]);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
  });

  it('should prefer a late-fetched PO company over a recommendation made without PO context', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
      lines: []
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'section-wid', companyName: 'Tennessee Section PGA of America', confidence: 0.9, reason: 'Guessed from short name' },
        reason: 'Bill-to is ambiguous without PO context'
      },
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [attachmentRequest('new-invoices/req-late-po/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('pga-company-wid');
    expect(submitArgs.buildNotes([])).not.toContain('Changed to:');
  });

  it('should keep a recommended company when a late-fetched PO has no company', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-414498',
      company: undefined,
      lines: []
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'section-wid', companyName: 'Tennessee Section PGA of America', confidence: 0.9, reason: 'Bill-to is the section' },
        reason: 'Extracted company differs from the default'
      },
      extractedPurchaseOrderNumber: 'PO-414498'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [attachmentRequest('new-invoices/req-late-po-no-company/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('section-wid');
    expect(submitArgs.buildNotes([])).toContain('Changed to: Tennessee Section PGA of America');
  });

  it('should use the email PO and its company when the invoice names a different PO', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockImplementation(async (_ctx: unknown, poNumber: string) => {
      if (poNumber === 'PO-111111') {
        return {
          documentNumber: 'PO-111111',
          company: { workdayId: 'early-po-wid', descriptor: 'Early PO Company' },
          lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-A', purchaseOrderDocumentNumber: 'PO-111111' }]
        };
      }
      return {
        documentNumber: 'PO-222222',
        company: { workdayId: 'late-po-wid', descriptor: 'Late PO Company' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-B', purchaseOrderDocumentNumber: 'PO-222222' }]
      };
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'section-wid', companyName: 'Tennessee Section PGA of America', confidence: 0.9, reason: 'Guessed from the early PO' },
        reason: 'Bill-to differs from the email PO company'
      },
      extractedPurchaseOrderNumber: 'PO-222222'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-po-mismatch/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-111111' }
      }]
    } as any);

    expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-111111']);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('early-po-wid');
    expect(submitArgs.buildNotes([])).not.toContain('Changed to:');
    expect(submitArgs.buildNotes([])).toContain('Purchase order: Used PO-111111 from the email or conversation instead of PO-222222 on the invoice.');
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
      expect.objectContaining({ purchaseOrderLineId: 'POL-A' })
    ]);
  });

  it('should use the invoice PO when the email PO fails to load', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    workday.loadPurchaseOrder.mockImplementation(async (_ctx: unknown, poNumber: string) => {
      if (poNumber === 'PO-222222') {
        return {
          documentNumber: 'PO-222222',
          company: { workdayId: 'late-po-wid', descriptor: 'Late PO Company' },
          lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-B', purchaseOrderDocumentNumber: 'PO-222222' }]
        };
      }
      return undefined;
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        ...baseEnrichmentResult.companyVerification,
        status: 'matching',
        recommended: null
      },
      extractedPurchaseOrderNumber: 'PO-222222'
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-po-mismatch-miss/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-111111' }
      }]
    } as any);

    expect(workday.loadPurchaseOrder.mock.calls.map((call: unknown[]) => call[1])).toEqual(['PO-111111', 'PO-222222']);
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('late-po-wid');
    expect(submitArgs.buildNotes([])).toContain('Purchase order: PO-111111 from the email or conversation was not found in Workday; used PO-222222 instead.');
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toEqual([
      expect.objectContaining({ purchaseOrderLineId: 'POL-B' })
    ]);
  });

  it('should submit Default OCR Company when no email, PO, or PDF company is selected', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines, database } = freshRequire();
    database.findCompanyByName.mockResolvedValue(undefined);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await expect(processor({
      data: [attachmentRequest('new-invoices/req-11/invoice.pdf')]
    } as any)).resolves.not.toThrow();

    expect(database.findCompanyByName).not.toHaveBeenCalled();
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('Default_OCR_Company');
    expect(submitArgs.companyReferenceType).toBe('Company_Reference_ID');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        company: expect.objectContaining({
          appliedFrom: 'default',
          appliedId: 'Default_OCR_Company',
          appliedName: 'Default OCR Company',
        }),
      })
    );
  });

  it('should force Default OCR line worktags when the default company is used', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, loadEnv } = freshRequire();
    loadEnv.mockResolvedValue({
      FALLBACK_FUND_ID: 'Default_OCR_Fund',
      FALLBACK_COST_CENTER_ID: 'Default_OCR_Cost_Center',
      FALLBACK_SPEND_CATEGORY_ID: 'Default_OCR_Spend_Category',
      FALLBACK_LOB_ID: 'Default_Line_Of_Business',
    });
    workday.loadPurchaseOrder.mockResolvedValue({
      documentNumber: 'PO-222222',
      company: undefined,
      lines: [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-B',
        purchaseOrderDocumentNumber: 'PO-222222',
        description: 'Summit ENG',
      }]
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedPurchaseOrderNumber: 'PO-222222',
      emailWorktags: {
        costCenter: { extracted: 'Technology', name: 'Technology', code: '72200' },
        event: { extracted: 'Championship', workdayId: 'event-wid' },
        lineOfBusiness: { extracted: 'Championships', referenceId: 'lob-id' },
        fund: { extracted: 'General', referenceId: 'fund-id' },
        spendCategory: { extracted: 'Services', name: 'Services', referenceId: 'spend-id' },
      },
    });
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Widgets',
        quantity: 2,
        unitCost: 50,
        costCenterId: '72200',
        fundId: 'fund-id',
        spendCategoryId: 'spend-id',
        lineOfBusinessId: 'lob-id',
        eventWid: 'event-wid',
        shipToAddressId: 'ADDR-1',
        purchaseOrderLineId: 'POL-B',
      }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
      relatedLobByCostCenter: new Map(),
    });

    await processor({
      data: [{
        ...attachmentRequest('new-invoices/req-default-lines/invoice.pdf'),
        emailContext: { plainTextBody: 'Please process PO-222222' },
      }]
    } as any);

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][1]).toBeUndefined();
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toBeUndefined();
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('Default_OCR_Company');
    expect(submitArgs.finalLines).toEqual([
      expect.objectContaining({
        description: 'Widgets',
        quantity: 2,
        unitCost: 50,
        costCenterId: 'Default_OCR_Cost_Center',
        fundId: 'Default_OCR_Fund',
        spendCategoryId: 'Default_OCR_Spend_Category',
        lineOfBusinessId: 'Default_Line_Of_Business',
        purchaseOrderLineId: null,
        eventId: null,
        eventWid: null,
        shipToAddressId: null,
      }),
    ]);
    const notes = submitArgs.buildNotes([]);
    expect(notes).not.toContain('Email Worktags:');
    expect(notes).toContain('Line worktags: Default OCR fallback coding applied; email worktags were not used on this invoice.');
  });

  it('should submit WORKDAY_DEFAULT_COMPANY_WID as a WID when set', async () => {
    process.env.WORKDAY_DEFAULT_COMPANY_WID = 'ocr-company-wid';
    process.env.WORKDAY_DEFAULT_COMPANY_NAME = 'Default OCR Company';
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

    await expect(processor({
      data: [attachmentRequest('new-invoices/req-default-wid/invoice.pdf')]
    } as any)).resolves.not.toThrow();

    expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][3]).toEqual({
      descriptor: 'Default OCR Company',
      id: 'ocr-company-wid',
    });
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('ocr-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
  });

  it('should submit the email-coded company WID when emailWorktags.company.workdayId is set', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
      ['72200', []],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
        costCenter: { extracted: 'Technology', name: 'Technology', code: '72200' },
        event: { extracted: 'Championship', workdayId: 'event-wid' },
        lineOfBusiness: { extracted: 'Championships', referenceId: 'lob-id' },
        fund: { extracted: 'General', referenceId: 'fund-id' },
        spendCategory: { extracted: 'Services', name: 'Services', referenceId: 'spend-id' },
      },
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-8/invoice.pdf'),
        emailContext: { emailFrom: 'ap@pga.org', subject: 'Coding', plainTextBody: '912 / 72200' },
      }]
    } as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('email-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
      costCenterId: '72200',
    }));
  });

  describe('coding copied from an earlier invoice named in an AP note', () => {
    const AP_NOTE = 'Use exact same coding as SUPIN-900124 for Company, CC, SC, LOB, Memo';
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
    const twoLines = {
      lines: [
        { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 60, extendedAmount: 60 },
        { lineOrder: 2, description: 'Gadgets', quantity: 1, unitCost: 40, extendedAmount: 40 },
      ],
      appliedFallbacks: { fund: false, costCenter: true, spendCategory: true, lineOfBusiness: true },
    };
    const request = () => ({
      data: [{
        ...attachmentRequest('new-invoices/req-ref/invoice.pdf'),
        emailContext: {
          emailFrom: 'supplier@example.com',
          subject: 'Invoice',
          plainTextBody: `Invoice attached.\n\n${AP_NOTE}`,
          conversationParts: AP_NOTE,
          adminConversationParts: AP_NOTE,
        },
      }]
    } as any);

    it('copies company and line coding line by line and keeps the invoice number away from the matching model', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, codingReference } = freshRequire();
      codingReference.lookupCodingReference.mockResolvedValue({ status: 'found', coding: referenceCoding });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(twoLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await expect(processor(request())).resolves.not.toThrow();

      expect(codingReference.lookupCodingReference).toHaveBeenCalledWith(
        expect.anything(),
        { invoiceNumber: 'SUPIN-900124', fields: ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'memo'] },
        expect.anything()
      );
      const modelContext = invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][4];
      expect(JSON.stringify(modelContext)).not.toContain('900124');
      expect(modelContext.adminConversationParts).toContain('[earlier invoice]');

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.companyWID).toBe('company-alpha-wid');
      expect(submitArgs.companyReferenceType).toBe('WID');
      expect(submitArgs.finalLines.map((line: any) => [line.costCenterId, line.spendCategoryId, line.lineOfBusinessId, line.memo])).toEqual([
        ['CC-ALPHA', 'SC-ALPHA', 'LOB-ALPHA', 'Alpha memo'],
        ['CC-BETA', 'SC-BETA', 'LOB-BETA', 'Beta memo'],
      ]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Coding reference: copied Company, Cost Center, Spend Category, Line of Business, Line Memo from SUPIN-900124, line by line across 2 lines.');
      expect(notes).not.toContain('SUPIN-900124 (no Workday match found)');
    });

    it('falls back to the usual coding and says why when the line counts differ', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, codingReference } = freshRequire();
      codingReference.lookupCodingReference.mockResolvedValue({ status: 'found', coding: referenceCoding });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await expect(processor(request())).resolves.not.toThrow();

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.companyWID).toBe('Default_OCR_Company');
      expect(submitArgs.finalLines).toHaveLength(1);
      expect(submitArgs.finalLines[0].costCenterId).not.toBe('CC-ALPHA');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('SUPIN-900124 was named for coding, but it has 2 lines and this invoice has 1');
      expect(notes).toContain('could not be matched line by line');
      expect(notes).toContain('Its company was not used either.');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          lineReview: expect.arrayContaining([expect.stringContaining('Coding from SUPIN-900124 not copied')]),
        })
      );
    });

    it('falls back and notes it when the invoice is not in Workday', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, codingReference } = freshRequire();
      codingReference.lookupCodingReference.mockResolvedValue({ status: 'not_found' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(twoLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await expect(processor(request())).resolves.not.toThrow();

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.companyWID).toBe('Default_OCR_Company');
      expect(submitArgs.buildNotes([])).toContain('no invoice with that number was found in Workday');
    });

    it('keeps a company the AP note names itself over the earlier invoice company', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, codingReference } = freshRequire();
      const { findDocumentsByReferenceIds } = require('../lib/database.js');
      findDocumentsByReferenceIds.mockResolvedValue(new Map([
        ['912', [{
          workday_id: 'named-company-wid',
          type: 'company',
          content: 'Sample Company Beta',
          metadata: { companyReferenceId: '912', companyName: 'Sample Company Beta' },
        }]],
      ]));
      codingReference.lookupCodingReference.mockResolvedValue({ status: 'found', coding: referenceCoding });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(twoLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        emailWorktags: { company: { extracted: '912', name: 'Sample Company Beta', workdayId: 'named-company-wid', referenceId: '912' } },
      });
      const named = request();
      named.data[0].emailContext.adminConversationParts = `${AP_NOTE}\nCompany 912`;

      await expect(processor(named)).resolves.not.toThrow();

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.companyWID).toBe('named-company-wid');
      expect(submitArgs.finalLines.map((line: any) => line.costCenterId)).toEqual(['CC-ALPHA', 'CC-BETA']);
    });

    it('does not look anything up for an invoice number that is not about coding', async () => {
      const { processor, invoiceEnrichment, invoiceLines, codingReference } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const unrelated = request();
      Object.assign(unrelated.data[0].emailContext, {
        plainTextBody: 'Possible duplicate of SUPIN-900124',
        conversationParts: 'Possible duplicate of SUPIN-900124',
        adminConversationParts: 'Possible duplicate of SUPIN-900124',
      });

      await expect(processor(unrelated)).resolves.not.toThrow();

      expect(codingReference.lookupCodingReference).not.toHaveBeenCalled();
    });
  });

  it('should still submit an email-coded company when the PGA cache lookup misses', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines, database } = freshRequire();
    database.findCompanyByName.mockResolvedValue(undefined);
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
      },
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-cache-miss-email/invoice.pdf'),
        emailContext: { plainTextBody: '912' },
      }]
    } as any)).resolves.not.toThrow();

    expect(invoiceEnrichment.enrichInvoiceFromAttachments).toHaveBeenCalled();
    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('email-company-wid');
  });

  it('should submit the cached company WID when email coding only has Company_Reference_ID 912', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'cached-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: null, referenceId: '912' },
      },
    });

    await expect(processor({
      data: [attachmentRequest('new-invoices/req-9/invoice.pdf')]
    } as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('cached-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
  });

  it('should prefer the email-coded company over a PDF companyVerification recommendation', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'pdf-company-wid', companyName: 'PDF Company', confidence: 0.9, reason: 'Better match' },
        reason: 'Extracted company differs from the default placeholder'
      },
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
      },
    });

    await expect(processor({
      data: [attachmentRequest('new-invoices/req-10/invoice.pdf')]
    } as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('email-company-wid');
    expect(submitArgs.companyReferenceType).toBe('WID');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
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

  it('should submit the verified bill-to company when the only number in the email is the supplier address (KMRD SUPIN-466170)', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockImplementation((_db: unknown, codes: string[]) => Promise.resolve(new Map(
      codes.map((code) => [code, code === '2600' ? [{
        workday_id: 'cab0b1d2505a012c97d7da178227ceea',
        type: 'company',
        content: 'Kentucky Section PGA of America',
        metadata: { companyReferenceId: '2600', companyName: 'Kentucky Section PGA of America' },
      }] : []])
    )));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.98,
        extractedInformation: { companyName: 'PGA of America', address: '1916 PGA Parkway, Frisco, TX 75033' },
        recommended: {
          workdayId: 'cab0b1d2505a01338fcd651982277bec',
          companyName: 'The Professional Golfers Association of America',
          confidence: 0.98,
          reason: 'Bill-to PGA of America matches an exact alias.',
        },
        reason: 'The invoice clearly bills PGA of America.',
      },
      emailWorktags: {
        company: {
          extracted: 'PGA of America',
          name: 'The Professional Golfers Association of America',
          workdayId: 'cab0b1d2505a01338fcd651982277bec',
          referenceId: '310',
        },
      },
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-kmrd/invoice.pdf'),
        emailContext: {
          emailFrom: 'tquinn@kmrdpartners.com',
          subject: 'PGA - Invoice attached for October 2026 Monthly HRO Support Services',
          plainTextBody: 'Attached is an invoice.\nTheresa Quinn, CISR\n+1 267.482.8292\n2600 KELLY ROAD, SUITE 120 , WARRINGTON, PA 18976 USA',
        },
      }]
    } as any)).resolves.not.toThrow();

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.companyWID).toBe('cab0b1d2505a01338fcd651982277bec');
    expect(submitArgs.companyReferenceType).toBe('WID');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        company: expect.objectContaining({
          appliedFrom: 'recommended',
          appliedName: 'The Professional Golfers Association of America',
        }),
      })
    );
    expect(findDocumentsByReferenceIds).not.toHaveBeenCalledWith(expect.anything(), expect.arrayContaining(['2600']), expect.anything());
  });

  it('should apply explicit email company coding over the bill-to company but flag the conflict', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      companyVerification: {
        status: 'different',
        confidence: 0.9,
        extractedInformation: {},
        recommended: { workdayId: 'pdf-company-wid', companyName: 'PDF Company', confidence: 0.9, reason: 'Better match' },
        reason: 'Extracted company differs from the default placeholder',
      },
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
      },
    });

    await expect(processor({
      data: [{
        ...attachmentRequest('new-invoices/req-company-conflict/invoice.pdf'),
        emailContext: { plainTextBody: 'Company: 912' },
      }]
    } as any)).resolves.not.toThrow();

    expect(workday.submitNewSupplierInvoice.mock.calls[0][1].companyWID).toBe('email-company-wid');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        company: expect.objectContaining({
          appliedFrom: 'email',
          emailOrigin: 'code',
          review: expect.stringContaining('differs from the invoice bill-to company (PDF Company)'),
        }),
      })
    );
  });

  it('should not apply a cost center code that is actually the email company reference ID', async () => {
    const { processor, invoiceEnrichment, invoiceLines } = freshRequire();
    const { findDocumentsByReferenceIds } = require('../lib/database.js');
    findDocumentsByReferenceIds.mockResolvedValue(new Map([
      ['912', [{
        workday_id: 'email-company-wid',
        type: 'company',
        content: 'PGA Company',
        metadata: { companyReferenceId: '912', companyName: 'PGA Company' },
      }]],
    ]));
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      emailWorktags: {
        company: { extracted: '912', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '912' },
        costCenter: { extracted: '912', name: null, code: '912' },
      },
    });

    await expect(processor({
      data: [attachmentRequest('new-invoices/req-11/invoice.pdf')]
    } as any)).resolves.not.toThrow();

    expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
      costCenterId: null,
    }));
  });

  describe('email budget splits', () => {
    const budgetEnrichment = () => ({
      ...baseEnrichmentResult,
      extractedAmountDue: '$35,000',
      extractedSuppliersInvoiceNumber: 'ANAL092426',
      invoiceLineQuantityDisplayed: false,
      extractedInvoiceLines: [
        { description: 'PGA of America Sponsorship Package', quantity: null, unitCost: null, totalPrice: '$35,000', hasDiscount: false },
      ],
      emailWorktags: {
        event: null, lineOfBusiness: null, fund: null, costCenter: null, spendCategory: null,
        company: { extracted: '310', name: 'PGA Company', workdayId: 'email-company-wid', referenceId: '310' },
      },
      emailBudgetSplits: [
        {
          label: "Chris Kulinski's Budget", amount: '$15,000', percent: null, equalShare: null,
          event: null, fund: null,
          costCenter: { extracted: 'Recruitment', name: 'CC-Recruitment', code: 'CC-Recruitment' },
          lineOfBusiness: { extracted: 'Recruitment', referenceId: 'LOB-Recruitment' },
          spendCategory: { extracted: 'Sponsorship', name: 'Sponsorships', referenceId: 'SC-Sponsorships' },
        },
        {
          label: 'Brand and Marketing Budget', amount: '$20,000', percent: null, equalShare: null,
          event: null, fund: null,
          costCenter: { extracted: 'Brand & Marketing', name: 'CC-Brand & Digital Marketing', code: 'CC-Brand_&_Digital_Marketing' },
          lineOfBusiness: { extracted: 'Production & Advertising', referenceId: 'LOB-Production_&_Advertising' },
          spendCategory: { extracted: 'Advertising & Promotion', name: 'Advertising and Promotion', referenceId: 'SC-Advertising_and_Promotion' },
        },
      ],
    });

    const mockCompany310 = () => {
      const { findDocumentsByReferenceIds } = require('../lib/database.js');
      findDocumentsByReferenceIds.mockResolvedValue(new Map([
        ['310', [{
          workday_id: 'email-company-wid',
          type: 'company',
          content: 'PGA Company',
          metadata: { companyReferenceId: '310', companyName: 'PGA Company' },
        }]],
      ]));
    };

    it('hands each budget and the merchandise total to the line builder and reports the split', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      mockCompany310();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(budgetEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: 'PGA of America Sponsorship Package', quantity: 0, unitCost: 0, extendedAmount: 15000, costCenterId: 'CC-Recruitment', spendCategoryId: 'SC-Sponsorships' },
          { lineOrder: 2, description: 'PGA of America Sponsorship Package', quantity: 0, unitCost: 0, extendedAmount: 20000, costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryId: 'SC-Advertising_and_Promotion' },
        ],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map(),
        emailBudgetSplit: {
          applied: true,
          budgets: [
            { label: "Chris Kulinski's Budget", amountCents: 1500000, costCenterId: 'CC-Recruitment', spendCategoryId: 'SC-Sponsorships' },
            { label: 'Brand and Marketing Budget', amountCents: 2000000, costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryId: 'SC-Advertising_and_Promotion' },
          ],
        },
      });

      await processor({
        data: [{
          ...attachmentRequest('new-invoices/req-budget-split/invoice.pdf'),
          emailContext: { emailFrom: 'smorrison@pgahq.com', subject: 'MIT Sloan', plainTextBody: 'Company 310. Split $15,000 / $20,000.' },
        }]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
        budgetSplitBaseCents: 3500000,
        budgetSplitBlockedReason: null,
        budgetSplits: [
          expect.objectContaining({ amount: '$15,000', costCenterId: 'CC-Recruitment', spendCategoryReferenceId: 'SC-Sponsorships' }),
          expect.objectContaining({ amount: '$20,000', costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryReferenceId: 'SC-Advertising_and_Promotion' }),
        ],
      }));
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.finalLines.map((line: any) => line.extendedAmount)).toEqual([15000, 20000]);
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain("Email budget split (one invoice line per budget): $15,000.00 Chris Kulinski's Budget");
      expect(notes).not.toContain('Line total review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineCount).toBe(2);
      expect(slackDetails.budgetSplit).toHaveLength(2);
      expect(slackDetails).not.toHaveProperty('lineReview');
    });

    it('submits no header tax or freight when the email budgets total the amount due and the lines carry them', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      mockCompany310();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...budgetEnrichment(),
        extractedAmountDue: '$13,621.74',
        extractedTaxAmount: '$1,122.66',
        extractedTaxLabel: 'OCCUPANCY TAX',
        extractedOtherCharges: [{ label: 'TOURISM TAX', amount: '$25.08' }],
        extractedInvoiceLines: [
          { description: 'GUEST ROOM - A', quantity: null, unitCost: null, totalPrice: '$12,000.00', hasDiscount: false },
          { description: 'GUEST ROOM - B', quantity: null, unitCost: null, totalPrice: '$474.00', hasDiscount: false },
        ],
        emailBudgetSplits: budgetEnrichment().emailBudgetSplits.map((split, index) => ({
          ...split,
          amount: index === 0 ? '$11,764.23' : '$1,857.51',
        })),
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [
          { lineOrder: 1, description: 'GUEST ROOM', quantity: 0, unitCost: 0, extendedAmount: 11764.23, costCenterId: 'CC-Recruitment' },
          { lineOrder: 2, description: 'GUEST ROOM', quantity: 0, unitCost: 0, extendedAmount: 1857.51, costCenterId: 'CC-Brand_&_Digital_Marketing', intercompanyAffiliateId: '410' },
        ],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map(),
        emailBudgetSplit: {
          applied: true,
          budgets: [
            { label: "Chris Kulinski's Budget", amountCents: 1176423, costCenterId: 'CC-Recruitment', spendCategoryId: null },
            { label: 'Brand and Marketing Budget', amountCents: 185751, costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryId: null, companyId: '410' },
          ],
          headerChargesRolledIn: { amountDueCents: 1362174, lineTotalCents: 1247400 },
        },
      });

      await processor({
        data: [{
          ...attachmentRequest('new-invoices/req-budget-split-gross/invoice.pdf'),
          emailContext: { plainTextBody: 'Company 310. Split $11,764.23 / $1,857.51.' },
        }]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
        budgetSplitBaseCents: 1247400,
        budgetSplitGrossCents: 1362174,
      }));
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.extractedTaxAmount).toBeUndefined();
      expect(submitArgs.taxCleared).toBe(true);
      expect(submitArgs.freightCleared).toBe(true);
      expect(submitArgs.extractedAmountDue).toBe('$13,621.74');
      const notes = submitArgs.buildNotes([]);
      expect(notes).toMatch(/Tax Amount \(from document\): 1147\.74/);
      expect(notes).toContain('the full amount due, so each budget line carries its share');
      expect(notes).not.toContain('Line total review');
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails).not.toHaveProperty('chargeCheck');
    });

    it('reports why the budgets were not split in the Workday note and Slack line review', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      mockCompany310();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(budgetEnrichment());
      const review = 'The email splits the cost across 2 budgets (A; B), but the budget amounts total $30,000.00, not $35,000.00. The invoice was not split by budget; check the coding before approving.';
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: 'PGA of America Sponsorship Package', quantity: 0, unitCost: 0, extendedAmount: 35000 }],
        appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
        relatedLobByCostCenter: new Map(),
        emailBudgetSplit: { applied: false, review, budgets: [] },
      });

      await processor({
        data: [{
          ...attachmentRequest('new-invoices/req-budget-split-rejected/invoice.pdf'),
          emailContext: { plainTextBody: 'Company 310. Split $15,000 / $15,000.' },
        }]
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.buildNotes([])).toContain(`Budget split review: ${review}`);
      const slackDetails = slack.notifyResult.mock.calls[0][3];
      expect(slackDetails.lineReview).toEqual([`Budget split review: ${review}`]);
      expect(slackDetails).not.toHaveProperty('budgetSplit');
    });

    it('tells AP the email budgets were not used when Default OCR Company coding applies', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, slack } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...budgetEnrichment(),
        emailWorktags: null,
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [attachmentRequest('new-invoices/req-budget-split-default-company/invoice.pdf')]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toBeUndefined();
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      const notes = submitArgs.buildNotes([]);
      expect(notes).toContain('Line worktags: Default OCR fallback coding applied; email worktags were not used on this invoice.');
      expect(notes).toContain("Budget split review: The email splits the cost across 2 budgets (Chris Kulinski's Budget; Brand and Marketing Budget), but Default OCR fallback coding was applied to the lines.");
      expect(slack.notifyResult.mock.calls[0][3].lineReview).toEqual(expect.arrayContaining([
        expect.stringContaining('Budget split review: The email splits the cost across 2 budgets'),
      ]));
    });

    it('blocks the split when the invoice header freight or tax could not be read', async () => {
      const { processor, invoiceEnrichment, invoiceLines } = freshRequire();
      mockCompany310();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...budgetEnrichment(),
        extractedAmountDue: null,
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [{
          ...attachmentRequest('new-invoices/req-budget-split-blocked/invoice.pdf'),
          emailContext: { plainTextBody: 'Company 310.' },
        }]
      } as any);

      expect(invoiceLines.buildFinalInvoiceLines.mock.calls[0][4]).toEqual(expect.objectContaining({
        budgetSplitBaseCents: null,
        budgetSplitBlockedReason: 'the invoice amount due could not be read',
      }));
    });
  });

  it('should put extracted identifiers on the header and line memos', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
      lines: [{ lineOrder: 1, description: 'Widgets', memo: 'Widget purchase', quantity: 2, unitCost: 50 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
    });
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedSuppliersInvoiceNumber: 'INV|001>>>',
      extractedPurchaseOrderNumber: 'PO-414498',
      extractedAccountNumber: '1033562',
      extractedSupplierReference: '5914196',
      extractedSupplierReferenceKind: 'order',
      extractedCustomerId: 'CU0122145',
      extractedServicePeriod: '2026 - September',
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-memo/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.memo).toBe('Acct 1033562 Ord 5914196 PO-414498 Svc Prd 09/01/26 - 09/30/26 office supplies');
    expect(submitArgs.suppliersInvoiceNumber).toBe('INV-001');
    expect(submitArgs.finalLines).toEqual([
      expect.objectContaining({
        description: 'Widgets',
        memo: 'Acct 1033562 Ord 5914196 PO-414498 Svc Prd 09/01/26 - 09/30/26 widget purchase',
      }),
    ]);
    expect(submitArgs.buildNotes([])).toContain('Account Number (from document): 1033562');
    expect(submitArgs.buildNotes([])).toContain('Supplier Reference (from document): Order 5914196');
    expect(submitArgs.buildNotes([])).toContain('Customer ID (from document): CU0122145');
    expect(submitArgs.buildNotes([])).toContain('Service Period (from document): 2026 - September');
  });

  it('submits an account number plus MMMYY when the printed invoice number is the account number', async () => {
    const { processor, workday, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedSuppliersInvoiceNumber: '20-1183-01',
      extractedAccountNumber: '20-1183-01',
      extractedInvoiceDate: '2026-09-15',
      supplier: {
        ...baseEnrichmentResult.supplier,
        extractedInformation: {
          supplierName: 'City of Frisco Texas',
          memo: 'Utility bill',
        },
      },
    });

    await processor({
      data: [attachmentRequest('new-invoices/req-frisco/UtilityBill.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.suppliersInvoiceNumber).toBe('20-1183-01SEP26');
    expect(submitArgs.buildNotes([])).toContain('Supplier Invoice Number (from document): 20-1183-01');
  });

  it('reports the timestamped supplier invoice number after a duplicate retry', async () => {
    const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
    invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
    invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
      ...baseEnrichmentResult,
      extractedSuppliersInvoiceNumber: '12345',
    });
    workday.submitNewSupplierInvoice.mockResolvedValue({
      success: true,
      invoiceWID: 'new-invoice-wid',
      invoiceNumber: 'SUPIN-412727',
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

    await processor({
      data: [attachmentRequest('new-invoices/req-safari/invoice.pdf')]
    } as any);

    const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
    expect(submitArgs.buildNotes([{
      field: 'suppliersInvoiceNumber',
      label: 'supplier invoice number suffixed with -20260928170000',
    }])).toContain('supplier invoice number suffixed with -20260928170000');
    expect(submitArgs.buildNotes([])).toContain('Supplier Invoice Number (from document): 12345');
    expect(slack.notifyResult).toHaveBeenCalledWith(
      'create_invoice',
      'success',
      expect.any(Number),
      expect.objectContaining({
        extracted: expect.objectContaining({ suppliersInvoiceNumber: '12345-20260928170000' }),
        appliedFallbacks: expect.arrayContaining(['supplier invoice number suffixed with -20260928170000']),
      }),
    );
  });

  describe('statement series', () => {
    const septemberFile = { s3Key: 'new-invoices/req-1/1-sep.pdf', fileName: 'sep.pdf', contentType: 'application/pdf', kind: 'supporting', supportingKind: 'statement', invoiceDate: '2026-09-25', accountNumber: '40417', isAccountStatement: true };
    const octoberFile = { s3Key: 'new-invoices/req-1/2-oct.pdf', fileName: 'oct.pdf', contentType: 'application/pdf', kind: 'supporting', supportingKind: 'statement', invoiceDate: '2026-10-25', accountNumber: '40417', isAccountStatement: true };
    const figures = (overrides: Record<string, unknown>) => ({ fileName: 'sep.pdf', accountNumber: '40417', previousBalanceCents: null, payments: [], newChargesCents: null, aging: null, ...overrides });
    const september = figures({ statementDate: '2026-09-25', balanceDueCents: 8_000_000 });
    const october = figures({
      fileName: 'oct.pdf',
      statementDate: '2026-10-25',
      previousBalanceCents: 8_000_000,
      payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 6_000_000 }],
      newChargesCents: 2_500_000,
      balanceDueCents: 4_500_000,
    });
    const settledSeptember = figures({ statementDate: '2026-09-25', balanceDueCents: 6_000_000 });
    const seriesRequest = { data: [{ conversationId: '1234567890', attachments: [septemberFile, octoberFile] }] } as any;

    function arrange(statements: unknown[]) {
      const mocks = freshRequire();
      mocks.loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true', AWS_STACK_NAME: 'finance-agent' });
      mocks.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      mocks.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: null,
        extractedAmountDue: '$80,000.00',
        extractedInvoiceLines: [{ description: 'Member charges', quantity: null, unitCost: null, totalPrice: '80,000.00', hasDiscount: false }],
      });
      mocks.clustering.parseAndClusterInvoiceAttachments.mockImplementation(
        async (files: Array<{ s3Key: string }>, load: (key: string) => Promise<Buffer>) => {
          await Promise.all(files.map((file) => load(file.s3Key)));
          return {
            classified: [septemberFile, octoberFile],
            clustering: {
              clusters: [
                { primary: septemberFile, supporting: [octoberFile], fallback: false },
                { primary: octoberFile, supporting: [septemberFile], fallback: false },
              ],
              unrelated: [],
              statementSeries: { accountNumber: '40417', supplierName: 'Lakeview Country Club' },
            },
          };
        }
      );
      mocks.statementSeries.readStatementSeries.mockResolvedValue({ status: 'agreed', statements });
      return mocks;
    }

    it('books the earlier statement for what is still owed and fans the later one out with the series plan', async () => {
      const { processor, workday, lambda, statementSeries } = arrange([september, october]);

      await processor(seriesRequest);

      expect(statementSeries.readStatementSeries).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      const [, submitArgs] = workday.submitNewSupplierInvoice.mock.calls[0];
      expect(submitArgs.attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['sep.pdf', 'oct.pdf']);
      expect(submitArgs.buildNotes([])).toContain('Statement series: Statement 1 of 2 from account 40417 sent together');
      expect(submitArgs.buildNotes([])).toContain('Only the $20,000.00 still owed was billed.');
      expect(submitArgs.buildNotes([])).toContain('Possible double payment');

      expect(lambda.InvokeCommand).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(lambda.InvokeCommand.mock.calls[0][0].Payload);
      expect(payload.data[0].attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['oct.pdf', 'sep.pdf']);
      expect(payload.data[0].statementSeries).toMatchObject({ accountNumber: '40417', index: 1 });
      expect(payload.data[0].statementSeries.statements.map((statement: { owedCents: number }) => statement.owedCents)).toEqual([2_000_000, 2_500_000]);
    });

    it('bills a fanned-out later statement for its own new charges and not the carried-forward balance', async () => {
      const { processor, workday, invoiceEnrichment } = arrange([september, october]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: null,
        extractedAmountDue: '$45,000.00',
        extractedInvoiceLines: [{ description: 'Member charges', quantity: null, unitCost: null, totalPrice: '25,000.00', hasDiscount: false }],
      });
      const actual = jest.requireActual('../lib/statement_series.js');
      const planned = actual.planStatementSeries([september, october]);
      const statementSeries = actual.statementSeriesContext(planned, 1);

      await processor({
        data: [{ conversationId: '1234567890', attachments: [octoberFile, septemberFile], clustered: true, planId: 'plan-1', clusterIndex: 1, clusterCount: 2, statementSeries }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      const [, submitArgs] = workday.submitNewSupplierInvoice.mock.calls[0];
      expect(submitArgs.buildNotes([])).toContain('Statement series: Statement 2 of 2 from account 40417 sent together');
      expect(submitArgs.buildNotes([])).toContain("includes $20,000.00 carried forward from earlier statements in this series");
      expect(submitArgs.buildNotes([])).toContain("Only this statement's $25,000.00 of charges was booked.");
      expect(submitArgs.extractedAmountDue).toBe('$25,000.00');
    });

    it('requires every attempt of a series draft to carry exactly what the statement bills', async () => {
      const { processor, workday } = arrange([september, october]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].requireTotalCents).toBe(2_000_000);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].keepSupplier).toBe(true);
    });

    it('leaves a live draft from an earlier submission alone and says what the statement now bills', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      registry.reserveGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: '40417SEP26', reused: true, workdayInvoiceWid: 'wid-sep-draft' });
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, skipReason: expect.stringContaining('This statement now bills $20,000.00') })
      );
    });

    it('writes nothing for a corrected copy of a statement whose earlier copy has a live draft, and shows AP that draft', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-old-draft' }]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor(seriesRequest);

      expect(registry.findGeneratedInvoicesByBaseNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ conversationId: '1234567890', numbers: ['40417SEP26'], excludeReservation: { documentHash: expect.any(String), supplierWid: expect.any(String) } }));
      expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, skipReason: expect.stringContaining('This copy bills $20,000.00') })
      );
    });

    it('does not name a draft kept for a different date of the same month in the settled notice', async () => {
      const { processor, workday, slack, registry, invoiceEnrichment } = arrange([settledSeptember, figures({
        fileName: 'oct.pdf',
        statementDate: '2026-10-25',
        previousBalanceCents: 6_000_000,
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 6_000_000 }],
        newChargesCents: 2_500_000,
        balanceDueCents: 2_500_000,
      })]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: null, extractedAmountDue: '$25,000.00' });
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-other-day', statementDate: '2026-09-02' }]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor(seriesRequest);

      const settled = slack.notifyResult.mock.calls.map((call: unknown[]) => call[3]).find((details: any) => details?.statementSeriesSettled) as any;
      expect(settled.statementSeriesSettled[0]).not.toContain('wid-other-day');
    });

    it('says a final zero-balance statement has nothing to bill rather than claiming a later payment', async () => {
      const { processor, workday, slack } = arrange([figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }), figures({
        fileName: 'oct.pdf',
        statementDate: '2026-10-25',
        previousBalanceCents: 10_000,
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 10_000 }],
        newChargesCents: 0,
        balanceDueCents: 0,
      })]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      const settled = slack.notifyResult.mock.calls.map((call: unknown[]) => call[3]).find((details: any) => details?.statementSeriesSettled) as any;
      expect(settled.statementSeriesSettled).toHaveLength(2);
      expect(settled.statementSeriesSettled[0]).toContain('fully covered by payments on a later statement');
      expect(settled.statementSeriesSettled[1]).toContain('has nothing left to bill');
      expect(settled.statementSeriesSettled[1]).not.toContain('later statement');
    });

    it('claims the statement before looking for a draft, and writes nothing when another run holds the claim', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      registry.acquireConversationInvoiceClaim.mockResolvedValue(false);

      await processor(seriesRequest);

      expect(registry.acquireConversationInvoiceClaim).toHaveBeenCalledWith(expect.anything(), '1234567890', 'statement:40417:2026-09-25', expect.any(String));
      expect(registry.findGeneratedInvoicesByBaseNumber).not.toHaveBeenCalled();
      expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, inProgressElsewhere: true })
      );
    });

    it('numbers a statement from the account the series read even when the invoice read misses it', async () => {
      const { processor, registry } = arrange([september, october]);

      await processor(seriesRequest);

      expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ candidates: ['40417SEP26'], statementDate: '2026-09-25' })
      );
    });

    it('writes nothing when the invoice read finds a different account than the series read', async () => {
      const { processor, workday, invoiceEnrichment } = arrange([september, october]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: null, extractedAccountNumber: '99999', extractedAmountDue: '$80,000.00' });

      await processor(seriesRequest).catch(() => undefined);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
    });

    it('ignores a draft kept for a different statement date and holds one that cannot prove its date', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-other-day', statementDate: '2026-09-10' }]);

      await processor(seriesRequest);
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);

      workday.submitNewSupplierInvoice.mockClear();
      slack.notifyResult.mockClear();
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-no-date', statementDate: null }]);
      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipReason: expect.stringContaining('could not be confirmed to be this statement') })
      );
    });

    it('holds a draft of the same date under another supplier as a possible match, not a confirmed one', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: 'another-real-supplier', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-other-supplier', statementDate: '2026-09-25' }]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipReason: expect.stringContaining('could not be confirmed to be this statement') })
      );
    });

    it('holds a corrected copy when an earlier copy reserved the number but its Workday id was never saved', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: null, statementDate: '2026-09-25' }]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipReason: expect.stringContaining('no Workday invoice is recorded for it') })
      );
    });

    it('looks past only the reservation this run reuses, so a changed supplier still meets an unsaved first write', async () => {
      const { processor, workday, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: 'default-supplier', assignedNumber: '40417SEP26', workdayInvoiceWid: null, statementDate: '2026-09-25' }]);

      await processor(seriesRequest);

      const lookup = registry.findGeneratedInvoicesByBaseNumber.mock.calls[0][1];
      expect(lookup.excludeReservation).toEqual({ documentHash: expect.any(String), supplierWid: expect.any(String) });
      expect(lookup).not.toHaveProperty('excludeDocumentHash');
      expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
    });

    it('holds a corrected copy against a draft numbered with the old punctuated account and no statement date', async () => {
      const { processor, workday, slack, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40-417SEP26', workdayInvoiceWid: 'wid-old-draft', statementDate: null }]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipReason: expect.stringContaining('40-417SEP26') })
      );
    });

    it('tells AP to confirm supplier, account and date before changing a settled statement\'s unresolved reservation', async () => {
      const { processor, slack, registry } = arrange([figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }), figures({
        fileName: 'oct.pdf',
        statementDate: '2026-10-25',
        previousBalanceCents: 10_000,
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 10_000 }],
        newChargesCents: 0,
        balanceDueCents: 0,
      })]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: 'another-supplier', assignedNumber: '40417SEP26', workdayInvoiceWid: null, statementDate: null }]);

      await processor(seriesRequest);

      const settled = slack.notifyResult.mock.calls.map((call: unknown[]) => call[3]).find((details: any) => details?.statementSeriesSettled) as any;
      expect(settled.statementSeriesSettled[0]).toContain('which may be this statement');
      expect(settled.statementSeriesSettled[0]).toContain('confirm the supplier, account, and full statement date before changing anything');
      expect(settled.statementSeriesSettled[0]).not.toContain('cancel or correct');
    });

    it('ignores an unsaved reservation kept for a different statement date', async () => {
      const { processor, workday, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: null, statementDate: '2026-09-02' }]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
    });

    it('uses one normalized account for the claim, the reservation, and the lookup when only punctuation differs', async () => {
      const dashed = (overrides: Record<string, unknown>) => figures({ accountNumber: 'A-123', ...overrides });
      const { processor, registry, invoiceEnrichment } = arrange([
        dashed({ statementDate: '2026-09-25', balanceDueCents: 8_000_000 }),
        dashed({ fileName: 'oct.pdf', statementDate: '2026-10-25', previousBalanceCents: 8_000_000, payments: [{ label: 'ACH', date: '2026-10-05', amountCents: 6_000_000 }], newChargesCents: 2_500_000, balanceDueCents: 4_500_000 }),
      ]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: null, extractedAccountNumber: 'A123', extractedAmountDue: '$80,000.00' });

      await processor(seriesRequest);

      expect(registry.acquireConversationInvoiceClaim).toHaveBeenCalledWith(expect.anything(), '1234567890', 'statement:A123:2026-09-25', expect.any(String));
      expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ candidates: ['A123SEP26'] }));
      expect(registry.findGeneratedInvoicesByBaseNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ numbers: ['A123SEP26'] }));
    });

    it('books the statement when the draft an earlier copy created is no longer live', async () => {
      const { processor, workday, registry } = arrange([september, october]);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: '', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-old-draft' }]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: false, status: 'Canceled', isCanceled: true });

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
    });

    it('writes nothing when the invoice read finds a number the grouping did not see', async () => {
      const { processor, workday, invoiceEnrichment } = arrange([september, october]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: 'INV-9', extractedAmountDue: '$80,000.00' });

      await processor(seriesRequest).catch(() => undefined);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    });

    it('writes nothing for a series job that reaches a worker with clustering off, instead of billing each backup statement', async () => {
      const { processor, workday, slack, loadEnv, statementSeries, invoiceEnrichment, plans } = arrange([september, october]);
      const actual = jest.requireActual('../lib/statement_series.js');
      const context = actual.statementSeriesContext(actual.planStatementSeries([september, october]), 1);
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'false' });

      await processor({
        data: [{ conversationId: '1234567890', attachments: [octoberFile, septemberFile], clustered: true, planId: 'plan-1', clusterIndex: 1, clusterCount: 2, statementSeries: context }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
      expect(statementSeries.readStatementSeries).not.toHaveBeenCalled();
      expect(plans.markInvoiceClusterUndispatched).toHaveBeenCalledWith(expect.anything(), 'plan-1', 1);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'error',
        expect.any(Number),
        expect.anything(),
        expect.objectContaining({ message: expect.stringContaining('INVOICE_ATTACHMENT_CLUSTERING_ENABLED off') })
      );
    });

    it('names a live earlier draft of a statement a later statement shows paid in full', async () => {
      const { processor, workday, slack, registry, invoiceEnrichment } = arrange([settledSeptember, figures({
        fileName: 'oct.pdf',
        statementDate: '2026-10-25',
        previousBalanceCents: 6_000_000,
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 6_000_000 }],
        newChargesCents: 2_500_000,
        balanceDueCents: 2_500_000,
      })]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: null, extractedAmountDue: '$25,000.00' });
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
      registry.findGeneratedInvoicesByBaseNumber.mockResolvedValue([{ supplierWid: 'default', assignedNumber: '40417SEP26', workdayInvoiceWid: 'wid-sep-draft' }]);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor(seriesRequest);

      expect(registry.getConversationSupplierInvoice).toHaveBeenCalledWith(expect.anything(), '1234567890', '40417SEP26');
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ statementSeriesSettled: [expect.stringContaining('wid-sep-draft (supplier invoice number 40417SEP26, same account and statement month), is still live in Workday and was left as it is')] })
      );
    });

    it('creates nothing and asks AP to enter the statements when the two reads of them disagree', async () => {
      const { processor, workday, slack, lambda, statementSeries, plans } = arrange([september, october]);
      statementSeries.readStatementSeries.mockResolvedValue({ status: 'failed', reason: 'the two reads of the statement figures disagree' });

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(lambda.InvokeCommand).not.toHaveBeenCalled();
      expect(plans.createInvoiceClusterPlan).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ statementSeriesManualEntry: expect.objectContaining({ reason: 'the two reads of the statement figures disagree', statements: ['sep.pdf', 'oct.pdf'] }) })
      );
    });

    it('creates nothing when the statement dates read from the documents do not match the grouping', async () => {
      const { processor, workday, slack } = arrange([{ ...september, statementDate: '2026-09-24' }, october]);

      await processor(seriesRequest);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ statementSeriesManualEntry: expect.objectContaining({ reason: expect.stringContaining('do not match') }) })
      );
    });

    it('skips a statement a later statement paid in full and books the other one', async () => {
      const { processor, workday, slack, lambda, invoiceEnrichment } = arrange([settledSeptember, figures({
        fileName: 'oct.pdf',
        statementDate: '2026-10-25',
        previousBalanceCents: 6_000_000,
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 6_000_000 }],
        newChargesCents: 2_500_000,
        balanceDueCents: 2_500_000,
      })]);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedSuppliersInvoiceNumber: null, extractedAmountDue: '$25,000.00' });

      await processor(seriesRequest);

      expect(lambda.InvokeCommand).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['oct.pdf', 'sep.pdf']);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ statementSeriesSettled: [expect.stringContaining('sep.pdf (statement dated 2026-09-25) is fully covered')] })
      );
    });
  });

  describe('invoice attachment clustering', () => {
    const invoiceFile = {
      s3Key: 'new-invoices/req-1/1-invoice.pdf',
      fileName: 'invoice.pdf',
      contentType: 'application/pdf',
      kind: 'supplier_invoice',
      confidence: 0.95,
    };
    const supportFile = {
      s3Key: 'new-invoices/req-1/2-support.pdf',
      fileName: 'support.pdf',
      contentType: 'application/pdf',
      kind: 'supporting',
      supportingKind: 'packing_slip',
      confidence: 0.8,
    };

    function clusteredRequest() {
      return {
        conversationId: '1234567890',
        attachments: [invoiceFile, supportFile],
      };
    }

    it('keeps unrelated files off the invoice and reuses the classification downloads', async () => {
      const { processor, workday, clustering, invoiceEnrichment, invoiceLines, s3, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const flyer = { s3Key: 'new-invoices/req-1/3-flyer.pdf', fileName: 'flyer.pdf', contentType: 'application/pdf', kind: 'unrelated', confidence: 0.9 };
      clustering.parseAndClusterInvoiceAttachments.mockImplementation(
        async (files: Array<{ s3Key: string }>, load: (key: string) => Promise<Buffer>) => {
          await Promise.all(files.map((file) => load(file.s3Key)));
          return {
            classified: [invoiceFile, supportFile, flyer],
            clustering: { clusters: [{ primary: invoiceFile, supporting: [supportFile], fallback: false }], unrelated: [flyer] },
          };
        }
      );

      await processor({ data: [{ conversationId: '1234567890', attachments: [invoiceFile, supportFile, flyer] }] } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['invoice.pdf', 'support.pdf']);
      const downloadedKeys = s3.getBinaryFromS3.mock.calls.map((call: unknown[]) => call[1]);
      expect(downloadedKeys.filter((key: string) => key === invoiceFile.s3Key)).toHaveLength(1);
      expect(downloadedKeys.filter((key: string) => key === supportFile.s3Key)).toHaveLength(1);
    });

    it('processes a clustered fan-out record one PDF at a time on a processor with the flag off', async () => {
      const { processor, workday, clustering, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({});
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await processor({
        data: [{ conversationId: '1234567890', clustered: true, attachments: [invoiceFile, supportFile] }],
      } as any);

      expect(clustering.parseAndClusterInvoiceAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(2);
      expect(workday.submitNewSupplierInvoice.mock.calls.map((call: any[]) => call[1].attachments[0].fileName))
        .toEqual(['invoice.pdf', 'support.pdf']);
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledTimes(2);
      expect(registry.releaseConversationInvoiceClaim).toHaveBeenCalledTimes(2);
    });

    it('parses unclustered attachments and enriches the whole cluster', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, clustering, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoiceFile, supportFile],
        clustering: {
          clusters: [{ primary: invoiceFile, supporting: [supportFile], fallback: false }],
          unrelated: [],
        },
      });

      await processor({ data: [clusteredRequest()] } as any);

      expect(clustering.parseAndClusterInvoiceAttachments).toHaveBeenCalledTimes(1);
      const enrichArgs = invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0];
      expect(enrichArgs[1].map((att: { fileName: string }) => att.fileName))
        .toEqual(['1-invoice.pdf', '2-support.pdf']);
      expect(enrichArgs[6]).toEqual([
        { fileName: '1-invoice.pdf', role: 'invoice' },
        { fileName: '2-support.pdf', role: 'supporting' },
      ]);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.attachments).toHaveLength(2);
      expect(submitArgs.attachments.map((att: { fileName: string }) => att.fileName))
        .toEqual(['invoice.pdf', 'support.pdf']);

      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          attachments: expect.arrayContaining([
            expect.objectContaining({ fileName: 'invoice.pdf', role: 'invoice' }),
            expect.objectContaining({ fileName: 'support.pdf', role: 'supporting' }),
          ]),
        }),
      );
    });

    it('fans out leftover clusters to separate processor invocations', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering, lambda, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({
        INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true',
        AWS_STACK_NAME: 'finance-agent',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const secondInvoice = {
        s3Key: 'new-invoices/req-1/3-second.pdf',
        fileName: 'second.pdf',
        contentType: 'application/pdf',
        kind: 'supplier_invoice',
        confidence: 0.9,
      };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoiceFile, supportFile, secondInvoice],
        clustering: {
          clusters: [
            { primary: invoiceFile, supporting: [supportFile], fallback: false },
            { primary: secondInvoice, supporting: [], fallback: false },
          ],
          unrelated: [],
        },
      });

      await processor({ data: [{ conversationId: '1234567890', attachments: [invoiceFile, supportFile, secondInvoice] }] } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(lambda.InvokeCommand).toHaveBeenCalledTimes(1);
      const fanOutPayload = JSON.parse(lambda.InvokeCommand.mock.calls[0][0].Payload);
      expect(fanOutPayload.data[0].clustered).toBe(true);
      expect(fanOutPayload.data[0].attachments.map((att: { fileName: string }) => att.fileName))
        .toEqual(['second.pdf']);
    });

    it('attaches only the latest copy of a repeated document and reports the older copies', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, clustering, lambda, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true', AWS_STACK_NAME: 'finance-agent' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const olderInvoice = { ...invoiceFile, s3Key: 'new-invoices/req-1/0-invoice-old.pdf', fileName: 'invoice-old.pdf', receivedAt: 100 };
      const latestInvoice = { ...invoiceFile, receivedAt: 200 };
      const secondInvoice = { s3Key: 'new-invoices/req-1/3-second.pdf', fileName: 'second.pdf', contentType: 'application/pdf', kind: 'supplier_invoice', confidence: 0.9 };
      const olderSecond = { ...secondInvoice, s3Key: 'new-invoices/req-1/4-second-old.pdf', fileName: 'second-old.pdf' };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [olderInvoice, latestInvoice, supportFile, secondInvoice, olderSecond],
        clustering: {
          clusters: [
            { primary: latestInvoice, supporting: [supportFile], superseded: [olderInvoice], fallback: false },
            { primary: secondInvoice, supporting: [], superseded: [olderSecond], fallback: false },
          ],
          unrelated: [],
        },
      });

      await processor({
        data: [{ conversationId: '1234567890', attachments: [olderInvoice, latestInvoice, supportFile, secondInvoice, olderSecond] }],
      } as any);

      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['invoice.pdf', 'support.pdf']);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ supersededAttachments: ['invoice-old.pdf'] }),
      );
      const fanOutPayload = JSON.parse(lambda.InvokeCommand.mock.calls[0][0].Payload);
      expect(fanOutPayload.data[0].attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['second.pdf']);
      expect(fanOutPayload.data[0].supersededFileNames).toEqual(['second-old.pdf']);
    });

    it('tells each cluster when another cluster got the newer file, so an unrelated reply skips the existing invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering, registry, lambda, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({
        INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true',
        AWS_STACK_NAME: 'finance-agent',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue({
        conversationId: '1234567890',
        supplierInvoiceNumber: 'INV-001',
        supplierWid: 'supplier-wid-1',
        workdayInvoiceWid: 'b'.repeat(32),
        workdayInvoiceNumber: 'SUPIN-1',
        lastProcessedReceivedAt: 200,
      });
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      const original = { ...invoiceFile, receivedAt: 200 };
      const support = { ...supportFile, receivedAt: 100 };
      const unrelatedInvoice = {
        s3Key: 'new-invoices/req-1/3-other.pdf',
        fileName: 'other.pdf',
        contentType: 'application/pdf',
        kind: 'supplier_invoice',
        confidence: 0.9,
        receivedAt: 300,
      };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [original, support, unrelatedInvoice],
        clustering: {
          clusters: [
            { primary: original, supporting: [support], fallback: false },
            { primary: unrelatedInvoice, supporting: [], fallback: false },
          ],
          unrelated: [],
        },
      });

      await processor({
        data: [{ conversationId: '1234567890', latestMessageAt: 300, attachments: [original, support, unrelatedInvoice] }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      const fanOutPayload = JSON.parse(lambda.InvokeCommand.mock.calls[0][0].Payload);
      expect(fanOutPayload.data[0].attachments.map((att: { fileName: string }) => att.fileName)).toEqual(['other.pdf']);
      expect(fanOutPayload.data[0].otherClustersLatestReceivedAt).toBe(200);
    });

    it('records a plan, claims the first cluster, and tags fanned-out records with their plan row', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering, plans, lambda, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true', AWS_STACK_NAME: 'finance-agent' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      const secondInvoice = { s3Key: 'new-invoices/req-1/3-second.pdf', fileName: 'second.pdf', contentType: 'application/pdf', kind: 'supplier_invoice', confidence: 0.9 };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoiceFile, supportFile, secondInvoice],
        clustering: {
          clusters: [
            { primary: invoiceFile, supporting: [supportFile], fallback: false },
            { primary: secondInvoice, supporting: [], fallback: false },
          ],
          unrelated: [],
        },
      });

      await processor({ data: [{ conversationId: '1234567890', attachments: [invoiceFile, supportFile, secondInvoice] }] } as any);

      const [, planId, conversationId, clusterNames] = plans.createInvoiceClusterPlan.mock.calls[0];
      expect(conversationId).toBe('1234567890');
      expect(clusterNames).toEqual([['invoice.pdf', 'support.pdf'], ['second.pdf']]);
      expect(plans.claimInvoiceCluster).toHaveBeenCalledWith(expect.anything(), planId, 0);
      expect(plans.finishInvoiceCluster).toHaveBeenCalledWith(expect.anything(), planId, 0, 'done', 'new-invoice-wid');
      const fanOutPayload = JSON.parse(lambda.InvokeCommand.mock.calls[0][0].Payload);
      expect(fanOutPayload.data[0]).toMatchObject({ planId, clusterIndex: 1, clustered: true });
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
    });

    it('still processes the first cluster and reports clusters that could not be dispatched', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, clustering, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true', AWS_STACK_NAME: 'finance-agent' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      mockLambdaSend.mockRejectedValueOnce(new Error('invoke throttled'));
      const secondInvoice = { s3Key: 'new-invoices/req-1/3-second.pdf', fileName: 'second.pdf', contentType: 'application/pdf', kind: 'supplier_invoice', confidence: 0.9 };
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoiceFile, secondInvoice],
        clustering: {
          clusters: [
            { primary: invoiceFile, supporting: [], fallback: false },
            { primary: secondInvoice, supporting: [], fallback: false },
          ],
          unrelated: [],
        },
      });

      await processor({ data: [{ conversationId: '1234567890', attachments: [invoiceFile, secondInvoice] }] } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      const planId = plans.createInvoiceClusterPlan.mock.calls[0][1];
      expect(plans.markInvoiceClusterUndispatched).toHaveBeenCalledWith(expect.anything(), planId, 1);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'error',
        expect.any(Number),
        expect.objectContaining({ planId, undispatchedClusters: [['second.pdf']] }),
        expect.objectContaining({ message: expect.stringContaining('1 of 2 invoice clusters could not be dispatched') }),
      );
    });

    it('does nothing for a fanned-out record whose plan row is already done or in progress', async () => {
      const { processor, workday, invoiceEnrichment, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      plans.claimInvoiceCluster.mockResolvedValue(false);

      await processor({
        data: [{ conversationId: '1234567890', clustered: true, planId: 'plan-1', clusterIndex: 1, attachments: [invoiceFile] }],
      } as any);

      expect(plans.claimInvoiceCluster).toHaveBeenCalledWith(expect.anything(), 'plan-1', 1);
      expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(plans.finishInvoiceCluster).not.toHaveBeenCalled();
    });

    it('marks the plan row failed when the cluster throws', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      workday.submitNewSupplierInvoice.mockRejectedValue(new Error('Workday down'));

      await expect(processor({
        data: [{ conversationId: '1234567890', clustered: true, planId: 'plan-1', clusterIndex: 1, attachments: [invoiceFile] }],
      } as any)).rejects.toThrow('Workday down');

      expect(plans.finishInvoiceCluster).toHaveBeenCalledWith(expect.anything(), 'plan-1', 1, 'failed');
    });

    it('returns the plan row to pending when another run holds the invoice claim', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.acquireConversationInvoiceClaim.mockResolvedValue(false);

      await processor({
        data: [{ conversationId: '1234567890', clustered: true, planId: 'plan-1', clusterIndex: 1, attachments: [invoiceFile] }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(plans.releaseInvoiceCluster).toHaveBeenCalledWith(expect.anything(), 'plan-1', 1);
      expect(plans.finishInvoiceCluster).not.toHaveBeenCalled();
    });

    it('keeps the plan row done when a step after the Workday create throws', async () => {
      const { processor, slack, invoiceEnrichment, invoiceLines, registry, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
      slack.notifyResult.mockRejectedValueOnce(new Error('slack down'));

      await expect(processor({
        data: [{ conversationId: '1234567890', clustered: true, planId: 'plan-1', clusterIndex: 1, attachments: [invoiceFile] }],
      } as any)).rejects.toThrow();

      expect(plans.finishInvoiceCluster).toHaveBeenCalledWith(expect.anything(), 'plan-1', 1, 'done', 'new-invoice-wid');
      expect(plans.finishInvoiceCluster).not.toHaveBeenCalledWith(expect.anything(), 'plan-1', 1, 'failed');
    });

    it('alerts Slack when the plan row cannot be marked done', async () => {
      const { processor, slack, invoiceEnrichment, invoiceLines, registry, plans, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
      plans.finishInvoiceCluster.mockRejectedValue(new Error('db down'));

      await processor({
        data: [{ conversationId: '1234567890', clustered: true, planId: 'plan-1', clusterIndex: 1, attachments: [invoiceFile] }],
      } as any);

      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'error',
        expect.any(Number),
        expect.objectContaining({ planId: 'plan-1', clusterIndex: 1, invoiceWID: 'new-invoice-wid' }),
        expect.objectContaining({ message: expect.stringContaining('could not be marked done') }),
      );
    });

    it('processes an already-clustered fan-out payload without re-parsing', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await processor({ data: [{ ...clusteredRequest(), clustered: true }] } as any);

      expect(clustering.parseAndClusterInvoiceAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].attachments).toHaveLength(2);
    });

    it('keeps one invoke per PDF when clustering is disabled', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await processor({ data: [clusteredRequest()] } as any);

      expect(clustering.parseAndClusterInvoiceAttachments).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(2);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].attachments).toHaveLength(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[1][1].attachments).toHaveLength(1);
    });

    it('Slacks once and rethrows when clustering fails', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, clustering, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      clustering.parseAndClusterInvoiceAttachments.mockRejectedValue(new Error('classify boom'));

      await expect(processor({ data: [clusteredRequest()] } as any)).rejects.toThrow('classify boom');
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledTimes(1);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'error',
        expect.any(Number),
        expect.objectContaining({ attachments: ['invoice.pdf', 'support.pdf'] }),
        expect.any(Error),
      );
    });

    it('carries the trigger email onto the clustering failure without a name lookup', async () => {
      const { processor, slack, clustering, employees, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      clustering.parseAndClusterInvoiceAttachments.mockRejectedValue(new Error('classify boom'));

      await expect(processor({
        data: [{ ...clusteredRequest(), assigneeEmail: 'jcarey@pgahq.com' }],
      } as any)).rejects.toThrow('classify boom');

      expect(employees.getEmployeeWidByEmail).not.toHaveBeenCalled();
      const details = slack.notifyResult.mock.calls[0][3];
      expect(details).toMatchObject({ triggeredByEmail: 'jcarey@pgahq.com' });
      expect(details).not.toHaveProperty('triggeredByName');
    });

    it('Slacks once when invoice creation fails after successful clustering', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, clustering, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        supplier: { status: 'error', reason: 'unreadable' },
      });
      clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
        classified: [invoiceFile, supportFile],
        clustering: {
          clusters: [{ primary: invoiceFile, supporting: [supportFile], fallback: false }],
          unrelated: [],
        },
      });

      await expect(processor({ data: [clusteredRequest()] } as any)).rejects.toThrow(
        'Invoice enrichment returned error status'
      );
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledTimes(1);
    });
  });

  describe('shadow mode', () => {
    const invoiceFile = {
      s3Key: 'new-invoices/req-1/1-invoice.pdf',
      fileName: 'invoice.pdf',
      contentType: 'application/pdf',
      kind: 'supplier_invoice',
      invoiceNumber: 'INV-100',
      confidence: 0.95,
    };
    const packingSlip = {
      s3Key: 'new-invoices/req-1/2-packing.pdf',
      fileName: 'packing.pdf',
      contentType: 'application/pdf',
      kind: 'supporting',
      supportingKind: 'packing_slip',
      confidence: 0.8,
    };

    it.each(['shadow', 'true', undefined])(
      'reports the clustering plan and writes nothing for a shadow record (flag %s)',
      async (flag) => {
        const { processor, workday, slack, invoiceEnrichment, clustering, registry, lambda, loadEnv } = freshRequire();
        loadEnv.mockResolvedValue(flag ? { INVOICE_ATTACHMENT_CLUSTERING_ENABLED: flag } : {});
        clustering.parseAndClusterInvoiceAttachments.mockResolvedValue({
          classified: [invoiceFile, packingSlip],
          clustering: {
            clusters: [{ primary: invoiceFile, supporting: [packingSlip], fallback: false }],
            unrelated: [],
          },
        });

        await processor({
          data: [{ conversationId: '1234567890', shadow: true, attachments: [invoiceFile, packingSlip] }],
        } as any);

        expect(clustering.parseAndClusterInvoiceAttachments).toHaveBeenCalledTimes(1);
        expect(invoiceEnrichment.enrichInvoiceFromAttachments).not.toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
        expect(registry.getConversationSupplierInvoice).not.toHaveBeenCalled();
        expect(registry.upsertConversationSupplierInvoice).not.toHaveBeenCalled();
        expect(lambda.InvokeCommand).not.toHaveBeenCalled();
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice_shadow',
          'success',
          expect.any(Number),
          expect.objectContaining({
            mode: 'shadow',
            wouldCreateInvoices: 1,
            clusters: [{
              invoice: 'invoice.pdf (supplier_invoice, #INV-100)',
              supporting: ['packing.pdf (supporting: packing_slip)'],
            }],
          }),
        );
      }
    );

    it('Slacks and rethrows when shadow classification fails, without writing', async () => {
      const { processor, workday, slack, clustering, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'shadow' });
      clustering.parseAndClusterInvoiceAttachments.mockRejectedValue(new Error('classify boom'));

      await expect(processor({
        data: [{ conversationId: '1234567890', shadow: true, attachments: [invoiceFile] }],
      } as any)).rejects.toThrow('classify boom');

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice_shadow', 'error', expect.any(Number), expect.anything(), expect.any(Error)
      );
    });

    it('creates the per-PDF invoice as usual, recording it for the credit check only, when the flag is shadow', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, clustering, registry, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'shadow' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(clustering.parseAndClusterInvoiceAttachments).not.toHaveBeenCalled();
      expect(registry.releaseConversationInvoiceClaim).toHaveBeenCalledTimes(1);
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledTimes(1);
    });
  });

  describe('credit memos booked as Supplier Invoice Adjustments (fictional)', () => {
    const creditLines = {
      lines: [{ lineOrder: 1, description: 'Credit for overbilled circuit - March', quantity: 1, unitCost: -1250, extendedAmount: -1250 }],
      appliedFallbacks: { fund: false, costCenter: false, spendCategory: false, lineOfBusiness: false },
    };
    const creditEnrichment = (overrides: Record<string, unknown> = {}) => ({
      ...baseEnrichmentResult,
      ...creditMemoHeader,
      extractedInvoiceLines: creditMemoRows,
      ...overrides,
    });
    const creditRequest = (fileName = 'credit_memo_CM-20417.pdf', emailContext?: Record<string, unknown>) => ({
      ...attachmentRequest('new-invoices/req-credit/credit.pdf', fileName),
      ...(emailContext ? { emailContext } : {}),
    });
    const apNote = (text: string) => ({ subject: 'Credit memo', plainTextBody: 'Credit memo attached', adminConversationParts: `<p>${text}</p>` });
    const booked = (creditAdjustment: Record<string, unknown>) => ({
      success: true, invoiceWID: 'new-adjustment-wid', invoiceNumber: 'SUPIN-400010', appliedFallbacks: [], creditAdjustment,
    });

    // The handler replaces process.env with what loadEnv resolves, so the reason ID comes from there.
    const creditEnv = { WORKDAY_CREDIT_ADJUSTMENT_REASON_ID: 'Credit_Memo' };
    function creditRequire(env: Record<string, string> = creditEnv) {
      const modules = freshRequire();
      modules.loadEnv.mockResolvedValue(env);
      return modules;
    }

    it('books a credit memo as an adjustment against the original invoice named in the AP note', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockResolvedValue({ status: 'found', original: creditMemoOriginal });
      workday.submitNewSupplierInvoice.mockResolvedValue(booked({ original: creditMemoOriginal }));

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('This credit memo will be an invoice adjustment against SUPIN-400001.'))] } as any);

      expect(workday.lookupOriginalInvoice).toHaveBeenCalledWith(expect.anything(), { supplierWID: 'supplier-wid-1', candidate: { kind: 'supin', value: 'SUPIN-400001' } });
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.creditAdjustment).toEqual({ reasonId: 'Credit_Memo', original: creditMemoOriginal });
      expect(submitArgs.extractedAmountDue).toBe('-$1,250.00');
      expect(submitArgs.supplierWID).toBe('supplier-wid-1');
      expect(slack.notifyResult.mock.calls[0][3]).toMatchObject({
        invoiceNumber: 'SUPIN-400010',
        creditAdjustment: { line: 'Entered as a credit adjustment against SUPIN-400001 (supplier invoice number LNS-90210).' },
      });
    });

    it('books the credit unlinked, without a lookup, when no original is named', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      const reason = 'the credit memo and the conversation do not name an original invoice';
      workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: reason }));

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('Please process this credit.'))] } as any);

      expect(workday.lookupOriginalInvoice).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toEqual({ reasonId: 'Credit_Memo', unlinkedReason: reason });
      expect(slack.notifyResult.mock.calls[0][3].creditAdjustment.line).toContain('No original invoice was linked');
    });

    it('reads the original from the credit memo itself when the supplier prints it', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        ...creditLines,
        lines: [{ ...creditLines.lines[0], description: 'Credit for invoice LNS-90210 - overbilled circuit' }],
      });
      workday.lookupOriginalInvoice.mockResolvedValue({ status: 'found', original: creditMemoOriginal });
      workday.submitNewSupplierInvoice.mockResolvedValue(booked({ original: creditMemoOriginal }));

      await processor({ data: [creditRequest()] } as any);

      expect(workday.lookupOriginalInvoice).toHaveBeenCalledWith(expect.anything(), { supplierWID: 'supplier-wid-1', candidate: { kind: 'supplier_number', value: 'LNS-90210' } });
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment.original).toEqual(creditMemoOriginal);
    });

    it.each([
      ['is not found', { status: 'not_found' }, 'SUPIN-400001 was not found in Workday for this supplier'],
      ['is ambiguous', { status: 'ambiguous' }, 'SUPIN-400001 matches more than one invoice in Workday'],
      ['is on another supplier', { status: 'other_supplier' }, 'SUPIN-400001 is on a different supplier in Workday'],
    ])('does not link an original that %s', async (_label, lookup, reason) => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockResolvedValue(lookup);

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('Adjustment against SUPIN-400001.'))] } as any);

      const credit = workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment;
      expect(credit.original).toBeUndefined();
      expect(credit.unlinkedReason).toContain(reason);
    });

    it('still books the credit, unlinked, when the original lookup fails', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockRejectedValue(new Error('Workday unavailable'));

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('Adjustment against SUPIN-400001.'))] } as any);

      const credit = workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment;
      expect(credit.original).toBeUndefined();
      expect(credit.unlinkedReason).toContain('the Workday lookup for SUPIN-400001 failed');
    });

    it('reads the supplier statement and an AP note, and links only when they agree on one invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockResolvedValue({ status: 'found', original: creditMemoOriginal });
      const thread = {
        subject: 'Credit memo',
        plainTextBody: 'Credit memo attached',
        conversationParts: '<p>Hello, this credit was for invoice LNS-90210, but that was paid. We can apply it to invoice LNS-90999.</p>',
        adminConversationParts: '<p>SUPIN-400001</p>',
      };

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', thread)] } as any);

      expect(workday.lookupOriginalInvoice.mock.calls.map((call: any[]) => call[1].candidate)).toEqual([
        { kind: 'supplier_number', value: 'LNS-90210' },
        { kind: 'supin', value: 'SUPIN-400001' },
      ]);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment.original).toEqual(creditMemoOriginal);
    });

    it('leaves the credit unlinked when the AP note names a different invoice than the supplier statement', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockImplementation(async (_context: unknown, options: { candidate: { value: string } }) => ({
        status: 'found',
        original: options.candidate.value === 'SUPIN-400002'
          ? { workdayId: 'e'.repeat(32), invoiceNumber: 'SUPIN-400002', suppliersInvoiceNumber: 'LNS-90999' }
          : creditMemoOriginal,
      }));
      const thread = {
        subject: 'Credit memo',
        plainTextBody: 'Credit memo attached',
        conversationParts: '<p>This credit was for invoice LNS-90210.</p>',
        adminConversationParts: '<p>SUPIN-400002</p>',
      };

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', thread)] } as any);

      const credit = workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment;
      expect(credit.original).toBeUndefined();
      expect(credit.unlinkedReason).toContain('match more than one invoice (SUPIN-400001, SUPIN-400002)');
    });

    it('does not treat a cluster as a credit memo when another file in it is titled like an invoice', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, loadEnv } = creditRequire();
      loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [
            attachmentRequest('new-invoices/req-mixed/credit.pdf', 'Credit Memo.pdf'),
            attachmentRequest('new-invoices/req-mixed/invoice.pdf', 'Invoice.pdf'),
          ],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toBeUndefined();
    });

    it('books the credit unlinked, and stops waiting, when the original lookup never answers', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
      try {
        const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        workday.lookupOriginalInvoice.mockReturnValue(new Promise(() => undefined));

        const processing = processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('Adjustment against SUPIN-400001.'))] } as any);
        await jest.advanceTimersByTimeAsync(30_000);
        await processing;

        const credit = workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment;
        expect(credit.original).toBeUndefined();
        expect(credit.unlinkedReason).toContain('the Workday lookup for SUPIN-400001 failed');
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not log the raw error of a failed original lookup', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
      workday.lookupOriginalInvoice.mockRejectedValue(Object.assign(new Error('socket hang up'), {
        response: { statusCode: 502 },
        request: { headers: { Authorization: 'Bearer secret-token-value' } },
      }));

      await processor({ data: [creditRequest('credit_memo_CM-20417.pdf', apNote('Adjustment against SUPIN-400001.'))] } as any);

      const logged = JSON.stringify(require('@pga/logger').debug.mock.calls);
      expect(logged).toContain('socket hang up');
      expect(logged).not.toContain('secret-token-value');
    });

    it('detects a credit memo from a negative amount due when the file name does not say so', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);

      await processor({ data: [creditRequest('scan_0042.pdf')] } as any);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toMatchObject({ reasonId: 'Credit_Memo' });
    });

    it('posts a manual-entry message and creates nothing when no adjustment reason is configured', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);

      await processor({ data: [creditRequest()] } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(slack.notifyResult.mock.calls[0][3].creditMemoManualEntry.reason).toContain('no adjustment reason is configured');
    });

    it('leaves an invoice with a discount line and a stray minus on the regular invoice path', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedAmountDue: '-$375.00' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        ...defaultFinalLines,
        lines: [
          { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 400, extendedAmount: 400 },
          { lineOrder: 2, description: 'Volume discount', quantity: 1, unitCost: -25, extendedAmount: -25 },
        ],
      });

      await processor({ data: [attachmentRequest('new-invoices/req-discount/invoice.pdf')] } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toBeUndefined();
      expect(workday.lookupOriginalInvoice).not.toHaveBeenCalled();
    });

    it('does not change an ordinary invoice', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = creditRequire();
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

      await processor({ data: [attachmentRequest('new-invoices/req-plain/invoice.pdf')] } as any);

      expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toBeUndefined();
      expect(slack.notifyResult.mock.calls[0][3].creditAdjustment).toBeUndefined();
    });

    describe('with the conversation registry', () => {
      const wid = 'b'.repeat(32);
      const registered = (overrides: Record<string, unknown> = {}) => ({
        conversationId: '1234567890',
        supplierInvoiceNumber: 'CM-20417',
        supplierWid: 'supplier-wid-1',
        workdayInvoiceWid: wid,
        workdayInvoiceNumber: 'SUPIN-400010',
        lastProcessedReceivedAt: 100,
        documentKind: 'credit_adjustment',
        ...overrides,
      });
      const clusterRequest = (receivedAt: number) => ({
        conversationId: '1234567890',
        clustered: true,
        attachments: [{ ...attachmentRequest('new-invoices/req-credit/credit.pdf', 'credit_memo_CM-20417.pdf'), receivedAt }],
      });

      it('records the adjustment kind when the credit is booked', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = creditRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
        workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));

        await processor({ data: [clusterRequest(100)] } as any);

        expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ supplierInvoiceNumber: 'CM-20417', workdayInvoiceWid: 'new-adjustment-wid', documentKind: 'credit_adjustment' }),
        );
      });

      it('does not book a duplicate while the credit adjustment is live, even on a resend', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = creditRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered());
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft' });

        await processor({ data: [clusterRequest(200)] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
        expect(slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true, invoiceNumber: 'SUPIN-400010' });
      });

      it('keeps the credit adjustment kind when a skip advances the watermark, so the next resend still finds it', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered());
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft' });

        await processor({ data: [clusterRequest(200)] } as any);

        expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ lastProcessedReceivedAt: 200, documentKind: 'credit_adjustment' }),
        );
      });

      it('runs the claim and registry check for a credit even when clustering is off', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = creditRequire();
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered());
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft' });

        await processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

        expect(registry.acquireConversationInvoiceClaim).toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true, invoiceNumber: 'SUPIN-400010' });
      });

      it('records a credit in the registry when clustering is off, so a second trigger finds it', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = creditRequire();
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
        workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));

        await processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

        expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ workdayInvoiceWid: 'new-adjustment-wid', documentKind: 'credit_adjustment' }),
        );
      });

      it('replaces a canceled credit adjustment with another credit adjustment, even when the new scan is not detected as a credit memo', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered({ supplierInvoiceNumber: 'INV-001', lastProcessedReceivedAt: 100 }));
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });
        workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));

        await processor({
          data: [{
            conversationId: '1234567890',
            clustered: true,
            attachments: [{ ...attachmentRequest('new-invoices/req-rescan/scan.pdf', 'scan.pdf'), receivedAt: 300 }],
          }],
        } as any);

        expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toMatchObject({ reasonId: 'Credit_Memo' });
      });

      it('does not replace a canceled credit adjustment with a regular invoice when no reason is configured', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
        loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered({ supplierInvoiceNumber: 'INV-001', lastProcessedReceivedAt: 100 }));
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });

        await processor({
          data: [{
            conversationId: '1234567890',
            clustered: true,
            attachments: [{ ...attachmentRequest('new-invoices/req-rescan/scan.pdf', 'scan.pdf'), receivedAt: 300 }],
          }],
        } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult.mock.calls[0][3].creditMemoManualEntry).toBeDefined();
      });

      it('keeps a credit title when the original invoice rides along as supporting backup', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, loadEnv } = freshRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);

        await processor({
          data: [{
            conversationId: '1234567890',
            clustered: true,
            attachments: [
              { ...attachmentRequest('new-invoices/req-backup/credit.pdf', 'Credit Memo.pdf'), kind: 'invoice' },
              { ...attachmentRequest('new-invoices/req-backup/original.pdf', 'Original Invoice.pdf'), kind: 'supporting', supportingKind: 'other' },
            ],
          }],
        } as any);

        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toMatchObject({ reasonId: 'Credit_Memo' });
      });

      describe('on the per-file request shape (clustering off)', () => {
        const perFileRequest = (receivedAt?: number) => ({
          ...attachmentRequest('new-invoices/req-credit/credit.pdf', 'credit_memo_CM-20417.pdf'),
          conversationId: '1234567890',
          ...(receivedAt != null ? { receivedAt } : {}),
        });

        async function run(row: Record<string, unknown>, receivedAt?: number) {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered(row));
          modules.workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });
          modules.workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));
          await modules.processor({ data: [perFileRequest(receivedAt)] } as any);
          return modules;
        }

        it('does not revive a canceled credit with the same old file', async () => {
          const { workday } = await run({ lastProcessedReceivedAt: 100 }, 100);
          expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        });

        it('does not revive a canceled credit when the file date or the saved date is unknown', async () => {
          expect((await run({ lastProcessedReceivedAt: 100 })).workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect((await run({ lastProcessedReceivedAt: null }, 300)).workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        });

        it('replaces a canceled credit when the file is known to be newer', async () => {
          const { workday } = await run({ lastProcessedReceivedAt: 100 }, 300);
          expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toMatchObject({ reasonId: 'Credit_Memo' });
        });

        it('stops the write when the registry read fails, instead of booking a regular invoice', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockRejectedValue(new Error('connection terminated'));

          await expect(modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any))
            .rejects.toThrow('connection terminated');

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.registry.releaseConversationInvoiceClaim).toHaveBeenCalled();
        });

        it('books a plain per-file invoice, and records it, when the registry holds nothing for the number', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(undefined);

          await modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(modules.registry.upsertConversationSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(modules.registry.upsertConversationSupplierInvoice.mock.calls[0][1].documentKind).toBeUndefined();
        });

        it('records a plain per-file create, so a later run that reads the document as a credit finds it and does not book beside it', async () => {
          const rows: Record<string, any>[] = [];
          const first = creditRequire();
          first.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          first.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          first.registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
          first.registry.upsertConversationSupplierInvoice.mockImplementation(async (_db: unknown, row: Record<string, any>) => { rows.push(row); });
          first.workday.submitNewSupplierInvoice.mockResolvedValue({ success: true, invoiceWID: 'a'.repeat(32), invoiceNumber: 'SUPIN-400011', appliedFallbacks: [] });
          await first.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);
          expect(rows).toHaveLength(1);

          const second = creditRequire();
          second.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          second.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          second.registry.getConversationSupplierInvoice.mockResolvedValue({ ...registered(), ...rows[0], documentKind: rows[0].documentKind ?? 'invoice' });
          second.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });
          await second.processor({ data: [{ ...attachmentRequest('new-invoices/req-credit/credit.pdf', 'credit_memo_CM-20417.pdf'), conversationId: '1234567890' }] } as any);

          expect(second.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        });

        it('waits for the claim when a detected credit loses the first attempt, instead of skipping', async () => {
          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
          try {
            const modules = creditRequire();
            modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
            modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
            modules.registry.acquireConversationInvoiceClaim.mockResolvedValueOnce(false).mockResolvedValue(true);
            modules.registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
            modules.workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));

            const processing = modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);
            await jest.advanceTimersByTimeAsync(10_000);
            await processing;

            expect(modules.registry.acquireConversationInvoiceClaim).toHaveBeenCalledTimes(2);
            expect(modules.workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          } finally {
            jest.useRealTimers();
          }
        });

        it('does not tell AP to cancel another supplier\'s invoice when a credit finds the same number on a different supplier', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', supplierWid: 'another-supplier-wid', bookedSupplierWid: 'another-supplier-wid' }));
          modules.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          const details = modules.slack.notifyResult.mock.calls[0][3];
          expect(details).toMatchObject({ skipped: true, needsManualReview: true });
          expect(details.skipReason).toContain('different supplier');
          expect(details.skipReason).not.toMatch(/cancel it/i);
        });

        it('compares the supplier Workday books, not the matched one, so a PO override cannot send AP to the wrong draft', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          // The plain invoice was matched to supplier-wid-1 but booked to the PO's supplier.
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', supplierWid: 'supplier-wid-1', bookedSupplierWid: 'club-pro-wid' }));
          modules.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.slack.notifyResult.mock.calls[0][3].skipReason).toContain('different supplier');
        });

        it('reads the supplier of an older row from Workday and does not call a PO-override invoice the credit\'s duplicate', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', supplierWid: 'supplier-wid-1', bookedSupplierWid: null }));
          modules.workday.getSupplierInvoiceSupplierWid.mockResolvedValue('club-pro-wid');
          modules.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.workday.getSupplierInvoiceSupplierWid).toHaveBeenCalledWith(expect.anything(), wid);
          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.slack.notifyResult.mock.calls[0][3].skipReason).toContain('different supplier');
          expect(modules.slack.notifyResult.mock.calls[0][3].skipReason).not.toMatch(/cancel that invoice/i);
        });

        it('sends an older row whose Workday supplier cannot be read to review', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', bookedSupplierWid: null }));
          modules.workday.getSupplierInvoiceSupplierWid.mockRejectedValue(new Error('Workday unavailable'));

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true, needsManualReview: true });
        });

        it('still asks AP to cancel an older regular invoice booked on the same supplier as the credit', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', bookedSupplierWid: null }));
          modules.workday.getSupplierInvoiceSupplierWid.mockResolvedValue('supplier-wid-1');
          modules.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.slack.notifyResult.mock.calls[0][3].skipReason).toMatch(/cancel that invoice/i);
        });

        it('sends AP to review when the saved row has a supplier and this run books on the default supplier', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
            ...creditEnrichment(),
            supplier: { ...baseEnrichmentResult.supplier, status: 'not_found', resolvedSupplier: null },
          });
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', bookedSupplierWid: 'club-pro-wid' }));
          modules.workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft', editable: true });

          await modules.processor({ data: [{ ...creditRequest(), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true, needsManualReview: true });
        });

        it('records the supplier a plain create was booked on, including a PO override', async () => {
          const modules = creditRequire();
          modules.workday.loadPurchaseOrder.mockResolvedValue({
            documentNumber: 'PO-414373',
            supplier: { workdayId: 'club-pro-wid', descriptor: 'CLUB PRO GOLF GROUP LLC' },
            lines: [{ lineOrder: 1, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143', purchaseOrderDocumentNumber: 'PO-414373', description: 'Cart' }],
          });
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedPurchaseOrderNumber: 'PO-414373' });
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(undefined);

          await modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);

          expect(modules.registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ supplierWid: 'supplier-wid-1', bookedSupplierWid: 'club-pro-wid' }),
          );
        });

        it('books a plain per-file invoice beside another supplier\'s credit adjustment with the same number, and leaves that row alone', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ supplierInvoiceNumber: 'INV-001', supplierWid: 'another-supplier-wid' }));

          await modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          expect(modules.workday.getSupplierInvoiceAdjustmentStatus).not.toHaveBeenCalled();
          expect(modules.registry.upsertConversationSupplierInvoice).not.toHaveBeenCalled();
        });

        it('waits for a run on another supplier that holds the claim for the same number, then books its own invoice', async () => {
          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
          try {
            const modules = creditRequire();
            modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
            modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
            modules.registry.acquireConversationInvoiceClaim.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
            modules.registry.getConversationSupplierInvoice.mockResolvedValue(undefined);

            const processing = modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);
            await jest.advanceTimersByTimeAsync(10_000);
            await processing;

            expect(modules.registry.acquireConversationInvoiceClaim).toHaveBeenCalledTimes(3);
            expect(modules.workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
          } finally {
            jest.useRealTimers();
          }
        });

        it('fails loudly, creating nothing, when the claim stays held past the wait', async () => {
          jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
          try {
            const modules = creditRequire();
            modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
            modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
            modules.registry.acquireConversationInvoiceClaim.mockResolvedValue(false);

            const processing = modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890' }] } as any);
            const outcome = expect(processing).rejects.toThrow('re-trigger the conversation');
            await jest.advanceTimersByTimeAsync(130_000);
            await outcome;

            expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          } finally {
            jest.useRealTimers();
          }
        });

        it('does not book a regular invoice beside a saved credit adjustment when the scan fails credit detection', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ supplierInvoiceNumber: 'INV-001', lastProcessedReceivedAt: 100 }));
          modules.workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: false, status: 'Draft' });

          await modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890', receivedAt: 200 }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
          expect(modules.registry.acquireConversationInvoiceClaim).toHaveBeenCalled();
        });

        it('does not replace a canceled credit adjustment with a regular invoice when the scan fails credit detection and nothing is newer', async () => {
          const modules = creditRequire();
          modules.invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
          modules.invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
          modules.registry.getConversationSupplierInvoice.mockResolvedValue(registered({ supplierInvoiceNumber: 'INV-001', lastProcessedReceivedAt: 100 }));
          modules.workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });

          await modules.processor({ data: [{ ...attachmentRequest('new-invoices/req-scan/scan.pdf', 'scan.pdf'), conversationId: '1234567890', receivedAt: 100 }] } as any);

          expect(modules.workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        });
      });

      it('does not replace a canceled credit adjustment unless a newer document arrives', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = creditRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered({ lastProcessedReceivedAt: 200 }));
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });

        await processor({ data: [clusterRequest(200)] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true });
      });

      it('creates a replacement credit adjustment when the canceled one is followed by a newer document', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = creditRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered({ lastProcessedReceivedAt: 100 }));
        workday.getSupplierInvoiceAdjustmentStatus.mockResolvedValue({ found: true, isCanceled: true });
        workday.submitNewSupplierInvoice.mockResolvedValue(booked({ unlinkedReason: 'none named' }));

        await processor({ data: [clusterRequest(300)] } as any);

        expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].creditAdjustment).toMatchObject({ reasonId: 'Credit_Memo' });
      });

      it('does not book an adjustment beside a live regular invoice an earlier run created, and asks for manual review', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = creditRequire();
        loadEnv.mockResolvedValue({ ...creditEnv, INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(creditEnrichment());
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(creditLines);
        registry.getConversationSupplierInvoice.mockResolvedValue(registered({ documentKind: 'invoice', workdayInvoiceNumber: 'SUPIN-400009' }));
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [clusterRequest(200)] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult.mock.calls[0][3]).toMatchObject({ skipped: true, needsManualReview: true });
        expect(slack.notifyResult.mock.calls[0][3].skipReason).toContain('regular invoice SUPIN-400009');
      });
    });
  });

  describe('conversation resend', () => {
    const wid = 'b'.repeat(32);

    function enableClustering(loadEnv: { mockResolvedValue: (env: unknown) => void }) {
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
    }

    function registeredInvoice(overrides: Record<string, unknown> = {}) {
      return {
        conversationId: '1234567890',
        supplierInvoiceNumber: 'INV-001',
        supplierWid: 'supplier-wid-1',
        workdayInvoiceWid: wid,
        workdayInvoiceNumber: 'SUPIN-1',
        lastProcessedReceivedAt: 100,
        ...overrides,
      };
    }

    it('records the registry on first create', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(registry.getConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(), '1234567890', 'INV-001'
      );
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          conversationId: '1234567890',
          supplierInvoiceNumber: 'INV-001',
          workdayInvoiceWid: 'new-invoice-wid',
          workdayInvoiceNumber: 'SUPIN-412727',
        })
      );
    });

    it('updates the existing invoice when a resend brings newer documents', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).toHaveBeenCalledTimes(1);
      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.invoiceWorkdayID).toBe(wid);
      expect(updateArgs.suppliersInvoiceNumber).toBe('INV-001');
      expect(updateArgs.attachments).toHaveLength(1);
      expect(updateArgs.buildNotes([])).toContain('Resubmission: conversation re-triggered');
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lastProcessedReceivedAt: 200 })
      );
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ updated: true, invoiceNumber: 'SUPIN-1' }),
      );
    });

    it('builds a remaining-balance line on a resend update the same way as on create (SUPIN-471692)', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockImplementation((lines: any[]) => Promise.resolve({
        lines: lines.map((line, index) => ({
          lineOrder: index + 1,
          description: line.description,
          quantity: line.quantity,
          unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
          extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        })),
        appliedFallbacks: {},
      }));
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin471692Header,
        extractedInvoiceLines: supin471692Rows,
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 5909.5 })]);
      expect(updateArgs.buildNotes([])).toContain('Balance invoice: "Total Contract Price" is $23,887.00 but the amount due is $5,909.50');
    });

    it('clears the saved draft freight on a resend update of a settled final balance, so the draft totals the amount due (fictional fixture)', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockImplementation((lines: any[]) => Promise.resolve({
        lines: lines.map((line, index) => ({
          lineOrder: index + 1,
          description: line.description,
          quantity: line.quantity,
          unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
          extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        })),
        appliedFallbacks: {},
      }));
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...smallDueHeader,
        extractedInvoiceLines: smallDueRows,
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 200 })]);
      expect(updateArgs.extractedAmountDue).toBe('$200.00');
      expect(updateArgs.extractedFreightAmount).toBeUndefined();
      expect(updateArgs.freightCleared).toBe(true);
      expect(updateArgs.taxCleared).toBe(true);
    });

    it('builds a pay-application line at the current payment due on a resend update (SUPIN-474922)', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockImplementation((lines: any[]) => Promise.resolve({
        lines: lines.map((line, index) => ({
          lineOrder: index + 1,
          description: line.description,
          quantity: line.quantity,
          unitCost: Number(String(line.unitCost).replace(/[$,]/g, '')),
          extendedAmount: Number(String(line.totalPrice).replace(/[$,]/g, '')),
        })),
        appliedFallbacks: {},
      }));
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        ...supin474922Header,
        extractedInvoiceLines: supin474922Rows,
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.finalLines).toEqual([expect.objectContaining({ extendedAmount: 183750 })]);
      expect(updateArgs.buildNotes([])).toContain('Pay application: "Contract Sum to Date" is $612,500.00, less "Retainage" (10%) $61,250.00');
    });

    it('sends the printed due date on a resend update', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedInvoiceDate: '2026-10-10',
        extractedDueDate: '2026-11-11',
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs).toMatchObject({ invoiceDate: '2026-10-10', dueDate: '2026-11-11' });
      expect(updateArgs.buildNotes([])).toContain('Due Date (from document): 2026-11-11');
    });

    it('snapshots a resend update and keeps the AP edits the update overwrote', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv, database } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      workday.submitSupplierInvoiceUpdate.mockResolvedValueOnce({
        success: true,
        appliedFallbacks: [],
        previousInvoice: { Memo: 'AP memo' },
      });
      workday.getSupplierInvoice = jest.fn().mockResolvedValue({ Memo: 'Agent memo' });
      const db = await database.getDatabaseConnection();
      db.query.mockImplementation(async (sql: string) => (sql.includes('SELECT') && sql.includes('agent_invoice_snapshots')
        ? [{ workday_invoice_wid: wid, write_seq: 1, source: 'create', fields: { memo: 'Agent memo', lines: [] }, created_at: new Date() }]
        : []));

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      const insert = db.query.mock.calls.find(([sql]: [string]) => sql.includes('INSERT INTO agent_invoice_snapshots'));
      expect(insert?.[1][1]).toBe('resend_update');
      expect(JSON.parse(insert?.[1][9])).toEqual([{ field: 'memo', before: 'Agent memo', after: 'AP memo' }]);
      db.query.mockReset();
      db.query.mockResolvedValue([]);
      delete workday.getSupplierInvoice;
    });

    it('reports the timestamped supplier invoice number after a duplicate retry on resend', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      workday.submitSupplierInvoiceUpdate.mockResolvedValue({
        success: true,
        suppliersInvoiceNumber: 'INV-001-20260928170000',
        appliedFallbacks: [{
          field: 'suppliersInvoiceNumber',
          label: 'supplier invoice number suffixed with -20260928170000',
          dueToValidationError: true,
        }],
      });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          updated: true,
          extracted: expect.objectContaining({ suppliersInvoiceNumber: 'INV-001-20260928170000' }),
          appliedFallbacks: expect.arrayContaining(['supplier invoice number suffixed with -20260928170000']),
        }),
      );
    });

    it('names consumed PO lines, not a closed PO, on the resend Slack fallbacks', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-414498',
        company: { workdayId: 'pga-company-wid', descriptor: 'PGA of America' },
        lines: [1, 2].map((n) => ({
          lineOrder: n,
          purchaseOrderLineId: `POL-${n}`,
          purchaseOrderDocumentNumber: 'PO-414498',
          invoiceStatus: { descriptor: 'Fully Invoiced' },
        })),
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-414498',
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      workday.submitSupplierInvoiceUpdate.mockResolvedValue({
        success: true,
        appliedFallbacks: [{ field: 'consumedPurchaseOrderLine', label: 'omitted PO line reference (PO line fully invoiced or closed)' }],
      });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate.mock.calls[0][1].omitPurchaseOrderLineReference).toBeUndefined();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          updated: true,
          appliedFallbacks: ['Invoice lines that matched lines on PO-414498 already fully invoiced or closed were coded from the PO but not linked to PO lines.'],
        }),
      );
    });

    it('skips the resend when no documents are newer than the last processing', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, invoiceNumber: 'SUPIN-1' }),
      );
    });

    it.each([
      ['canceled', { found: true, editable: false, status: 'Canceled', isCanceled: true }],
      ['deleted from Workday', { found: false, editable: false }],
    ])('creates a replacement when the registered invoice was %s and a newer document for it arrived', async (_label, editability) => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue(editability);

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 300 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      const createArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(createArgs.buildNotes([], [])).toContain('Replaces canceled invoice SUPIN-1 from the same conversation.');
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ workdayInvoiceWid: 'new-invoice-wid', workdayInvoiceNumber: 'SUPIN-412727' })
      );
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ invoiceNumber: 'SUPIN-412727', replacesCanceledInvoice: 'SUPIN-1' }),
      );
    });

    it.each([
      ['canceled', { found: true, editable: false, status: 'Canceled', isCanceled: true }],
      ['deleted from Workday', { found: false, editable: false }],
    ])('does not bring back a %s invoice when only a newer message arrived', async (_label, editability) => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue(editability);

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 300,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ workdayInvoiceWid: wid, lastProcessedReceivedAt: 300 })
      );
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          skipped: true,
          canceledNotReplaced: true,
          skipReason: 'Invoice SUPIN-1 was canceled and no newer document for it arrived, so no replacement was created.',
        }),
      );
    });

    it('leaves an existing invoice alone when the newer message brought a different invoice', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 300,
          otherClustersLatestReceivedAt: 300,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lastProcessedReceivedAt: 300 })
      );
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, invoiceNumber: 'SUPIN-1' }),
      );
    });

    it('still updates on a later text-only reply after an unrelated invoice arrived', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 300 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 400,
          otherClustersLatestReceivedAt: 300,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).toHaveBeenCalledTimes(1);
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lastProcessedReceivedAt: 400 })
      );
    });

    it('updates when an AP note arrived after the unrelated invoice, before the same trigger', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 400,
          otherClustersLatestReceivedAt: 300,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).toHaveBeenCalledTimes(1);
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lastProcessedReceivedAt: 400 })
      );
    });

    it.each([
      ['create', undefined],
      ['update', registeredInvoice({ lastProcessedReceivedAt: 100 })],
    ])('carries the closed-PO line omission (and the Intercom URL on create) into the clustered %s', async (path, existing) => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-414498',
        company: { workdayId: 'pga-company-wid', descriptor: 'The Professional Golfers Association of America' },
        documentStatus: { id: 'CLOSED', descriptor: 'Closed' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'POL-1', purchaseOrderDocumentNumber: 'PO-414498', description: 'Summit ENG' }],
      });
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedPurchaseOrderNumber: 'PO-414498',
      });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue({
        lines: [{ lineOrder: 1, description: 'Summit ENG', quantity: 1, unitCost: 100, extendedAmount: 100, purchaseOrderLineId: 'POL-1' }],
        appliedFallbacks: {},
        relatedLobByCostCenter: new Map(),
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(existing);
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          intercomAppId: 'sandbox-app',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      if (path === 'create') {
        const createArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(createArgs.omitPurchaseOrderLineReference).toBe(true);
        expect(createArgs.conversationUrl).toEqual(expect.stringContaining('/conversation/1234567890'));
      } else {
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
        expect(updateArgs.omitPurchaseOrderLineReference).toBe(true);
      }
    });

    it('reports a failed watermark write on a skip instead of hiding it', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      registry.upsertConversationSupplierInvoice.mockRejectedValue(new Error('db down'));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 300,
          otherClustersLatestReceivedAt: 300,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, registrySync: 'failed' }),
      );
    });

    it('skips without touching Workday or the registry when another run holds the invoice claim', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.acquireConversationInvoiceClaim.mockResolvedValue(false);

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(registry.acquireConversationInvoiceClaim).toHaveBeenCalledWith(expect.anything(), '1234567890', 'INV-001', expect.any(String));
      expect(registry.getConversationSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(registry.releaseConversationInvoiceClaim).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ skipped: true, inProgressElsewhere: true }),
      );
    });

    it.each([
      ['succeeds', undefined],
      ['fails', new Error('Workday down')],
    ])('releases the invoice claim after the create %s', async (_label, failure) => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
      if (failure) workday.submitNewSupplierInvoice.mockRejectedValue(failure);

      const run = processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);
      if (failure) {
        await expect(run).rejects.toThrow('Workday down');
      } else {
        await run;
      }

      const token = registry.acquireConversationInvoiceClaim.mock.calls[0][3];
      expect(registry.releaseConversationInvoiceClaim).toHaveBeenCalledWith(expect.anything(), '1234567890', 'INV-001', token);
    });

    it('does not advance the watermark when a skip has nothing newer at all', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 300 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 250,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(registry.upsertConversationSupplierInvoice).not.toHaveBeenCalled();
    });

    const transcriptPdf = {
      s3Key: 'new-invoices/req-2/pga_corp_accounts_payable_2026_09_21_1234567890.pdf',
      fileName: 'pga_corp_accounts_payable_2026_09_21_1234567890.pdf',
    };

    it('updates when a text-only supplier reply is newer, resending every document and the fresh transcript', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 200 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          latestMessageAt: 300,
          conversationPdf: transcriptPdf,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate).toHaveBeenCalledTimes(1);
      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.attachments.map((att: { fileName: string }) => att.fileName))
        .toEqual(['v1.pdf', transcriptPdf.fileName]);
      expect(updateArgs.buildNotes([])).toContain('No new attachments.');
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][1]).toHaveLength(1);
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lastProcessedReceivedAt: 300 })
      );
    });

    it('resends the full document set plus the transcript on update and names the new files', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 100 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          conversationPdf: transcriptPdf,
          attachments: [
            { ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 },
            { ...attachmentRequest('new-invoices/req-2/v1.pdf', 'v1.pdf'), receivedAt: 100 },
          ],
        }],
      } as any);

      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.attachments.map((att: { fileName: string }) => att.fileName))
        .toEqual(['v2.pdf', 'v1.pdf', transcriptPdf.fileName]);
      expect(updateArgs.buildNotes([])).toContain('New attachments: v2.pdf.');
      expect(invoiceEnrichment.enrichInvoiceFromAttachments.mock.calls[0][1]
        .map((att: { fileName: string }) => att.fileName)).toEqual(['1-v2.pdf', '2-v1.pdf']);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ updated: true, newAttachments: ['v2.pdf'] }),
      );
    });

    it('replaces the attachments on update with the latest copy only and reports the superseded one', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ lastProcessedReceivedAt: 100 }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          conversationPdf: transcriptPdf,
          supersededFileNames: ['v1.pdf'],
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.attachments.map((att: { fileName: string }) => att.fileName))
        .toEqual(['v2.pdf', transcriptPdf.fileName]);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ updated: true, supersededAttachments: ['v1.pdf'] }),
      );
    });

    it('skips with a manual-review note when the invoice is no longer editable', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({
        found: true, editable: false, status: 'Approved', isPaid: true,
      });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          skipped: true,
          needsManualReview: true,
          skipReason: expect.stringContaining('manual review'),
        }),
      );
    });

    it('updates instead of duplicating when supplier resolution moves from default to real', async () => {
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice({ supplierWid: null }));
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/w9.pdf', 'w9.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate.mock.calls[0][1].supplierWID).toBe('supplier-wid-1');
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ supplierWid: 'supplier-wid-1' })
      );
    });

    it('resubmits with the PO supplier while the registry keeps the invoice supplier', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedPurchaseOrderNumber: 'PO-414373' });
      workday.loadPurchaseOrder.mockResolvedValue({
        documentNumber: 'PO-414373',
        supplier: { workdayId: 'club-pro-wid', descriptor: 'CLUB PRO GOLF GROUP LLC' },
        lines: [{ lineOrder: 1, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143', purchaseOrderDocumentNumber: 'PO-414373', description: 'Cart' }],
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      const updateArgs = workday.submitSupplierInvoiceUpdate.mock.calls[0][1];
      expect(updateArgs.supplierWID).toBe('club-pro-wid');
      expect(updateArgs.buildNotes([])).toContain('Supplier from PO: Set to CLUB PRO GOLF GROUP LLC, the supplier on PO-414373.');
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ supplierWid: 'supplier-wid-1' })
      );
    });

    it('records the supplier a resend update was booked on, including a PO supplier and a retry on the default supplier', async () => {
      for (const [appliedFallbacks, expected] of [
        [[], 'club-pro-wid'],
        [[{ field: 'supplier', label: 'default supplier' }], ''],
      ] as const) {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
        enableClustering(loadEnv);
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...baseEnrichmentResult, extractedPurchaseOrderNumber: 'PO-414373' });
        workday.loadPurchaseOrder.mockResolvedValue({
          documentNumber: 'PO-414373',
          supplier: { workdayId: 'club-pro-wid', descriptor: 'CLUB PRO GOLF GROUP LLC' },
          lines: [{ lineOrder: 1, purchaseOrderLineId: 'ITEM_ORDER_LINE-3-29143', purchaseOrderDocumentNumber: 'PO-414373', description: 'Cart' }],
        });
        registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
        workday.submitSupplierInvoiceUpdate.mockResolvedValue({ ...(await workday.submitSupplierInvoiceUpdate()), appliedFallbacks });

        await processor({
          data: [{
            conversationId: '1234567890',
            clustered: true,
            attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
          }],
        } as any);

        expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ bookedSupplierWid: expected })
        );
      }
    });

    it('keeps the registered real supplier when a resend only resolves to the default supplier', async () => {
      process.env.WORKDAY_DEFAULT_SUPPLIER_WID = 'default-supplier-wid';
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        supplier: { ...baseEnrichmentResult.supplier, status: 'not_found', resolvedSupplier: null },
      });
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

      await processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any);

      expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
      expect(workday.submitSupplierInvoiceUpdate.mock.calls[0][1].supplierWID).toBe('supplier-wid-1');
      expect(registry.upsertConversationSupplierInvoice).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ supplierWid: 'supplier-wid-1' })
      );
    });

    it('creates a new invoice when the same number resolves to a different supplier', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(
        registeredInvoice({ supplierWid: 'other-supplier-wid' })
      );

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
    });

    it('creates without touching the registry when no invoice number was extracted', async () => {
      const { processor, workday, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: null,
      });

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      expect(registry.getConversationSupplierInvoice).not.toHaveBeenCalled();
      expect(registry.upsertConversationSupplierInvoice).not.toHaveBeenCalled();
    });

    describe('generated supplier invoice numbers', () => {
      const unnumbered = {
        ...baseEnrichmentResult,
        extractedSuppliersInvoiceNumber: null,
        extractedInvoiceDate: '2026-03-17',
        extractedServiceDate: '2026-03-11',
      };
      const request = (name = 'invoice.pdf') => ({
        ...attachmentRequest(`new-invoices/req-1/${name}`, name),
        conversationId: '1234567890',
      });
      const documentHash = createHash('sha256').update('fake-pdf-content').digest('hex');

      it('names the number from the invoice date and reserves it with the service-date alternate', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);

        await processor({ data: [request()] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), {
          conversationId: '1234567890',
          supplierWid: 'supplier-wid-1',
          candidates: ['TEST031726', 'TEST031126'],
          documentHash,
          amountDue: unnumbered.extractedAmountDue,
        });
        expect(registry.findGeneratedInvoicesForDocument).toHaveBeenCalledWith(expect.anything(), {
          conversationId: '1234567890',
          supplierWid: 'supplier-wid-1',
          documentHash,
        });
        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031726');
        expect(submitArgs.buildNotes([])).not.toContain('no number printed');
        expect(registry.recordGeneratedInvoiceNumberInvoice).toHaveBeenCalledWith(expect.anything(), {
          conversationId: '1234567890',
          supplierWid: 'supplier-wid-1',
          assignedNumber: 'TEST031726',
          workdayInvoiceWid: 'new-invoice-wid',
        });
        expect(registry.getConversationSupplierInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ extracted: expect.objectContaining({ suppliersInvoiceNumber: 'TEST031726' }) }),
        );
      });

      it('reserves only the invoice-date number when no service date was read', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedServiceDate: null });

        await processor({ data: [request()] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ candidates: ['TEST031726'] }));
        expect(registry.settleGeneratedInvoiceNumber).not.toHaveBeenCalled();
        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031726');
        expect(submitArgs.buildNotes([])).not.toContain('no number printed');
      });

      it('uses the service-date number a sibling forced and says why in the notes and Slack', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031726',
          clashedAmountDue: null,
        });

        await processor({ data: [request()] } as any);

        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031126');
        const notes = submitArgs.buildNotes([]);
        expect(notes).toContain('generated from the date of service 2026-03-11): TEST031126.');
        expect(notes).toContain('Another invoice in this conversation from this supplier dated 2026-03-17 got the same invoice-date number, so this one uses the date of service.');
        expect(notes).not.toContain('TEST031726');
        expect(registry.settleGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(registry.recordGeneratedInvoiceNumberInvoice).toHaveBeenCalledWith(
          expect.anything(), expect.objectContaining({ assignedNumber: 'TEST031126' })
        );
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({
            extracted: expect.objectContaining({ suppliersInvoiceNumber: 'TEST031126' }),
            lineReview: expect.arrayContaining([expect.stringContaining('Supplier invoice number TEST031126: Another invoice in this conversation from this supplier dated 2026-03-17')]),
          }),
        );
      });

      it('moves the holder of the invoice-date number to its service-date number once a sibling clashed', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.settleGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: 'TEST031126', moved: true });

        await processor({ data: [request()] } as any);

        expect(registry.settleGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), {
          conversationId: '1234567890',
          supplierWid: 'supplier-wid-1',
          documentHash,
          assignedNumber: 'TEST031726',
          alternateNumber: 'TEST031126',
          amountDue: unnumbered.extractedAmountDue,
        });
        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031126');
        const notes = submitArgs.buildNotes([]);
        expect(notes).toContain('generated from the date of service 2026-03-11): TEST031126.');
        expect(notes).toContain('Another invoice in this conversation from this supplier dated 2026-03-17 got the same invoice-date number');
        expect(notes).toContain('Check this is not a resend of another invoice from this supplier dated 2026-03-17 before submitting.');
        // The invoice that held the number may move on too, so the note must not name a number nobody keeps.
        expect(notes).not.toContain('TEST031726');
        expect(registry.recordGeneratedInvoiceNumberInvoice).toHaveBeenCalledWith(
          expect.anything(), expect.objectContaining({ assignedNumber: 'TEST031126' })
        );
      });

      it('writes no clash note for a reused number when no sibling holds the number it differs from', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: 'TEST031126', reused: true, workdayInvoiceWid: null });

        await processor({ data: [request()] } as any);

        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031126');
        const notes = submitArgs.buildNotes([]);
        expect(notes).not.toContain('also generated');
        expect(notes).not.toContain('suffixed');
      });

      it('keeps the clash note for a reused number a sibling still forced', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126',
          reused: true,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031726',
          clashedAmountDue: null,
          suffixed: false,
        });

        await processor({ data: [request()] } as any);

        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]))
          .toContain('Another invoice in this conversation from this supplier dated 2026-03-17 got the same invoice-date number');
      });

      it('tells the settled holder when a sibling has the same amount due', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedAmountDue: '$1,350.00' });
        registry.settleGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: 'TEST031126', moved: true, sameAmountSibling: true });

        await processor({ data: [request()] } as any);

        const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
        expect(notes).toContain('It has the same amount due ($1350.00). Check this is not a resend of that invoice before submitting.');
        expect(notes).not.toContain('TEST031726');
      });

      it('does not settle a document that already held its number from an earlier run', async () => {
        const { processor, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({ assignedNumber: 'TEST031726', reused: true, workdayInvoiceWid: null });

        await processor({ data: [request()] } as any);

        expect(registry.settleGeneratedInvoiceNumber).not.toHaveBeenCalled();
      });

      it('submits the suffixed number a sibling forced and says why in the notes', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126-2',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031126',
          clashedAmountDue: null,
          suffixed: true,
        });

        await processor({ data: [request()] } as any);

        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031126-2');
        expect(submitArgs.buildNotes([])).toContain('TEST031126 is already used by another invoice in this conversation');
        expect(registry.recordGeneratedInvoiceNumberInvoice).toHaveBeenCalledWith(
          expect.anything(), expect.objectContaining({ assignedNumber: 'TEST031126-2' })
        );
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ extracted: expect.objectContaining({ suppliersInvoiceNumber: 'TEST031126-2' }) }),
        );
      });

      it('suffixes the invoice-date number when there is no service date and a sibling holds it', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedServiceDate: null });
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031726-2',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031726',
          clashedAmountDue: null,
          suffixed: true,
        });

        await processor({ data: [request()] } as any);

        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031726-2');
        expect(submitArgs.buildNotes([])).toContain('generated from the invoice date): TEST031726-2. TEST031726 is already used');
      });

      it('names a document with no invoice date from its service date', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedInvoiceDate: null });

        await processor({ data: [request()] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ candidates: ['TEST031126'] }));
        const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
        expect(submitArgs.suppliersInvoiceNumber).toBe('TEST031126');
        expect(submitArgs.buildNotes([])).toContain('generated from the date of service 2026-03-11): TEST031126');
      });

      it('never reserves or suffixes a number printed on the document', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({
          ...unnumbered,
          extractedSuppliersInvoiceNumber: 'INV-9',
        });

        await processor({ data: [request()] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(registry.recordGeneratedInvoiceNumberInvoice).not.toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].suppliersInvoiceNumber).toBe('INV-9');
      });

      it('creates with the base number and no reservation when there is no conversation', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);

        await processor({ data: [attachmentRequest('new-invoices/req-1/invoice.pdf')] } as any);

        expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].suppliersInvoiceNumber).toBe('TEST031726');
      });

      it('skips a re-triggered document whose invoice still exists', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126',
          reused: true,
          workdayInvoiceWid: wid,
        });
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [request()] } as any);

        expect(workday.getSupplierInvoiceEditability).toHaveBeenCalledWith(expect.anything(), wid);
        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(registry.recordGeneratedInvoiceNumberInvoice).not.toHaveBeenCalled();
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ skipped: true, invoiceWID: wid }),
        );
      });

      it('asks AP to rule out a resend when the suffixed invoice has the same amount due', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedAmountDue: '$1,350.00' });
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126-2',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031126',
          clashedAmountDue: '1350.00',
          suffixed: true,
        });

        await processor({ data: [request()] } as any);

        const notes = workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]);
        expect(notes).toContain('TEST031126 has the same amount due ($1350.00). Check this is not a resend of that invoice before submitting.');
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ lineReview: expect.arrayContaining([expect.stringContaining('has the same amount due ($1350.00). Check this is not a resend of that invoice before submitting.')]) }),
        );
      });

      it('asks AP to rule out a resend when the service-date invoice has the same amount due as the one that took the invoice-date number', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue({ ...unnumbered, extractedAmountDue: '$1,350.00' });
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126',
          reused: false,
          workdayInvoiceWid: null,
          clashedNumber: 'TEST031726',
          clashedAmountDue: '1350.00',
        });

        await processor({ data: [request()] } as any);

        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].buildNotes([]))
          .toContain('It has the same amount due ($1350.00). Check this is not a resend of that invoice before submitting.');
      });

      it('skips a document whose earlier invoice is live under another supplier', async () => {
        const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.findGeneratedInvoicesForDocument.mockResolvedValue([
          { supplierWid: 'default-supplier', assignedNumber: 'TEST031126', workdayInvoiceWid: wid },
        ]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });

        await processor({ data: [request()] } as any);

        expect(workday.submitNewSupplierInvoice).not.toHaveBeenCalled();
        expect(registry.reserveGeneratedInvoiceNumber).not.toHaveBeenCalled();
        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ skipped: true, invoiceWID: wid, skipReason: expect.stringContaining('different supplier') }),
        );
      });

      it('creates when the earlier invoice under another supplier was canceled', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.findGeneratedInvoicesForDocument.mockResolvedValue([
          { supplierWid: 'default-supplier', assignedNumber: 'TEST031126', workdayInvoiceWid: wid },
        ]);
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: true, status: 'Canceled' });

        await processor({ data: [request()] } as any);

        expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      });

      it('creates again under the same number when AP canceled the earlier invoice', async () => {
        const { processor, workday, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.reserveGeneratedInvoiceNumber.mockResolvedValue({
          assignedNumber: 'TEST031126',
          reused: true,
          workdayInvoiceWid: wid,
        });
        workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, isCanceled: true, status: 'Canceled' });

        await processor({ data: [request()] } as any);

        expect(workday.submitNewSupplierInvoice.mock.calls[0][1].suppliersInvoiceNumber).toBe('TEST031126');
        expect(registry.recordGeneratedInvoiceNumberInvoice).toHaveBeenCalledWith(
          expect.anything(), expect.objectContaining({ workdayInvoiceWid: 'new-invoice-wid' })
        );
      });

      it('reports a registry warning when the new invoice cannot be recorded under its number', async () => {
        const { processor, slack, invoiceEnrichment, invoiceLines, registry } = freshRequire();
        invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
        invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(unnumbered);
        registry.recordGeneratedInvoiceNumberInvoice.mockRejectedValue(new Error('db down'));

        await processor({ data: [request()] } as any);

        expect(slack.notifyResult).toHaveBeenCalledWith(
          'create_invoice', 'success', expect.any(Number),
          expect.objectContaining({ registrySync: 'failed' }),
        );
      });
    });

    it('fails loudly when the editability check errors', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(registeredInvoice());
      workday.getSupplierInvoiceEditability.mockRejectedValue(new Error('WQL down'));

      await expect(processor({
        data: [{
          conversationId: '1234567890',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/v2.pdf', 'v2.pdf'), receivedAt: 200 }],
        }],
      } as any)).rejects.toThrow('WQL down');
      expect(workday.submitSupplierInvoiceUpdate).not.toHaveBeenCalled();
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice', 'error', expect.any(Number), expect.anything(), expect.any(Error)
      );
    });

    it('succeeds with a registry warning when the registry write fails after create', async () => {
      const { processor, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      enableClustering(loadEnv);
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(baseEnrichmentResult);
      registry.getConversationSupplierInvoice.mockResolvedValue(undefined);
      registry.upsertConversationSupplierInvoice.mockRejectedValue(new Error('DB down'));

      await processor({
        data: [{ ...attachmentRequest('new-invoices/req-1/invoice.pdf'), conversationId: '1234567890' }],
      } as any);

      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({ invoiceNumber: 'SUPIN-412727', registrySync: 'failed' }),
      );
    });
  });

  // KNIGHT JV LLC (LevelBlue), Intercom conversation 215476370619232: each PDF bundles seven monthly invoices,
  // one per page. Only page 1 was read, so the other six invoices in each PDF were silently dropped.
  describe('one PDF holding several supplier invoices', () => {
    const po412640Numbers = ['LBL20428245', 'LBL20453710', 'LBL20475512', 'LBL20488608', 'LBL20499004', 'LBL20508800', 'LBL20518206'];
    const po412641Numbers = ['LBL20428246', 'LBL20453711', 'LBL20475513', 'LBL20488609', 'LBL20499005', 'LBL20508801', 'LBL20518207'];
    const bundledEnrichment = (numbers: string[]) => ({
      ...baseEnrichmentResult,
      extractedSuppliersInvoiceNumber: numbers[0],
      invoiceNumbersInDocument: numbers,
    });

    it('adds a review note to the Workday note and the Slack post and still enters only the first invoice', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(bundledEnrichment(po412640Numbers));

      await processor({ data: [attachmentRequest('new-invoices/req-1/1-PO-412640.pdf', 'PO-412640.pdf')] } as any);

      const expected = `PO-412640.pdf appears to contain 7 invoices (${po412640Numbers.join(', ')}); only LBL20428245 was entered. Enter the rest manually.`;
      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(1);
      const submitArgs = workday.submitNewSupplierInvoice.mock.calls[0][1];
      expect(submitArgs.suppliersInvoiceNumber).toBe('LBL20428245');
      const notes = submitArgs.buildNotes([]);
      expect(notes.startsWith(`Multiple invoices in one PDF: ${expected}\n\nSupplier: `)).toBe(true);
      expect(slack.notifyResult).toHaveBeenCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          invoiceNumber: 'SUPIN-412727',
          multipleInvoices: { fileName: 'PO-412640.pdf', invoiceNumbers: po412640Numbers, message: expected },
        }),
      );
    });

    it('reviews each PDF of the conversation on its own', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments
        .mockResolvedValueOnce(bundledEnrichment(po412640Numbers))
        .mockResolvedValueOnce(bundledEnrichment(po412641Numbers));

      await processor({
        data: [
          attachmentRequest('new-invoices/req-1/1-PO-412640.pdf', 'PO-412640.pdf'),
          attachmentRequest('new-invoices/req-1/2-PO-412641.pdf', 'PO-412641.pdf'),
        ],
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(2);
      expect(workday.submitNewSupplierInvoice.mock.calls[1][1].buildNotes([]))
        .toContain(`PO-412641.pdf appears to contain 7 invoices (${po412641Numbers.join(', ')}); only LBL20428246 was entered.`);
      expect(slack.notifyResult.mock.calls.map((call: unknown[]) => (call[3] as any).multipleInvoices.fileName))
        .toEqual(['PO-412640.pdf', 'PO-412641.pdf']);
    });

    it('adds nothing for a PDF with one invoice, with or without the reader listing its number', async () => {
      process.env.INVOICE_MOD_ENABLED = 'true';
      const { processor, workday, slack, invoiceEnrichment, invoiceLines } = freshRequire();
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments
        .mockResolvedValueOnce({ ...baseEnrichmentResult, invoiceNumbersInDocument: ['INV-001'] })
        .mockResolvedValueOnce({ ...baseEnrichmentResult, invoiceNumbersInDocument: null })
        .mockResolvedValueOnce(baseEnrichmentResult);

      await processor({
        data: ['a', 'b', 'c'].map((name) => attachmentRequest(`new-invoices/req-1/${name}.pdf`, `${name}.pdf`)),
      } as any);

      expect(workday.submitNewSupplierInvoice).toHaveBeenCalledTimes(3);
      for (const [, submitArgs] of workday.submitNewSupplierInvoice.mock.calls) {
        expect(submitArgs.buildNotes([])).not.toContain('Multiple invoices');
        expect(submitArgs.buildNotes([])).not.toContain('appears to contain');
      }
      for (const call of slack.notifyResult.mock.calls) {
        expect(call[3]).not.toHaveProperty('multipleInvoices');
      }
    });

    it('keeps the note on a resend update and names the PDF in the skipped post when the invoice is already approved', async () => {
      const { processor, workday, slack, invoiceEnrichment, invoiceLines, registry, loadEnv } = freshRequire();
      loadEnv.mockResolvedValue({ INVOICE_ATTACHMENT_CLUSTERING_ENABLED: 'true' });
      invoiceLines.buildFinalInvoiceLines.mockResolvedValue(defaultFinalLines);
      invoiceEnrichment.enrichInvoiceFromAttachments.mockResolvedValue(bundledEnrichment(po412640Numbers));
      registry.getConversationSupplierInvoice.mockResolvedValue({
        conversationId: '215476370619232',
        supplierInvoiceNumber: 'LBL20428245',
        supplierWid: 'supplier-wid-1',
        workdayInvoiceWid: 'wid-467351',
        workdayInvoiceNumber: 'SUPIN-467351',
        lastProcessedReceivedAt: 100,
      });
      const resend = {
        data: [{
          conversationId: '215476370619232',
          clustered: true,
          attachments: [{ ...attachmentRequest('new-invoices/req-2/3-PO-412640.pdf', 'PO-412640.pdf'), receivedAt: 200 }],
        }],
      } as any;

      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: true, status: 'Draft' });
      await processor(resend);
      expect(workday.submitSupplierInvoiceUpdate.mock.calls[0][1].buildNotes([]))
        .toContain('Multiple invoices in one PDF: PO-412640.pdf appears to contain 7 invoices');

      workday.getSupplierInvoiceEditability.mockResolvedValue({ found: true, editable: false, status: 'Approved', isPaid: true });
      await processor(resend);
      expect(workday.submitSupplierInvoiceUpdate).toHaveBeenCalledTimes(1);
      expect(slack.notifyResult).toHaveBeenLastCalledWith(
        'create_invoice',
        'success',
        expect.any(Number),
        expect.objectContaining({
          skipped: true,
          needsManualReview: true,
          multipleInvoices: expect.objectContaining({ fileName: 'PO-412640.pdf', invoiceNumbers: po412640Numbers }),
        }),
      );
    });
  });
});
