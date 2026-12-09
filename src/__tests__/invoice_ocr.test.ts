import ExcelJS from 'exceljs';
import { enrichInvoiceFromAttachments } from '../lib/invoice_enrichment.js';
import { extractInvoiceDocuments, mergeInvoiceEnrichment } from '../lib/invoice_ocr.js';
import { planBalanceInvoice } from '../lib/partial_payment.js';
import { DEFAULT_OCR_MODEL_ID, getOcrModel } from '../lib/models.js';
import { InvoiceMatchingSchema } from '../prompts/enrich_invoice_prompt.js';
import { invoiceOcrPrompt, InvoiceOcrSchema, normalizeInvoiceOcrResult, normalizePrintedDate, type InvoiceOcrResponse, type InvoiceOcrResult } from '../prompts/invoice_ocr_prompt.js';
import type { InvoiceMatchingResult } from '../prompts/enrich_invoice_prompt.js';
import type { PurchaseOrderEnrichmentContext } from '../lib/purchase_order.js';
import type { PresignedAttachment } from '../lib/types.js';
import { supin470584ProductionRows, supin470584Rows } from './fixtures/supin_470584.js';
import { supin472322Header, supin472322MissedRows, supin472322ProductionRows, supin472322Rows } from './fixtures/supin_472322.js';
import { supin472108DeliveryRow, supin472108Header, supin472108PickupRow, supin472108ProductionRows, supin472108Rows } from './fixtures/supin_472108.js';
import { supin474922Header, supin474922Rows } from './fixtures/supin_474922.js';
import { payrollRechargeHeader, payrollRechargeRows, payrollRechargeSiblingRows } from './fixtures/payroll_recharge.js';
import { supin477515Rows } from './fixtures/supin_477515.js';
import { acmeStagingCategories, acmeStagingEquipmentRows, acmeStagingHeader, acmeStagingLaborRows, rateOnlyRow } from './fixtures/supplier_summary_unitemized.js';

jest.mock('@pga/logger', () => ({ debug: jest.fn(), warn: jest.fn() }));

jest.mock('../lib/ai.js', () => ({ getAiResponse: jest.fn() }));

jest.mock('../lib/database.js', () => ({
  getDatabaseConnection: jest.fn().mockResolvedValue({ query: jest.fn().mockResolvedValue([]) }),
  getDocumentsByWorkdayIds: jest.fn().mockResolvedValue([
    { workday_id: 'Immediate', content: 'Payment Terms: Due on receipt', metadata: { name: 'Due on receipt' } },
  ]),
}));

jest.mock('../lib/reference_ids.js', () => ({
  resolveReferenceCodesFromText: jest.fn().mockResolvedValue([]),
  formatReferenceDirectory: jest.fn().mockReturnValue(''),
}));

const pdfBuffer = Buffer.from('invoice-pdf');

const pdf: PresignedAttachment = {
  id: 'pdf-1',
  fileName: 'invoice.pdf',
  contentType: 'application/pdf',
  presignedUrl: 'https://example.com/invoice.pdf',
  expiresAt: new Date('2026-10-08T00:00:00Z'),
  s3Key: 'new-invoices/req/invoice.pdf',
  buffer: pdfBuffer,
};

const backup: PresignedAttachment = {
  ...pdf,
  id: 'pdf-2',
  fileName: 'timesheet.pdf',
  s3Key: 'new-invoices/req/timesheet.pdf',
};

const ocrResult: InvoiceOcrResult = {
  printedSupplier: {
    supplierName: 'Kristina Sawyer Privacy Consultants',
    address: '6767 Collins Ave Apt 302, Miami Beach, FL 33141',
    remitToAddress: 'PO Box 100, Miami, FL 33101',
    phone: null,
    email: 'kristysawyer@sawyerprivacyconsultants.com',
    taxId: '12-3456789',
    memo: 'Privacy consulting services for the week of Sept 28',
  },
  printedBillTo: {
    companyName: 'The PGA of America',
    address: '1916 PGA Pkwy, Frisco, TX 75033',
    phone: null,
    email: null,
  },
  extractedInvoiceDate: '2026-10-02',
  extractedDueDate: '2026-11-01',
  extractedAmountDue: '$1,540.00',
  extractedCurrency: null,
  extractedSuppliersInvoiceNumber: '401',
  invoiceNumbersInDocument: ['401'],
  extractedFreightAmount: null,
  extractedFreightLabel: null,
  extractedTaxAmount: '$40.00',
  extractedTaxLabel: 'Sales Tax',
  extractedTaxRate: '8.25%',
  extractedOtherCharges: [{ label: 'EnvChg Tax', amount: '$17.00' }],
  extractedSummaryCharges: [{ label: 'Decoration', amount: '$5.00' }, { label: 'Discount 10%', amount: null }],
  extractedSummaryCategories: [{ label: 'Equipment', amount: '$100.00' }],
  extractedLineSubtotal: null,
  extractedPartialPayment: null,
  extractedPriorPayments: null,
  extractedStatementBalances: null,
  extractedRetainage: null,
  extractedPurchaseOrderNumber: 'PO-414007',
  extractedAccountNumber: 'AC-1033562',
  bankingInfoPrinted: true,
  extractedSupplierReference: null,
  extractedSupplierReferenceKind: null,
  extractedCustomerId: null,
  extractedServicePeriod: 'Sept 28 - Oct 2',
  extractedServiceDate: '2026-09-30',
  extractedPaymentTerms: { name: 'Due on receipt' },
  invoiceLineQuantityDisplayed: true,
  extractedInvoiceLines: [{
    description: 'Privacy consulting',
    descriptionCells: null,
    quantity: 14,
    unitCost: '$110.00',
    totalPrice: '$1,540.00',
    hasDiscount: null,
    lineDiscount: null,
    tableNumber: 1,
    sectionLabel: null,
  }],
};

// The same extraction as Haiku returns it: empty strings and arrays instead of null.
const ocrResponse: InvoiceOcrResponse = {
  printedSupplier: {
    supplierName: 'Kristina Sawyer Privacy Consultants',
    address: '6767 Collins Ave Apt 302, Miami Beach, FL 33141',
    remitToAddress: 'PO Box 100, Miami, FL 33101',
    phone: '',
    email: 'kristysawyer@sawyerprivacyconsultants.com',
    taxId: '12-3456789',
    memo: 'Privacy consulting services for the week of Sept 28',
  },
  printedBillTo: {
    companyName: 'The PGA of America',
    address: '1916 PGA Pkwy, Frisco, TX 75033',
    phone: '',
    email: '',
  },
  extractedInvoiceDate: '2026-10-02',
  extractedDueDate: '2026-11-01',
  extractedAmountDue: '$1,540.00',
  extractedCurrency: '',
  extractedSuppliersInvoiceNumber: '401',
  invoiceNumbersInDocument: ['401'],
  extractedFreightAmount: '',
  extractedFreightLabel: '',
  extractedTaxAmount: '$40.00',
  extractedTaxLabel: 'Sales Tax',
  extractedTaxRate: '8.25%',
  extractedOtherCharges: [{ label: ' EnvChg Tax ', amount: '$17.00' }, { label: '', amount: '$3.00' }, { label: 'Fuel Surcharge', amount: ' ' }],
  extractedSummaryCharges: [{ label: ' Decoration ', amount: ' $5.00 ' }, { label: '', amount: '$2.00' }, { label: 'Discount 10%', amount: '' }],
  extractedSummaryCategories: ' Equipment | $100.00 \n\n',
  extractedLineSubtotal: { label: '', amount: '' },
  extractedPartialPayment: { label: '', percent: '', amount: '' },
  extractedPriorPayments: [],
  extractedStatementBalances: '',
  extractedPurchaseOrderNumber: 'PO-414007',
  extractedAccountNumber: 'AC-1033562',
  bankingInfoPrinted: true,
  extractedSupplierReference: '',
  extractedSupplierReferenceKind: '',
  extractedCustomerId: ' ',
  extractedServicePeriod: 'Sept 28 - Oct 2',
  extractedServiceDate: '2026-09-30',
  extractedPaymentTerms: 'Due on receipt',
  invoiceLineQuantityDisplayed: true,
  extractedInvoiceLines: [{
    description: 'Privacy consulting',
    descriptionCells: [],
    quantity: 14,
    unitCost: '$110.00',
    totalPrice: '$1,540.00',
    lineDiscount: '',
    tableNumber: 1,
    sectionLabel: '',
  }],
};

const matchingResult: InvoiceMatchingResult = {
  supplier: {
    status: 'found',
    confidence: 0.86,
    extractedInformation: {
      supplierName: 'Kristina Sawyer Privacy Consultants (copied)',
      address: null,
      phone: null,
      email: null,
      taxId: null,
      website: null,
      industry: null,
      contactPerson: null,
      memo: null,
    },
    resolvedSupplier: {
      workdayId: 'supplier-wid',
      supplierName: 'Kristy Sawyer Privacy Consultants LLC',
      confidence: 0.86,
      reason: 'Name and street address match',
    },
    potentialDuplicateSuppliers: null,
    recommendation: { action: 'update_invoice', reason: 'Strong match' },
    reason: 'One strong match',
  },
  companyVerification: {
    status: 'different',
    confidence: 0.92,
    extractedInformation: { companyName: 'copied', address: null, phone: null, email: null },
    recommended: {
      workdayId: 'company-wid',
      companyName: 'The Professional Golfers Association of America',
      confidence: 0.92,
      reason: 'Alias and street match',
    },
    reason: 'Default OCR Company placeholder',
  },
  emailSummary: 'AP forwarded the invoice.',
  extractedPaymentTerms: { name: 'Due on receipt', workdayId: 'Immediate' },
  emailWorktags: null,
  emailBudgetSplits: null,
  emailBalanceDue: null,
};

describe('invoice OCR pass', () => {
  const mockGetAiResponse = jest.requireMock<{ getAiResponse: jest.Mock }>('../lib/ai.js').getAiResponse;
  const originalOcrModel = process.env.OCR_MODEL;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.OCR_MODEL;
  });

  afterAll(() => {
    if (originalOcrModel === undefined) delete process.env.OCR_MODEL;
    else process.env.OCR_MODEL = originalOcrModel;
  });

  describe('getOcrModel', () => {
    it('defaults to Claude Haiku 5.5 through the gateway, pinned to Anthropic', () => {
      expect(DEFAULT_OCR_MODEL_ID).toBe('anthropic/claude-haiku-5.5');
      expect(getOcrModel()).toEqual(expect.objectContaining({ provider: 'gateway', modelId: 'anthropic/claude-haiku-5.5' }));
    });

    it('uses OCR_MODEL when set', () => {
      process.env.OCR_MODEL = 'anthropic/claude-haiku-4.5';
      expect(getOcrModel()).toEqual(expect.objectContaining({ modelId: 'anthropic/claude-haiku-4.5' }));
    });
  });

  it('asks for the discounted amount of a row that prints a discount, and a per-row discount field that is a required string', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema: any = await zodSchema(InvoiceOcrSchema).jsonSchema;
    const lineSchema = jsonSchema.properties.extractedInvoiceLines.items;

    expect(lineSchema.required).toContain('lineDiscount');
    expect(lineSchema.properties.lineDiscount).toMatchObject({ type: 'string' });
    expect(lineSchema.properties.totalPrice.description).toContain("the amount after that row's discount");
    expect(invoiceOcrPrompt).toContain('is the amount AFTER that row');
    expect(invoiceOcrPrompt).toContain('Never return the discount as its own negative row');
    expect(invoiceOcrPrompt).toContain('A discount printed on a line-table row');
  });

  it('turns an empty lineDiscount back into null, and a printed one sets hasDiscount', () => {
    const [plain, discounted] = normalizeInvoiceOcrResult({
      ...ocrResponse,
      extractedInvoiceLines: [
        { ...ocrResponse.extractedInvoiceLines[0], lineDiscount: '' },
        { ...ocrResponse.extractedInvoiceLines[0], lineDiscount: '20%' },
      ],
    }).extractedInvoiceLines ?? [];

    expect(plain.lineDiscount).toBeNull();
    expect(plain.hasDiscount).toBeNull();
    expect(discounted.lineDiscount).toBe('20%');
    expect(discounted.hasDiscount).toBe(true);
  });

  it.each(['0.00', '$0.00', '0%', '0.0 %', '-', '($0.00)', ' '])('does not treat the zero discount cell %j as a discount', (printed) => {
    const [row] = normalizeInvoiceOcrResult({
      ...ocrResponse,
      extractedInvoiceLines: [{ ...ocrResponse.extractedInvoiceLines[0], lineDiscount: printed }],
    }).extractedInvoiceLines ?? [];

    expect(row.hasDiscount).toBeNull();
  });

  it.each(['Promo', 'Discounted', '5% off', '-$20.00'])('treats %j as a printed discount', (printed) => {
    const [row] = normalizeInvoiceOcrResult({
      ...ocrResponse,
      extractedInvoiceLines: [{ ...ocrResponse.extractedInvoiceLines[0], lineDiscount: printed }],
    }).extractedInvoiceLines ?? [];

    expect(row.hasDiscount).toBe(true);
  });

  it('sends the email balance reason as a required nullable field, because strict structured output needs every property required', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema: any = await zodSchema(InvoiceMatchingSchema).jsonSchema;
    const optional: string[] = [];
    const visit = (node: any, path: string) => {
      if (!node || typeof node !== 'object') return;
      if (node.properties) {
        for (const key of Object.keys(node.properties)) {
          if (!(node.required ?? []).includes(key)) optional.push(`${path}.${key}`);
          visit(node.properties[key], `${path}.${key}`);
        }
      }
      if (node.items) visit(node.items, `${path}[]`);
      for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? [])]) visit(branch, path);
    };
    visit(jsonSchema, '$');

    expect(jsonSchema.properties.emailBalanceDue).toBeDefined();
    expect(optional).toEqual([]);
  });

  it('reads the statement balances as one string, because a second field or a nested object overflows the compiled grammar (SUPIN-478192)', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema: any = await zodSchema(InvoiceOcrSchema).jsonSchema;

    expect(jsonSchema.properties.extractedStatementBalances).toMatchObject({ type: 'string' });
    expect(jsonSchema.required).toContain('extractedStatementBalances');
    expect(Object.keys(jsonSchema.properties.printedSupplier.properties)).not.toContain('industry');
  });

  it('reads the summary categories as one string, because industry was dropped from the supplier to make room for them', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema: any = await zodSchema(InvoiceOcrSchema).jsonSchema;

    expect(jsonSchema.properties.extractedSummaryCategories).toMatchObject({ type: 'string' });
    expect(jsonSchema.required).toContain('extractedSummaryCategories');
  });

  it('stays within the Anthropic structured-output limits of 16 union-typed and 24 optional parameters', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema = await zodSchema(InvoiceOcrSchema).jsonSchema;
    let unions = 0;
    let optional = 0;
    const walk = (node: any) => {
      if (!node || typeof node !== 'object') return;
      for (const [key, property] of Object.entries<any>(node.properties ?? {})) {
        if (Array.isArray(property.type) || property.anyOf) unions++;
        if (!(node.required ?? []).includes(key)) optional++;
        walk(property);
      }
      walk(node.items);
      (node.anyOf ?? []).forEach(walk);
    };
    walk(jsonSchema);

    expect(unions).toBeLessThanOrEqual(16);
    expect(unions).toBe(2);
    expect(optional).toBeLessThanOrEqual(24);
    expect(optional).toBe(0);
    expect((jsonSchema as any).properties.extractedDueDate).toMatchObject({ type: 'string' });
    expect((jsonSchema as any).required).toContain('extractedDueDate');
  });

  it('turns empty strings and arrays from Haiku back into null', () => {
    expect(normalizeInvoiceOcrResult(ocrResponse)).toEqual(ocrResult);
    expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedPaymentTerms: '', extractedInvoiceLines: [] })).toMatchObject({
      extractedPaymentTerms: null,
      extractedInvoiceLines: null,
    });
  });

  it('builds an OCR schema without numeric bounds, which Anthropic structured outputs reject', async () => {
    const { zodSchema } = jest.requireActual<typeof import('ai')>('ai');
    const jsonSchema = JSON.stringify(await zodSchema(InvoiceOcrSchema).jsonSchema);

    expect(jsonSchema).not.toMatch(/"(minimum|maximum|exclusiveMinimum|exclusiveMaximum)"/);
    expect(jsonSchema).toContain('Which table on the document this row came from');
  });

  describe('extractInvoiceDocuments', () => {
    it('sends the PDFs and document roles to the OCR model with no tools and no temperature', async () => {
      mockGetAiResponse.mockResolvedValueOnce(ocrResponse);

      const result = await extractInvoiceDocuments(
        [pdf, backup],
        [{ fileName: 'invoice.pdf', role: 'invoice' }, { fileName: 'timesheet.pdf', role: 'supporting' }]
      );

      expect(result).toEqual(normalizeInvoiceOcrResult(ocrResponse));
      expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      const [call] = mockGetAiResponse.mock.calls[0];
      expect(call.schema).toBe(InvoiceOcrSchema);
      expect(call.model).toEqual(expect.objectContaining({ modelId: 'anthropic/claude-haiku-5.5' }));
      expect(call.tools).toEqual({});
      expect(call.temperature).toBeNull();
      const content = call.messages[0].content;
      expect(content.filter((part: { type: string }) => part.type === 'file')).toEqual([
        { type: 'file', data: pdfBuffer, mediaType: 'application/pdf', filename: 'invoice.pdf' },
        { type: 'file', data: pdfBuffer, mediaType: 'application/pdf', filename: 'timesheet.pdf' },
      ]);
      expect(content[0].text).toContain('invoice.pdf is the supplier invoice; timesheet.pdf is supporting backup');
      expect(jest.requireMock<{ debug: jest.Mock }>('@pga/logger').debug).toHaveBeenCalledWith('Invoice OCR finished', {
        durationMs: expect.any(Number),
        documentCount: 2,
        documentBytes: pdfBuffer.byteLength * 2,
      });
    });

    it('reads Word and Excel attachments as PDFs converted in memory and leaves the stored attachment alone', async () => {
      mockGetAiResponse.mockResolvedValueOnce(ocrResponse);
      const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Hours').addRow(['Golfer', 'Hours']);
      const xlsxBuffer = Buffer.from(await workbook.xlsx.writeBuffer());
      const sheet: PresignedAttachment = {
        ...pdf,
        id: 'xlsx-1',
        fileName: 'timesheet.xlsx',
        contentType: xlsxType,
        buffer: xlsxBuffer,
      };

      await extractInvoiceDocuments([pdf, sheet]);

      const [call] = mockGetAiResponse.mock.calls[0];
      const files = call.messages[0].content.filter((part: { type: string }) => part.type === 'file');
      expect(files).toEqual([
        { type: 'file', data: pdfBuffer, mediaType: 'application/pdf', filename: 'invoice.pdf' },
        { type: 'file', data: expect.any(Buffer), mediaType: 'application/pdf', filename: 'timesheet.xlsx' },
      ]);
      expect(files[1].data.subarray(0, 5).toString()).toBe('%PDF-');
      expect(call.messages[0].content[0].text).toContain('timesheet.xlsx');
      expect(sheet.contentType).toBe(xlsxType);
      expect(sheet.buffer).toBe(xlsxBuffer);
    });

    it('skips a Word file that cannot be opened and still reads the other documents', async () => {
      mockGetAiResponse.mockResolvedValueOnce(ocrResponse);
      const broken: PresignedAttachment = {
        ...pdf,
        id: 'docx-1',
        fileName: 'broken.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from('not a docx'),
      };

      await extractInvoiceDocuments([pdf, broken]);

      const [call] = mockGetAiResponse.mock.calls[0];
      expect(call.messages[0].content.filter((part: { type: string }) => part.type === 'file')).toEqual([
        { type: 'file', data: pdfBuffer, mediaType: 'application/pdf', filename: 'invoice.pdf' },
      ]);
    });

    it('leaves an unreadable file out of the document list and roles the model sees', async () => {
      mockGetAiResponse.mockResolvedValueOnce(ocrResponse);
      const broken: PresignedAttachment = {
        ...pdf,
        id: 'docx-2',
        fileName: 'broken.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from('not a docx'),
      };

      await extractInvoiceDocuments(
        [pdf, broken],
        [{ fileName: 'invoice.pdf', role: 'invoice' }, { fileName: 'broken.docx', role: 'supporting' }]
      );

      const [call] = mockGetAiResponse.mock.calls[0];
      const text = call.messages[0].content[0].text as string;
      expect(text).toContain('Documents: invoice.pdf (application/pdf)');
      expect(text).toContain('invoice.pdf is the supplier invoice');
      expect(text).not.toContain('broken.docx');
    });

    it('returns nothing when the only attachment is an unreadable Excel file', async () => {
      const broken: PresignedAttachment = { ...pdf, fileName: 'broken.xlsx', contentType: 'application/octet-stream', buffer: Buffer.from('nope') };

      expect(await extractInvoiceDocuments([broken])).toBeUndefined();
      expect(mockGetAiResponse).not.toHaveBeenCalled();
    });

    it('skips the model when there is no PDF or image to read', async () => {
      const result = await extractInvoiceDocuments([{ ...pdf, contentType: 'text/plain' }]);

      expect(result).toBeUndefined();
      expect(mockGetAiResponse).not.toHaveBeenCalled();
    });

    describe('missing rows against the printed line total', () => {
      const subtotal = { label: 'Total Cost of Contracted Services', amount: '$38,255.00' };
      const fullRows = supin470584Rows.map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '' }));
      const productionRows = supin470584ProductionRows.map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '' }));
      const responseWith = (rows: Array<Omit<(typeof fullRows)[number], 'hasDiscount'> & { hasDiscount: boolean | null }>): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedLineSubtotal: subtotal,
        extractedPartialPayment: { label: 'Advance Deposit Due', percent: '90%', amount: '$34,429.50' },
        extractedInvoiceLines: rows,
      });

      it('does not read again when the printed summary bills more than the rows and ties out to the amount due', async () => {
        const rows = [...acmeStagingLaborRows, ...acmeStagingEquipmentRows].map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '', hasDiscount: false }));
        mockGetAiResponse.mockResolvedValueOnce({
          ...ocrResponse,
          ...acmeStagingHeader,
          extractedSummaryCategories: acmeStagingCategories.map(category => `${category.label} | ${category.amount}`).join('\n'),
          extractedInvoiceLines: rows,
        });

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedSecondReadOutcome).toBeUndefined();
      });

      it('still reads again when the summary ties out but a printed line-table subtotal shows the rows fall short, and asks about rows rather than the amount due', async () => {
        const rows = [...acmeStagingLaborRows, ...acmeStagingEquipmentRows].map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '', hasDiscount: false }));
        const response = {
          ...ocrResponse,
          ...acmeStagingHeader,
          extractedSummaryCategories: acmeStagingCategories.map(category => `${category.label} | ${category.amount}`).join('\n'),
          extractedLineSubtotal: { label: 'Total Cost of Services', amount: '$15,900.00' },
          extractedInvoiceLines: rows,
        };
        mockGetAiResponse.mockResolvedValueOnce(response).mockResolvedValueOnce(response);

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(mockGetAiResponse.mock.calls[1][0].messages[0].content[0].text).not.toContain('short of the amount due');
      });

      describe('a printed subtotal with a rate-only row and a summary that ties out', () => {
        const toRows = (rows: object[]) => rows.map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '', hasDiscount: false }));
        const firstRows = toRows([...acmeStagingLaborRows, rateOnlyRow, ...acmeStagingEquipmentRows]);
        const response = (rows: unknown[]) => ({
          ...ocrResponse,
          ...acmeStagingHeader,
          extractedSummaryCategories: acmeStagingCategories.map(category => `${category.label} | ${category.amount}`).join('\n'),
          extractedLineSubtotal: { label: 'Total Cost of Services', amount: '$15,900.00' },
          extractedInvoiceLines: rows,
        });
        const missed = (description: string) => toRows([{ ...acmeStagingEquipmentRows[0], description, quantity: 1, unitCost: '$500.00', totalPrice: '$500.00' }])[0];

        it('reads again although the blank rate-only row would make the rows unreadable, and accepts a real missed item', async () => {
          mockGetAiResponse.mockResolvedValueOnce(response(firstRows)).mockResolvedValueOnce(response([...firstRows, missed('Cable Ramps')]));

          const result = await extractInvoiceDocuments([pdf]);

          expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
          expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Cable Ramps', totalPrice: '$500.00' }]);
        });

        it('keeps a free row with a blank amount out of the second read subtotal sum, so a real missed item still closes the gap', async () => {
          const freeRow = toRows([{ ...acmeStagingEquipmentRows[0], description: 'Courtesy Cable Cover', quantity: 1, unitCost: '$0.00', totalPrice: '' }])[0];
          mockGetAiResponse.mockResolvedValueOnce(response([...firstRows, freeRow])).mockResolvedValueOnce(response([...firstRows, freeRow, missed('Cable Ramps')]));

          const result = await extractInvoiceDocuments([pdf]);

          expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Cable Ramps', totalPrice: '$500.00' }]);
        });

        it('accepts a real row that shares a category label but has its own amount', async () => {
          mockGetAiResponse.mockResolvedValueOnce(response(firstRows)).mockResolvedValueOnce(response([...firstRows, missed('Equipment')]));

          const result = await extractInvoiceDocuments([pdf]);

          expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Equipment', totalPrice: '$500.00' }]);
        });

        it('does not accept an added row that repeats a summary category by label and amount', async () => {
          const withMisc = (rows: unknown[]) => ({ ...response(rows), extractedSummaryCategories: 'Labor | $9,800.00\nEquipment | $7,000.00\nMisc | $500.00' });
          mockGetAiResponse.mockResolvedValueOnce(withMisc(firstRows)).mockResolvedValueOnce(withMisc([...firstRows, missed('Misc')]));

          const result = await extractInvoiceDocuments([pdf]);

          expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
          expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
          expect(result?.extractedInvoiceLines).toHaveLength(firstRows.length);
        });
      });

      it('does not read again for a row marked N/C when the summary ties out', async () => {
        const freeRow = { ...acmeStagingEquipmentRows[0], description: 'Courtesy Cable Cover', quantity: 1, unitCost: '', totalPrice: 'N/C' };
        const rows = [...acmeStagingLaborRows, ...acmeStagingEquipmentRows, freeRow].map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '', hasDiscount: false }));
        mockGetAiResponse.mockResolvedValueOnce({
          ...ocrResponse,
          ...acmeStagingHeader,
          extractedSummaryCategories: acmeStagingCategories.map(category => `${category.label} | ${category.amount}`).join('\n'),
          extractedInvoiceLines: rows,
        });

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('reads the document once more and uses the second read when it matches the printed total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockResolvedValueOnce(responseWith(fullRows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(result?.extractedInvoiceLines).toHaveLength(28);
        expect(result?.extractedLineSubtotal).toEqual(subtotal);
        expect(result?.extractedPartialPayment).toEqual({ label: 'Advance Deposit Due', percent: '90%', amount: '$34,429.50' });
        expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Fresh Cut Floral Centerpieces', totalPrice: '$4,050.00' }]);
        expect(jest.requireMock<{ debug: jest.Mock }>('@pga/logger').debug).toHaveBeenCalledWith('Invoice OCR missing-row retry', {
          outcome: 'accepted',
          firstRows: 27,
          durationMs: expect.any(Number),
          checks: ['subtotal'],
          amountDueShortfallCents: undefined,
          subtotalShortfallCents: 405000,
        });
        const retryText = mockGetAiResponse.mock.calls[1][0].messages[0].content[0].text;
        expect(retryText).toContain('A first read returned 27 rows totaling $34,205.00');
        expect(retryText).toContain('"Total Cost of Contracted Services"');
        expect(retryText).toContain('identical to another row but printed under a different date, event, or section heading');
        expect(mockGetAiResponse.mock.calls[0][0].messages[0].content[0].text).not.toContain('A first read returned');
      });

      it('keeps the first read when the second read reaches the printed total with a Retainage row, which is not a line', async () => {
        const floral = fullRows.find(row => row.description === 'Fresh Cut Floral Centerpieces')!;
        mockGetAiResponse
          .mockResolvedValueOnce(responseWith(productionRows))
          .mockResolvedValueOnce(responseWith([...productionRows, { ...floral, description: 'Retainage' }]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(27);
        expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
      });

      it('accepts a second read whose added row merely contains a word like Late, since only retainage rows are refused', async () => {
        const floral = fullRows.find(row => row.description === 'Fresh Cut Floral Centerpieces')!;
        mockGetAiResponse
          .mockResolvedValueOnce(responseWith(productionRows))
          .mockResolvedValueOnce(responseWith([...productionRows, { ...floral, description: 'Late checkout fee balance beam' }]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(28);
        expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Late checkout fee balance beam', totalPrice: '$4,050.00' }]);
      });

      it('keeps the first read when the second read still does not match the printed total', async () => {
        const stillShort = productionRows.slice(0, 20);
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockResolvedValueOnce(responseWith(stillShort));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(result?.extractedInvoiceLines).toHaveLength(27);
      });

      it('keeps the first read when the second read changes a row to reach the printed total', async () => {
        const tampered = productionRows.map((row, index) => (index === 0 ? { ...row, totalPrice: '$4,800.00' } : row));
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockResolvedValueOnce(responseWith(tampered));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(27);
        expect(result?.extractedInvoiceLines?.[0].totalPrice).toBe('$750.00');
        expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
        expect(jest.requireMock<{ debug: jest.Mock }>('@pga/logger').debug).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({ outcome: 'inconclusive' }));
      });

      it('keeps the first read when the second read drops a first-read row and adds others to reach the total', async () => {
        const swapped = [...fullRows.slice(1), { ...fullRows[0], description: 'Something else', totalPrice: '$750.00' }];
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockResolvedValueOnce(responseWith(swapped));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(27);
      });

      it('does not read again when a row prints a net-of-discount total', async () => {
        const discounted = productionRows.map((row, index) => (index === 0 ? { ...row, lineDiscount: '10%' } : row));
        mockGetAiResponse.mockResolvedValueOnce(responseWith(discounted));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again when the caller will not submit lines', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows));

        const result = await extractInvoiceDocuments([pdf], undefined, undefined, { retryMissingRows: false });

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines).toHaveLength(27);
      });

      it('keeps the first read when the second read overshoots the printed total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockResolvedValueOnce(responseWith([...fullRows, fullRows[0]]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(27);
      });

      it('keeps the first read when the second read fails', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockRejectedValueOnce(new Error('No object generated'));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(27);
      });

      it('does not read again when the rows already total the printed line total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith(fullRows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines).toHaveLength(28);
      });

      it('does not read again when the rows total more than the printed line total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith([...fullRows, fullRows[0]]));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again when the document prints no line total', async () => {
        mockGetAiResponse.mockResolvedValueOnce({ ...responseWith(productionRows), extractedLineSubtotal: { label: '', amount: '' } });

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again when a row has no printed total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseWith([{ ...productionRows[0], totalPrice: '' }]));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('stops when the run is aborted during the second read', async () => {
        const controller = new AbortController();
        mockGetAiResponse.mockResolvedValueOnce(responseWith(productionRows)).mockImplementationOnce(async () => {
          controller.abort();
          throw new Error('aborted');
        });

        await expect(extractInvoiceDocuments([pdf], undefined, controller.signal)).rejects.toThrow('aborted');
      });
    });

    describe('missing rows against the amount due (SUPIN-472108)', () => {
      const withCells = (rows: typeof supin472108Rows) => rows.map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '' }));
      const responseFor = (rows: typeof supin472108Rows, overrides: Partial<InvoiceOcrResponse> = {}): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedAmountDue: supin472108Header.extractedAmountDue,
        extractedTaxAmount: supin472108Header.extractedTaxAmount,
        extractedTaxLabel: 'Tax',
        extractedOtherCharges: [],
        extractedSummaryCharges: [],
        extractedLineSubtotal: supin472108Header.extractedLineSubtotal,
        extractedInvoiceLines: withCells(rows),
        ...overrides,
      });
      const retryLog = () => jest.requireMock<{ debug: jest.Mock }>('@pga/logger').debug;

      it('reads again when a no-charge row hides the shortfall, and accepts the delivery and pickup rows that close the gap', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472108ProductionRows))
          .mockResolvedValueOnce(responseFor(supin472108Rows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(result?.extractedInvoiceLines).toHaveLength(7);
        expect(result?.extractedRowsAddedOnSecondRead).toEqual([
          { description: 'DELIVERY CHARGE', totalPrice: '208.66' },
          { description: 'PICKUP CHARGE', totalPrice: '208.66' },
        ]);
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', { outcome: 'accepted', firstRows: 5, durationMs: expect.any(Number), checks: ['amountDue', 'subtotal'], amountDueShortfallCents: 41732, subtotalShortfallCents: 26111 });
        const retryText = mockGetAiResponse.mock.calls[1][0].messages[0].content[0].text;
        expect(retryText).toContain('A first read returned 5 rows totaling $3,330.56');
        expect(retryText).toContain('$417.32 short of the amount due $4,045.99');
        expect(retryText).toContain('delivery, pickup, fuel');
      });

      it('accepts the second read although its rows pass the printed subtotal, which leaves the fuel row out', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472108ProductionRows))
          .mockResolvedValueOnce(responseFor(supin472108Rows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines?.map(row => row.description)).toContain('PICKUP CHARGE');
        expect(result?.extractedLineSubtotal).toEqual({ label: 'Agreement Subtotal', amount: '3,591.67' });
      });

      it('keeps the first read when the added rows do not total the shortfall', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472108ProductionRows))
          .mockResolvedValueOnce(responseFor([...supin472108ProductionRows, supin472108DeliveryRow]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(5);
        expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({ outcome: 'inconclusive', reason: 'added rows do not close the gap', rowsAdded: 1, rowsAddedCents: 20866 }));
      });

      it.each(['Sales Tax', 'Previous Balance', 'Payment Received', 'Finance Charge', 'Past Due', 'Overdue Amount', 'Outstanding', 'Late Fee', 'Prior Invoice #123'])('keeps the first read when the second read fills the gap with a "%s" row, which is not a line', async label => {
        const fillerRow = { ...supin472108DeliveryRow, description: label, totalPrice: '417.32', unitCost: '417.320' };
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472108ProductionRows))
          .mockResolvedValueOnce(responseFor([...supin472108ProductionRows, fillerRow]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(5);
        expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
        expect(result?.extractedSecondReadOutcome).toBe('not_lines');
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({
          outcome: 'not_lines',
          reason: 'added rows are not lines',
          rowsAdded: 1,
          rowsAddedCents: 41732,
          wantedAmountDueShortfallCents: 41732,
        }));
      });

      it('keeps the first read when the second read drops a first-read row', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472108ProductionRows))
          .mockResolvedValueOnce(responseFor([...supin472108ProductionRows.slice(1), supin472108DeliveryRow, supin472108PickupRow]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(5);
      });

      it('reads again on a rental row that prints a discounted total, since the amount due still decides', async () => {
        const discounted = supin472108ProductionRows.map((row, index) => (index === 1 ? { ...row, lineDiscount: '10%' } : row));
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(discounted))
          .mockResolvedValueOnce(responseFor([...discounted, supin472108DeliveryRow, supin472108PickupRow]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(result?.extractedInvoiceLines).toHaveLength(7);
      });

      it('does not read again when delivery and pickup are already rows', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(supin472108Rows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines).toHaveLength(7);
      });

      it('does not read again when the delivery charge is already the header freight', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          [...supin472108ProductionRows, supin472108PickupRow],
          { extractedFreightAmount: '$208.66', extractedFreightLabel: 'Delivery Charge' }
        ));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again when a totals-block row explains the shortfall', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          supin472108ProductionRows,
          { extractedLineSubtotal: { label: '', amount: '' }, extractedSummaryCharges: [{ label: 'Delivery and pickup', amount: '$417.32' }] }
        ));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('skips the second read when the first read was slow, which a timeout would turn into a lost invoice', async () => {
        let now = 1_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        mockGetAiResponse.mockImplementationOnce(async () => {
          now += 61_000;
          return responseFor(supin472108ProductionRows);
        });

        const result = await extractInvoiceDocuments([pdf]);
        clock.mockRestore();

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines).toHaveLength(5);
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({ outcome: 'skipped', reason: 'slow first read', checks: ['amountDue', 'subtotal'] }));
      });

      it('lets the caller shorten the limit', async () => {
        let now = 1_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        mockGetAiResponse.mockImplementationOnce(async () => {
          now += 31_000;
          return responseFor(supin472108ProductionRows);
        });

        await extractInvoiceDocuments([pdf], undefined, undefined, { retryMaxFirstReadMs: 30_000 });
        clock.mockRestore();

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('reads again when the first read was quick enough', async () => {
        let now = 1_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        mockGetAiResponse
          .mockImplementationOnce(async () => {
            now += 59_000;
            return responseFor(supin472108ProductionRows);
          })
          .mockResolvedValueOnce(responseFor(supin472108Rows));

        await extractInvoiceDocuments([pdf]);
        clock.mockRestore();

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
      });

      it('does not use the amount due on an invoice that bills a deposit or payments received', async () => {
        const noSubtotal = { extractedLineSubtotal: { label: '', amount: '' } };
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          supin472108ProductionRows,
          { ...noSubtotal, extractedPartialPayment: { label: 'Advance Deposit Due', percent: '', amount: '$4,045.99' } }
        ));
        await extractInvoiceDocuments([pdf]);
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          supin472108ProductionRows,
          { ...noSubtotal, extractedPriorPayments: [{ label: 'Payments Received', amount: '$100.00' }] }
        ));
        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
      });

      it('does not read again when the amount due is not printed or a row has no readable total', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(supin472108ProductionRows, { extractedAmountDue: '', extractedLineSubtotal: { label: '', amount: '' } }));
        await extractInvoiceDocuments([pdf]);
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          supin472108ProductionRows.map((row, index) => (index === 1 ? { ...row, totalPrice: '' } : row))
        ));
        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
      });
    });

    describe('statement that carries a previous balance forward (fictional)', () => {
      // previous balance $800.00 + payments $0.00 + new charges $1,091.00 = balance due $1,891.00; the new charges are
      // lines $1,000.00 + a membership tax of $60.00 + folio taxes of $31.00 inside the printed Subtotal of $1,031.00.
      const statementResponse = (overrides: Partial<InvoiceOcrResponse> = {}): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedAmountDue: '$1,891.00',
        extractedTaxAmount: '',
        extractedTaxLabel: '',
        extractedTaxRate: '',
        extractedOtherCharges: [
          { label: 'Membership Sales Tax', amount: '$60.00' },
          { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
          { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
          { label: 'Folio 200 - Local Tax 2%', amount: '$10.00' },
          { label: 'Folio 200 - Sales Tax 6%', amount: '$11.00' },
        ],
        extractedSummaryCharges: [],
        extractedLineSubtotal: { label: 'Subtotal', amount: '$1,031.00' },
        extractedPriorPayments: [{ label: 'Payments', amount: '$0.00' }],
        extractedStatementBalances: '$800.00; $1,091.00',
        extractedInvoiceLines: [{ ...ocrResponse.extractedInvoiceLines[0], description: 'Dining and pro shop', quantity: 1, unitCost: '$1,000.00', totalPrice: '$1,000.00' }],
        ...overrides,
      });

      it('books the new charges and does not spend a second read on the carried-forward balance', async () => {
        mockGetAiResponse.mockResolvedValueOnce(statementResponse());

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedAmountDue).toBe('$1,091.00');
        expect(result?.extractedPriorPayments).toBeNull();
        expect(result?.extractedStatementCarryForward).toMatchObject({ previousBalanceCents: 80000, newChargesCents: 109100, printedBalanceDue: '$1,891.00' });
      });

      it('carries the carry-forward through the merged enrichment', async () => {
        mockGetAiResponse.mockResolvedValueOnce(statementResponse());
        const ocr = await extractInvoiceDocuments([pdf]);

        const merged = mergeInvoiceEnrichment({ supplier: {}, companyVerification: {} } as any, ocr);

        expect(merged.extractedAmountDue).toBe('$1,091.00');
        expect(merged.extractedStatementCarryForward?.previousBalance).toBe('$800.00');
      });

      it('keeps the printed balance due when the statement figures do not add up', async () => {
        mockGetAiResponse.mockResolvedValue(statementResponse({ extractedStatementBalances: '$700.00; $1,091.00' }));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedAmountDue).toBe('$1,891.00');
        expect(result?.extractedStatementCarryForward).toBeUndefined();
      });
    });

    describe('per-row service and tax columns (fictional)', () => {
      const row = (description: string, totalPrice: string) => ({ ...ocrResponse.extractedInvoiceLines[0], description, quantity: null, unitCost: '', totalPrice });
      const perRowResponse = (overrides: Partial<InvoiceOcrResponse> = {}): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedAmountDue: '$2,016.00',
        extractedTaxAmount: '',
        extractedTaxLabel: '',
        extractedTaxRate: '',
        extractedOtherCharges: [{ label: '5001 - TAX', amount: '$70.00' }, { label: '5002 - TAX', amount: '$30.00' }],
        extractedSummaryCharges: [{ label: '5001 - SVC/GRAT', amount: '$180.00' }, { label: '5003 - SVC/GRAT', amount: '$36.00' }],
        extractedLineSubtotal: { label: '', amount: '' },
        extractedInvoiceLines: [row('5001 - Welcome Dinner', '$1,000.00'), row('5002 - Golf Shop', '$500.00'), row('5003 - Banquet Room', '$200.00')],
        ...overrides,
      });

      it('adds each row service amount to its row so the rows and tax reach the amount due without a second read', async () => {
        mockGetAiResponse.mockResolvedValueOnce(perRowResponse());

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines?.map((line) => line.totalPrice)).toEqual(['1180.00', '$500.00', '236.00']);
        expect(result?.extractedSummaryCharges).toBeNull();
        expect(result?.extractedOtherCharges).toHaveLength(2);
        expect(result?.extractedPerRowChargeNote).toContain('Service/Gratuity amount was added to its own row');
      });

      it('leaves the rows as read when the columns do not close the gap', async () => {
        mockGetAiResponse.mockResolvedValue(perRowResponse({ extractedAmountDue: '$2,100.00' }));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines?.map((line) => line.totalPrice)).toEqual(['$1,000.00', '$500.00', '$200.00']);
        expect(result?.extractedPerRowChargeNote).toBeUndefined();
      });
    });

    describe('payroll recharge missing-row retry (fictional)', () => {
      const withCells = (rows: typeof payrollRechargeRows) => rows.map(row => ({
        ...row,
        unitCost: row.unitCost ?? '',
        descriptionCells: [] as string[],
        lineDiscount: '',
        tableNumber: 1,
        sectionLabel: '',
      }));
      const responseFor = (rows: typeof payrollRechargeRows): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedAmountDue: payrollRechargeHeader.extractedAmountDue,
        extractedTaxAmount: payrollRechargeHeader.extractedTaxAmount,
        extractedTaxLabel: payrollRechargeHeader.extractedTaxLabel,
        extractedOtherCharges: [],
        extractedSummaryCharges: [],
        extractedLineSubtotal: { label: '', amount: '' },
        extractedPartialPayment: { label: '', percent: '', amount: '' },
        extractedPriorPayments: [],
        extractedInvoiceLines: withCells(rows),
      });

      it('accepts a second read that recovers a payroll Taxes row the first read missed, instead of rejecting it as not a line', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(payrollRechargeSiblingRows))
          .mockResolvedValueOnce(responseFor(payrollRechargeRows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        expect(result?.extractedInvoiceLines).toHaveLength(6);
        expect(result?.extractedRowsAddedOnSecondRead).toEqual([{ description: 'Taxes', totalPrice: '500.00' }]);
        expect(result?.extractedSecondReadOutcome).toBeNull();
      });
    });

    describe('freight inside the printed subtotal and an unlined discount (SUPIN-472322)', () => {
      const withCells = (rows: typeof supin472322Rows) => rows.map(row => ({ ...row, descriptionCells: [] as string[], lineDiscount: '' }));
      const responseFor = (rows: typeof supin472322Rows, overrides: Partial<InvoiceOcrResponse> = {}): InvoiceOcrResponse => ({
        ...ocrResponse,
        extractedAmountDue: supin472322Header.extractedAmountDue,
        extractedFreightAmount: supin472322Header.extractedFreightAmount,
        extractedFreightLabel: 'Freight',
        extractedTaxAmount: supin472322Header.extractedTaxAmount,
        extractedTaxLabel: 'Tax',
        extractedOtherCharges: [],
        extractedSummaryCharges: supin472322Header.extractedSummaryCharges,
        extractedLineSubtotal: supin472322Header.extractedLineSubtotal,
        extractedInvoiceLines: withCells(rows),
        ...overrides,
      });
      const retryLog = () => jest.requireMock<{ debug: jest.Mock }>('@pga/logger').debug;

      it('names the $1,388.00 short, not $3,388.00, and accepts a second read that supplies rows reaching it (synthetic rows)', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows))
          .mockResolvedValueOnce(responseFor(supin472322Rows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
        const retryText = mockGetAiResponse.mock.calls[1][0].messages[0].content[0].text;
        expect(retryText).toContain('A first read returned 59 rows totaling $44,714.66');
        expect(retryText).toContain('which includes $2,000.00 of freight');
        expect(retryText).toContain('after the printed discount, those rows are $1,388.00 short of the amount due $41,590.16');
        expect(result?.extractedInvoiceLines).toHaveLength(61);
        expect(result?.extractedRowsAddedOnSecondRead).toEqual(supin472322MissedRows.map(row => ({ description: row.description, totalPrice: row.totalPrice })));
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', { outcome: 'accepted', firstRows: 59, durationMs: expect.any(Number), checks: ['amountDue', 'subtotal'], amountDueShortfallCents: 138800, subtotalShortfallCents: 138800 });
      });

      it('keeps the first read when the added rows do not total the $1,388.00', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows))
          .mockResolvedValueOnce(responseFor([...supin472322ProductionRows, supin472322MissedRows[0]]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(59);
        expect(result?.extractedSecondReadOutcome).toBe('inconclusive');
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({ outcome: 'inconclusive', reason: 'added rows do not close the gap', rowsAdded: 1, rowsAddedCents: 100000 }));
      });

      it('rejects a second read that finds no new row, as the PDF itself does, and says why', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows))
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(59);
        expect(result?.extractedRowsAddedOnSecondRead).toBeUndefined();
        expect(result?.extractedSecondReadOutcome).toBe('rejected');
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({
          outcome: 'rejected',
          reason: 'no new rows',
          secondReadRows: 59,
          secondReadRowsCents: 4471466,
          firstRowsKept: 59,
          firstRowsDroppedOrChanged: 0,
          rowsAdded: 0,
          wantedAmountDueShortfallCents: 138800,
        }));
      });

      it('rejects a second read that drops or changes a first-read row even when it adds $1,388.00', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows))
          .mockResolvedValueOnce(responseFor([...supin472322ProductionRows.slice(1), ...supin472322MissedRows]));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedInvoiceLines).toHaveLength(59);
        expect(result?.extractedSecondReadOutcome).toBe('inconclusive');
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({
          outcome: 'inconclusive',
          reason: 'dropped or changed a first-read row',
          firstRowsDroppedOrChanged: 1,
          rowsAdded: 2,
          rowsAddedCents: 138800,
        }));
      });

      it('leaves no outcome on an accepted second read', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows))
          .mockResolvedValueOnce(responseFor(supin472322Rows));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.extractedSecondReadOutcome).toBeNull();
      });

      it('keeps the banking-info flag when only the second read saw the bank details', async () => {
        mockGetAiResponse
          .mockResolvedValueOnce(responseFor(supin472322ProductionRows, { bankingInfoPrinted: false }))
          .mockResolvedValueOnce(responseFor(supin472322Rows, { bankingInfoPrinted: true }));

        const result = await extractInvoiceDocuments([pdf]);

        expect(result?.bankingInfoPrinted).toBe(true);
      });

      it('skips the second read when the first read was slow, which a timeout would turn into a lost invoice', async () => {
        let now = 1_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        mockGetAiResponse.mockImplementationOnce(async () => {
          now += 61_000;
          return responseFor(supin472322ProductionRows);
        });

        const result = await extractInvoiceDocuments([pdf]);
        clock.mockRestore();

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
        expect(result?.extractedInvoiceLines).toHaveLength(59);
        expect(result?.extractedSecondReadOutcome).toBe('skipped');
        expect(retryLog()).toHaveBeenCalledWith('Invoice OCR missing-row retry', expect.objectContaining({ outcome: 'skipped', reason: 'slow first read', checks: ['amountDue', 'subtotal'] }));
      });

      it('lets the caller shorten the limit', async () => {
        let now = 1_000_000;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        mockGetAiResponse.mockImplementationOnce(async () => {
          now += 31_000;
          return responseFor(supin472322ProductionRows);
        });

        await extractInvoiceDocuments([pdf], undefined, undefined, { retryMaxFirstReadMs: 30_000 });
        clock.mockRestore();

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again once the rows and discount reconcile', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(supin472322Rows));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not read again when a totals-block fee beside an unsigned discount explains the gap', async () => {
        const rental = { description: 'Rental', descriptionCells: [] as string[], quantity: 1, unitCost: '1,000.00', totalPrice: '1,000.00', hasDiscount: null, lineDiscount: '', tableNumber: 1, sectionLabel: '' };
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          [rental],
          {
            extractedAmountDue: '$850.00',
            extractedFreightAmount: undefined,
            extractedTaxAmount: undefined,
            extractedSummaryCharges: [{ label: 'Discount', amount: '200.00' }, { label: 'Service Fee', amount: '50.00' }],
            extractedLineSubtotal: { label: '', amount: '' },
          }
        ));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });

      it('does not count a charge-style totals row as a credit', async () => {
        mockGetAiResponse.mockResolvedValueOnce(responseFor(
          supin472322ProductionRows,
          { extractedSummaryCharges: [{ label: 'Service Fee', amount: '8866.66' }], extractedLineSubtotal: { label: '', amount: '' } }
        ));

        await extractInvoiceDocuments([pdf]);

        expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      });
    });

    it('throws an OCR failure without retrying on another model', async () => {
      mockGetAiResponse.mockRejectedValueOnce(new Error('No object generated'));

      await expect(extractInvoiceDocuments([pdf])).rejects.toThrow('No object generated');
      expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
    });
  });

  describe('line total, deposit, and section fields', () => {
    const response = (overrides: Partial<InvoiceOcrResponse>): InvoiceOcrResponse => ({ ...ocrResponse, ...overrides });

    it('normalizes a printed line total and deposit, and turns empty strings into null', () => {
      const normalized = normalizeInvoiceOcrResult(response({
        extractedLineSubtotal: { label: ' Total Cost of Contracted Services ', amount: ' $38,255.00 ' },
        extractedPartialPayment: { label: ' Advance Deposit Due ', percent: ' 90% ', amount: ' $34,429.50 ' },
      }));

      expect(normalized.extractedLineSubtotal).toEqual({ label: 'Total Cost of Contracted Services', amount: '$38,255.00' });
      expect(normalized.extractedPartialPayment).toEqual({ label: 'Advance Deposit Due', percent: '90%', amount: '$34,429.50' });
      expect(normalizeInvoiceOcrResult(response({
        extractedPartialPayment: { label: 'Advance Deposit Due', percent: '', amount: '$34,429.50' },
      })).extractedPartialPayment).toEqual({ label: 'Advance Deposit Due', percent: null, amount: '$34,429.50' });
      expect(normalizeInvoiceOcrResult(response({
        extractedLineSubtotal: { label: 'Sub Total', amount: '' },
        extractedPartialPayment: { label: '', percent: '', amount: '' },
      }))).toMatchObject({ extractedLineSubtotal: null, extractedPartialPayment: null });
    });

    it('normalizes the printed statement balances and drops them unless both figures are printed', () => {
      const balances = (extractedStatementBalances: string) => normalizeInvoiceOcrResult(response({ extractedStatementBalances })).extractedStatementBalances;

      expect(balances(' $800.00 ;  $1,091.00 ')).toEqual({ previousBalance: '$800.00', newCharges: '$1,091.00' });
      expect(balances('$800.00; ')).toBeNull();
      expect(balances('; $1,091.00')).toBeNull();
      expect(balances('$800.00')).toBeNull();
      expect(balances('$800.00; $1,091.00; $5.00')).toBeNull();
      expect(balances('')).toBeNull();
      const { extractedStatementBalances: _balances, ...older } = ocrResponse;
      expect(normalizeInvoiceOcrResult(older as InvoiceOcrResponse).extractedStatementBalances).toBeNull();
    });

    it('normalizes printed prior payments, dropping rows without an amount, and tolerates an older response', () => {
      const normalized = normalizeInvoiceOcrResult(response({
        extractedPriorPayments: [
          { label: ' Payments Received ', amount: ' $17,977.50 ' },
          { label: 'Blank', amount: '' },
        ],
      }));
      expect(normalized.extractedPriorPayments).toEqual([{ label: 'Payments Received', amount: '$17,977.50' }]);
      expect(normalizeInvoiceOcrResult(response({ extractedPriorPayments: [] })).extractedPriorPayments).toBeNull();
      const { extractedPriorPayments: _payments, ...older } = ocrResponse;
      expect(normalizeInvoiceOcrResult(older as InvoiceOcrResponse).extractedPriorPayments).toBeNull();
    });

    it('splits the retainage row out of the printed payment rows (SUPIN-474922)', () => {
      const certificates = { label: 'Less Previous Certificates for Payment', amount: '$367,500.00' };
      const normalized = normalizeInvoiceOcrResult(response({
        extractedPriorPayments: [{ label: ' Less 10% Retainage ', amount: ' $61,250.00 ' }, certificates],
      }));
      expect(normalized.extractedRetainage).toEqual({ label: 'Less 10% Retainage', percent: '10%', amount: '$61,250.00' });
      expect(normalized.extractedPriorPayments).toEqual([certificates]);
      expect(normalizeInvoiceOcrResult(response({
        extractedPriorPayments: [{ label: 'Retainage', amount: '$61,250.00' }],
      }))).toMatchObject({ extractedRetainage: { label: 'Retainage', percent: null, amount: '$61,250.00' }, extractedPriorPayments: null });
      expect(normalizeInvoiceOcrResult(response({ extractedPriorPayments: [certificates] })).extractedRetainage).toBeNull();
      expect(normalizeInvoiceOcrResult(response({ extractedPriorPayments: [] })).extractedRetainage).toBeNull();
    });

    it('splits a printed "5% Retainage" row with a negative amount out of the payment rows (SUPIN-479572)', () => {
      const normalized = normalizeInvoiceOcrResult(response({
        extractedPriorPayments: [{ label: '5% Retainage', amount: '-10,810.27' }],
      }));
      expect(normalized.extractedRetainage).toEqual({ label: '5% Retainage', percent: '5%', amount: '-10,810.27' });
      expect(normalized.extractedPriorPayments).toBeNull();
    });

    it.each(['Total Earned Less Retainage', 'Balance to Finish, including retainage', 'Deposit retained'])('does not split the "%s" row out as retainage held, and keeps looking for the real retainage row', label => {
      const other = { label, amount: '$551,250.00' };
      const retainage = { label: 'Retainage 10%', amount: '$55,125.00' };
      const normalized = normalizeInvoiceOcrResult(response({ extractedPriorPayments: [other, retainage] }));
      expect(normalized.extractedRetainage).toEqual({ label: 'Retainage 10%', percent: '10%', amount: '$55,125.00' });
      expect(normalized.extractedPriorPayments).toEqual([other]);
      expect(normalizeInvoiceOcrResult(response({ extractedPriorPayments: [other] })).extractedRetainage).toBeNull();
    });

    it('does not split a retainage release row out as retainage held', () => {
      const release = { label: 'Retainage Released', amount: '$61,250.00' };
      const normalized = normalizeInvoiceOcrResult(response({ extractedPriorPayments: [release] }));
      expect(normalized.extractedRetainage).toBeNull();
      expect(normalized.extractedPriorPayments).toEqual([release]);
    });

    it('keeps the printed lines with a note when the model returns the 5a, 5b, and total retainage rows separately', () => {
      const certificates = { label: 'Less Previous Certificates for Payment', amount: '$367,500.00' };
      const rows = [
        { label: 'Retainage 5a: 10% of Completed Work', amount: '$50,000.00' },
        { label: 'Retainage 5b: 10% of Stored Material', amount: '$11,250.00' },
        { label: 'Total Retainage (Line 5a + 5b)', amount: '$61,250.00' },
        certificates,
      ];
      const normalized = normalizeInvoiceOcrResult(response({
        extractedLineSubtotal: supin474922Header.extractedLineSubtotal,
        extractedAmountDue: supin474922Header.extractedAmountDue,
        extractedPriorPayments: rows,
      }));
      expect(normalized.extractedRetainage).toMatchObject({ amount: '$50,000.00' });
      expect(normalized.extractedPriorPayments).toEqual(rows.slice(1));
      const plan = planBalanceInvoice({
        priorPayments: normalized.extractedPriorPayments,
        retainage: normalized.extractedRetainage,
        emailBalanceDue: null,
        lineSubtotal: normalized.extractedLineSubtotal,
        amountDue: normalized.extractedAmountDue,
        lines: supin474922Rows,
        poLines: undefined,
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
      expect(plan.note).toContain('is $122,500.00, not the current payment due $183,750.00');
    });

    it('carries retainage through the merge, and is empty without OCR', () => {
      const retainage = { label: 'Retainage', percent: '10%', amount: '$61,250.00' };
      expect(mergeInvoiceEnrichment(matchingResult, { ...ocrResult, extractedRetainage: retainage }).extractedRetainage).toEqual(retainage);
      expect(mergeInvoiceEnrichment(matchingResult, undefined).extractedRetainage).toBeNull();
    });

    it('carries prior payments and the email balance through the merge, and is empty without OCR', () => {
      const payments = [{ label: 'Payments Received', amount: '$17,977.50' }];
      const emailBalanceDue = { amount: '$5,909.50', phrase: 'remaining balance', reason: 'gratuity increased' };
      const merged = mergeInvoiceEnrichment({ ...matchingResult, emailBalanceDue }, { ...ocrResult, extractedPriorPayments: payments });
      expect(merged.extractedPriorPayments).toEqual(payments);
      expect(merged.emailBalanceDue).toEqual(emailBalanceDue);
      expect(mergeInvoiceEnrichment({ ...matchingResult, emailBalanceDue }, undefined)).toMatchObject({ extractedPriorPayments: null, emailBalanceDue });
    });

    it('tolerates an older response without the new fields', () => {
      const { extractedLineSubtotal: _subtotal, extractedPartialPayment: _deposit, ...older } = ocrResponse;
      expect(normalizeInvoiceOcrResult(older as InvoiceOcrResponse)).toMatchObject({ extractedLineSubtotal: null, extractedPartialPayment: null });
    });

    it('keeps each row section label and turns a blank one into null', () => {
      const normalized = normalizeInvoiceOcrResult(response({
        extractedInvoiceLines: [
          { ...ocrResponse.extractedInvoiceLines[0], sectionLabel: 'Wednesday, November 4, 2026 - Awards Event Enhancements' },
          { ...ocrResponse.extractedInvoiceLines[0], sectionLabel: '' },
        ],
      }));

      expect(normalized.extractedInvoiceLines?.map(line => line.sectionLabel)).toEqual([
        'Wednesday, November 4, 2026 - Awards Event Enhancements',
        null,
      ]);
    });

    it('carries the line total and deposit through the merge, and is empty without OCR', () => {
      const withFields: InvoiceOcrResult = {
        ...ocrResult,
        extractedLineSubtotal: { label: 'Sub Total', amount: '$38,255.00' },
        extractedPartialPayment: { label: 'Advance Deposit Due', percent: '90%', amount: '$34,429.50' },
      };

      const merged = mergeInvoiceEnrichment(matchingResult, withFields);
      expect(merged.extractedLineSubtotal).toEqual(withFields.extractedLineSubtotal);
      expect(merged.extractedPartialPayment).toEqual(withFields.extractedPartialPayment);
      expect(mergeInvoiceEnrichment(matchingResult, undefined)).toMatchObject({ extractedLineSubtotal: null, extractedPartialPayment: null });
    });

    it('tells the model to read the amount before tax when a row prints amount, tax, and total separately', () => {
      expect(invoiceOcrPrompt).toContain('return the amount BEFORE tax, never the row total that already includes the tax');
      expect(invoiceOcrPrompt).toContain('`Amount 100.00`, `Tax 8.25`, and `Item Total 108.25` (amount due $108.25) must return totalPrice "100.00" and extractedTaxAmount "8.25"');
      expect(invoiceOcrPrompt).toContain('A payroll `Taxes` row that is itself a line item is not this case.');
      expect(invoiceOcrPrompt).toContain('A "Subtotal" column that adds each row\'s tax to its amount');
      const lineSchema = InvoiceOcrSchema.shape.extractedInvoiceLines.element.shape;
      expect(lineSchema.totalPrice.description).toContain('the amount before tax (100.00), never the row total that already includes the tax');
    });

    it('tells the model to read a pay application from the completed-to-date line, using the SUPIN-474922 figures', () => {
      expect(invoiceOcrPrompt).toContain('Contract Sum to Date $612,500.00, Total Completed and Stored to Date $551,250.00, Total retainage $0.00');
      expect(invoiceOcrPrompt).toContain('extractedLineSubtotal { label: "Total Completed and Stored to Date", amount: "$551,250.00" } (not the contract sum)');
      expect(invoiceOcrPrompt).toContain('(the $61,250.00 balance to finish is not listed)');
      expect(invoiceOcrPrompt).toContain('never list them in `extractedPriorPayments`');
    });

    it('keeps several separate delivery and pickup rows as lines and a lone freight charge in the freight fields (SUPIN-472108)', () => {
      expect(invoiceOcrPrompt).toContain('return each of those rows in `extractedInvoiceLines`');
      expect(invoiceOcrPrompt).toContain('`PICKUP CHARGE 1 EACH 208.660 208.66`');
      expect(invoiceOcrPrompt).toContain('leave `extractedFreightAmount` and `extractedFreightLabel` empty');
      expect(invoiceOcrPrompt).toContain('Do not merge the rows into one line or one freight amount');
      expect(invoiceOcrPrompt).toContain('Exclude a single freight, shipping, handling, or delivery charge from the lines');
      expect(invoiceOcrPrompt).toContain('extractedLineSubtotal { label: "Agreement Subtotal", amount: "$3,591.67" }');
      expect(invoiceOcrPrompt).toContain('When the document prints only per-section subtotals and no combined total, return empty strings; never add section subtotals together.');
      expect(invoiceOcrPrompt).toContain('when it restates the table rows');
    });

    it('asks for every printed row, the section label, the printed line total, and the deposit with the SUPIN-470584 example', () => {
      expect(invoiceOcrPrompt).toContain('Extract every printed row, in document order.');
      expect(invoiceOcrPrompt).toContain('printed under different dates, events, or section headings');
      expect(invoiceOcrPrompt).toContain('**Section Label**');
      expect(invoiceOcrPrompt).toContain('Rows printed under different date or section headings in the same table share one table number.');
      expect(invoiceOcrPrompt).toContain('extractedLineSubtotal { label: "Total Cost of Contracted Services", amount: "$38,255.00" }');
      expect(invoiceOcrPrompt).toContain('extractedPartialPayment { label: "Advance Deposit Due", percent: "90%", amount: "$34,429.50" }');
      expect(invoiceOcrPrompt).toContain('Never compute an amount from a percentage.');
      expect(invoiceOcrPrompt).toContain('"Less deposit paid"');
    });
  });

  describe('mergeInvoiceEnrichment', () => {
    it('carries the email budget splits from the matching pass through the merge', () => {
      const emailBudgetSplits = [{
        label: 'Recruitment',
        amount: '$15,000',
        percent: null,
        equalShare: null,
        sourceHeading: null,
        company: null,
        event: null,
        lineOfBusiness: null,
        fund: null,
        costCenter: { extracted: 'Recruitment', name: 'CC-Recruitment', code: 'CC-Recruitment' },
        spendCategory: null,
      }];

      const merged = mergeInvoiceEnrichment({ ...matchingResult, emailBudgetSplits }, ocrResult);

      expect(merged.emailBudgetSplits).toEqual(emailBudgetSplits);
    });

    it('keeps every document field from OCR and matching, coding, and the payment terms ID from gpt-5.4', () => {
      const merged = mergeInvoiceEnrichment(matchingResult, ocrResult);

      expect(merged.supplier).toEqual({
        ...matchingResult.supplier,
        extractedInformation: {
          supplierName: 'Kristina Sawyer Privacy Consultants',
          address: '6767 Collins Ave Apt 302, Miami Beach, FL 33141',
          phone: null,
          email: 'kristysawyer@sawyerprivacyconsultants.com',
          taxId: '12-3456789',
          website: null,
          industry: null,
          contactPerson: null,
          memo: 'Privacy consulting services for the week of Sept 28',
        },
      });
      expect(merged.companyVerification).toEqual({ ...matchingResult.companyVerification, extractedInformation: ocrResult.printedBillTo });
      expect(merged.emailSummary).toBe('AP forwarded the invoice.');
      expect(merged.emailWorktags).toBeNull();
      expect(merged.emailBudgetSplits).toBeNull();
      expect(merged.extractedPaymentTerms).toEqual({ name: 'Due on receipt', workdayId: 'Immediate' });
      expect(merged).toMatchObject({
        extractedInvoiceDate: '2026-10-02',
        extractedAmountDue: '$1,540.00',
        extractedSuppliersInvoiceNumber: '401',
        extractedTaxAmount: '$40.00',
        extractedTaxLabel: 'Sales Tax',
        extractedOtherCharges: [{ label: 'EnvChg Tax', amount: '$17.00' }],
        extractedPurchaseOrderNumber: 'PO-414007',
        extractedAccountNumber: 'AC-1033562',
        bankingInfoPrinted: true,
        extractedServicePeriod: 'Sept 28 - Oct 2',
        invoiceLineQuantityDisplayed: true,
        extractedInvoiceLines: ocrResult.extractedInvoiceLines,
      });
      expect(Object.keys(merged).sort()).toEqual(Object.keys({ ...InvoiceMatchingSchema.shape, ...ocrResult, extractedRowsAddedOnSecondRead: null, extractedSecondReadOutcome: null, extractedStatementCarryForward: null, extractedPerRowChargeNote: null }).filter((key) => !key.startsWith('printed')).sort());
    });

    it('keeps the OCR payment terms name and drops terms the document does not print', () => {
      expect(mergeInvoiceEnrichment({ ...matchingResult, extractedPaymentTerms: null }, ocrResult).extractedPaymentTerms)
        .toEqual({ name: 'Due on receipt', workdayId: null });
      expect(mergeInvoiceEnrichment(matchingResult, { ...ocrResult, extractedPaymentTerms: null }).extractedPaymentTerms).toBeNull();
    });

    it('carries the banking-info flag from the document read and leaves it null when none ran', () => {
      expect(mergeInvoiceEnrichment(matchingResult, ocrResult).bankingInfoPrinted).toBe(true);
      expect(mergeInvoiceEnrichment(matchingResult, { ...ocrResult, bankingInfoPrinted: false }).bankingInfoPrinted).toBe(false);
      expect(mergeInvoiceEnrichment(matchingResult, undefined).bankingInfoPrinted).toBeNull();
    });

    it('asks the document read for a banking-info flag without copying the bank numbers', () => {
      expect(invoiceOcrPrompt).toContain('bankingInfoPrinted');
      expect(invoiceOcrPrompt).toContain('Do not copy any bank number');
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, bankingInfoPrinted: false }).bankingInfoPrinted).toBe(false);
    });

    it('leaves document fields empty when no document was read', () => {
      const merged = mergeInvoiceEnrichment(matchingResult, undefined);

      expect(merged.supplier).toBe(matchingResult.supplier);
      expect(merged.extractedSuppliersInvoiceNumber).toBeNull();
      expect(merged.extractedInvoiceLines).toBeNull();
      expect(merged.invoiceLineQuantityDisplayed).toBe(false);
      expect(merged.extractedOtherCharges).toBeNull();
    });
  });

  describe('printed due date', () => {
    // IBS invoice 1026465 prints Invoice Date 10/10/26, Due Date 11/11/26, and PO-413821.
    const ibsResponse: InvoiceOcrResponse = {
      ...ocrResponse,
      extractedInvoiceDate: '2026-10-10',
      extractedDueDate: '11/11/26',
      extractedSuppliersInvoiceNumber: '1026465',
      extractedPurchaseOrderNumber: 'PO-413821',
      extractedPaymentTerms: 'Net 30',
    };

    it('normalizes the IBS 1026465 due date 11/11/26 to 2026-11-11 and keeps it through the merge', () => {
      const ocr = normalizeInvoiceOcrResult(ibsResponse);

      expect(ocr).toMatchObject({
        extractedInvoiceDate: '2026-10-10',
        extractedDueDate: '2026-11-11',
        extractedPurchaseOrderNumber: 'PO-413821',
      });
      expect(mergeInvoiceEnrichment(matchingResult, ocr)).toMatchObject({
        extractedDueDate: '2026-11-11',
        extractedPaymentTerms: { name: 'Net 30', workdayId: 'Immediate' },
      });
    });

    it('turns an empty or unreadable due date into null', () => {
      expect(normalizeInvoiceOcrResult({ ...ibsResponse, extractedDueDate: '' }).extractedDueDate).toBeNull();
      expect(normalizeInvoiceOcrResult({ ...ibsResponse, extractedDueDate: '  ' }).extractedDueDate).toBeNull();
      expect(normalizeInvoiceOcrResult({ ...ibsResponse, extractedDueDate: 'Due on receipt' }).extractedDueDate).toBeNull();
      expect(mergeInvoiceEnrichment(matchingResult, undefined).extractedDueDate).toBeNull();
    });

    it.each([
      ['2026-11-11', '2026-11-11'],
      ['11/11/2026', '2026-11-11'],
      ['1/5/26', '2026-01-05'],
      ['11-11-26', '2026-11-11'],
      ['Nov 11, 2026', '2026-11-11'],
      ['November 11 2026', '2026-11-11'],
      ['11 Nov 2026', '2026-11-11'],
      ['November 11th, 2026', '2026-11-11'],
      ['Sept 30, 2026', '2026-09-30'],
      ['September 3rd, 2026', '2026-09-03'],
      ['22nd Feb 2026', '2026-02-22'],
      ['November 11st, 2026', null],
      ['February 22th, 2026', null],
      ['1th March 2026', null],
      ['2/30/26', null],
      ['13/01/26', null],
      ['Net 30', null],
      ['2026-11-11Tgarbage', null],
      ['2026-11-11-08:00', null],
      ['11/11-26', null],
      ['05.11.2026', null],
      ['11.10.26', null],
      ['Mayday 11 2026', null],
      ['Novemberish 11, 2026', null],
      ['Nov 11, 26', null],
    ])('normalizes the printed date %s to %s', (printed, expected) => {
      expect(normalizePrintedDate(printed)).toBe(expected);
    });

    it.each([
      ['11.10.26', '2026-11-10'],
      ['11.10.2026', '2026-11-10'],
      ['1.5.26', '2026-01-05'],
      ['05.11.2026', '2026-05-11'],
      ['11/10/2026', '2026-11-10'],
      ['11-10-26', '2026-11-10'],
      ['11.11-26', null],
      ['13.01.26', null],
      ['2.30.26', null],
      ['2026.11.10', null],
    ])('reads the printed date %s as %s when dotted dates are allowed', (printed, expected) => {
      expect(normalizePrintedDate(printed, { dottedDates: true })).toBe(expected);
    });

    it('asks for an explicitly printed due date only, with the IBS example', () => {
      expect(InvoiceOcrSchema.shape.extractedDueDate).toBeDefined();
      expect(invoiceOcrPrompt).toContain('Never compute a due date from payment terms such as "Net 30"');
      expect(invoiceOcrPrompt).toContain('Invoice Date 10/10/26 and Due Date 11/11/26 must return extractedInvoiceDate "2026-10-10" and extractedDueDate "2026-11-11"');
    });
  });

  describe('invoice currency', () => {
    it('is a required string, so the schema stays inside the structured-output limits', () => {
      expect(InvoiceOcrSchema.shape.extractedCurrency).toBeDefined();
    });

    it('turns an empty currency back into null and keeps a printed code', () => {
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedCurrency: '' }).extractedCurrency).toBeNull();
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedCurrency: 'EUR' }).extractedCurrency).toBe('EUR');
    });

    it('carries the OCR currency into the enrichment result, and null without a document read', () => {
      expect(mergeInvoiceEnrichment(matchingResult, { ...ocrResult, extractedCurrency: 'GBP' }).extractedCurrency).toBe('GBP');
      expect(mergeInvoiceEnrichment(matchingResult, undefined).extractedCurrency).toBeNull();
    });

    it('asks only for a currency the document clearly shows, and treats a bare dollar sign as none', () => {
      expect(invoiceOcrPrompt).toContain('`extractedCurrency`');
      expect(invoiceOcrPrompt).toContain('an invoice that prints "Total EUR 8.573,40" returns extractedCurrency "EUR"');
      expect(invoiceOcrPrompt).toContain('an invoice that prints only "$8,573.40" returns an empty string');
      expect(invoiceOcrPrompt).toContain('"¥" can be yen or yuan');
      expect(invoiceOcrPrompt).toContain('Never convert an amount between currencies');
    });
  });

  describe('printed tax rate', () => {
    const rateInvoice = (overrides: Partial<typeof ocrResponse> = {}) => ({
      ...ocrResponse,
      extractedAmountDue: '$604.13',
      extractedFreightAmount: '',
      extractedFreightLabel: '',
      extractedTaxAmount: '',
      extractedTaxLabel: '',
      extractedTaxRate: '7.88%',
      extractedOtherCharges: [],
      extractedSummaryCharges: [],
      extractedPartialPayment: { label: '', percent: '', amount: '' },
      extractedPriorPayments: [],
      extractedLineSubtotal: { label: 'SUBTOTAL', amount: '$560.00' },
      extractedInvoiceLines: supin477515Rows.map(row => ({ ...row, descriptionCells: [], unitCost: row.unitCost, sectionLabel: '', lineDiscount: '' })),
      ...overrides,
    });

    it('returns the printed rate and leaves the tax amount empty when only a rate is printed', () => {
      const normalized = normalizeInvoiceOcrResult(rateInvoice());

      expect(normalized.extractedTaxRate).toBe('7.88%');
      expect(normalized.extractedTaxAmount).toBeNull();
      expect(normalizeInvoiceOcrResult(rateInvoice({ extractedTaxRate: '' })).extractedTaxRate).toBeNull();
    });

    it('asks the model for one sales or use tax rate and never an amount computed from it', () => {
      expect(invoiceOcrPrompt).toContain('`extractedTaxRate`');
      expect(invoiceOcrPrompt).toContain('when the invoice prints more than one tax rate');
      expect(invoiceOcrPrompt).toContain('Never compute a tax amount from the rate');
      expect(invoiceOcrPrompt).toContain('"TAX RATE 5%"');
    });

    it('does not read the document again when the printed rate explains the gap to the amount due', async () => {
      mockGetAiResponse.mockResolvedValue(rateInvoice());

      const result = await extractInvoiceDocuments([pdf]);

      expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
      expect(result?.extractedTaxRate).toBe('7.88%');
    });

    it('still reads again when the printed rate does not explain the gap', async () => {
      mockGetAiResponse.mockResolvedValue(rateInvoice({ extractedTaxRate: '6%' }));

      await extractInvoiceDocuments([pdf]);

      expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
    });
  });

  describe('other printed charges', () => {
    it('keeps printed charges with a label and an amount and drops blank entries', () => {
      expect(normalizeInvoiceOcrResult(ocrResponse).extractedOtherCharges).toEqual([{ label: 'EnvChg Tax', amount: '$17.00' }]);
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedOtherCharges: [] }).extractedOtherCharges).toBeNull();
    });

    it('asks the model for additional tax rows with the SUPIN-467011 example', () => {
      expect(invoiceOcrPrompt).toContain('extractedOtherCharges [{ label: "5% EnvChg Tax", amount: "$17.00" }]');
      expect(invoiceOcrPrompt).toContain('fuel surcharges, service charges, convenience fees, and similar rows stay exactly where Parts 5 and 9 put them');
      expect(invoiceOcrPrompt).toContain('Never compute an amount from a rate');
    });

    it('keeps a payroll Taxes row on the lines with a fictional example', () => {
      expect(invoiceOcrPrompt).toContain('Header tax is only sales and use tax.');
      expect(invoiceOcrPrompt).toContain('is employer payroll tax, a billed charge');
      expect(invoiceOcrPrompt).toContain('Wages $4,000.00, 401K $200.00, Benefits $300.00, Medical $250.00, Workers Comp $150.00, and Taxes $500.00');
      expect(invoiceOcrPrompt).toContain('must return all six rows in extractedInvoiceLines, extractedTaxAmount "$0.00", extractedTaxLabel "Sales Tax Amount", and extractedOtherCharges []');
      expect(invoiceOcrPrompt).toContain('The exception is employer payroll tax');
    });
  });

  describe('totals-block rows', () => {
    it('keeps labeled rows, turns a rate-only amount into null, and drops rows without a label', () => {
      expect(normalizeInvoiceOcrResult(ocrResponse).extractedSummaryCharges).toEqual([
        { label: 'Decoration', amount: '$5.00' },
        { label: 'Discount 10%', amount: null },
      ]);
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedSummaryCharges: [] }).extractedSummaryCharges).toBeNull();
    });

    it('carries the rows through the merge and leaves them null when no document was read', () => {
      expect(mergeInvoiceEnrichment(matchingResult, ocrResult).extractedSummaryCharges).toEqual(ocrResult.extractedSummaryCharges);
      expect(mergeInvoiceEnrichment(matchingResult, undefined).extractedSummaryCharges).toBeNull();
    });

    it('asks for retainage on a pay application with the SUPIN-474922 example and keeps it out of totals charges', () => {
      expect(invoiceOcrPrompt).toContain('extractedAmountDue "$183,750.00"');
      expect(invoiceOcrPrompt).toContain('never a retainage or retention row (Part 4.5)');
      expect(InvoiceOcrSchema.shape).not.toHaveProperty('extractedRetainage');
    });

    it('asks for totals-block fees and discounts with the SUPIN-470485 example, keeping printed signs', () => {
      expect(invoiceOcrPrompt).toContain('extractedSummaryCharges [{ label: "Decoration", amount: "$5.00" }]');
      expect(invoiceOcrPrompt).toContain('A label such as "Merchandise Discount" or "Merchandise Allowance" is a discount, not a subtotal');
      expect(invoiceOcrPrompt).toContain('Do not add a minus sign that is not printed');
      expect(invoiceOcrPrompt).toContain('payments, deposits, applied credits, credit memos, retainers, or refunds');
      expect(InvoiceOcrSchema.shape.extractedSummaryCharges).toBeDefined();
    });
  });

  describe('summary category rows', () => {
    it('keeps labeled categories with an amount in printed order and drops the rest', () => {
      expect(normalizeInvoiceOcrResult(ocrResponse).extractedSummaryCategories).toEqual([{ label: 'Equipment', amount: '$100.00' }]);
      expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedSummaryCategories: '' }).extractedSummaryCategories).toBeNull();
    });

    it('keeps a totals-block row that repeats a category; the tie-out removes it once the categories are accepted', () => {
      const normalized = normalizeInvoiceOcrResult({
        ...ocrResponse,
        extractedSummaryCategories: 'Equipment | $100.00\nLabor | $200.00',
        extractedSummaryCharges: [{ label: 'equipment', amount: '$100.00' }, { label: 'Decoration', amount: '$5.00' }],
      });

      expect(normalized.extractedSummaryCharges).toEqual([{ label: 'equipment', amount: '$100.00' }, { label: 'Decoration', amount: '$5.00' }]);
      expect(normalized.extractedSummaryCategories).toHaveLength(2);
    });

    it('drops the whole category set when one row is malformed, because a missing row would change the sum', () => {
      for (const malformed of ['Equipment | $100.00\nnot a row', 'Equipment | $100.00\n | $5.00', 'Equipment | $100.00\nMisc | ', 'Equipment | $100.00\nA | B | $5.00']) {
        expect(normalizeInvoiceOcrResult({ ...ocrResponse, extractedSummaryCategories: malformed }).extractedSummaryCategories).toBeNull();
      }
    });

    it('keeps every totals charge, including one that repeats a category, for the tie-out and the exact-gap rule to judge', () => {
      const normalized = normalizeInvoiceOcrResult({
        ...ocrResponse,
        extractedSummaryCategories: 'Equipment | $7,000.00\nLabor | $9,800.00',
        extractedSummaryCharges: [{ label: 'Equipment', amount: '$7,000' }, { label: 'Decoration', amount: '$5.00' }],
      });

      expect(normalized.extractedSummaryCharges).toEqual([{ label: 'Equipment', amount: '$7,000' }, { label: 'Decoration', amount: '$5.00' }]);
    });

    it('carries the categories through the merge and leaves them null when no document was read', () => {
      expect(mergeInvoiceEnrichment(matchingResult, ocrResult).extractedSummaryCategories).toEqual(ocrResult.extractedSummaryCategories);
      expect(mergeInvoiceEnrichment(matchingResult, undefined).extractedSummaryCategories).toBeNull();
    });

    it('asks for category rows without computing them, and for an empty amount on a blank extended cell', () => {
      expect(invoiceOcrPrompt).toContain('Part 5.8: Summary Category Rows');
      expect(invoiceOcrPrompt).toContain('A category named "Sales" is a category of goods, not sales tax');
      expect(invoiceOcrPrompt).toContain('**Blank amount cell**');
      expect(InvoiceOcrSchema.shape.extractedSummaryCategories).toBeDefined();
    });
  });

  describe('enrichInvoiceFromAttachments', () => {
    const purchaseOrder: PurchaseOrderEnrichmentContext = {
      documentNumber: 'PO-414007',
      company: { name: 'The Professional Golfers Association of America', workdayId: 'company-wid' },
      lines: [],
    };

    it('runs OCR on the PDFs, then matching on gpt-5.4 with the OCR JSON and no file parts', async () => {
      mockGetAiResponse.mockResolvedValueOnce(ocrResponse).mockResolvedValueOnce(matchingResult);

      const result = await enrichInvoiceFromAttachments(
        {},
        [pdf],
        undefined,
        { descriptor: 'Default OCR Company', id: 'default-company' },
        { emailFrom: 'ap@pgahq.com', subject: 'Invoice 401', plainTextBody: 'Please process.' },
        purchaseOrder,
        [{ fileName: 'invoice.pdf', role: 'invoice' }]
      );

      expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
      const [ocrCall] = mockGetAiResponse.mock.calls[0];
      const [matchingCall] = mockGetAiResponse.mock.calls[1];
      expect(ocrCall.model).toEqual(expect.objectContaining({ modelId: 'anthropic/claude-haiku-5.5' }));
      expect(ocrCall.messages[0].content[0].text).not.toContain('PO-414007');

      expect(matchingCall.schema).toBe(InvoiceMatchingSchema);
      expect(matchingCall.model).toEqual(expect.objectContaining({ modelId: 'openai/gpt-5.4' }));
      expect(matchingCall.tools).toBeUndefined();
      const matchingContent = matchingCall.messages[0].content;
      expect(matchingContent).toHaveLength(1);
      expect(matchingContent[0].type).toBe('text');
      const { extractedDueDate, ...ocrForMatching } = normalizeInvoiceOcrResult(ocrResponse);
      expect(extractedDueDate).toBe('2026-11-01');
      expect(matchingContent[0].text).toContain(JSON.stringify(ocrForMatching, null, 2));
      expect(matchingContent[0].text).not.toContain('extractedDueDate');
      expect(matchingContent[0].text).toContain('Matching Workday purchase order PO-414007');
      expect(matchingContent[0].text).toContain('Subject: Invoice 401');

      expect(result).toEqual({
        ...mergeInvoiceEnrichment(matchingResult, normalizeInvoiceOcrResult(ocrResponse)),
        extractedPaymentTerms: { name: 'Due on receipt', workdayId: 'Immediate', resolvedName: 'Due on receipt' },
      });
    });

    it('throws when OCR fails and never calls the matching model', async () => {
      mockGetAiResponse.mockRejectedValueOnce(new Error('Gateway error: 529 Overloaded'));

      await expect(enrichInvoiceFromAttachments({}, [pdf])).rejects.toThrow('Gateway error: 529 Overloaded');
      expect(mockGetAiResponse).toHaveBeenCalledTimes(1);
    });
  });
});

describe('service date reading', () => {
  it('asks for the last service date when several are listed, and never the invoice date', () => {
    expect(invoiceOcrPrompt).toContain('extractedServiceDate');
    expect(invoiceOcrPrompt).toContain('return the LAST one listed in the document; for a date range, return its end date');
    expect(invoiceOcrPrompt).toContain('never the service date');
    expect(invoiceOcrPrompt).not.toContain('when every line item shows that same single date');
  });

  it('keeps the service date as a required string in the model schema and null in the merged result', () => {
    expect(InvoiceOcrSchema.shape.extractedServiceDate).toBeDefined();
    const merged = mergeInvoiceEnrichment({ supplier: {}, companyVerification: {} } as any, undefined);
    expect(merged.extractedServiceDate).toBeNull();
  });
});
