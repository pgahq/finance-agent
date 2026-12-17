import {
  alignSupplierInvoiceLineAmounts,
  applyAmountOnlyLineRetry,
  applyDefaultCompanyLineWorktags,
  applyEmailBudgetSplits,
  applyMissingQuantityColumnLines,
  applyPositivePoQuantityRetry,
  applyRelatedLobWorktags,
  buildFinalInvoiceLines,
  chargeReconciliationMessages,
  constrainEmailLobToRelatedWorktags,
  extractedChargeCheck,
  freeRowsNote,
  formatChargeReconciliationNotes,
  FREIGHT_HEADER_FALLBACK_MESSAGE,
  mergeAmountCheckMessages,
  isDiscountLine,
  isFreeRow,
  isFreightOrHandlingLine,
  lineTotalMismatchNote,
  normalizeExtractedFreightAndTax,
  removeFreeRows,
  removeRateOnlyRows,
  rateOnlyRowsNote,
  removeRepeatedLineTables,
  removeZeroAmountLines,
  zeroAmountLinesNote,
  overlayPoLineOfBusiness,
  overlayPoWorktagsFromPurchaseOrder,
  overlaySharedPoWorktagsOnUnmatchedLines,
  submittedItemDescription,
  prepareInvoiceCharges,
  reconcileSubmittedCharges,
  requiresPositivePoQuantity,
  normalizeSupplierInvoiceLineAmounts,
  positivePoQuantityNote,
  unitCostFromLineTotalNote,
  parseExtractedAmount,
  parseExtractedLineAmount,
  parseExtractedUnitCost,
  resolveHeaderChargeAmounts,
  resolveInvoiceLineQuantityDisplayed,
  restoreClearedFreightFromRows,
  savedInvoiceFreightAmount,
  splitFreightLines,
  statesServicePeriod,
  type EmailBudgetSplit,
  type EmailWorktags,
  type ExtractedInvoiceLine,
  type FinalInvoiceLine,
} from '../lib/invoice_lines.js';
import { getAiResponse } from '../lib/ai.js';
import { mergeInvoiceLinesPromptFor } from '../prompts/merge_invoice_lines_prompt.js';
import { extractLineOfBusinessId } from '../lib/related_worktags.js';
import type { PurchaseOrderLine } from '../lib/workday.js';
import { describeEmailBudgetSplit } from '../lib/invoice_enrichment.js';

jest.mock('@pga/logger', () => ({
  debug: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn()
}));

jest.mock('../lib/ai.js', () => ({
  getAiResponse: jest.fn()
}));

const mockGetAiResponse = getAiResponse as jest.MockedFunction<typeof getAiResponse>;

const makeWorktag = (type: string, value: string) => ({
  ID: [
    { $attributes: { type: 'WID' }, $value: `wid-${value}` },
    { $attributes: { type }, $value: value }
  ]
});

const poLine = (overrides: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine => ({
  lineOrder: 1,
  purchaseOrderLineId: 'POL-001',
  purchaseOrderDocumentNumber: 'PO-123456',
  description: 'Building services',
  worktagsReference: [
    makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
    makeWorktag('Cost_Center_Reference_ID', 'CC-Building Services-PBG'),
    makeWorktag('Organization_Reference_ID', 'LOB-Facilities'),
  ],
  ...overrides,
});

describe('extractLineOfBusinessId', () => {
  it('returns Organization_Reference_ID values that start with LOB-', () => {
    expect(extractLineOfBusinessId([
      makeWorktag('Fund_ID', 'FUND-General_Fund_Unrestricted'),
      makeWorktag('Organization_Reference_ID', 'LOB-Facilities'),
      makeWorktag('Organization_Reference_ID', '2026-PGA_Championship'),
    ])).toBe('LOB-Facilities');
  });

  it('returns Custom_Organization_Reference_ID values that start with LOB-', () => {
    expect(extractLineOfBusinessId([
      makeWorktag('Custom_Organization_Reference_ID', 'LOB-Technology_Services'),
    ])).toBe('LOB-Technology_Services');
  });

  it('returns Default_Line_Of_Business', () => {
    expect(extractLineOfBusinessId([
      makeWorktag('Organization_Reference_ID', 'Default_Line_Of_Business'),
    ])).toBe('Default_Line_Of_Business');
  });

  it('returns null when no LOB worktag is present', () => {
    expect(extractLineOfBusinessId([
      makeWorktag('Cost_Center_Reference_ID', 'CC-Building Services-PBG'),
      makeWorktag('Organization_Reference_ID', '2026-PGA_Championship'),
    ])).toBeNull();
  });
});

describe('applyDefaultCompanyLineWorktags', () => {
  it('overwrites line worktags with Default OCR fallbacks and clears PO/event/ship-to', () => {
    const lines = applyDefaultCompanyLineWorktags(
      [{
        lineOrder: 1,
        description: 'Widgets',
        quantity: 2,
        unitCost: 50,
        costCenterId: '72200',
        fundId: 'fund-id',
        spendCategoryId: 'spend-id',
        lineOfBusinessId: 'lob-id',
        eventId: 'event-id',
        eventWid: 'event-wid',
        shipToAddressId: 'ADDR-1',
        purchaseOrderLineId: 'POL-B',
      }],
      {
        costCenterId: 'Default_OCR_Cost_Center',
        fundId: 'Default_OCR_Fund',
        spendCategoryId: 'Default_OCR_Spend_Category',
        lineOfBusinessId: 'Default_Line_Of_Business',
      }
    );

    expect(lines).toEqual([{
      lineOrder: 1,
      description: 'Widgets',
      quantity: 2,
      unitCost: 50,
      costCenterId: 'Default_OCR_Cost_Center',
      fundId: 'Default_OCR_Fund',
      spendCategoryId: 'Default_OCR_Spend_Category',
      lineOfBusinessId: 'Default_Line_Of_Business',
      eventId: null,
      eventWid: null,
      shipToAddressId: null,
      purchaseOrderLineId: null,
    }]);
  });
});

describe('overlayPoLineOfBusiness', () => {
  const baseLine = (overrides: Partial<FinalInvoiceLine> = {}): FinalInvoiceLine => ({
    lineOrder: 1,
    description: 'Service',
    ...overrides,
  });

  it('copies LOB from the matching PO line when merge left it null', () => {
    const lines = overlayPoLineOfBusiness(
      [baseLine({ purchaseOrderLineId: 'POL-001' })],
      [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-001',
        lineOfBusinessId: 'LOB-Facilities',
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        worktagsReference: [],
        description: 'Service',
        memo: null,
        shipToAddressId: null,
        splitLineData: [],
      }]
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Facilities');
  });

  it('does not overwrite an existing lineOfBusinessId', () => {
    const lines = overlayPoLineOfBusiness(
      [baseLine({ purchaseOrderLineId: 'POL-001', lineOfBusinessId: 'LOB-From-Email' })],
      [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-001',
        lineOfBusinessId: 'LOB-Facilities',
        costCenterId: null,
        fundId: null,
        spendCategoryId: null,
        worktagsReference: [],
        description: null,
        memo: null,
        shipToAddressId: null,
        splitLineData: [],
      }]
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-From-Email');
  });
});

describe('overlayPoWorktagsFromPurchaseOrder', () => {
  it('copies passthrough worktags and split rows from the matched PO line', () => {
    const program = makeWorktag('Custom_Worktag_01_ID', 'PROGRAM-A');
    const lines = overlayPoWorktagsFromPurchaseOrder(
      [{ lineOrder: 1, description: 'Service', purchaseOrderLineId: 'POL-001' }],
      [{
        lineOrder: 1,
        purchaseOrderLineId: 'POL-001',
        lineOfBusinessId: null,
        costCenterId: 'CC-100',
        fundId: null,
        spendCategoryId: null,
        worktagsReference: [program],
        lineLevelWorktagsReference: [program],
        description: null,
        memo: null,
        shipToAddressId: null,
        splitLineData: [{ extendedAmount: 50, worktagReference: [program] }],
      }]
    );

    expect(lines[0].poPassthroughWorktagsReference).toEqual([program]);
    expect(lines[0].supplierInvoiceSplitLineData).toHaveLength(1);
  });

  it('copies shared PO worktags to unmatched lines without splits', () => {
    const venue = makeWorktag('Organization_Reference_ID', 'VENU-Contestant_Indirect');
    const fundA = makeWorktag('Fund_ID', 'FUND-A');
    const fundB = makeWorktag('Fund_ID', 'FUND-B');
    const lines = overlayPoWorktagsFromPurchaseOrder(
      [{ lineOrder: 1, description: 'Service', purchaseOrderLineId: null }],
      [
        {
          lineOrder: 1,
          purchaseOrderLineId: 'POL-001',
          lineOfBusinessId: null,
          costCenterId: null,
          fundId: 'FUND-A',
          spendCategoryId: null,
          worktagsReference: [venue, fundA],
          lineLevelWorktagsReference: [venue, fundA],
          description: null,
          memo: null,
          shipToAddressId: null,
          splitLineData: [],
        },
        {
          lineOrder: 2,
          purchaseOrderLineId: 'POL-002',
          lineOfBusinessId: null,
          costCenterId: null,
          fundId: 'FUND-B',
          spendCategoryId: null,
          worktagsReference: [venue, fundB],
          lineLevelWorktagsReference: [venue, fundB],
          description: null,
          memo: null,
          shipToAddressId: null,
          splitLineData: [],
        },
      ]
    );

    expect(lines[0].poPassthroughWorktagsReference).toEqual([venue]);
    expect(lines[0].supplierInvoiceSplitLineData).toBeUndefined();
  });
});

describe('PO line description on matched lines', () => {
  const base = {
    lineOfBusinessId: null, costCenterId: null, fundId: null, spendCategoryId: null,
    worktagsReference: [], description: null, memo: null, shipToAddressId: null, splitLineData: [],
  };

  it('carries the matched PO line description and leaves the invoice description alone', () => {
    const result = overlayPoWorktagsFromPurchaseOrder(
      [
        { lineOrder: 1, description: 'Supplier wording', purchaseOrderLineId: 'POL-001' },
        { lineOrder: 2, description: 'Unmatched row', purchaseOrderLineId: null },
      ],
      [{ ...base, lineOrder: 1, purchaseOrderLineId: 'POL-001', description: '  Quarterly lawn care  ' }]
    );
    expect(result[0]).toMatchObject({ description: 'Supplier wording', purchaseOrderLineDescription: 'Quarterly lawn care' });
    expect(result[1].purchaseOrderLineDescription).toBeUndefined();
  });

  it('records no description for a PO line that has none', () => {
    const result = overlayPoWorktagsFromPurchaseOrder(
      [
        { lineOrder: 1, description: 'Row A', purchaseOrderLineId: 'POL-001' },
        { lineOrder: 2, description: 'Row B', purchaseOrderLineId: 'POL-002' },
      ],
      [
        { ...base, lineOrder: 1, purchaseOrderLineId: 'POL-001', description: null },
        { ...base, lineOrder: 2, purchaseOrderLineId: 'POL-002', description: '   ' },
      ]
    );
    expect(result.map(line => line.purchaseOrderLineDescription)).toEqual([null, null]);
  });

  it('drops the PO line description when the line is detached from the PO', () => {
    const [matched] = overlayPoWorktagsFromPurchaseOrder(
      [{ lineOrder: 1, description: 'Supplier wording', purchaseOrderLineId: 'POL-001' }],
      [{ ...base, lineOrder: 1, purchaseOrderLineId: 'POL-001', description: 'Quarterly lawn care' }]
    );
    const [detached] = overlaySharedPoWorktagsOnUnmatchedLines([matched], undefined);
    expect(detached.purchaseOrderLineDescription).toBeUndefined();
  });

  it('submits the PO line description only for a line that links its PO line', () => {
    const line = { description: 'Supplier wording', purchaseOrderLineDescription: 'Quarterly lawn care' };
    expect(submittedItemDescription(line, true)).toBe('Quarterly lawn care');
    expect(submittedItemDescription(line, false)).toBe('Supplier wording');
    expect(submittedItemDescription({ description: 'Supplier wording', purchaseOrderLineDescription: null }, true)).toBe('Supplier wording');
    expect(submittedItemDescription({ description: 'Supplier wording' }, true)).toBe('Supplier wording');
  });
});

describe('overlaySharedPoWorktagsOnUnmatchedLines', () => {
  it('clears PO line id and splits then copies only shared additional worktags', () => {
    const venue = makeWorktag('Organization_Reference_ID', 'VENU-Contestant_Indirect');
    const fundA = makeWorktag('Fund_ID', 'FUND-A');
    const fundB = makeWorktag('Fund_ID', 'FUND-B');
    const lines = overlaySharedPoWorktagsOnUnmatchedLines(
      [{
        lineOrder: 1,
        description: 'Invoice',
        purchaseOrderLineId: 'POL-001',
        poPassthroughWorktagsReference: [fundA],
        supplierInvoiceSplitLineData: [{ extendedAmount: 100, worktagReference: [fundA] }],
      }],
      [
        poLine({
          purchaseOrderLineId: 'POL-001',
          worktagsReference: [venue, fundA],
          lineLevelWorktagsReference: [venue, fundA],
          splitLineData: [{ extendedAmount: 100, worktagReference: [fundA] }],
        }),
        poLine({
          lineOrder: 2,
          purchaseOrderLineId: 'POL-002',
          worktagsReference: [venue, fundB],
          lineLevelWorktagsReference: [venue, fundB],
          splitLineData: [],
        }),
      ]
    );

    expect(lines[0].purchaseOrderLineId).toBeNull();
    expect(lines[0].supplierInvoiceSplitLineData).toBeUndefined();
    expect(lines[0].poPassthroughWorktagsReference).toEqual([venue]);
  });
});

describe('applyRelatedLobWorktags', () => {
  it('fills default related LOB when the line has a cost center and no LOB', () => {
    const related = new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: ['LOB-Facilities'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC-Building Services-PBG' }],
      related,
      'CC0000'
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Facilities');
  });

  it('uses the unique allowed LOB when there is no default', () => {
    const related = new Map([
      ['CC-001', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-Only'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC-001' }],
      related
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Only');
  });

  it('does not fill an allowed LOB when multiple values exist and there is no default', () => {
    const related = new Map([
      ['CC-001', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-A', 'LOB-B'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC-001' }],
      related
    );

    expect(lines[0].lineOfBusinessId).toBeUndefined();
  });

  it('can fill any allowed LOB when replacing a fallback id', () => {
    const related = new Map([
      ['CC-001', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-A', 'LOB-B'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC-001', lineOfBusinessId: 'Default_Line_Of_Business' }],
      related,
      undefined,
      { replaceIds: ['Default_Line_Of_Business'], anyAllowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-A');
  });

  it('replaces a disallowed LOB with the related default', () => {
    const related = new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Other_Broadcasting',
        allowedReferenceIds: ['LOB-Other_Broadcasting', 'LOB-TV'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      related,
      undefined,
      { anyAllowed: true, replaceDisallowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
  });

  it('replaces a disallowed LOB with the first allowed value when there is no default', () => {
    const related = new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-TV', 'LOB-Radio'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      related,
      undefined,
      { anyAllowed: true, replaceDisallowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-TV');
  });

  it('keeps a line already on the related default while replacing a disallowed LOB', () => {
    const related = new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Other_Broadcasting',
        allowedReferenceIds: ['LOB-Other_Broadcasting', 'LOB-TV'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [
        { lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' },
        { lineOrder: 2, description: 'Studio', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'LOB-Other_Broadcasting' },
      ],
      related,
      undefined,
      { anyAllowed: true, replaceDisallowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
    expect(lines[1].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
  });

  it('replaces a rejected in-list LOB with the related default', () => {
    const related = new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Other_Broadcasting',
        allowedReferenceIds: ['LOB-Other_Broadcasting', 'Event Broadcasting'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      related,
      undefined,
      { anyAllowed: true, replaceDisallowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
  });

  it('rewrites a rejected LOB- alias to the related catalog id', () => {
    const related = new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['Building Services'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Janitorial', costCenterId: 'CC-Building Services-PBG', lineOfBusinessId: 'LOB-Building_Services' }],
      related,
      undefined,
      { anyAllowed: true, replaceDisallowed: true }
    );

    expect(lines[0].lineOfBusinessId).toBe('Building Services');
  });

  it('replaces Default_Line_Of_Business with a related allowed LOB', () => {
    const related = new Map([
      ['CC-001', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-Enterprise'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC-001', lineOfBusinessId: 'Default_Line_Of_Business' }],
      related,
      undefined,
      { replaceIds: ['Default_Line_Of_Business'] }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Enterprise');
  });

  it('skips the fallback cost center', () => {
    const related = new Map([
      ['CC0000', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Should-Not-Apply',
        allowedReferenceIds: ['LOB-Should-Not-Apply'],
      }]
    ]);

    const lines = applyRelatedLobWorktags(
      [{ lineOrder: 1, description: 'Service', costCenterId: 'CC0000' }],
      related,
      'CC0000'
    );

    expect(lines[0].lineOfBusinessId).toBeUndefined();
  });
});

describe('constrainEmailLobToRelatedWorktags', () => {
  const related = new Map([
    ['CC-Other Broadcasting', {
      requiredOnTransaction: true,
      defaultReferenceId: 'LOB-Other_Broadcasting',
      allowedReferenceIds: ['LOB-Other_Broadcasting', 'LOB-TV'],
    }]
  ]);

  it('does not change lines when email has an LOB but no cost center', () => {
    const lines = constrainEmailLobToRelatedWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      related,
      { lobReferenceId: 'Event Broadcasting' }
    );

    expect(lines[0].lineOfBusinessId).toBe('Event Broadcasting');
  });

  it('replaces a catalog LOB with the related default when email has both cost center and LOB', () => {
    const lines = constrainEmailLobToRelatedWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      related,
      { costCenterId: 'CC-Other Broadcasting', lobReferenceId: 'Event Broadcasting' }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
  });

  it('keeps an email LOB that matches related allowed ids only by LOB- prefix', () => {
    const lines = constrainEmailLobToRelatedWorktags(
      [{ lineOrder: 1, description: 'Janitorial', costCenterId: 'CC-Building Services-PBG', lineOfBusinessId: 'LOB-Building_Services' }],
      new Map([
        ['CC-Building Services-PBG', {
          requiredOnTransaction: true,
          defaultReferenceId: null,
          allowedReferenceIds: ['Building Services'],
        }]
      ]),
      { costCenterId: 'CC-Building Services-PBG', lobReferenceId: 'LOB-Building_Services' }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-Building_Services');
  });

  it('uses the unique allowed LOB when email has a catalog value and there is no default', () => {
    const lines = constrainEmailLobToRelatedWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      new Map([
        ['CC-Other Broadcasting', {
          requiredOnTransaction: true,
          defaultReferenceId: null,
          allowedReferenceIds: ['LOB-TV'],
        }]
      ]),
      { costCenterId: 'CC-Other Broadcasting', lobReferenceId: 'Event Broadcasting' }
    );

    expect(lines[0].lineOfBusinessId).toBe('LOB-TV');
  });

  it('keeps the email LOB when several allowed values exist and there is no default', () => {
    const lines = constrainEmailLobToRelatedWorktags(
      [{ lineOrder: 1, description: 'Overtime', costCenterId: 'CC-Other Broadcasting', lineOfBusinessId: 'Event Broadcasting' }],
      new Map([
        ['CC-Other Broadcasting', {
          requiredOnTransaction: true,
          defaultReferenceId: null,
          allowedReferenceIds: ['LOB-TV', 'LOB-Radio'],
        }]
      ]),
      { costCenterId: 'CC-Other Broadcasting', lobReferenceId: 'Event Broadcasting' }
    );

    expect(lines[0].lineOfBusinessId).toBe('Event Broadcasting');
  });
});

describe('buildFinalInvoiceLines', () => {
  const extracted = [{ description: 'Janitorial', quantity: 1, unitCost: '100', totalPrice: '100', hasDiscount: null }];

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FALLBACK_COST_CENTER_ID;
  });

  it('pins the extracted description when merge returns a shortened category', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Services',
        memo: 'Project management services for Ryan Poland',
        quantity: 32,
        unitCost: 155,
        extendedAmount: 4960,
        costCenterId: null,
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const result = await buildFinalInvoiceLines(
      [{ description: 'Ryan Poland - Project Management', quantity: 32, unitCost: '155.00', totalPrice: '4,960.00', hasDiscount: null }],
      undefined,
      undefined,
      {}
    );

    expect(result.lines[0].description).toBe('Ryan Poland - Project Management');
    expect(result.lines[0].memo).toBe('Project management services for Ryan Poland');
  });

  it('overlays PO LOB when the merge model omits lineOfBusinessId', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: 'Janitorial services',
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: 'FUND-General_Fund_Unrestricted',
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: 'POL-001',
        hasDiscount: null,
      }]
    } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [poLine()],
      undefined,
      {}
    );

    expect(result.lines[0].lineOfBusinessId).toBe('LOB-Facilities');
  });

  describe('event worktag from the merge model', () => {
    const mergedLine = (eventId: string | null) => ({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: 'FUND-General_Fund_Unrestricted',
        spendCategoryId: null,
        lineOfBusinessId: 'LOB-Facilities',
        eventId,
        shipToAddressId: null,
        purchaseOrderLineId: 'POL-001',
        hasDiscount: null,
      }]
    } as any);

    it('drops event text that is not a worktag on any PO line and keeps the rest of the coding', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026 Spring Demo Summit'));

      const result = await buildFinalInvoiceLines(extracted, [poLine({ description: '2026 Spring Demo Summit staging' })], undefined, {});

      expect(result.lines[0].eventId).toBeNull();
      expect(result.lines[0]).toMatchObject({
        costCenterId: 'CC-Building Services-PBG',
        fundId: 'FUND-General_Fund_Unrestricted',
        lineOfBusinessId: 'LOB-Facilities',
        purchaseOrderLineId: 'POL-001',
      });
      expect(result.unresolvedEventNames).toEqual(['2026 Spring Demo Summit']);
    });

    it('keeps an event that is a worktag on the PO line', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_Open'));

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({ worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', '2026-Demo_Open')] })],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBe('2026-Demo_Open');
      expect(result.unresolvedEventNames).toBeUndefined();
    });

    it.each([
      ['a fund', 'FUND-General_Fund_Unrestricted'],
      ['a cost center', 'CC-Building Services-PBG'],
      ['a line of business', 'LOB-Facilities'],
      ['a WID', 'wid-2026-Demo_Open'],
    ])('does not accept %s value as an event', async (_name, value) => {
      mockGetAiResponse.mockResolvedValue(mergedLine(value));

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({ worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', '2026-Demo_Open')] })],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual([value]);
    });

    it('does not let a row take an event that only another PO line carries', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_Second'));
      const withEvent = (id: string, event: string) => poLine({
        purchaseOrderLineId: id,
        worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', event)],
      });

      const result = await buildFinalInvoiceLines(
        extracted,
        [withEvent('POL-001', '2026-Demo_First'), withEvent('POL-002', '2026-Demo_Second')],
        undefined,
        {}
      );

      expect(result.lines[0].purchaseOrderLineId).toBe('POL-001');
      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual(['2026-Demo_Second']);
    });

    it('keeps the event of the PO line the row matched when another line has a different one', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_First'));
      const withEvent = (id: string, event: string) => poLine({
        purchaseOrderLineId: id,
        worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', event)],
      });

      const result = await buildFinalInvoiceLines(
        extracted,
        [withEvent('POL-001', '2026-Demo_First'), withEvent('POL-002', '2026-Demo_Second')],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBe('2026-Demo_First');
    });

    it('does not offer an event that only a PO split carries for the whole row', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_Split'));

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({
          splitLineData: [{ extendedAmount: 100, worktagReference: [makeWorktag('Organization_Reference_ID', '2026-Demo_Split')] }] as any,
        })],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual(['2026-Demo_Split']);
    });

    it('does not offer a split event that the PO line worktag list merges in', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_Split'));
      const lineLevel = poLine().worktagsReference ?? [];

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({
          lineLevelWorktagsReference: lineLevel,
          worktagsReference: [...lineLevel, makeWorktag('Organization_Reference_ID', '2026-Demo_Split')],
        } as any)],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual(['2026-Demo_Split']);
    });

    it('checks the event against the PO line AP pinned, not the one the merge chose', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_First'));
      const withEvent = (id: string, event: string) => poLine({
        purchaseOrderLineId: id,
        worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', event)],
      });

      const result = await buildFinalInvoiceLines(
        [{ ...extracted[0], pinnedPurchaseOrderLineId: 'POL-002' }],
        [withEvent('POL-001', '2026-Demo_First'), withEvent('POL-002', '2026-Demo_Second')],
        undefined,
        {}
      );

      expect(result.lines[0].purchaseOrderLineId).toBe('POL-002');
      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual(['2026-Demo_First']);
    });

    it('does not offer a split event when the PO line has no line-level tags', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-Demo_Split'));

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({
          lineLevelWorktagsReference: [],
          worktagsReference: [makeWorktag('Organization_Reference_ID', '2026-Demo_Split')],
          splitLineData: [{ extendedAmount: 100, worktagReference: [makeWorktag('Organization_Reference_ID', '2026-Demo_Split')] }] as any,
        } as any)],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toEqual(['2026-Demo_Split']);
    });

    it('submits the PO exact value when the model changes its case', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026-demo_open'));

      const result = await buildFinalInvoiceLines(
        extracted,
        [poLine({ worktagsReference: [...(poLine().worktagsReference ?? []), makeWorktag('Organization_Reference_ID', '2026-Demo_Open')] })],
        undefined,
        {}
      );

      expect(result.lines[0].eventId).toBe('2026-Demo_Open');
    });

    it('does not report event text when there is no PO to read an event from', async () => {
      mockGetAiResponse.mockResolvedValue(mergedLine('2026 Spring Demo Summit'));

      const result = await buildFinalInvoiceLines(extracted, undefined, undefined, {});

      expect(result.lines[0].eventId).toBeNull();
      expect(result.unresolvedEventNames).toBeUndefined();
    });
  });

  it('keeps sub-cent unit cost precision when the merge fails and extracted lines are used', async () => {
    mockGetAiResponse.mockRejectedValue(new Error('merge unavailable'));

    const result = await buildFinalInvoiceLines(
      [{ description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', hasDiscount: null }],
      undefined,
      undefined,
      {}
    );
    const [line] = alignSupplierInvoiceLineAmounts(result.lines);

    expect(line).toMatchObject({ quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500 });
  });

  it('keeps a printed discount row negative when the merge fails and extracted lines are used', async () => {
    mockGetAiResponse.mockRejectedValue(new Error('merge unavailable'));

    const result = await buildFinalInvoiceLines(
      [
        { description: 'Consulting', quantity: 10, unitCost: '$125.00', totalPrice: '$1,250.00', hasDiscount: null },
        { description: 'Loyalty discount', quantity: null, unitCost: null, totalPrice: '($250.00)', hasDiscount: true },
      ],
      undefined,
      undefined,
      {}
    );
    const lines = alignSupplierInvoiceLineAmounts(result.lines);

    expect(lines[1]).toMatchObject({ hasDiscount: true, extendedAmount: -250 });
    expect(lineTotalMismatchNote(lines, { amountDue: '$1,000.00' })).toBeUndefined();
  });

  it('keeps a pinned balance line on its PO line when the merge fails or returns no PO line', async () => {
    const pinned = [{ ...extracted[0], pinnedPurchaseOrderLineId: 'POL-001' }];

    mockGetAiResponse.mockRejectedValue(new Error('merge unavailable'));
    const failed = await buildFinalInvoiceLines(pinned, [poLine()], undefined, {});
    expect(failed.lines[0].purchaseOrderLineId).toBe('POL-001');

    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1, description: 'Janitorial', memo: null, quantity: 1, unitCost: 100, extendedAmount: 100,
        costCenterId: null, fundId: null, spendCategoryId: null, lineOfBusinessId: null, eventId: null,
        shipToAddressId: null, purchaseOrderLineId: null, hasDiscount: null,
      }]
    } as any);
    const unlinked = await buildFinalInvoiceLines(pinned, [poLine()], undefined, {});
    expect(unlinked.lines[0].purchaseOrderLineId).toBe('POL-001');
  });

  it('keeps a pinned balance line on a consumed PO line coding-only when the merge fails or returns no PO line', async () => {
    const pinned = [{ ...extracted[0], pinnedPurchaseOrderLineId: 'POL-001' }];
    const consumed = [poLine({ availableForInvoicing: false })];
    const context = { invoiceDate: '2026-09-01' };

    mockGetAiResponse.mockRejectedValue(new Error('merge unavailable'));
    const failed = await buildFinalInvoiceLines(pinned, consumed, undefined, {}, undefined, undefined, undefined, context);
    expect(failed.lines[0]).toMatchObject({ purchaseOrderLineId: 'POL-001', omitPurchaseOrderLineReference: true });

    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1, description: 'Janitorial', memo: null, quantity: 1, unitCost: 100, extendedAmount: 100,
        costCenterId: null, fundId: null, spendCategoryId: null, lineOfBusinessId: null, eventId: null,
        shipToAddressId: null, purchaseOrderLineId: null, hasDiscount: null,
      }]
    } as any);
    const unlinked = await buildFinalInvoiceLines(pinned, consumed, undefined, {}, undefined, undefined, undefined, context);
    expect(unlinked.lines[0]).toMatchObject({ purchaseOrderLineId: 'POL-001', omitPurchaseOrderLineReference: true });

    const open = await buildFinalInvoiceLines(pinned, [poLine()], undefined, {}, undefined, undefined, undefined, context);
    expect(open.lines[0].omitPurchaseOrderLineReference).toBeUndefined();
  });

  it('rethrows AI errors when the deadline signal has aborted', async () => {
    const abortController = new AbortController();
    abortController.abort(new Error('Processor deadline reached'));
    mockGetAiResponse.mockRejectedValue(new Error('Processor deadline reached'));

    await expect(buildFinalInvoiceLines(
      extracted,
      [poLine()],
      undefined,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      abortController.signal
    )).rejects.toThrow('Processor deadline reached');
  });

  it('lets email LOB override the PO LOB', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: 'LOB-Facilities',
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: 'POL-001',
        hasDiscount: null,
      }]
    } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [poLine()],
      undefined,
      {},
      { lobReferenceId: 'LOB-From-Email' }
    );

    expect(result.lines[0].lineOfBusinessId).toBe('LOB-From-Email');
  });

  it('replaces an email LOB that is not allowed for the email cost center with the related default', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: null,
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Other_Broadcasting',
        allowedReferenceIds: ['LOB-Other_Broadcasting', 'LOB-TV'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      {},
      { costCenterId: 'CC-Other Broadcasting', lobReferenceId: 'Event Broadcasting' },
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('LOB-Other_Broadcasting');
    expect(result.lines[0].costCenterId).toBe('CC-Other Broadcasting');
  });

  it('keeps an email LOB that is already allowed for the email cost center', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: null,
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Other Broadcasting', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Other_Broadcasting',
        allowedReferenceIds: ['LOB-Other_Broadcasting', 'Event Broadcasting'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      {},
      { costCenterId: 'CC-Other Broadcasting', lobReferenceId: 'Event Broadcasting' },
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('Event Broadcasting');
  });

  it('fills related LOB from cache when there is no PO LOB', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: ['LOB-Facilities'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      {},
      undefined,
      lookup
    );

    expect(lookup).toHaveBeenCalledWith(['CC-Building Services-PBG']);
    expect(result.lines[0].lineOfBusinessId).toBe('LOB-Facilities');
    expect(result.appliedFallbacks.lineOfBusiness).toBe(false);
  });

  it('uses Default_Line_Of_Business when no PO, email, or related LOB is available', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map());

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      { lineOfBusinessId: 'Default_Line_Of_Business' },
      undefined,
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('Default_Line_Of_Business');
    expect(result.appliedFallbacks.lineOfBusiness).toBe(true);
  });

  it('does not apply the LOB fallback when a unique related allowed LOB was filled', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-Facilities'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      { lineOfBusinessId: 'Default_Line_Of_Business' },
      undefined,
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('LOB-Facilities');
    expect(result.appliedFallbacks.lineOfBusiness).toBe(false);
    expect(result.relatedLobByCostCenter.get('CC-Building Services-PBG')?.allowedReferenceIds).toEqual([
      'LOB-Facilities',
    ]);
  });

  it('uses Default_Line_Of_Business when multiple related allowed LOBs exist and there is no default', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['LOB-Facilities', 'LOB-Events'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      { lineOfBusinessId: 'Default_Line_Of_Business' },
      undefined,
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('Default_Line_Of_Business');
    expect(result.appliedFallbacks.lineOfBusiness).toBe(true);
  });

  it('does not apply the LOB fallback when a related default was filled', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{
        lineOrder: 1,
        description: 'Janitorial',
        memo: null,
        quantity: 1,
        unitCost: 100,
        extendedAmount: 100,
        costCenterId: 'CC-Building Services-PBG',
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        eventId: null,
        shipToAddressId: null,
        purchaseOrderLineId: null,
        hasDiscount: null,
      }]
    } as any);

    const lookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Building Services-PBG', {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: ['LOB-Facilities'],
      }]
    ]));

    const result = await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      { lineOfBusinessId: 'Default_Line_Of_Business' },
      undefined,
      lookup
    );

    expect(result.lines[0].lineOfBusinessId).toBe('LOB-Facilities');
    expect(result.appliedFallbacks.lineOfBusiness).toBe(false);
  });
});

describe('applyEmailBudgetSplits', () => {
  const recruitment: EmailBudgetSplit = {
    label: "Chris Kulinski's Budget",
    amount: '$15,000',
    costCenterId: 'CC-Recruitment',
    lobReferenceId: 'LOB-Recruitment',
    spendCategoryReferenceId: 'SC-Sponsorships',
  };
  const brand: EmailBudgetSplit = {
    label: 'Brand and Marketing Budget',
    amount: '$20,000',
    costCenterId: 'CC-Brand_&_Digital_Marketing',
    lobReferenceId: 'LOB-Production_&_Advertising',
    spendCategoryReferenceId: 'SC-Advertising_and_Promotion',
  };
  const sponsorshipLine: FinalInvoiceLine = {
    lineOrder: 1,
    description: 'PGA of America Sponsorship Package',
    memo: 'Sponsorship package for the 2027 MIT Sloan Sports Analytics Conference.',
    quantity: null,
    unitCost: null,
    extendedAmount: 35000,
    costCenterId: 'FALLBACK-CC',
    fundId: 'FUND-General_Fund_Unrestricted',
    spendCategoryId: 'Default_OCR_Spend_Category',
    lineOfBusinessId: null,
  };
  const withSplits = (budgetSplits: EmailBudgetSplit[], extra: Partial<EmailWorktags> = {}): EmailWorktags => ({
    budgetSplits,
    budgetSplitBaseCents: 3500000,
    ...extra,
  });

  describe('with a statement row the email does not code', () => {
    const rowA = { ...sponsorshipLine, description: 'Banquet', extendedAmount: 800 };
    const rowB = { ...sponsorshipLine, lineOrder: 2, description: 'Outing - Caddies', extendedAmount: 200 };
    const one: EmailBudgetSplit = { ...recruitment, label: 'Outing budget', amount: '$800.00' };
    const uncodedOptions = (extra: Partial<EmailWorktags> = {}): EmailWorktags => ({
      budgetSplits: [one],
      uncodedResidualCents: 20000,
      budgetSplitBaseCents: 100000,
      ...extra,
    });

    it('sets the uncoded row apart as its own line with no coding and says so for AP', () => {
      const { lines, outcome } = applyEmailBudgetSplits([rowA, rowB], uncodedOptions(), false);

      expect(lines.map((line) => line.extendedAmount)).toEqual([800, 200]);
      expect(lines[0]).toEqual(expect.objectContaining({ costCenterId: 'CC-Recruitment', spendCategoryId: 'SC-Sponsorships' }));
      expect(lines[1]).toEqual(expect.objectContaining({
        description: 'Outing - Caddies',
        costCenterId: null,
        fundId: null,
        spendCategoryId: null,
        lineOfBusinessId: null,
        intercompanyAffiliateId: null,
      }));
      expect(outcome?.budgets.map((budget) => budget.uncoded)).toEqual([undefined, true]);
      expect(outcome?.review).toContain("$200.00 is on the statement but not in the email's coding");
      expect(outcome?.review).toContain('Get its coding from the requester before approving.');
    });

    it('describes the uncoded line for the Workday note and Slack', () => {
      const { outcome } = applyEmailBudgetSplits([rowA, rowB], uncodedOptions(), false);

      expect(describeEmailBudgetSplit(outcome)[1]).toBe('$200.00 Not coded in the email (the email gave no coding for it; AP needs to supply it)');
    });

    it('lets the uncoded row stand when the email budgets the amount due and the header tax is rolled in', () => {
      const { lines, outcome } = applyEmailBudgetSplits(
        [rowA, rowB],
        uncodedOptions({ budgetSplits: [{ ...one, amount: '$880.00' }], budgetSplitGrossCents: 108000 }),
        false
      );

      expect(lines.map((line) => line.extendedAmount)).toEqual([880, 200]);
      expect(outcome?.headerChargesRolledIn).toEqual({ amountDueCents: 108000, lineTotalCents: 100000 });
    });

    it('rejects the split when the budgets and the uncoded row do not total the invoice', () => {
      const { lines, outcome } = applyEmailBudgetSplits([rowA, rowB], uncodedOptions({ uncodedResidualCents: 15000 }), false);

      expect(lines).toEqual([rowA, rowB]);
      expect(outcome?.applied).toBe(false);
      expect(outcome?.review).toContain('with the $150.00 the email does not code');
    });

    it('rejects the split when the email shares are percentages, because the uncoded row cannot be placed', () => {
      const { lines, outcome } = applyEmailBudgetSplits([rowA, rowB], uncodedOptions({ budgetSplits: [{ ...one, amount: null, percent: 100 }] }), false);

      expect(lines).toEqual([rowA, rowB]);
      expect(outcome?.review).toContain('only be set apart when the email gives a dollar amount for every budget');
    });

    it('still ignores a single budget with nothing uncoded', () => {
      expect(applyEmailBudgetSplits([rowA, rowB], { budgetSplits: [one], budgetSplitBaseCents: 100000 }, false)).toEqual({ lines: [rowA, rowB] });
    });
  });

  it('returns the lines untouched when the email has no budget splits', () => {
    expect(applyEmailBudgetSplits([sponsorshipLine], undefined, false)).toEqual({ lines: [sponsorshipLine] });
    expect(applyEmailBudgetSplits([sponsorshipLine], { costCenterId: 'CC-1' }, false)).toEqual({ lines: [sponsorshipLine] });
  });

  it('splits one line into one amount-only line per budget with that budget\'s own coding', () => {
    const { lines, outcome } = applyEmailBudgetSplits([sponsorshipLine], withSplits([recruitment, brand]), false);

    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual(expect.objectContaining({
      lineOrder: 1,
      description: 'PGA of America Sponsorship Package',
      memo: 'Sponsorship package for the 2027 MIT Sloan Sports Analytics Conference.',
      quantity: 0,
      unitCost: 0,
      extendedAmount: 15000,
      costCenterId: 'CC-Recruitment',
      lineOfBusinessId: 'LOB-Recruitment',
      spendCategoryId: 'SC-Sponsorships',
      fundId: 'FUND-General_Fund_Unrestricted',
    }));
    expect(lines[1]).toEqual(expect.objectContaining({
      lineOrder: 2,
      extendedAmount: 20000,
      costCenterId: 'CC-Brand_&_Digital_Marketing',
      lineOfBusinessId: 'LOB-Production_&_Advertising',
      spendCategoryId: 'SC-Advertising_and_Promotion',
    }));
    expect(outcome).toEqual({
      applied: true,
      budgets: [
        { label: "Chris Kulinski's Budget", amountCents: 1500000, costCenterId: 'CC-Recruitment', spendCategoryId: 'SC-Sponsorships' },
        { label: 'Brand and Marketing Budget', amountCents: 2000000, costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryId: 'SC-Advertising_and_Promotion' },
      ],
    });
  });

  it('splits a remaining-balance line into the two budget amounts and rejects the full contract line (SUPIN-471692)', () => {
    const first: EmailBudgetSplit = { ...recruitment, label: 'First budget', amount: '$5,279.50' };
    const second: EmailBudgetSplit = { ...brand, label: 'Second budget', amount: '$630.00' };
    const balanceLine = { ...sponsorshipLine, extendedAmount: 5909.5 };
    const options = withSplits([first, second], { budgetSplitBaseCents: 590950 });

    const applied = applyEmailBudgetSplits([balanceLine], options, false);
    expect(applied.lines.map((line) => line.extendedAmount)).toEqual([5279.5, 630]);
    expect(applied.outcome?.applied).toBe(true);

    const rejected = applyEmailBudgetSplits([{ ...sponsorshipLine, extendedAmount: 23887 }], options, false);
    expect(rejected.lines).toHaveLength(1);
    expect(rejected.outcome?.applied).toBe(false);
  });

  it('lets a shared email fund or spend category fill a budget that has none of its own', () => {
    const sharedLine = { ...sponsorshipLine, fundId: 'FUND-Shared', spendCategoryId: 'SC-Shared' };
    const { lines } = applyEmailBudgetSplits(
      [sharedLine],
      withSplits([{ ...recruitment, spendCategoryReferenceId: null }, brand]),
      false
    );

    expect(lines[0].spendCategoryId).toBe('SC-Shared');
    expect(lines[0].fundId).toBe('FUND-Shared');
    expect(lines[1].spendCategoryId).toBe('SC-Advertising_and_Promotion');
  });

  it('does not carry the shared LOB onto a budget whose cost center resolves its own', () => {
    const { lines } = applyEmailBudgetSplits(
      [sponsorshipLine],
      withSplits([{ ...recruitment, lobReferenceId: null }, brand], { lobReferenceId: 'LOB-Shared' }),
      false
    );

    expect(lines[0].lineOfBusinessId).toBeNull();
    expect(lines[1].lineOfBusinessId).toBe('LOB-Production_&_Advertising');
  });

  it('splits several invoice lines into one line per budget with a combined description', () => {
    const lines = [
      { ...sponsorshipLine, description: 'Booth', extendedAmount: 10000 },
      { ...sponsorshipLine, lineOrder: 2, description: 'Logo placement', extendedAmount: 25000 },
    ];
    const result = applyEmailBudgetSplits(lines, withSplits([recruitment, brand]), false);

    expect(result.lines).toHaveLength(2);
    expect(result.lines.map(line => line.description)).toEqual(['Booth; Logo placement', 'Booth; Logo placement']);
    expect(result.lines.map(line => line.extendedAmount)).toEqual([15000, 20000]);
    expect(result.lines[0].memo).toBeNull();
  });

  it('splits by percentage and puts the leftover cent on the last budget', () => {
    const line = { ...sponsorshipLine, extendedAmount: 100.01 };
    const { lines, outcome } = applyEmailBudgetSplits(
      [line],
      { budgetSplitBaseCents: 10001, budgetSplits: [
        { ...recruitment, amount: null, percent: 33.3 },
        { ...brand, amount: null, percent: 66.7 },
      ] },
      false
    );

    expect(lines.map(l => l.extendedAmount)).toEqual([33.3, 66.71]);
    expect(outcome?.applied).toBe(true);
  });

  it('accepts three budgets at 33.33% each despite float rounding in the percent total', () => {
    const line = { ...sponsorshipLine, extendedAmount: 100 };
    const budget = (label: string): EmailBudgetSplit => ({ label, percent: 33.33, costCenterId: `CC-${label}` });
    const { lines, outcome } = applyEmailBudgetSplits(
      [line],
      { budgetSplitBaseCents: 10000, budgetSplits: [budget('A'), budget('B'), budget('C')] },
      false
    );

    expect(outcome?.applied).toBe(true);
    expect(lines.map(l => l.extendedAmount)).toEqual([33.33, 33.33, 33.34]);
  });

  it('splits an even-split email into equal shares with the remainder on the last budget', () => {
    const line = { ...sponsorshipLine, extendedAmount: 100 };
    const third: EmailBudgetSplit = { label: 'C', costCenterId: 'CC-C', equalShare: true };
    const { lines } = applyEmailBudgetSplits(
      [line],
      { budgetSplitBaseCents: 10000, budgetSplits: [
        { ...recruitment, amount: null, equalShare: true },
        { ...brand, amount: null, equalShare: true },
        third,
      ] },
      false
    );

    expect(lines.map(l => l.extendedAmount)).toEqual([33.33, 33.33, 33.34]);
  });

  it.each([
    ['percentages that do not total 100', [{ ...recruitment, amount: null, percent: 60 }, { ...brand, amount: null, percent: 30 }], 'percentages total 90%'],
    ['amounts that do not total the invoice', [recruitment, { ...brand, amount: '$10,000' }], 'amounts total $25,000.00, not $35,000.00'],
    ['a mix of amounts and percentages', [recruitment, { ...brand, amount: null, percent: 50 }], 'same kind of share'],
    ['no basis at all', [{ ...recruitment, amount: null }, { ...brand, amount: null }], 'no dollar amounts, percentages, or even split'],
    ['an unreadable amount', [recruitment, { ...brand, amount: '$20k' }], 'could not be read'],
  ])('does not split for %s', (_name, budgets, reason) => {
    const { lines, outcome } = applyEmailBudgetSplits([sponsorshipLine], withSplits(budgets as EmailBudgetSplit[]), false);

    expect(lines).toEqual([sponsorshipLine]);
    expect(outcome?.applied).toBe(false);
    expect(outcome?.review).toContain(reason);
    expect(outcome?.review).toContain("Chris Kulinski's Budget; Brand and Marketing Budget");
  });

  it('does not split when the invoice lines do not total the amount due less freight and tax', () => {
    const { lines, outcome } = applyEmailBudgetSplits(
      [{ ...sponsorshipLine, extendedAmount: 30000 }],
      withSplits([recruitment, brand]),
      false
    );

    expect(lines).toHaveLength(1);
    expect(outcome?.review).toContain('lines total $30,000.00, not $35,000.00');
  });

  it('does not split an invoice coded from a purchase order', () => {
    const poLinked = applyEmailBudgetSplits([sponsorshipLine], withSplits([recruitment, brand]), true);
    expect(poLinked.outcome?.review).toContain('purchase order');

    const lineLinked = applyEmailBudgetSplits(
      [{ ...sponsorshipLine, purchaseOrderLineId: 'POL-1' }],
      withSplits([recruitment, brand]),
      false
    );
    expect(lineLinked.lines[0].purchaseOrderLineId).toBe('POL-1');
    expect(lineLinked.outcome?.applied).toBe(false);
  });

  it('does not split when the caller blocks it or the invoice has credit lines', () => {
    const blocked = applyEmailBudgetSplits(
      [sponsorshipLine],
      withSplits([recruitment, brand], { budgetSplitBlockedReason: 'the invoice is an all-freight bill' }),
      false
    );
    expect(blocked.outcome?.review).toContain('all-freight');

    const credit = applyEmailBudgetSplits(
      [sponsorshipLine, { ...sponsorshipLine, lineOrder: 2, extendedAmount: -100 }],
      withSplits([recruitment, brand]),
      false
    );
    expect(credit.outcome?.review).toContain('credit or discount');
  });

  it('does not split when a budget has no cost center or spend category', () => {
    const { outcome } = applyEmailBudgetSplits(
      [sponsorshipLine],
      withSplits([recruitment, { ...brand, costCenterId: null, spendCategoryReferenceId: null }]),
      false
    );

    expect(outcome?.review).toContain('no cost center or spend category was found for Brand and Marketing Budget');
  });
});

describe('applyEmailBudgetSplits with amounts that include tax', () => {
  const guestLines = (): FinalInvoiceLine[] => Array.from({ length: 66 }, (_, index) => ({
    lineOrder: index + 1,
    description: `GUEST ROOM - Transferred from Rm ${600 + index}, GUEST ${index}, 2026-10-09`,
    memo: null,
    quantity: null,
    unitCost: null,
    extendedAmount: 189,
    costCenterId: 'CC0000',
    fundId: 'FUND-General_Fund_Unrestricted',
    spendCategoryId: 'Default_OCR_Spend_Category',
    lineOfBusinessId: 'Default_Line_Of_Business',
  }));
  const broadcasting: EmailBudgetSplit = {
    label: 'SPLIT #1',
    amount: '$11,764.23',
    costCenterId: 'CC-Other_Broadcasting',
    lobReferenceId: 'LOB-Broadcasting',
    spendCategoryReferenceId: 'SC-Miscellaneous_ENG',
    companyReferenceId: '310',
  };
  const globalMedia: EmailBudgetSplit = {
    label: 'SPLIT #2 - Code like an Expense Report for Donnelly Wolf & Mallory Crosland please!',
    amount: '$1,857.51',
    costCenterId: 'CC-Global_Media',
    lobReferenceId: 'LOB-Broadcasting',
    fundReferenceId: 'FUND-General_Fund_Unrestricted',
    spendCategoryReferenceId: null,
    companyReferenceId: '410',
    companyName: 'PGA Corporation',
  };
  const carson = (budgetSplits: EmailBudgetSplit[]): EmailWorktags => ({
    budgetSplits,
    budgetSplitBaseCents: 1247400,
    budgetSplitGrossCents: 1362174,
    companyReferenceId: '310',
  });

  beforeEach(() => {
    delete process.env.FALLBACK_COST_CENTER_ID;
    delete process.env.FALLBACK_SPEND_CATEGORY_ID;
  });

  it('uses the email amounts as the line amounts when they total the amount due, and rolls the header charges in', () => {
    const { lines, outcome } = applyEmailBudgetSplits(guestLines(), carson([broadcasting, globalMedia]), false);

    expect(lines.map(line => line.extendedAmount)).toEqual([11764.23, 1857.51]);
    expect(lines.map(line => line.costCenterId)).toEqual(['CC-Other_Broadcasting', 'CC-Global_Media']);
    expect(outcome?.applied).toBe(true);
    expect(outcome?.headerChargesRolledIn).toEqual({ amountDueCents: 1362174, lineTotalCents: 1247400 });
  });

  it('sets the company only on a budget whose company differs from the invoice company', () => {
    const { lines, outcome } = applyEmailBudgetSplits(guestLines(), carson([broadcasting, globalMedia]), false);

    expect(lines.map(line => line.intercompanyAffiliateId)).toEqual([null, '410']);
    expect(outcome?.budgets.map(budget => budget.companyId)).toEqual([undefined, '410']);
  });

  it('compares each budget with the submitted header company, not with another budget', () => {
    const { lines } = applyEmailBudgetSplits(
      guestLines(),
      { ...carson([broadcasting, globalMedia]), companyReferenceId: '410' },
      false
    );

    expect(lines.map(line => line.intercompanyAffiliateId)).toEqual(['310', null]);
  });

  it('sets no company and says so when the header company is not known', () => {
    const { lines, outcome } = applyEmailBudgetSplits(
      guestLines(),
      { ...carson([broadcasting, globalMedia]), companyReferenceId: null },
      false
    );

    expect(lines.map(line => line.intercompanyAffiliateId)).toEqual([null, null]);
    expect(outcome?.review).toContain('SPLIT #1 names company 310');
    expect(outcome?.review).toContain('the invoice company could not be identified, so no company was set on its line');
  });

  it('keeps an unverified budget company off the line and flags it', () => {
    const { lines, outcome } = applyEmailBudgetSplits(
      guestLines(),
      carson([broadcasting, { ...globalMedia, companyReferenceId: null, companyName: null, companyUnverified: '410 PGA Corporation' }]),
      false
    );

    expect(lines.map(line => line.intercompanyAffiliateId)).toEqual([null, null]);
    expect(outcome?.review).toContain('SPLIT #2 - Code like an Expense Report for Donnelly Wolf & Mallory Crosland please! names company 410 PGA Corporation, but the email and the company list do not confirm it');
  });

  it('does not roll header charges in when the amounts match the line total', () => {
    const { lines, outcome } = applyEmailBudgetSplits(
      guestLines(),
      carson([{ ...broadcasting, amount: '$10,773.00' }, { ...globalMedia, amount: '$1,701.00' }]),
      false
    );

    expect(lines.map(line => line.extendedAmount)).toEqual([10773, 1701]);
    expect(outcome?.headerChargesRolledIn).toBeUndefined();
  });

  it('caps the combined description instead of listing every folio row on each budget line', () => {
    const { lines } = applyEmailBudgetSplits(guestLines(), carson([broadcasting, globalMedia]), false);

    expect(lines[0].description.length).toBeLessThan(260);
    expect(lines[0].description).toMatch(/^GUEST ROOM - Transferred from Rm 600, GUEST 0, 2026-10-09; /);
    expect(lines[0].description).toMatch(/; and \d+ more lines$/);
  });

  it('still rejects amounts that match neither the line total nor the amount due', () => {
    const { lines, outcome } = applyEmailBudgetSplits(
      guestLines(),
      carson([broadcasting, { ...globalMedia, amount: '$1,800.00' }]),
      false
    );

    expect(outcome?.applied).toBe(false);
    expect(outcome?.review).toContain('$13,564.23, not $12,474.00 before freight and tax or $13,621.74 with them');
    expect(lines).toHaveLength(66);
  });

  it('applies the split but flags a budget with no spend category', () => {
    process.env.FALLBACK_SPEND_CATEGORY_ID = 'Default_OCR_Spend_Category';
    const { lines, outcome } = applyEmailBudgetSplits(guestLines(), carson([broadcasting, globalMedia]), false);

    expect(lines[1].spendCategoryId).toBe('Default_OCR_Spend_Category');
    expect(outcome?.review).toContain('has no spend category in the email, so it is on Default_OCR_Spend_Category');
    expect(outcome?.review).not.toContain('SPLIT #1 has no spend category');
  });

  it('does not flag a budget whose company matches the invoice company', () => {
    const { outcome } = applyEmailBudgetSplits(
      guestLines(),
      carson([broadcasting, { ...globalMedia, companyReferenceId: '310', spendCategoryReferenceId: 'SC-Hotel' }]),
      false
    );

    expect(outcome?.review).toBeUndefined();
  });

  it('says the lines are on default coding when a rejected split leaves no single coding', () => {
    process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
    process.env.FALLBACK_LOB_ID = 'Default_Line_Of_Business';
    process.env.FALLBACK_SPEND_CATEGORY_ID = 'Default_OCR_Spend_Category';
    const { outcome } = applyEmailBudgetSplits(
      guestLines(),
      carson([broadcasting, { ...globalMedia, amount: '$1,800.00' }]),
      false
    );
    delete process.env.FALLBACK_LOB_ID;

    expect(outcome?.review).toContain(
      'all 66 lines are on default coding (cost center CC0000, line of business Default_Line_Of_Business, spend category Default_OCR_Spend_Category); recode before approving.'
    );
  });

  it('does not claim default coding when the email codes the whole invoice to a cost center', () => {
    process.env.FALLBACK_COST_CENTER_ID = 'CC0000';
    const { outcome } = applyEmailBudgetSplits(
      guestLines(),
      { ...carson([broadcasting, { ...globalMedia, amount: '$1,800.00' }]), costCenterId: 'CC-Shared' },
      false
    );

    expect(outcome?.review).not.toContain('default coding');
  });

  it('does not scale when the invoice has no header charges and the amounts are off', () => {
    const { outcome } = applyEmailBudgetSplits(
      guestLines(),
      { budgetSplits: [broadcasting, globalMedia], budgetSplitBaseCents: 1362174, budgetSplitGrossCents: 1362174 },
      false
    );

    expect(outcome?.applied).toBe(false);
    expect(outcome?.review).toContain('the invoice lines total $12,474.00, not $13,621.74');
  });
});

describe('buildFinalInvoiceLines with email budget splits', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FALLBACK_COST_CENTER_ID;
  });

  const mergedLine = {
    lineOrder: 1,
    description: 'PGA of America Sponsorship Package',
    memo: 'Sponsorship package',
    quantity: null,
    unitCost: null,
    extendedAmount: 35000,
    costCenterId: null,
    fundId: null,
    spendCategoryId: null,
    lineOfBusinessId: null,
    eventId: null,
    shipToAddressId: null,
    purchaseOrderLineId: null,
    hasDiscount: null,
  };

  it('codes each budget line with its cost center, spend category, and a related LOB when none was resolved', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine] } as any);
    const relatedLobLookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Recruitment', { defaultReferenceId: 'LOB-Recruitment', allowedReferenceIds: ['LOB-Recruitment'] }],
      ['CC-Brand_&_Digital_Marketing', { defaultReferenceId: 'LOB-Production_&_Advertising', allowedReferenceIds: ['LOB-Production_&_Advertising'] }],
    ]));

    const result = await buildFinalInvoiceLines(
      [{ description: 'PGA of America Sponsorship Package', quantity: null, unitCost: null, totalPrice: '$35,000', hasDiscount: null }],
      undefined,
      undefined,
      { fundId: 'FUND-General_Fund_Unrestricted', spendCategoryId: 'Default_OCR_Spend_Category' },
      {
        budgetSplitBaseCents: 3500000,
        budgetSplits: [
          { label: 'Recruitment', amount: '$15,000', costCenterId: 'CC-Recruitment', spendCategoryReferenceId: 'SC-Sponsorships' },
          { label: 'Brand', amount: '$20,000', costCenterId: 'CC-Brand_&_Digital_Marketing', spendCategoryReferenceId: 'SC-Advertising_and_Promotion' },
        ],
      },
      relatedLobLookup
    );

    expect(result.lines.map(line => ({
      amount: line.extendedAmount,
      cc: line.costCenterId,
      lob: line.lineOfBusinessId,
      sc: line.spendCategoryId,
      fund: line.fundId,
    }))).toEqual([
      { amount: 15000, cc: 'CC-Recruitment', lob: 'LOB-Recruitment', sc: 'SC-Sponsorships', fund: 'FUND-General_Fund_Unrestricted' },
      { amount: 20000, cc: 'CC-Brand_&_Digital_Marketing', lob: 'LOB-Production_&_Advertising', sc: 'SC-Advertising_and_Promotion', fund: 'FUND-General_Fund_Unrestricted' },
    ]);
    expect(result.emailBudgetSplit?.applied).toBe(true);
  });

  it('keeps a budget\'s email LOB only when its own cost center allows it', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine] } as any);
    const relatedLobLookup = jest.fn().mockResolvedValue(new Map([
      ['CC-Recruitment', { defaultReferenceId: 'LOB-Recruitment', allowedReferenceIds: ['LOB-Recruitment'] }],
      ['CC-Brand', { defaultReferenceId: 'LOB-Brand', allowedReferenceIds: ['LOB-Brand'] }],
    ]));

    const result = await buildFinalInvoiceLines(
      [{ description: 'Sponsorship', quantity: null, unitCost: null, totalPrice: '$35,000', hasDiscount: null }],
      undefined,
      undefined,
      {},
      {
        budgetSplitBaseCents: 3500000,
        budgetSplits: [
          { label: 'Recruitment', amount: '$15,000', costCenterId: 'CC-Recruitment', lobReferenceId: 'LOB-Brand' },
          { label: 'Brand', amount: '$20,000', costCenterId: 'CC-Brand', lobReferenceId: 'LOB-Brand' },
        ],
      },
      relatedLobLookup
    );

    expect(result.lines.map(line => line.lineOfBusinessId)).toEqual(['LOB-Recruitment', 'LOB-Brand']);
  });

  it('does not split an invoice that has PO lines and reports why', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [{ ...mergedLine, purchaseOrderLineId: 'POL-001', extendedAmount: 100 }] } as any);

    const result = await buildFinalInvoiceLines(
      [{ description: 'Janitorial', quantity: 1, unitCost: '100', totalPrice: '100', hasDiscount: null }],
      [poLine()],
      undefined,
      {},
      {
        budgetSplitBaseCents: 10000,
        budgetSplits: [
          { label: 'A', amount: '$40', costCenterId: 'CC-A' },
          { label: 'B', amount: '$60', costCenterId: 'CC-B' },
        ],
      }
    );

    expect(result.lines).toHaveLength(1);
    expect(result.emailBudgetSplit?.applied).toBe(false);
    expect(result.emailBudgetSplit?.review).toContain('purchase order');
  });
});

describe('isFreightOrHandlingLine', () => {
  it.each([
    'Shipping',
    'Freight',
    'Shipping & Handling',
    'Shipping and Handling',
    'Delivery',
    'Postage',
    'S&H',
    'S/H',
    'Handling',
    'Freight Charge',
    'Shipping Charges',
    'Delivery Fee',
    'Inbound Freight',
    'Ground Shipping',
    'UPS Freight',
    'FedEx Shipping',
    'USPS Postage',
    'Overnight Shipping',
    'DHL Express Freight',
    'Standard Shipping',
    '2-Day Shipping',
    'Freight In',
    'Freight Out',
    'FedEx Ground',
    'UPS Ground',
    'Priority Shipping',
    'Next Day Shipping',
    'Free Shipping',
    'Air Freight',
    'Ocean Freight',
    'Freight Surcharge',
    'FedEx Home Delivery',
    'Parcel Shipping',
    'Rush Shipping',
    'Local Delivery',
    'Deliveries',
    'FRN52118A - Freight Charge - 42,000.00 Pounds',
    'B12345 Freight 1,200 lbs',
    'ABC - Delivery Charge',
    'abc - delivery charge',
    'XYZ - Hazmat/Environmental Delivery Fee',
    'Hazardous Delivery Fee',
    'Environmental Delivery Fee',
    'Hazmat Shipping Surcharge',
  ])('treats %s as a freight/handling charge', (description) => {
    expect(isFreightOrHandlingLine(description)).toBe(true);
  });

  it.each([
    'Hazmat Fee',
    'Hazmat Surcharge',
    'Environmental Fee',
    'Environmental Surcharge',
    'XYZ - Hazmat/Environmental Fee',
    'Pickup Charge',
    'Pick Up Charge',
    'ABC - Pickup Charge',
    'Return Charge',
    'ABC - Delivery truck rental',
    'ABC - Shipping Container',
    'ABC123 - Delivery Charge',
    'Delivery Tax',
    'ABC - Delivery Tax',
    'ABC - XYZ - Delivery Charge',
    'ABCDE - Delivery Charge',
    'A - Delivery Charge',
    'Tax - Delivery Charge',
    'TAX - Freight',
    'VAT - Shipping',
    'Sales Tax - Delivery Charge',
  ])('does not treat %s as a freight/handling charge (code prefix and qualifier words need a freight word)', (description) => {
    expect(isFreightOrHandlingLine(description)).toBe(false);
  });

  it.each([
    'Shipping Container',
    'Overnight shipping boxes',
    'Freightliner parts',
    'Shipping Supplies',
    'Handling equipment',
    'Delivery truck rental',
    'Consulting Services',
    'Widgets',
    'SKU123 Shipping Supplies',
    'SKU123 Freight Charge',
    'SKU123 Freight Charge 42 lbs',
    'ITEM2024 Shipping Fee',
    'A100 Freightliner parts',
    'PRO 52118 - Linehaul - 42,000 lbs',
  ])('does not treat %s as a freight/handling charge', (description) => {
    expect(isFreightOrHandlingLine(description)).toBe(false);
  });

  it('returns false for empty descriptions', () => {
    expect(isFreightOrHandlingLine(undefined)).toBe(false);
    expect(isFreightOrHandlingLine(null)).toBe(false);
    expect(isFreightOrHandlingLine('')).toBe(false);
    expect(isFreightOrHandlingLine('   ')).toBe(false);
  });
});

describe('savedInvoiceFreightAmount', () => {
  it('reads the saved header freight, else the freight rows among the saved lines, else none', () => {
    expect(savedInvoiceFreightAmount({ Freight_Amount: '125.00' })).toBe(125);
    expect(savedInvoiceFreightAmount({ Freight_Amount: '-25.00' })).toBe(-25);
    expect(savedInvoiceFreightAmount({ Freight_Amount: '($25.00)' })).toBe(-25);
    expect(savedInvoiceFreightAmount({ Freight_Amount: { $value: '40.00' }, Invoice_Line_Replacement_Data: [{ Item_Description: 'Shipping', Extended_Amount: '15.00' }] })).toBe(15);
    expect(savedInvoiceFreightAmount({ Freight_Amount: { $value: '40.00' } })).toBe(0);
    expect(savedInvoiceFreightAmount({ Freight_Amount: 0, Invoice_Line_Replacement_Data: [{ Item_Description: 'Freight', Extended_Amount: '40.00' }] })).toBe(0);
    expect(savedInvoiceFreightAmount({ Invoice_Line_Replacement_Data: [
      { Item_Description: 'Widgets', Extended_Amount: '100.00' },
      { Item_Description: 'Shipping & Handling', Extended_Amount: '15.00' },
    ] })).toBe(15);
    expect(savedInvoiceFreightAmount({ Invoice_Line_Replacement_Data: { Item_Description: 'Widgets', Extended_Amount: '100.00' } })).toBe(0);
    expect(savedInvoiceFreightAmount(undefined)).toBe(0);
  });
});

describe('splitFreightLines', () => {
  it('separates freight lines from merchandise and sums freight amounts', () => {
    const split = splitFreightLines([
      { description: 'Consulting Services', totalPrice: '$100.00' },
      { description: 'Shipping & Handling', totalPrice: '$15.00' },
      { description: 'Widgets', unitCost: '50.00' },
    ]);

    expect(split.merchandiseLines.map(l => l.description)).toEqual([
      'Consulting Services',
      'Widgets',
    ]);
    expect(split.freightLines.map(l => l.description)).toEqual(['Shipping & Handling']);
    expect(split.freightAmountFromLines).toBe(15);
  });

  it('reads SOAP OCR description and extended amount fields', () => {
    const split = splitFreightLines([
      { Item_Description: 'Item 1', Extended_Amount: 100 },
      { Item_Description: 'Freight', Extended_Amount: '12.50' },
    ]);

    expect(split.merchandiseLines).toHaveLength(1);
    expect(split.freightLines).toHaveLength(1);
    expect(split.freightAmountFromLines).toBe(12.5);
  });

  it('returns no freight amount when no freight lines are present', () => {
    const split = splitFreightLines([
      { description: 'Widgets', extendedAmount: 100 },
    ]);

    expect(split.merchandiseLines).toHaveLength(1);
    expect(split.freightLines).toHaveLength(0);
    expect(split.freightAmountFromLines).toBeUndefined();
  });

  it('recovers freight from unitCost times quantity when totalPrice is missing', () => {
    const split = splitFreightLines([
      { description: 'Freight', quantity: 2, unitCost: 15 },
    ]);

    expect(split.freightLines).toHaveLength(1);
    expect(split.freightAmountFromLines).toBe(30);
  });

  it('recovers freight from SOAP Unit_Cost times Quantity when Extended_Amount is missing', () => {
    const split = splitFreightLines([
      { Item_Description: 'Freight', Quantity: '2', Unit_Cost: '15' },
    ]);

    expect(split.freightLines).toHaveLength(1);
    expect(split.freightAmountFromLines).toBe(30);
  });

  it('strips the MyFreightWorld carrier row (SUPIN-465729) so it is not also a merchandise line', () => {
    const split = splitFreightLines([
      { description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: null, totalPrice: '$4595.00' },
    ]);

    expect(split.merchandiseLines).toEqual([]);
    expect(split.freightAmountFromLines).toBe(4595);
  });
});

describe('reconcileSubmittedCharges', () => {
  it('drops a freight line that repeats header freight', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Freight Charge', totalPrice: '$15.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$115.00', freight: '$15.00' });

    expect(result.lines).toEqual([lines[0]]);
    expect(result.duplicateFreightLines).toEqual([lines[1]]);
    expect(result.unreconciled).toBeUndefined();
    expect(formatChargeReconciliationNotes(result)).toBe(
      '\n\nAmount check: Removed invoice line "Freight Charge" ($15.00): that amount is already on the header Freight_Amount.'
    );
  });

  it('drops the only line of an all-freight invoice only when the single-line rule is allowed', () => {
    const line = { description: 'PRO 52118 - Linehaul - 42,000 lbs', quantity: 0, unitCost: null, totalPrice: '$4595.00' };
    const charges = { amountDue: '$4,595.00', freight: '$4,595.00', tax: null };

    const allowed = reconcileSubmittedCharges([line], charges, { allowSingleLineFreight: true });
    expect(allowed.lines).toEqual([]);
    expect(allowed.duplicateFreightLines).toEqual([line]);

    const byDefault = reconcileSubmittedCharges([line], charges);
    expect(byDefault.lines).toEqual([line]);
    expect(byDefault.unreconciled).toEqual({ lineTotal: 4595, freight: 4595, tax: 0, amountDue: 4595 });
  });

  it.each(['Shipping Supplies', 'DHL Shipping Supplies', 'Shipping Container', 'FedEx branded boxes', 'Freight for order 88'])(
    'never removes %s, which the freight matcher rejects, as duplicate freight',
    (description) => {
      const lines = [{ description: 'Widgets', totalPrice: '$100.00' }, { description, totalPrice: '$15.00' }];
      const result = reconcileSubmittedCharges(lines, { amountDue: '$115.00', freight: '$15.00' });

      expect(result.lines).toBe(lines);
      expect(result.unreconciled).toBeDefined();
    }
  );

  it('reconciles a credit memo whose amount due and lines are printed negative', () => {
    const lines = [{ description: 'Returned widgets', totalPrice: '-$100.00' }];
    const result = reconcileSubmittedCharges(lines, { amountDue: '($100.00)' });

    expect(result.lines).toBe(lines);
    expect(result.unreconciled).toBeUndefined();
  });

  it('lists at most five removed lines in the amount-check note', () => {
    const taxLines = Array.from({ length: 7 }, () => ({ description: 'Sales Tax', totalPrice: '$1.00' }));
    const result = reconcileSubmittedCharges(
      [{ description: 'Widgets', totalPrice: '$100.00' }, ...taxLines],
      { amountDue: '$107.00', tax: '$7.00' }
    );

    expect(result.duplicateTaxLines).toHaveLength(7);
    expect(chargeReconciliationMessages(result)).toEqual([
      'Removed invoice line "Sales Tax" ($1.00), "Sales Tax" ($1.00), "Sales Tax" ($1.00), "Sales Tax" ($1.00), "Sales Tax" ($1.00) and 2 more: that amount is already on the header Tax_Amount.',
    ]);
  });

  it('counts a row printed as "Included" as zero instead of skipping the check', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Setup', totalPrice: 'Included' },
      { description: 'Freight Charge', totalPrice: '$15.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$115.00', freight: '$15.00' });

    expect(result.lines).toEqual([lines[0], lines[1]]);
    expect(result.duplicateFreightLines).toEqual([lines[2]]);
  });

  it('flags header charges that do not match the amount due when no lines remain, if asked to', () => {
    expect(reconcileSubmittedCharges([], { amountDue: '$500.00', freight: '$50.00' }).unreconciled).toBeUndefined();
    expect(reconcileSubmittedCharges([], { amountDue: '$500.00', freight: '$50.00' }, { checkWithoutLines: true }).unreconciled)
      .toEqual({ lineTotal: 0, freight: 50, tax: 0, amountDue: 500 });
  });

  it.each(['10.00-', '\u2212$10.00'])('reads %s as a credit', (printed) => {
    const lines = [{ description: 'Widgets', totalPrice: '$100.00' }, { description: 'Credit', totalPrice: printed }];
    expect(reconcileSubmittedCharges(lines, { amountDue: '$90.00' }).unreconciled).toBeUndefined();
  });

  it('reads the credit sign from a unit cost when no line total is printed', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Credit', quantity: 1, unitCost: '-$10.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$90.00' });

    expect(result.unreconciled).toBeUndefined();
  });

  it('keeps header-only freight when lines + freight + tax already equal the amount due', () => {
    const lines = [{ description: 'Widgets', totalPrice: '$100.00' }];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$121.00', freight: '$15.00', tax: '$6.00' });

    expect(result.lines).toBe(lines);
    expect(result.duplicateFreightLines).toEqual([]);
    expect(result.unreconciled).toBeUndefined();
    expect(chargeReconciliationMessages(result)).toEqual([]);
  });

  it('reports totals and keeps every line when the extra amount cannot be tied to a charge line', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$4,595.00' },
      { description: 'Gadgets', totalPrice: '$100.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$4,695.00', freight: '$4,595.00' });

    expect(result.lines).toBe(lines);
    expect(result.unreconciled).toEqual({ lineTotal: 4695, freight: 4595, tax: 0, amountDue: 4695 });
    expect(chargeReconciliationMessages(result)).toEqual([
      'Lines $4,695.00 + freight $4,595.00 + tax $0.00 = $9,290.00, but the amount due is $4,695.00. Review lines and header charges.',
    ]);
  });

  it('does not collapse a single goods line into tax', () => {
    const lines = [{ description: 'Widgets', totalPrice: '$6.00' }];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$6.00', tax: '$6.00' });

    expect(result.lines).toBe(lines);
    expect(result.unreconciled).toEqual({ lineTotal: 6, freight: 0, tax: 6, amountDue: 6 });
  });

  it.each(['Sales Tax 6%', 'VAT 20.00%', 'Tax 0.0825'])('drops the rate-printed tax row %s that repeats header tax', (description) => {
    const lines = [{ description: 'Widgets', totalPrice: '$100.00' }, { description, totalPrice: '$6.00' }];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$106.00', tax: '$6.00' });

    expect(result.duplicateTaxLines).toEqual([lines[1]]);
  });

  it('drops a sales tax line that repeats header tax', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Sales Tax', totalPrice: '$6.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$106.00', tax: '$6.00' });

    expect(result.lines).toEqual([lines[0]]);
    expect(result.duplicateTaxLines).toEqual([lines[1]]);
  });

  it('drops both freight and tax lines when both repeat header charges', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Freight Charge', totalPrice: '$15.00' },
      { description: 'State Sales Tax', totalPrice: '$6.00' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$121.00', freight: '$15.00', tax: '$6.00' });

    expect(result.lines).toEqual([lines[0]]);
    expect(result.duplicateFreightLines).toEqual([lines[1]]);
    expect(result.duplicateTaxLines).toEqual([lines[2]]);
  });

  it('counts printed credits as negative', () => {
    const lines = [
      { description: 'Widgets', totalPrice: '$100.00' },
      { description: 'Credit', totalPrice: '-$10.00' },
      { description: 'Return', totalPrice: '($5.00)' },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: '$100.00', freight: '$15.00' });

    expect(result.lines).toBe(lines);
    expect(result.unreconciled).toBeUndefined();
  });

  it('reads SOAP-shaped final lines and numeric header amounts', () => {
    const lines = [
      { description: 'Consulting', extendedAmount: 100 },
      { description: 'Shipping Charge', extendedAmount: 15 },
    ];
    const result = reconcileSubmittedCharges(lines, { amountDue: 115, freight: 15, tax: 0 });

    expect(result.lines).toEqual([lines[0]]);
  });

  it.each([
    ['no amount due', [{ description: 'Widgets', totalPrice: '$100.00' }], { freight: '$15.00' }],
    ['no lines', [], { amountDue: '$15.00', freight: '$15.00' }],
    ['a line without an amount', [{ description: 'Widgets' }], { amountDue: '$15.00', freight: '$15.00' }],
  ])('skips the check with %s', (_label, lines, charges) => {
    const result = reconcileSubmittedCharges(lines as Array<{ description: string; totalPrice?: string }>, charges);

    expect(result.lines).toBe(lines);
    expect(result.unreconciled).toBeUndefined();
  });
});

describe('restoreClearedFreightFromRows', () => {
  const lines = [{ description: 'Radio', totalPrice: '$100.00' }, { description: 'Freight', totalPrice: '$25.00' }];

  it('puts the freight rows on the header when a printed zero freight would lose them', () => {
    expect(restoreClearedFreightFromRows(lines, { amountDue: '$125.00', freightCleared: true })).toEqual({
      freight: '25',
      message: 'Header freight printed as zero, but the freight rows ($25.00) make up the rest of the amount due, so they count as the invoice freight.',
    });
  });

  it.each([
    ['the header freight was not cleared', { amountDue: '$125.00', freightCleared: false }],
    ['the rows do not close the gap to the amount due', { amountDue: '$100.00', freightCleared: true }],
    ['there is no amount due', { freightCleared: true }],
  ])('leaves a cleared freight alone when %s', (_label, charges) => {
    expect(restoreClearedFreightFromRows(lines, charges)).toEqual({});
  });

  it('counts tax when checking the amount due', () => {
    expect(restoreClearedFreightFromRows(lines, { amountDue: '$131.00', tax: '$6.00', freightCleared: true }).freight).toBe('25');
  });

  it('does not contradict the all-freight sentence on a carrier bill', () => {
    const carrierLines = [{ description: 'Freight Charge', totalPrice: '$4,595.00' }];
    const restored = restoreClearedFreightFromRows(carrierLines, { amountDue: '$4,595.00', freightCleared: true });
    expect(restored.freight).toBe('4595');

    const prepared = prepareInvoiceCharges(carrierLines, { amountDue: '$4,595.00', freight: restored.freight }, {
      allowFreightAsLines: true,
      removeDuplicates: true,
    });
    expect(prepared.freightAsLines).toBe(true);
    const notes = [restored.message!, ...chargeReconciliationMessages(prepared.reconciliation)];
    expect(notes).toEqual([
      'Header freight printed as zero, but the freight rows ($4,595.00) make up the rest of the amount due, so they count as the invoice freight.',
      expect.stringContaining('header Freight_Amount is not set'),
    ]);
    expect(notes.filter(note => note.includes('submitted as header Freight_Amount'))).toEqual([]);
  });
});

describe('mergeAmountCheckMessages', () => {
  it('drops the freight-as-line sentence when submit fell back to header freight', () => {
    const extraction = [
      'All-freight invoice: freight $15.00 submitted as an invoice line so it carries the line coding; header Freight_Amount is not set.',
      'Removed invoice line "Sales Tax" ($1.00): that amount is already on the header Tax_Amount.',
    ];
    expect(mergeAmountCheckMessages(extraction, [FREIGHT_HEADER_FALLBACK_MESSAGE])).toEqual([
      extraction[1],
      FREIGHT_HEADER_FALLBACK_MESSAGE,
    ]);
    expect(mergeAmountCheckMessages(extraction, [])).toEqual(extraction);
  });
});

describe('prepareInvoiceCharges', () => {
  const ON = { allowFreightAsLines: true, removeDuplicates: true };
  const prepare = (
    lines: Parameters<typeof prepareInvoiceCharges>[0],
    charges: Parameters<typeof prepareInvoiceCharges>[1],
    options: Parameters<typeof prepareInvoiceCharges>[2] = ON
  ) => prepareInvoiceCharges(lines, charges, options);

  it('keeps a single goods line equal to a misread header freight and says so plainly', () => {
    const golfBalls = { description: 'Golf balls', totalPrice: '100.00' };
    const prepared = prepare([golfBalls], { amountDue: '100.00', freight: '100.00' });

    expect(prepared.freightAsLines).toBe(true);
    expect(prepared.lines).toEqual([golfBalls]);
    expect(chargeReconciliationMessages(prepared.reconciliation)).toEqual([
      'Header freight equals the only line ($100.00), so header Freight_Amount is not set. Check the extracted freight.',
    ]);
  });

  it('keeps freight on the header and every line when both behaviors are off (annotate-only enrichment)', () => {
    const lines = [{ description: 'Widgets', totalPrice: '$100.00' }, { description: 'Sales Tax', totalPrice: '$6.00' }];
    const prepared = prepare(lines, { amountDue: '$106.00', tax: '$6.00' }, { allowFreightAsLines: false, removeDuplicates: false });

    expect(prepared.lines).toEqual(lines);
    expect(prepared.reconciliation.duplicateTaxLines).toEqual([]);

    const freightOnly = prepare([{ description: 'Shipping', totalPrice: '$15.00' }], { amountDue: '$15.00', freight: '$15.00' }, { allowFreightAsLines: false, removeDuplicates: false });
    expect(freightOnly.freightAsLines).toBe(false);
    expect(freightOnly.freightAmount).toBe('$15.00');
  });

  const allFreightNote = (amount: string) =>
    `All-freight invoice: freight ${amount} submitted as an invoice line so it carries the line coding; header Freight_Amount is not set.`;

  it('submits the MyFreightWorld carrier row (SUPIN-465729) as the line with no header freight', () => {
    const carrier = { description: 'FRN52118A - Freight Charge - 42,000.00 Pounds', quantity: 0, unitCost: null, totalPrice: '$4595.00', hasDiscount: null };
    const prepared = prepare([carrier], { amountDue: '$4,595.00', freight: '$4,595.00' });

    expect(prepared.freightAsLines).toBe(true);
    expect(prepared.lines).toEqual([carrier]);
    expect(prepared.freightAmount).toBe('$4,595.00');
    expect(chargeReconciliationMessages(prepared.reconciliation)).toEqual([allFreightNote('$4,595.00')]);
  });

  it('keeps an unrecognized single carrier line as the freight line instead of removing it', () => {
    const linehaul = { description: 'PRO 52118 - Linehaul - 42,000 lbs', totalPrice: '$4595.00' };
    const prepared = prepare([linehaul], { amountDue: '$4,595.00', freight: '$4,595.00' });

    expect(prepared.freightAsLines).toBe(true);
    expect(prepared.lines).toEqual([linehaul]);
    expect(prepared.reconciliation.duplicateFreightLines).toEqual([]);
  });

  it('synthesizes one freight line when freight was only extracted as the header amount', () => {
    const prepared = prepare([], { amountDue: '$4,595.00', freight: '$4,595.00' });

    expect(prepared.freightAsLines).toBe(true);
    expect(prepared.lines).toEqual([
      { description: 'Freight', quantity: null, unitCost: null, totalPrice: '4595', hasDiscount: null },
    ]);
  });

  it('uses the header freight amount when the freight rows do not add up to it', () => {
    const prepared = prepare(
      [{ description: 'Shipping', totalPrice: '$10.00' }, { description: 'Handling', totalPrice: '$3.00' }],
      { amountDue: '$15.00', freight: '$15.00' }
    );

    expect(prepared.lines).toEqual([
      { description: 'Shipping', quantity: null, unitCost: null, totalPrice: '15', hasDiscount: null },
    ]);
  });

  it('uses the header freight it is given and does not refill it from freight rows', () => {
    const shipping = { description: 'Shipping', totalPrice: '$15.00' };
    // resolveHeaderChargeAmounts leaves a withheld ('n/a') or cleared freight out; it stays out here.
    const prepared = prepare([shipping], { amountDue: '$15.00' });

    expect(prepared.freightAsLines).toBe(false);
    expect(prepared.freightAmount).toBeUndefined();
    expect(prepared.lines).toEqual([]);
  });

  it('treats freight plus tax as the whole invoice', () => {
    const shipping = { description: 'Shipping', totalPrice: '$15.00' };
    const prepared = prepare([shipping], { amountDue: '$16.00', freight: '$15.00', tax: '$1.00' });

    expect(prepared.freightAsLines).toBe(true);
    expect(prepared.lines).toEqual([shipping]);
  });

  it('keeps header freight on a mixed invoice', () => {
    const widgets = { description: 'Widgets', totalPrice: '$100.00' };
    const prepared = prepare(
      [widgets, { description: 'Shipping', totalPrice: '$15.00' }],
      { amountDue: '$115.00', freight: '15' }
    );

    expect(prepared.freightAsLines).toBe(false);
    expect(prepared.lines).toEqual([widgets]);
    expect(prepared.freightAmount).toBe('15');
  });

  it('keeps header freight when the amount due also covers goods that were not extracted', () => {
    const prepared = prepare(
      [{ description: 'Shipping', totalPrice: '$15.00' }],
      { amountDue: '$115.00', freight: '$15.00' }
    );

    expect(prepared.freightAsLines).toBe(false);
    expect(prepared.lines).toEqual([]);
    expect(prepared.freightAmount).toBe('$15.00');
  });

  it('flags header freight that disagrees with the amount due when no lines were extracted', () => {
    expect(extractedChargeCheck([], { amountDue: '$500.00', freight: '$50.00' })).toEqual([
      'Lines $0.00 + freight $50.00 + tax $0.00 = $50.00, but the amount due is $500.00. Review lines and header charges.',
    ]);
    expect(extractedChargeCheck([], { amountDue: '$500.00' })).toEqual([]);
  });

  it('does not flag a credit memo whose freight row is also a credit', () => {
    expect(extractedChargeCheck(
      [{ description: 'Widget', totalPrice: '-$100.00' }, { description: 'Freight', totalPrice: '-$10.00' }],
      // resolveHeaderChargeAmounts fills a blank header from the signed freight-row sum.
      { amountDue: '-$110.00', freight: '-10' }
    )).toEqual([]);
  });

  it('does not turn a credit into a freight line', () => {
    const prepared = prepare([], { amountDue: '-$15.00', freight: '-$15.00' });

    expect(prepared.freightAsLines).toBe(false);
    expect(prepared.freightAmount).toBe('-$15.00');
  });

  it.each([
    ['freight as lines is not allowed', { amountDue: '$15.00', freight: '$15.00' }, { allowFreightAsLines: false, removeDuplicates: false }],
    ['the amount due is missing', { freight: '$15.00' }, undefined],
  ])('keeps header freight when %s', (_label, charges, options) => {
    const prepared = prepare([{ description: 'Shipping', totalPrice: '$15.00' }], charges, options);

    expect(prepared.freightAsLines).toBe(false);
    expect(prepared.freightAmount).toBe('$15.00');
  });
});

describe('resolveInvoiceLineQuantityDisplayed', () => {
  it('returns explicit true or false from the model when lines lack quantity', () => {
    expect(resolveInvoiceLineQuantityDisplayed(true, [])).toBe(true);
    expect(resolveInvoiceLineQuantityDisplayed(false, [{ description: 'A', quantity: null, totalPrice: '10' }])).toBe(false);
  });

  it('treats the document as quantity-displayed when any extracted line has quantity', () => {
    const lines = [{ description: 'Widgets', quantity: 2, totalPrice: '100.00' }];
    expect(resolveInvoiceLineQuantityDisplayed(false, lines)).toBe(true);
    expect(resolveInvoiceLineQuantityDisplayed(undefined, lines)).toBe(true);
  });

  it('keeps explicit true when every line lacks quantity but has amounts', () => {
    const lines = [
      { description: 'Service A', quantity: null, totalPrice: '100.00' },
      { description: 'Service B', quantity: null, unitCost: '50.00' },
    ];
    expect(resolveInvoiceLineQuantityDisplayed(true, lines)).toBe(true);
  });

  it('infers false when every line lacks quantity but has amounts', () => {
    const lines = [
      { description: 'Service A', quantity: null, totalPrice: '100.00' },
      { description: 'Service B', quantity: null, unitCost: '50.00' },
    ];
    expect(resolveInvoiceLineQuantityDisplayed(undefined, lines)).toBe(false);
  });

  it('defaults to true when the model omits the flag and any line has quantity', () => {
    const lines = [{ description: 'Widgets', quantity: 2, totalPrice: '100.00' }];
    expect(resolveInvoiceLineQuantityDisplayed(undefined, lines)).toBe(true);
  });

});

describe('applyMissingQuantityColumnLines', () => {
  it('sets quantity and unit cost to zero and keeps extended amount', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: null, unitCost: 50, extendedAmount: 250 }];
    const result = applyMissingQuantityColumnLines(lines, false);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 250 });
  });

  it('does not change lines when quantity is displayed on the document', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 }];
    const result = applyMissingQuantityColumnLines(lines, true);
    expect(result).toEqual(lines);
  });

  it('leaves discount lines unchanged', () => {
    const lines = [{ lineOrder: 1, description: 'Discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -25 }];
    const result = applyMissingQuantityColumnLines(lines, false);
    expect(result[0]).toMatchObject({ hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -25 });
  });

  it('treats a positive line flagged hasDiscount as merchandise', () => {
    const lines = [{ lineOrder: 1, description: 'Discounted widgets', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: 90 }];
    const result = applyMissingQuantityColumnLines(lines, false);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 90 });
  });

  it('copies unit cost onto extended amount when extended amount is missing', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: null, unitCost: 250, extendedAmount: null }];
    const result = applyMissingQuantityColumnLines(lines, false);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 250 });
  });
});

describe('alignSupplierInvoiceLineAmounts', () => {
  it('keeps matching quantity, unit cost, and extended amount', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 }];
    expect(alignSupplierInvoiceLineAmounts(lines)).toEqual(lines);
  });

  it('does not invent extended amount when unit cost is present and extended is missing', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: null }];
    expect(alignSupplierInvoiceLineAmounts(lines)).toEqual(lines);
  });

  it('submits amount-only when unit cost is missing and extended amount is present', () => {
    const lines = [{ lineOrder: 1, description: 'Sintra Signs', quantity: 37, unitCost: null, extendedAmount: 1105.49 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1105.49 });
  });

  it('submits amount-only when quantity times unit cost does not equal extended amount', () => {
    const lines = [{ lineOrder: 1, description: 'Sintra Signs', quantity: 37, unitCost: 29.88, extendedAmount: 1105.49 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1105.49 });
  });

  it('uses SOAP quantity 1 when quantity is null and product does not match extended amount', () => {
    const lines = [{ lineOrder: 1, description: 'Service', quantity: null, unitCost: 50, extendedAmount: 250 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 250 });
  });

  it('leaves discount lines unchanged', () => {
    const lines = [{ lineOrder: 1, description: 'Discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -25 }];
    expect(alignSupplierInvoiceLineAmounts(lines)).toEqual(lines);
  });

  it('submits the net unit cost and keeps quantity on a PO-linked line priced before a discount', () => {
    const lines = [{ lineOrder: 1, description: 'Titl Pro V1 Cstm', hasDiscount: true, quantity: 45, unitCost: 46.5, extendedAmount: 1966.95, purchaseOrderLineId: 'POL-001' }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 45, unitCost: 43.71, extendedAmount: 1966.95, purchaseOrderLineId: 'POL-001' });
  });

  it('uses four decimal precision for PO-linked discount lines that do not divide to cents', () => {
    const lines = [{ lineOrder: 1, description: 'Sintra Signs', hasDiscount: true, quantity: 7, unitCost: 29.88, extendedAmount: 188.24, purchaseOrderLineId: 'POL-001' }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 7, unitCost: 26.8914, extendedAmount: 188.24, purchaseOrderLineId: 'POL-001' });
  });

  it('submits amount-only for the same line when it is not linked to a PO line', () => {
    const lines = [{ lineOrder: 1, description: 'Titl Pro V1 Cstm', hasDiscount: true, quantity: 45, unitCost: 46.5, extendedAmount: 1966.95 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1966.95 });
  });

  it('submits amount-only on a non-discount PO-linked line whose qty times unit does not match the total', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', quantity: 10, unitCost: 5, extendedAmount: 100, purchaseOrderLineId: 'POL-001' }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 100 });
  });

  it('submits amount-only on a PO-linked discount line when the net price is not lower', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', hasDiscount: true, quantity: 10, unitCost: 5, extendedAmount: 100, purchaseOrderLineId: 'POL-001' }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 100 });
  });

  it('leaves already amount-only lines unchanged', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: 0, unitCost: 0, extendedAmount: 1250 }];
    expect(alignSupplierInvoiceLineAmounts(lines)).toEqual(lines);
  });

  it('rounds a back-computed unit cost to six decimals and keeps quantity and the line total', () => {
    const lines = [{ lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.9488753, extendedAmount: 5500, purchaseOrderLineId: 'POL-001' }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500, purchaseOrderLineId: 'POL-001' });
  });

  it('rounds quantity to two decimals and submits amount-only when the rounded product misses the total', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting hours', quantity: 1.125, unitCost: 200, extendedAmount: 225 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 225 });
  });

  it('submits amount-only when six-decimal rounding no longer reproduces the total on a very large quantity', () => {
    const lines = [{ lineOrder: 1, description: 'Envelopes', quantity: 2000000, unitCost: 0.0123456789, extendedAmount: 24691.36 }];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 24691.36 });
  });

  it('rounds unit cost on lines without an extended amount and records the unrounded total', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: 2, unitCost: 10.12345678, extendedAmount: null }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0]).toMatchObject({ quantity: 2, unitCost: 10.123457, extendedAmount: 20.25 });
  });

  it.each([
    [{ hasDiscount: null, unitCost: 10, extendedAmount: -20 }, true],
    [{ hasDiscount: null, unitCost: -10, extendedAmount: 20 }, false],
    [{ hasDiscount: null, unitCost: -10, extendedAmount: null }, true],
    [{ hasDiscount: true, unitCost: 10, extendedAmount: 20 }, false],
  ])('classifies a line by its extended amount, else its unit cost (%o)', (line, expected) => {
    expect(isDiscountLine(line)).toBe(expected);
  });

  it('records the quantity total on a credit with no discount marker and no extended amount', () => {
    const lines = [
      { lineOrder: 1, description: 'Credit for returned units', hasDiscount: null, quantity: 2, unitCost: -10, extendedAmount: null },
      { lineOrder: 2, description: 'Discount', hasDiscount: true, quantity: null, unitCost: -50, extendedAmount: null },
    ];
    const result = alignSupplierInvoiceLineAmounts(lines);
    expect(result[0]).toMatchObject({ quantity: 2, unitCost: -10, extendedAmount: -20 });
    expect(result[1].extendedAmount).toBeNull();
  });

  it('keeps the total of a line with no extended amount when rounding the quantity would move it', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: 2.555, unitCost: 1000, extendedAmount: null }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 2555 });
  });

  it('leaves a line with no extended amount untouched when nothing needs rounding', () => {
    const lines = [{ lineOrder: 1, description: 'Consulting', quantity: 3, unitCost: 12.5, extendedAmount: null }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0]).toEqual(lines[0]);
  });

  it('keeps a three-decimal extended amount as printed', () => {
    const lines = [{ lineOrder: 1, description: 'Fuel', quantity: 0, unitCost: 0, extendedAmount: 10.005 }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0].extendedAmount).toBe(10.005);
  });

  it('rounds half-cent boundaries on the decimal value in both signs', () => {
    const lines = [
      { lineOrder: 1, description: 'Item', quantity: 1, unitCost: 1.0049999, extendedAmount: 1.0045 },
      { lineOrder: 2, description: 'Item', quantity: 1, unitCost: 1.0000005, extendedAmount: null },
      { lineOrder: 3, description: 'Credit', quantity: 1, unitCost: -12.3455, extendedAmount: -12.3455 },
    ];
    const [first, second, third] = alignSupplierInvoiceLineAmounts(lines);
    expect(first).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1 });
    expect(second).toMatchObject({ quantity: 1, unitCost: 1.000001, extendedAmount: 1 });
    expect(third).toMatchObject({ quantity: 1, unitCost: -12.3455, extendedAmount: -12.35 });
    expect(lineTotalMismatchNote(
      [{ lineOrder: 1, description: 'Item', quantity: 0, unitCost: 0, extendedAmount: 1.005 }],
      { amountDue: '$1.01' }
    )).toBeUndefined();
  });

  it('rounds an extended amount past three decimals to cents so its cent total holds', () => {
    const lines = [{ lineOrder: 1, description: 'Item', quantity: 0, unitCost: 0, extendedAmount: 1.0049 }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0].extendedAmount).toBe(1);
  });

  it('rounds the extended amount on amount-only lines derived from a long unit cost to cents', () => {
    const lines = applyMissingQuantityColumnLines(
      [{ lineOrder: 1, description: 'Retainer', quantity: null, unitCost: 224.9488753, extendedAmount: null }],
      false
    );
    expect(alignSupplierInvoiceLineAmounts(lines)[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 224.95 });
  });
});

describe('lineTotalMismatchNote', () => {
  const consultant = { lineOrder: 1, description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: 224.948875, extendedAmount: 5500 };
  const monthly = { lineOrder: 2, description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: 5500, extendedAmount: 5500 };

  it('flags lines that total twice the amount due', () => {
    expect(lineTotalMismatchNote([consultant, monthly], { amountDue: '$5,500.00', taxAmount: '$0.00' })).toBe(
      'Invoice lines total $11,000.00, but the amount due $5,500.00 less freight $0.00 and tax $0.00 is $5,500.00. Check for a duplicated or summary line, or a payment, credit, or discount applied outside the lines, before approving.'
    );
  });

  it('accepts lines that match the amount due', () => {
    expect(lineTotalMismatchNote([consultant], { amountDue: '$5,500.00', taxAmount: '$0.00' })).toBeUndefined();
  });

  it('subtracts freight and tax from the amount due', () => {
    const line = { lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: 100 };
    expect(lineTotalMismatchNote([line], { amountDue: '$118.25', freightAmount: '$10.00', taxAmount: '$8.25' })).toBeUndefined();
    expect(lineTotalMismatchNote([line], { amountDue: '$118.25', freightAmount: '$10.00' })).toContain('is $108.25');
  });

  it('nets discount lines and amount-only lines', () => {
    const lines = [
      { lineOrder: 1, description: 'Consulting', quantity: 0, unitCost: 0, extendedAmount: 1250 },
      { lineOrder: 2, description: 'Discount', hasDiscount: true, quantity: null, unitCost: null, extendedAmount: -250 },
    ];
    expect(lineTotalMismatchNote(lines, { amountDue: '1,000.00' })).toBeUndefined();
  });

  it('uses quantity times unit cost when a line has no extended amount', () => {
    const line = { lineOrder: 1, description: 'Widgets', quantity: 3, unitCost: 33.34, extendedAmount: null };
    expect(lineTotalMismatchNote([line], { amountDue: '$100.02' })).toBeUndefined();
    expect(lineTotalMismatchNote([line], { amountDue: '$100.00' })).toContain('Invoice lines total $100.02');
  });

  it('skips the check without an amount due, lines, or a line amount', () => {
    expect(lineTotalMismatchNote([consultant, monthly], {})).toBeUndefined();
    expect(lineTotalMismatchNote([], { amountDue: '$5,500.00' })).toBeUndefined();
    expect(lineTotalMismatchNote(
      [{ lineOrder: 1, description: 'Retainer', quantity: 1, unitCost: null, extendedAmount: null }],
      { amountDue: '$5,500.00' }
    )).toBeUndefined();
  });

  it('skips the check when a freight row has no amount or only freight rows remain', () => {
    const widgets = { lineOrder: 1, description: 'Widgets', quantity: 1, unitCost: 100, extendedAmount: 100 };
    const shipping = { lineOrder: 2, description: 'Shipping', quantity: null, unitCost: null, extendedAmount: null };
    expect(lineTotalMismatchNote([widgets, shipping], { amountDue: '$110.00' })).toBeUndefined();
    expect(lineTotalMismatchNote(
      [{ lineOrder: 1, description: 'Shipping', quantity: 1, unitCost: 15, extendedAmount: 15 }],
      { amountDue: '$110.00' }
    )).toBeUndefined();
  });

  it('asks about a missing line or charge when the lines fall short', () => {
    expect(lineTotalMismatchNote([consultant], { amountDue: '$6,000.00' })).toBe(
      'Invoice lines total $5,500.00, but the amount due $6,000.00 less freight $0.00 and tax $0.00 is $6,000.00. Check for a missing line or charge before approving.'
    );
  });

  it.each([
    ['a negative amount due', { amountDue: '-$50.00' }],
    ['a parenthesized credit', { amountDue: '$(1,000.00)' }],
    ['a malformed amount due', { amountDue: '1.234,56' }],
    ['an unreadable freight amount', { amountDue: '$5,600.00', freightAmount: 'N/A' }],
    ['an unreadable freight amount over a Workday freight', { amountDue: '$5,515.00', freightAmount: 'N/A', currentFreightAmount: '15.00' }],
    ['an unreadable tax amount', { amountDue: '$5,600.00', taxAmount: '12.3.4' }],
    ['an unreadable Workday tax amount', { amountDue: '$5,600.00', currentTaxAmount: { value: 100 } }],
  ])('skips the check for %s', (_label, charges) => {
    expect(lineTotalMismatchNote([consultant], charges)).toBeUndefined();
  });

  it('uses the Workday invoice freight and tax when none was extracted, as the builder does', () => {
    const charges = { amountDue: '$5,620.00', currentFreightAmount: '15.00', currentTaxAmount: 105 };
    expect(lineTotalMismatchNote([consultant], charges)).toBeUndefined();
    expect(lineTotalMismatchNote([consultant], { ...charges, freightAmount: '$20.00' })).toContain('less freight $20.00 and tax $105.00');
    expect(lineTotalMismatchNote([consultant], { ...charges, taxCleared: true })).toContain('less freight $15.00 and tax $0.00');
  });

  it.each([1.005, '1.005'])('rounds a Workday tax of %p to the same cent whether it is a number or a string', currentTaxAmount => {
    expect(lineTotalMismatchNote([consultant], { amountDue: '$5,501.01', currentTaxAmount })).toBeUndefined();
  });

  it('moves freight-described lines to freight when no header freight is set', () => {
    const shipping = { lineOrder: 2, description: 'Shipping', quantity: 1, unitCost: 10, extendedAmount: 10 };
    expect(lineTotalMismatchNote([consultant, shipping], { amountDue: '$5,510.00' })).toBeUndefined();
    expect(lineTotalMismatchNote([consultant, shipping], { amountDue: '$5,510.00', freightAmount: '$10.00' })).toBeUndefined();
  });

  it('counts a discount line once at its unit cost, as the builder submits it', () => {
    const discount = { lineOrder: 2, description: 'Discount', hasDiscount: true, quantity: 2, unitCost: -5, extendedAmount: null };
    expect(lineTotalMismatchNote([consultant, discount], { amountDue: '$5,495.00' })).toBeUndefined();
  });
});

describe('removeRepeatedLineTables', () => {
  const consultant = { description: 'PSO-RISK-ADVISORY - Consultant', quantity: 24.45, unitCost: '$224.9488753', totalPrice: '$5,500.00', tableNumber: 1 };
  const monthly = { description: "PSO-RISK-ADVISORY - Sep'26 - 5,500 per month", quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', tableNumber: 2 };
  const levelBlueCharges = { amountDue: '$5,500.00', taxAmount: '$0.00' };
  const levelBluePoLines = [
    poLine({ lineOrder: 1, purchaseOrderLineId: 'ORDER_SERVICE_LINE-3-29580', extendedAmount: 5500, startDate: '2026-09-01', endDate: '2026-09-30', availableForInvoicing: true }),
    poLine({ lineOrder: 2, purchaseOrderLineId: 'ORDER_SERVICE_LINE-3-29577', extendedAmount: 5500, startDate: '2026-10-01', endDate: '2026-10-31', availableForInvoicing: true }),
  ];

  it('keeps the LevelBlue Sep\'26 summary row because it matches the open September PO line', () => {
    const result = removeRepeatedLineTables([consultant, monthly], levelBlueCharges, levelBluePoLines);
    expect(result.lines).toEqual([monthly]);
    expect(result.removed).toEqual([consultant]);
    expect(result.keptTable).toBe(2);
    expect(result.keepReason).toBe('purchase_order');
    expect(result.note).toBe(
      'Removed line "PSO-RISK-ADVISORY - Consultant" ($5,500.00) because table 1 repeats the charges in table 2: each table totals $5,500.00, the amount due less freight and tax. Kept table 2 because its lines match open PO lines by amount and service period.'
    );
  });

  it('keeps the row that states its service period when there are no PO lines', () => {
    const result = removeRepeatedLineTables([consultant, monthly], levelBlueCharges);
    expect(result.lines).toEqual([monthly]);
    expect(result.keepReason).toBe('service_period');
  });

  it('prefers a table matching an open PO line over one that only states a period', () => {
    const halves = [
      { description: 'Risk advisory September 2026 - part 1', quantity: null, unitCost: null, totalPrice: '2,750.00', tableNumber: 1 },
      { description: 'Risk advisory September 2026 - part 2', quantity: null, unitCost: null, totalPrice: '2,750.00', tableNumber: 1 },
    ];
    const september = { ...monthly, tableNumber: 2 };
    const result = removeRepeatedLineTables([...halves, september], levelBlueCharges, levelBluePoLines);
    expect(result.lines).toEqual([september]);
    expect(result.keepReason).toBe('purchase_order');
  });

  it('ignores consumed PO lines and PO lines for another month', () => {
    const consumed = levelBluePoLines.map(line => ({ ...line, availableForInvoicing: false }));
    expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, consumed).keepReason).toBe('service_period');
    const otherAmount = levelBluePoLines.map(line => ({ ...line, extendedAmount: 6000 }));
    expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, otherAmount).keepReason).toBe('service_period');
  });

  it('keeps the table whose quantity times a printed unit cost reproduces the total when neither states a period', () => {
    const summary = { description: 'Risk advisory retainer', quantity: 1, unitCost: '5,500.00', totalPrice: '5,500.00', tableNumber: 2 };
    const result = removeRepeatedLineTables([consultant, summary], levelBlueCharges);
    expect(result.lines).toEqual([summary]);
    expect(result.keepReason).toBe('unit_cost');
  });

  it('removes nothing when nothing tells the tables apart', () => {
    const first = { description: 'Risk advisory', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 1 };
    const second = { ...first, description: 'Risk advisory total', tableNumber: 2 };
    expect(removeRepeatedLineTables([first, second], levelBlueCharges)).toEqual({ lines: [first, second], removed: [] });
  });

  it('removes nothing when two real same-month charges look like a repeat because the amount due was misread', () => {
    const lines = [
      { description: "Account 1001 - Hosting - Sep'26", quantity: null, unitCost: null, totalPrice: '500.00', tableNumber: 1 },
      { description: "Account 1002 - Hosting - Sep'26", quantity: null, unitCost: null, totalPrice: '500.00', tableNumber: 2 },
    ];
    expect(removeRepeatedLineTables(lines, { amountDue: '$500.00' })).toEqual({ lines, removed: [] });
  });

  it('removes nothing from a valid multi-line invoice, including two equal charges in one table', () => {
    const lines = [
      { description: 'Router', quantity: 1, unitCost: '250.00', totalPrice: '250.00', tableNumber: 1 },
      { description: 'Router', quantity: 1, unitCost: '250.00', totalPrice: '250.00', tableNumber: 1 },
      { description: 'Install', quantity: 2, unitCost: '50.00', totalPrice: '100.00', tableNumber: 1 },
    ];
    const result = removeRepeatedLineTables(lines, { amountDue: '$600.00' });
    expect(result).toEqual({ lines, removed: [] });
  });

  it('removes nothing when lines from two tables add up to the amount due', () => {
    const lines = [
      { description: 'Hardware', quantity: 1, unitCost: '400.00', totalPrice: '400.00', tableNumber: 1 },
      { description: 'Services', quantity: 1, unitCost: '200.00', totalPrice: '200.00', tableNumber: 2 },
    ];
    expect(removeRepeatedLineTables(lines, { amountDue: '$600.00' }).removed).toEqual([]);
  });

  it('removes nothing when the mismatch is not one table repeating another', () => {
    const extra = { description: 'Out-of-scope work', quantity: 1, unitCost: '1,250.00', totalPrice: '1,250.00', tableNumber: 2 };
    const result = removeRepeatedLineTables([consultant, extra], { amountDue: '$5,000.00' });
    expect(result).toEqual({ lines: [consultant, extra], removed: [] });
  });

  it('removes nothing when the lines total less than the amount due', () => {
    expect(removeRepeatedLineTables([consultant, monthly], { amountDue: '$12,000.00' }).removed).toEqual([]);
  });

  it('credits one open PO line to only one row of a table', () => {
    const septemberRow = { ...monthly, description: "Risk advisory Sep'26", totalPrice: '2,750.00', unitCost: '2,750.00', tableNumber: 1 };
    const repeatedRows = [septemberRow, { ...septemberRow }];
    const summary = { description: 'Risk advisory - September 2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 };
    const septemberPoLine = poLine({ purchaseOrderLineId: 'POL-SEP', extendedAmount: 2750, startDate: '2026-09-01', endDate: '2026-09-30' });
    const result = removeRepeatedLineTables([...repeatedRows, summary], levelBlueCharges, [septemberPoLine]);
    expect(result.keepReason).toBe('purchase_order');
    expect(result.lines).toEqual(repeatedRows);

    const twoPoLines = [septemberPoLine, { ...septemberPoLine, purchaseOrderLineId: 'POL-SEP-2' }];
    const summaryMatch = poLine({ purchaseOrderLineId: 'POL-SEP-5500', extendedAmount: 5500, startDate: '2026-09-01', endDate: '2026-09-30' });
    expect(removeRepeatedLineTables([...repeatedRows, summary], levelBlueCharges, [septemberPoLine, summaryMatch]).lines).toEqual([summary]);
    expect(removeRepeatedLineTables([...repeatedRows, summary], levelBlueCharges, twoPoLines).lines).toEqual(repeatedRows);
  });

  it.each([
    ['a mid-month start', { startDate: '2026-09-15', endDate: '2026-10-15' }, 'service_period'],
    ['an end before the month ends', { startDate: '2026-08-01', endDate: '2026-09-29' }, 'service_period'],
    ['exact month boundaries', { startDate: '2026-09-01', endDate: '2026-09-30' }, 'purchase_order'],
    ['an annual window', { startDate: '2026-01-01', endDate: '2026-12-31' }, 'purchase_order'],
    ['an open start', { startDate: undefined, endDate: '2026-09-30' }, 'purchase_order'],
    ['no service dates', { startDate: undefined, endDate: undefined }, 'service_period'],
  ])('matches a PO line with %s only when it spans the whole stated month', (_label, window, reason) => {
    const po = poLine({ purchaseOrderLineId: 'POL-SEP', extendedAmount: 5500, ...window });
    expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, [po]).keepReason).toBe(reason);
  });

  it('keeps every line when a table that would be removed carries a credit or discount', () => {
    const lines = [
      { description: 'Consulting', quantity: 1, unitCost: '6,000.00', totalPrice: '6,000.00', tableNumber: 1 },
      { description: 'Loyalty discount', quantity: null, unitCost: null, totalPrice: '-$500.00', hasDiscount: true, tableNumber: 1 },
      { description: "Consulting Sep'26 net", quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 },
    ];
    expect(removeRepeatedLineTables(lines, levelBlueCharges)).toEqual({ lines, removed: [] });
  });

  it('scores PO matches the same whatever order the PO lines are listed in', () => {
    const september = { ...monthly, description: "Risk advisory Sep'26", totalPrice: '2,750.00', unitCost: '2,750.00', tableNumber: 1 };
    const october = { ...september, description: "Risk advisory Oct'26" };
    const summary = { description: 'Risk advisory - September 2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 };
    const annual = poLine({ purchaseOrderLineId: 'POL-YEAR', extendedAmount: 2750, startDate: '2026-01-01', endDate: '2026-12-31' });
    const septemberOnly = poLine({ purchaseOrderLineId: 'POL-SEP', extendedAmount: 2750, startDate: '2026-09-01', endDate: '2026-09-30' });
    const summaryPo = poLine({ purchaseOrderLineId: 'POL-SUM', extendedAmount: 5500, startDate: '2026-09-01', endDate: '2026-09-30' });
    const secondSeptember = { ...september, description: "Risk advisory Sep'26 - part 2" };
    for (const poLines of [[annual, septemberOnly, summaryPo], [septemberOnly, annual, summaryPo]]) {
      const result = removeRepeatedLineTables([september, secondSeptember, summary], levelBlueCharges, poLines);
      expect(result.keepReason).toBe('unit_cost');
      expect(result.lines).toEqual([september, secondSeptember]);
    }
    const mixedMonths = [september, october, summary];
    expect(removeRepeatedLineTables(mixedMonths, levelBlueCharges, [annual, septemberOnly, summaryPo])).toEqual({ lines: mixedMonths, removed: [] });
  });

  it('treats a malformed PO service date as unknown rather than as an open side', () => {
    const po = poLine({ purchaseOrderLineId: 'POL-SEP', extendedAmount: 5500, startDate: 'not-a-date', endDate: '2026-09-30' });
    expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, [po]).keepReason).toBe('service_period');
  });

  it('lists at most five removed rows and sums the rest', () => {
    const hourly = Array.from({ length: 7 }, (_, index) => ({
      description: `Consultant ${index + 1}`, quantity: null, unitCost: null, totalPrice: '100.00', tableNumber: 1,
    }));
    const summary = { description: "Services Sep'26", quantity: null, unitCost: null, totalPrice: '700.00', tableNumber: 2 };
    const result = removeRepeatedLineTables([...hourly, summary], { amountDue: '$700.00' });
    expect(result.lines).toEqual([summary]);
    expect(result.note).toContain('"Consultant 5" ($100.00), 2 more lines ($200.00) because table 1 repeats');
    expect(result.note).not.toContain('Consultant 6');
  });

  it.each<[string, ExtractedInvoiceLine[]]>([
    ['a row has no table number', [consultant, { ...monthly, tableNumber: null }]],
    ['a table number is zero', [{ ...consultant, tableNumber: 0 }, monthly]],
    ['a table number is negative', [{ ...consultant, tableNumber: -1 }, monthly]],
    ['a table number is fractional', [consultant, { ...monthly, tableNumber: 1.5 }]],
    ['a table number is not a number', [consultant, { ...monthly, tableNumber: Number.NaN }]],
    ['the table numbers skip a table', [consultant, { ...monthly, tableNumber: 3 }]],
    ['the numbering does not start at 1', [{ ...consultant, tableNumber: 2 }, { ...monthly, tableNumber: 3 }]],
    ['a row has a unit cost but no quantity or total', [consultant, { ...monthly, quantity: null, totalPrice: null }]],
    ['a row has a negative quantity', [consultant, { ...monthly, quantity: -1, totalPrice: null }]],
    ['a row has a non-finite quantity', [consultant, { ...monthly, quantity: Number.POSITIVE_INFINITY, totalPrice: null }]],
    ['a row has a negative quantity beside a printed total', [consultant, { ...monthly, quantity: -1 }]],
    ['a row has a non-finite quantity beside a printed total', [consultant, { ...monthly, quantity: Number.NaN }]],
    ['a row is marked discounted with a positive net total', [{ ...consultant, hasDiscount: true }, monthly]],
    ['a row has a whitespace-only description', [{ ...consultant, description: '   ' }, monthly]],
    ['all rows share one table', [consultant, { ...monthly, tableNumber: 1 }]],
    ['a row has no amount', [consultant, { ...monthly, unitCost: null, totalPrice: null }]],
    ['there is a single row', [consultant]],
  ])('removes nothing when %s', (_label, lines) => {
    expect(removeRepeatedLineTables(lines, levelBlueCharges).removed).toEqual([]);
  });

  it.each([
    ['no amount due', {}],
    ['a credit memo', { amountDue: '-$5,500.00' }],
    ['an unreadable tax amount', { amountDue: '$5,500.00', taxAmount: 'N/A' }],
  ])('removes nothing with %s', (_label, charges) => {
    expect(removeRepeatedLineTables([consultant, monthly], charges).removed).toEqual([]);
  });

  it('subtracts freight and tax before comparing each table with the amount due', () => {
    const result = removeRepeatedLineTables([consultant, monthly], { amountDue: '$5,940.00', freightAmount: '$15.00', taxAmount: '$425.00' });
    expect(result.lines).toEqual([monthly]);
    expect(result.note).toContain('each table totals $5,500.00');
  });

  it('keeps one table of several lines and removes the summary table', () => {
    const lines = [
      { description: 'Analyst hours', quantity: 10, unitCost: '150.00', totalPrice: '1,500.00', tableNumber: 1 },
      { description: 'Engineer hours', quantity: 20, unitCost: '200.00', totalPrice: '4,000.00', tableNumber: 1 },
      { description: 'Services total', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 },
    ];
    const result = removeRepeatedLineTables(lines, levelBlueCharges);
    expect(result.lines).toEqual(lines.slice(0, 2));
    expect(result.keepReason).toBe('unit_cost');
    expect(result.note).toContain('Removed line "Services total" ($5,500.00) because table 2 repeats the charges in table 1');
  });

  it.each([
    ['September 2026', true],
    ['Sept. 2026', true],
    ['2026 - September', true],
    ['09/2026', true],
    ["Sep '26", true],
    ['May 15, 2026', false],
    ['Mayfield maintenance 2026', false],
    ['Consultant', false],
    ['PO 4500 - March retainer', false],
    ['Invoice 1234 Dec services', false],
    ['Retainer 03/01/2026 - 03/31/2026', true],
    ['Retainer 02/30/2026', false],
    ['09/09/26 - Deutsch, Ben - Update meeting.', true],
    ['9/9/26 call', true],
    ['12/31/26 filing', true],
    ['02/29/28 filing', true],
    ['02/30/26 filing', false],
    ['02/29/26 filing', false],
    ['13/01/26 filing', false],
    ['1/2 inch pipe', false],
    ['Size 3/26', false],
    ['Part 09/09/261', false],
    [`may${' '.repeat(40000)}x`, false],
  ])('reads "%s" as a stated month: %p', (description, states) => {
    const row = { description, quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 };
    const plain = { description: 'Risk advisory', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 1 };
    const result = removeRepeatedLineTables([plain, row], levelBlueCharges);
    expect(result.keepReason).toBe(states ? 'service_period' : undefined);
    expect(result.lines).toEqual(states ? [row] : [plain, row]);
  });

  it('reads the month, not the day, of a US date when matching PO lines', () => {
    const retainer = { description: 'Retainer 03/01/2026 - 03/31/2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 1 };
    const summary = { description: 'Retainer March 2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 };
    const january = poLine({ purchaseOrderLineId: 'POL-JAN', extendedAmount: 5500, startDate: '2026-01-01', endDate: '2026-01-31' });
    const march = poLine({ purchaseOrderLineId: 'POL-MAR', extendedAmount: 5500, startDate: '2026-03-01', endDate: '2026-03-31' });
    const unchanged = { lines: [retainer, summary], removed: [] };
    expect(removeRepeatedLineTables([retainer, summary], levelBlueCharges, [january])).toEqual(unchanged);
    expect(removeRepeatedLineTables([retainer, summary], levelBlueCharges, [march])).toEqual(unchanged);
  });

  it('keeps both tables when they bill different months', () => {
    const lines = [
      { description: 'Services Aug 2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 1 },
      { description: 'Services Sep 2026', quantity: null, unitCost: null, totalPrice: '5,500.00', tableNumber: 2 },
    ];
    expect(removeRepeatedLineTables(lines, levelBlueCharges)).toEqual({ lines, removed: [] });
  });

  describe('a timekeeper summary beside the time entries (SUPIN-471364)', () => {
    const summaryRows = [
      { description: 'Deutsch, Ben', quantity: 0.9, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 1 },
      { description: 'Oram, Jon', quantity: 0.3, unitCost: '2,525.00', totalPrice: null, hasDiscount: false, tableNumber: 1 },
    ];
    const datedEntries = [
      { description: '09/09/26 - Deutsch, Ben - Update meeting.', quantity: 0.4, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
      { description: '09/09/26 - Oram, Jon - Conf call with working group', quantity: 0.3, unitCost: '2,525.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
      { description: '09/15/26 - Deutsch, Ben - Review of partner add-on deck.', quantity: 0.5, unitCost: '1,828.00', totalPrice: null, hasDiscount: false, tableNumber: 2 },
    ];
    const undatedEntries = datedEntries.map(row => ({ ...row, description: row.description.replace(/^\d\d\/\d\d\/\d\d - /, '') }));
    const lawFirmCharges = { amountDue: '$2,402.70' };
    const lawFirmSubtotal = { label: 'Total Legal Fees', amount: '$2,402.70' };

    it('keeps the dated time entries and drops the summary, as logged', () => {
      const result = removeRepeatedLineTables([...summaryRows, ...datedEntries], lawFirmCharges, [], { lineSubtotal: lawFirmSubtotal });
      expect(result.lines).toEqual(datedEntries);
      expect(result.removed).toEqual(summaryRows);
      expect(result.keptTable).toBe(2);
      expect(result.keepReason).toBe('service_period');
      expect(result.note).toBe(
        'Removed lines "Deutsch, Ben" ($1,645.20), "Oram, Jon" ($757.50) because table 1 repeats the charges in table 2: each table totals $2,402.70, the amount due less freight and tax. Kept table 2 because its lines state the service period.'
      );
    });

    it('keeps the time entries when they carry no dates but itemize the same hours at the same rates', () => {
      const result = removeRepeatedLineTables([...summaryRows, ...undatedEntries], lawFirmCharges, [], { lineSubtotal: lawFirmSubtotal });
      expect(result.lines).toEqual(undatedEntries);
      expect(result.removed).toEqual(summaryRows);
      expect(result.keepReason).toBe('hours_by_rate');
      expect(result.note).toBe(
        'Removed lines "Deutsch, Ben" ($1,645.20), "Oram, Jon" ($757.50) because table 1 repeats the charges in table 2: each table totals $2,402.70, the amount due less freight and tax. Kept table 2 because its rows itemize the same hours at the same rates as table 1.'
      );
    });

    it('keeps the most itemized table whichever number it has', () => {
      const entries = undatedEntries.map(row => ({ ...row, tableNumber: 1 }));
      const summary = summaryRows.map(row => ({ ...row, tableNumber: 2 }));
      const result = removeRepeatedLineTables([...entries, ...summary], lawFirmCharges);
      expect(result.lines).toEqual(entries);
      expect(result.keepReason).toBe('hours_by_rate');
    });

    it('needs no printed line total, but never overrides one that disagrees or cannot be read', () => {
      const rows = [...summaryRows, ...undatedEntries];
      expect(removeRepeatedLineTables(rows, lawFirmCharges).keepReason).toBe('hours_by_rate');
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: { label: '', amount: '' } }).keepReason).toBe('hours_by_rate');
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: { label: 'Fees', amount: '$3,000.00' } }).removed).toEqual([]);
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: { label: 'Fees', amount: 'see attached' } }).removed).toEqual([]);
    });

    it('removes nothing from dated tables when the printed line total disagrees with the tables', () => {
      const rows = [...summaryRows, ...datedEntries];
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: { label: 'Total', amount: '$4,805.40' } })).toEqual({ lines: rows, removed: [] });
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: { label: 'Total', amount: 'see attached' } }).removed).toEqual([]);
      expect(removeRepeatedLineTables(rows, lawFirmCharges, [], { lineSubtotal: lawFirmSubtotal }).keepReason).toBe('service_period');
    });

    it('removes nothing from LevelBlue-style tables when the printed line total disagrees', () => {
      expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, levelBluePoLines, { lineSubtotal: { label: 'Total', amount: '$11,000.00' } }).removed).toEqual([]);
      expect(removeRepeatedLineTables([consultant, monthly], levelBlueCharges, levelBluePoLines, { lineSubtotal: { label: 'Total', amount: '$5,500.00' } }).keepReason).toBe('purchase_order');
    });

    it('removes nothing when the hours at a rate differ, even though both tables total the amount due', () => {
      const lines = [
        { description: 'Partner time', quantity: 2, unitCost: '100.00', totalPrice: null, tableNumber: 1 },
        { description: 'Associate time A', quantity: 0.5, unitCost: '200.00', totalPrice: null, tableNumber: 2 },
        { description: 'Associate time B', quantity: 0.5, unitCost: '200.00', totalPrice: null, tableNumber: 2 },
      ];
      expect(removeRepeatedLineTables(lines, { amountDue: '$200.00' })).toEqual({ lines, removed: [] });
    });

    it('breaks a same-row-count tie only by the timekeeper names, keeping the entries', () => {
      const other = undatedEntries.slice(0, 2).map((row, index) => ({ ...row, quantity: [0.9, 0.3][index], tableNumber: 2 }));
      const result = removeRepeatedLineTables([...summaryRows, ...other], lawFirmCharges);
      expect(result.lines).toEqual(other);
      expect(result.keepReason).toBe('timekeeper_summary');
    });

    it('removes nothing when the tables have the same number of rows and neither is a timekeeper summary', () => {
      const other = undatedEntries.slice(0, 2).map((row, index) => ({ ...row, quantity: [0.9, 0.3][index], tableNumber: 2 }));
      const plain = summaryRows.map(row => ({ ...row, description: row.description.replace(/^(\w+), (\w+)$/, 'Consulting for $2') }));
      const lines = [...plain, ...other];
      expect(removeRepeatedLineTables(lines, lawFirmCharges)).toEqual({ lines, removed: [] });
    });

    // Each table gets rows the per-row checks reject. Both tables then score the same share of clean rows, so the
    // older tie-breaks stay tied and only hours_by_rate decides; the totals still match the amount due.
    const withBadRows = (summaryBad: ExtractedInvoiceLine[], entryBad: ExtractedInvoiceLine[], amountDue: string) => ({
      lines: [...summaryRows, ...summaryBad.map(row => ({ ...row, tableNumber: 1 })), ...undatedEntries, ...entryBad.map(row => ({ ...row, tableNumber: 2 }))],
      charges: { amountDue },
    });
    const bad = (description: string, quantity: number | null, unitCost: string | null, totalPrice: string): ExtractedInvoiceLine =>
      ({ description, quantity, unitCost, totalPrice, hasDiscount: false, tableNumber: 1 });

    it('removes nothing when each table has a row with no hours', () => {
      const { lines, charges } = withBadRows(
        [bad('Flat fee', null, '$10.00', '$11.00'), bad('Flat fee 2', null, '$10.00', '$11.00')],
        [bad('Flat fee', null, '$10.00', '$7.00'), bad('Flat fee 2', null, '$10.00', '$7.00'), bad('Flat fee 3', null, '$10.00', '$8.00')],
        '$2,424.70'
      );
      expect(removeRepeatedLineTables(lines, charges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when each table has a zero-hour row', () => {
      const { lines, charges } = withBadRows(
        [bad('No charge', 0, '$10.00', '$0.00'), bad('No charge 2', 0, '$10.00', '$0.00')],
        [bad('No charge', 0, '$10.00', '$0.00'), bad('No charge 2', 0, '$10.00', '$0.00'), bad('No charge 3', 0, '$10.00', '$0.00')],
        '$2,402.70'
      );
      expect(removeRepeatedLineTables(lines, charges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when each table has a row with no printed rate', () => {
      const { lines, charges } = withBadRows(
        [bad('Disbursement', 1, null, '$11.00'), bad('Disbursement 2', 1, null, '$11.00')],
        [bad('Disbursement', 1, null, '$7.00'), bad('Disbursement 2', 1, null, '$7.00'), bad('Disbursement 3', 1, null, '$8.00')],
        '$2,424.70'
      );
      expect(removeRepeatedLineTables(lines, charges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when a printed total is not hours times rate, though the hours at each rate match', () => {
      const { lines, charges } = withBadRows(
        [bad('Copies', 1, '$10.00', '$11.00'), bad('Copies 2', 1, '$10.00', '$11.00')],
        [bad('Copies', 0.5, '$10.00', '$7.00'), bad('Copies 2', 0.5, '$10.00', '$7.00'), bad('Copies 3', 1, '$10.00', '$8.00')],
        '$2,424.70'
      );
      expect(removeRepeatedLineTables(lines, charges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when a rate is worked back from the total instead of printed', () => {
      const backComputed = (row: ExtractedInvoiceLine) => ({ ...row, unitCost: row.unitCost!.replace('.00', '.004') });
      const lines = [...summaryRows, ...undatedEntries].map(backComputed);
      expect(removeRepeatedLineTables(lines, lawFirmCharges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when the tables bill different months', () => {
      const august = summaryRows.map(row => ({ ...row, description: `${row.description} - 08/14/26` }));
      const lines = [...august, ...datedEntries];
      expect(removeRepeatedLineTables(lines, lawFirmCharges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when the time entries carry no prices, leaving the table total unknown', () => {
      const unpriced = datedEntries.map(row => ({ ...row, unitCost: null }));
      const lines = [...summaryRows, ...unpriced];
      expect(removeRepeatedLineTables(lines, lawFirmCharges)).toEqual({ lines, removed: [] });
    });
  });

  describe('a one-row timekeeper summary tied with the work row', () => {
    const row = (description: string, quantity: number, unitCost: string, totalPrice: string, tableNumber: number): ExtractedInvoiceLine =>
      ({ description, quantity, unitCost, totalPrice, hasDiscount: false, tableNumber });
    const feeRow = row('Fixed Fee: Annual compliance filing fee (December - November)', 1, '$4,200.00', '$4,200.00', 1);
    const feeSummary = row('Alex Rivera - Managing Partner', 1, '$4,200.00', '$4,200.00', 2);
    const feeCharges = { amountDue: '$4,200.00' };
    const feeSubtotal = { label: 'Services Subtotal', amount: '$4,200.00' };
    const hoursRow = row('Review draft lease amendment and confer with client', 0.6, '$400.00', '$240.00', 1);
    const hoursSummary = row('Alex Rivera - Managing Partner', 0.6, '$400.00', '$240.00', 2);
    const hoursCharges = { amountDue: '$240.00' };

    it('keeps the service line and drops the timekeeper row, naming it in the note', () => {
      const result = removeRepeatedLineTables([feeRow, feeSummary], feeCharges, [], { lineSubtotal: feeSubtotal });
      expect(result.lines).toEqual([feeRow]);
      expect(result.removed).toEqual([feeSummary]);
      expect(result.keptTable).toBe(1);
      expect(result.keepReason).toBe('timekeeper_summary');
      expect(result.note).toBe(
        'Removed line "Alex Rivera - Managing Partner" ($4,200.00) because table 2 repeats the charges in table 1: each table totals $4,200.00, the amount due less freight and tax. Kept table 1 because table 2 is a timekeeper summary (each row is a timekeeper name and title) that bills the same amounts as the lines that describe the work.'
      );
    });

    it('keeps the work row whichever table number it has', () => {
      const first = { ...feeSummary, tableNumber: 1 };
      const second = { ...feeRow, tableNumber: 2 };
      const result = removeRepeatedLineTables([first, second], feeCharges);
      expect(result.lines).toEqual([second]);
      expect(result.removed).toEqual([first]);
      expect(result.keptTable).toBe(2);
    });

    it('handles hours at a rate', () => {
      const result = removeRepeatedLineTables([hoursRow, hoursSummary], hoursCharges);
      expect(result.lines).toEqual([hoursRow]);
      expect(result.keepReason).toBe('timekeeper_summary');
    });

    it('handles several rows per table with the same row count', () => {
      const second = row('Prepare closing checklist', 1.5, '$250.00', '$375.00', 1);
      const secondSummary = row('Rivera, Alex', 1.5, '$250.00', '$375.00', 2);
      const result = removeRepeatedLineTables([hoursRow, second, hoursSummary, secondSummary], { amountDue: '$615.00' });
      expect(result.lines).toEqual([hoursRow, second]);
      expect(result.keepReason).toBe('timekeeper_summary');
    });

    it.each([
      ['Rivera, Alex - Partner', true],
      ['Alex Q. Rivera, Senior Associate', true],
      ['Alex Rivera - paralegal', true],
    ])('recognizes the timekeeper row %s', (description, kept) => {
      const result = removeRepeatedLineTables([feeRow, { ...feeSummary, description }], feeCharges);
      expect(result.keepReason === 'timekeeper_summary').toBe(kept);
    });

    it('removes nothing when neither table looks like a timekeeper summary', () => {
      const lines = [feeRow, { ...feeSummary, description: 'Annual Registration Service' }];
      expect(removeRepeatedLineTables(lines, feeCharges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when both tables look like timekeeper summaries', () => {
      const lines = [{ ...feeRow, description: 'Jordan Blake - Partner' }, feeSummary];
      expect(removeRepeatedLineTables(lines, feeCharges)).toEqual({ lines, removed: [] });
    });

    it('does not read a bare "First Last", a title with a digit, or an unknown title as a timekeeper', () => {
      for (const description of ['Alex Rivera', 'Alex Rivera - Partner 2', 'Alex Rivera - Fixed Fee']) {
        const lines = [feeRow, { ...feeSummary, description }];
        expect(removeRepeatedLineTables(lines, feeCharges)).toEqual({ lines, removed: [] });
      }
    });

    it('reads a bare "Last, First" on a row that bills hours at a rate as a timekeeper', () => {
      const result = removeRepeatedLineTables([hoursRow, { ...hoursSummary, description: 'Rivera, Alex' }], hoursCharges);
      expect(result.keepReason).toBe('timekeeper_summary');
    });

    it('removes nothing when the hours or rates differ between the tables', () => {
      const other = row('Alex Rivera - Managing Partner', 0.3, '$800.00', '$240.00', 2);
      const lines = [hoursRow, other];
      expect(removeRepeatedLineTables(lines, hoursCharges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when a printed line total disagrees with the tables', () => {
      const lines = [feeRow, feeSummary];
      expect(removeRepeatedLineTables(lines, feeCharges, [], { lineSubtotal: { label: 'Services Subtotal', amount: '$8,400.00' } })).toEqual({ lines, removed: [] });
    });

    it('removes nothing when the lines already total the amount due', () => {
      const lines = [feeRow, feeSummary];
      expect(removeRepeatedLineTables(lines, { amountDue: '$8,400.00' })).toEqual({ lines, removed: [] });
    });

    it('removes nothing from three tables', () => {
      const lines = [feeRow, feeSummary, { ...feeSummary, description: 'Jordan Blake - Partner', tableNumber: 3 }];
      expect(removeRepeatedLineTables(lines, feeCharges)).toEqual({ lines, removed: [] });
    });

    it('removes nothing when a row in the pair is a credit', () => {
      const lines = [{ ...feeRow, hasDiscount: true }, feeSummary];
      expect(removeRepeatedLineTables(lines, feeCharges)).toEqual({ lines, removed: [] });
    });
  });
});

describe('extracted amount parsing', () => {
  it.each([
    ['$5,500.00', 5500],
    ['5,500.00', 5500],
    ['USD 1,234.567', 1234.57],
  ])('parses amount %s to cents', (raw, expected) => {
    expect(parseExtractedAmount(raw)).toBe(expected);
  });

  it.each([
    ['$224.9488753', 224.948875],
    ['$1,224.12', 1224.12],
    ['0.0123456789', 0.012346],
  ])('parses unit cost %s to six decimals', (raw, expected) => {
    expect(parseExtractedUnitCost(raw)).toBe(expected);
  });

  it('returns undefined for text without a number', () => {
    expect(parseExtractedAmount('N/A')).toBeUndefined();
    expect(parseExtractedUnitCost('N/A')).toBeUndefined();
    expect(parseExtractedLineAmount('N/A')).toBeUndefined();
  });

  it.each([
    ['-$250.00', -250],
    ['$-250.00', -250],
    ['($1,000.50)', -1000.5],
    ['\u2212$12.345', -12.345],
    ['$10.0049', 10.005],
    ['$250.00', 250],
  ])('keeps the sign of line amount %s', (raw, expected) => {
    expect(parseExtractedLineAmount(raw)).toBe(expected);
  });

  it('keeps the sign of a printed negative unit cost and leaves header amounts unsigned', () => {
    expect(parseExtractedUnitCost('-$12.3456789')).toBe(-12.345679);
    expect(parseExtractedAmount('-$250.00')).toBe(250);
  });
});

describe('applyAmountOnlyLineRetry', () => {
  it('zeros quantity and unit cost when both are present with extended amount', () => {
    const lines = [{ lineOrder: 1, description: 'Sintra Signs', quantity: 37, unitCost: 29.88, extendedAmount: 1105.49 }];
    const result = applyAmountOnlyLineRetry(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1105.49 });
  });

  it('zeros quantity when unit cost is missing and extended amount is present', () => {
    const lines = [{ lineOrder: 1, description: 'Sintra Signs', quantity: 37, unitCost: null, extendedAmount: 1105.49 }];
    const result = applyAmountOnlyLineRetry(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 1105.49 });
  });

  it('zeros unit cost when quantity is missing and extended amount is present', () => {
    const lines = [{ lineOrder: 1, description: 'Service', quantity: null, unitCost: 50, extendedAmount: 250 }];
    const result = applyAmountOnlyLineRetry(lines);
    expect(result[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 250 });
  });

  it('leaves lines without extended amount unchanged', () => {
    const lines = [{ lineOrder: 1, description: 'Widgets', quantity: 2, unitCost: 50, extendedAmount: null }];
    expect(applyAmountOnlyLineRetry(lines)).toEqual(lines);
  });

  it('leaves discount lines unchanged', () => {
    const lines = [{ lineOrder: 1, description: 'Discount', hasDiscount: true, quantity: 1, unitCost: 10, extendedAmount: -5 }];
    expect(applyAmountOnlyLineRetry(lines)).toEqual(lines);
  });
});

describe('statesServicePeriod', () => {
  it.each([
    'September 2026',
    'Sept retainer',
    'Q3 2026',
    'third quarter 2026',
    'quarter 3 2026',
    '3rd qtr',
    '09/2026',
    '2026-09',
    '2026/09',
    '9/1 - 9/30',
    '2026-09-01 to 2026-09-30',
    '09.01.2026 - 09.30.2026',
    'AUG2026 retainer',
    'Retainer Sep26',
    'Retainer 2026.08',
    'H2 2026',
  ])('recognizes "%s" as a stated period', (text) => {
    expect(statesServicePeriod(text)).toBe(true);
  });

  it.each(['Monthly retainer', 'Annual services', 'Consulting retainer', 'Version 2.5 license', 'Mayfield maintenance', 'Consulting 1.5 hours', '', null])(
    'does not treat "%s" as a stated period',
    (text) => {
      expect(statesServicePeriod(text)).toBe(false);
    }
  );
});

describe('buildFinalInvoiceLines service-date matching', () => {
  const monthlyLine = (month: number, overrides: Partial<PurchaseOrderLine> = {}): PurchaseOrderLine => {
    const mm = String(month).padStart(2, '0');
    const lastDay = new Date(Date.UTC(2026, month, 0)).getUTCDate();
    return poLine({
      lineOrder: month,
      purchaseOrderLineId: `POL-${mm}`,
      description: 'Monthly retainer',
      startDate: `2026-${mm}-01`,
      endDate: `2026-${mm}-${lastDay}`,
      ...overrides,
    });
  };

  const mergedLine = (purchaseOrderLineId: string | null, lineOrder = 1) => ({
    lineOrder,
    description: 'Monthly retainer',
    memo: 'Monthly retainer',
    quantity: 1,
    unitCost: 5000,
    extendedAmount: 5000,
    costCenterId: 'CC-Building Services-PBG',
    fundId: 'FUND-General_Fund_Unrestricted',
    spendCategoryId: null,
    lineOfBusinessId: 'LOB-Facilities',
    eventId: null,
    shipToAddressId: null,
    purchaseOrderLineId,
    hasDiscount: null,
  });

  const extracted = [{ description: 'Monthly retainer', quantity: 1, unitCost: '5000', totalPrice: '5000', hasDiscount: null }];

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FALLBACK_COST_CENTER_ID;
  });

  it('uses the legacy merge prompt and input when the caller passes no invoice context (Closed PO)', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true
    );

    const call = mockGetAiResponse.mock.calls[0][0] as any;
    const input = JSON.parse(call.messages[0].content);
    expect(call.prompt).toBe(mergeInvoiceLinesPromptFor(false));
    expect(input.purchaseOrderLines[0]).not.toHaveProperty('startDate');
    expect(input).not.toHaveProperty('invoiceDate');
  });

  it('uses the legacy merge prompt and input when the invoice has no PO lines', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine(null)] } as any);

    await buildFinalInvoiceLines(
      extracted,
      undefined,
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05', servicePeriod: 'September 2026' }
    );

    const call = mockGetAiResponse.mock.calls[0][0] as any;
    const input = JSON.parse(call.messages[0].content);
    expect(call.prompt).toBe(mergeInvoiceLinesPromptFor(false));
    expect(input).not.toHaveProperty('invoiceDate');
    expect(input).not.toHaveProperty('invoiceServicePeriod');
  });

  it('sends the invoice date, service period, and PO line service windows to the merge model', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-09')] } as any);

    await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05', servicePeriod: 'September 2026' }
    );

    const input = JSON.parse((mockGetAiResponse.mock.calls[0][0] as any).messages[0].content);
    expect(input.invoiceDate).toBe('2026-09-05');
    expect(input.invoiceServicePeriod).toBe('September 2026');
    expect(input.purchaseOrderLines.map((line: any) => [line.purchaseOrderLineId, line.startDate, line.endDate])).toEqual([
      ['POL-08', '2026-08-01', '2026-08-31'],
      ['POL-09', '2026-09-01', '2026-09-30'],
    ]);
  });

  it('relinks to the PO line whose window covers the invoice date when no service period is stated', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9), monthlyLine(10)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-09');
  });

  it('takes the ship-to address from the relinked PO line, clearing it when that line has none', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [{ ...mergedLine('POL-08'), shipToAddressId: 'ADDR-AUG' }] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8, { shipToAddressId: 'ADDR-AUG' }), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-09');
    expect(result.lines[0].shipToAddressId).toBeNull();
  });

  it('keeps the model pick when the invoice states a service period', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05', servicePeriod: 'August 2026' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('does not move a line onto a PO line another invoice line already uses', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08', 1), mergedLine('POL-09', 2)] } as any);

    const result = await buildFinalInvoiceLines(
      [...extracted, ...extracted],
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-30' }
    );

    expect(result.lines.map((line) => line.purchaseOrderLineId)).toEqual(['POL-08', 'POL-09']);
  });

  it('does not relink to a covering PO line with different coding', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [
        monthlyLine(8),
        monthlyLine(9, { worktagsReference: [makeWorktag('Cost_Center_Reference_ID', 'CC-Other')] }),
      ],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('keeps the model pick when the PO lines have no service dates', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-001')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [poLine(), poLine({ lineOrder: 2, purchaseOrderLineId: 'POL-002' })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-001');
  });

  it('treats a missing Start_Date or End_Date as an open side of the window', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [
        monthlyLine(8, { startDate: undefined }),
        monthlyLine(9, { endDate: undefined }),
      ],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-09');
  });

  it('treats an impossible PO window date as unknown rather than as an open side', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9, { startDate: '2026-02-31' })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('does not relink from or to a PO line whose window is unparseable or inverted', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [
        monthlyLine(8, { startDate: '2026-08-31', endDate: '2026-08-01' }),
        monthlyLine(9, { endDate: 'not-a-date' }),
      ],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('keeps the model pick when the line description states its own period', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{ ...mergedLine('POL-08'), description: 'Retainer - August 2026' }],
    } as any);

    const result = await buildFinalInvoiceLines(
      [{ ...extracted[0], description: 'Retainer - August 2026' }],
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('keeps the model pick when only the extracted description states a period', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [{ ...mergedLine('POL-08'), description: 'Retainer' }] } as any);

    const result = await buildFinalInvoiceLines(
      [{ ...extracted[0], description: 'Retainer - August 2026' }],
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].description).toBe('Retainer - August 2026');
    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('does not relink to a PO line whose split worktags differ', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);
    const split = (costCenter: string) => [{ extendedAmount: 5000, worktagReference: [makeWorktag('Cost_Center_Reference_ID', costCenter)] }];

    const result = await buildFinalInvoiceLines(
      extracted,
      [
        monthlyLine(8, { splitLineData: split('CC-Split-A') }),
        monthlyLine(9, { splitLineData: split('CC-Split-B') }),
      ],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it('keeps a line on its consumed period PO line and flags the reference to be dropped', async () => {
    mockGetAiResponse.mockResolvedValue({
      lines: [{ ...mergedLine('POL-08'), description: 'Retainer - August 2026' }],
    } as any);

    const result = await buildFinalInvoiceLines(
      [{ ...extracted[0], description: 'Retainer - August 2026' }],
      [monthlyLine(8, { availableForInvoicing: false }), monthlyLine(9, { availableForInvoicing: true })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    const input = JSON.parse((mockGetAiResponse.mock.calls[0][0] as any).messages[0].content);
    expect(input.purchaseOrderLines.map((line: any) => [line.purchaseOrderLineId, line.availableForInvoicing])).toEqual([
      ['POL-08', false],
      ['POL-09', true],
    ]);
    expect(result.lines[0]).toEqual(expect.objectContaining({
      purchaseOrderLineId: 'POL-08',
      omitPurchaseOrderLineReference: true,
      costCenterId: 'CC-Building Services-PBG',
    }));
  });

  it('relinks to a consumed PO line covering the invoice date instead of an open line for another month', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-09')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8, { availableForInvoicing: false }), monthlyLine(9, { availableForInvoicing: true })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-08-20' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
    expect(result.lines[0].omitPurchaseOrderLineReference).toBe(true);
  });

  it('leaves the reference on lines matched to an open PO line', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-09')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8, { availableForInvoicing: false }), monthlyLine(9, { availableForInvoicing: true })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-09');
    expect(result.lines[0].omitPurchaseOrderLineReference).toBeUndefined();
  });

  it('does not relink between PO lines that carry no worktags', async () => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8, { worktagsReference: [] }), monthlyLine(9, { worktagsReference: [] })],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05' }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-08');
  });

  it.each([
    ['blank', '   '],
    ['not mappable to dates', 'Annual services'],
  ])('still relinks by invoice date when the service period is %s', async (_label, servicePeriod) => {
    mockGetAiResponse.mockResolvedValue({ lines: [mergedLine('POL-08')] } as any);

    const result = await buildFinalInvoiceLines(
      extracted,
      [monthlyLine(8), monthlyLine(9)],
      undefined,
      {},
      undefined,
      undefined,
      true,
      { invoiceDate: '2026-09-05', servicePeriod }
    );

    expect(result.lines[0].purchaseOrderLineId).toBe('POL-09');
    const input = JSON.parse((mockGetAiResponse.mock.calls[0][0] as any).messages[0].content);
    expect(input.invoiceServicePeriod).toBe(servicePeriod.trim() || null);
  });
});

describe('normalizeExtractedFreightAndTax', () => {
  it('moves a sales-tax amount out of freight into tax', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '0',
      extractedTaxLabel: 'Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBe('510.86');
    expect(result.freightCleared).toBe(true);
    expect(result.taxCleared).toBe(false);
  });

  it('keeps a real freight amount and a real tax amount separate', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '15.00',
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: '5.00',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBe('15.00');
    expect(result.extractedTaxAmount).toBe('5.00');
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
  });

  it('moves a freight-labeled tax amount into freight', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: null,
      extractedFreightLabel: null,
      extractedTaxAmount: '25.00',
      extractedTaxLabel: 'Shipping & Handling',
    });
    expect(result.extractedFreightAmount).toBe('25.00');
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(true);
  });

  it('swaps freight and tax when both are mislabeled', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '8.00',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '10.00',
      extractedTaxLabel: 'Freight',
    });
    expect(result.extractedFreightAmount).toBe('10.00');
    expect(result.extractedTaxAmount).toBe('8.00');
  });

  it('treats labeled zero amounts as explicit clears', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '0.00',
      extractedFreightLabel: 'Freight',
      extractedTaxAmount: '0',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.freightCleared).toBe(true);
    expect(result.taxCleared).toBe(true);
  });

  it.each([
    'Sales Tax Amount',
    'Total Tax Amount',
    'Sales Tax - Estimated',
    'Sales Tax (approx.)',
  ])('moves a freight amount labeled %s to tax', (label) => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '$510.86',
      extractedFreightLabel: label,
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBe('$510.86');
    expect(result.freightCleared).toBe(true);
  });

  it.each(['Freight Amount', 'Shipping & Handling Amount', 'Shipping Total'])('moves a tax amount labeled %s to freight', (label) => {
    const result = normalizeExtractedFreightAndTax({
      extractedTaxAmount: '25.00',
      extractedTaxLabel: label,
    });
    expect(result.extractedFreightAmount).toBe('25.00');
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.taxCleared).toBe(true);
  });

  it.each(['1,2,3', '12,34', '1,23.45', '510.86.1'])('withholds malformed amount %s under a crossed label and asks for review', (amount) => {
    expect(normalizeExtractedFreightAndTax({
      extractedFreightAmount: amount,
      extractedFreightLabel: 'Sales Tax',
    })).toEqual({
      extractedFreightAmount: undefined,
      extractedTaxAmount: undefined,
      freightCleared: false,
      taxCleared: false,
      reviewNote: `Could not safely apply freight amount "${amount}" labeled "Sales Tax", so it was not submitted; any value already on the Workday invoice was left as is. Verify freight and tax against the document.`,
      chargeWithheld: true,
    });
  });

  it('marks only withheld charges, not conflicting charges that are both submitted', () => {
    expect(resolveHeaderChargeAmounts({ extractedFreightAmount: 'N/A' }).chargeWithheld).toBe(true);
    const conflicting = resolveHeaderChargeAmounts({
      extractedFreightAmount: '$12.00',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '$30.00',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(conflicting).toMatchObject({ extractedFreightAmount: '$12.00', extractedTaxAmount: '$30.00' });
    expect(conflicting.reviewNote).toContain('both were kept as read');
    expect(conflicting.chargeWithheld).toBeUndefined();
  });

  it('withholds a crossed amount when the other amount is unreadable instead of submitting it under the wrong field', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '1.234,56',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
    expect(result.reviewNote).toBe('Could not safely apply freight amount "510.86" labeled "Sales Tax" and tax amount "1.234,56" labeled "Sales Tax", so they were not submitted; any value already on the Workday invoice was left as is. Verify freight and tax against the document.');
  });

  it('withholds only the unreadable amount when labels match and keeps the readable one', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '12.00',
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: '-4.00',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBe('12.00');
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.reviewNote).toContain('tax amount "-4.00" labeled "Sales Tax"');
  });

  it.each(['510.86 $', '$ 510.86*', '510.86 USD*', '$510.86†'])('accepts correctly labeled amount %s with a trailing symbol or footnote mark', (amount) => {
    expect(normalizeExtractedFreightAndTax({
      extractedFreightAmount: amount,
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: amount,
      extractedTaxLabel: 'Sales Tax',
    })).toEqual({
      extractedFreightAmount: amount,
      extractedTaxAmount: amount,
      freightCleared: false,
      taxCleared: false,
    });
  });

  it('moves a trailing-symbol tax amount read into freight', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '510.86 $',
      extractedFreightLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBe('510.86 $');
    expect(result.freightCleared).toBe(true);
  });

  it.each(['Shipping Amount Due', 'Freight Due', 'Delivery Total Due'])('recognizes freight label %s on a tax amount', (label) => {
    const result = normalizeExtractedFreightAndTax({
      extractedTaxAmount: '25.00',
      extractedTaxLabel: label,
    });
    expect(result.extractedFreightAmount).toBe('25.00');
    expect(result.taxCleared).toBe(true);
  });

  it('still clears a correctly labeled zero when the other amount is withheld', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '-4.00',
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: '0.00',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.freightCleared).toBe(false);
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.taxCleared).toBe(true);
    expect(result.reviewNote).toContain('freight amount "-4.00" labeled "Shipping"');
  });

  it.each(['', '   '])('treats blank amount %p as not read', (amount) => {
    expect(normalizeExtractedFreightAndTax({
      extractedFreightAmount: amount,
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: amount,
      extractedTaxLabel: 'Sales Tax',
    })).toEqual({
      extractedFreightAmount: undefined,
      extractedTaxAmount: undefined,
      freightCleared: false,
      taxCleared: false,
    });
  });

  it('writes withheld amounts and labels into the review note as a single bounded line', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '12,34\u0000\u202e\nInjected',
      extractedFreightLabel: `Ship"ping\u2028${'x'.repeat(100)}`,
    });
    expect(result.reviewNote).toContain('freight amount "12,34 Injected" labeled "Ship ping ');
    expect(result.reviewNote).toContain('x...", so it was not submitted');
    expect(result.reviewNote).not.toMatch(/[\p{Cc}\u202e\u2028]/u);
  });

  it.each(['$8,514.38', '8514.38', '510.86 USD', 'USD 510.86'])('accepts well-formed amount %s', (amount) => {
    expect(normalizeExtractedFreightAndTax({
      extractedFreightAmount: amount,
      extractedFreightLabel: 'Freight',
    }).extractedFreightAmount).toBe(amount);
  });

  it('swaps equal amounts when both labels are crossed, since they are two printed rows', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '8.00',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '8.00',
      extractedTaxLabel: 'Shipping',
    });
    expect(result.extractedFreightAmount).toBe('8.00');
    expect(result.extractedTaxAmount).toBe('8.00');
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
  });

  it('keeps both amounts and asks for review when a tax-labeled freight amount differs from the tax amount', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '8.00',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '10.00',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBe('8.00');
    expect(result.extractedTaxAmount).toBe('10.00');
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
    expect(result.reviewNote).toBe('Freight amount 8.00 is labeled "Sales Tax" and a separate tax amount 10.00 was also read; both were kept as read. Verify freight and tax against the document.');
  });

  it('drops a tax-labeled freight amount that duplicates the tax amount', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '$510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '510.86',
      extractedTaxLabel: 'Sales Tax',
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBe('510.86');
    expect(result.freightCleared).toBe(true);
    expect(result.reviewNote).toBeUndefined();
  });

  it('keeps both amounts and asks for review when a freight-labeled tax amount differs from the freight amount', () => {
    const result = normalizeExtractedFreightAndTax({
      extractedFreightAmount: '15.00',
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: '8.00',
      extractedTaxLabel: 'Freight',
    });
    expect(result.extractedFreightAmount).toBe('15.00');
    expect(result.extractedTaxAmount).toBe('8.00');
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
    expect(result.reviewNote).toContain('Tax amount 8.00 is labeled "Freight"');
  });

  it.each([
    ['-15.00', 'Shipping', 'Freight'],
    ['N/A', 'Sales Tax', 'Tax'],
    ['1.234,56', 'Sales Tax', 'Tax'],
  ])('withholds unparseable amount %s under matching label %s and asks for review', (amount, label, field) => {
    const result = normalizeExtractedFreightAndTax(field === 'Freight'
      ? { extractedFreightAmount: amount, extractedFreightLabel: label }
      : { extractedTaxAmount: amount, extractedTaxLabel: label });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.extractedTaxAmount).toBeUndefined();
    expect(result.freightCleared).toBe(false);
    expect(result.taxCleared).toBe(false);
    expect(result.reviewNote).toContain(`${field.toLowerCase()} amount "${amount}" labeled "${label}"`);
  });
});

describe('resolveHeaderChargeAmounts', () => {
  it('moves the BearCom tax-labeled freight to tax and clears freight when no freight lines exist', () => {
    expect(resolveHeaderChargeAmounts({
      extractedFreightAmount: '510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: null,
      extractedTaxLabel: null,
    })).toEqual({
      extractedFreightAmount: undefined,
      extractedTaxAmount: '510.86',
      freightCleared: true,
      taxCleared: false,
    });
  });

  it.each([
    ['moved', { extractedFreightAmount: '$510.86', extractedFreightLabel: 'Sales Tax' }],
    ['a duplicate tax read', { extractedFreightAmount: '510.86', extractedFreightLabel: 'Sales Tax', extractedTaxAmount: '510.86', extractedTaxLabel: 'Sales Tax' }],
    ['a zero tax row', { extractedFreightAmount: '0.00', extractedFreightLabel: 'Sales Tax', extractedTaxAmount: '510.86', extractedTaxLabel: 'Sales Tax' }],
  ])('fills freight from shipping lines when the freight header amount was %s out to tax', (_case, extracted) => {
    const result = resolveHeaderChargeAmounts({ ...extracted, freightAmountFromLines: 15 });
    expect(result.extractedFreightAmount).toBe('15');
    expect(result.freightCleared).toBe(false);
    expect(parseFloat(result.extractedTaxAmount!.replace('$', ''))).toBe(510.86);
  });

  it('flags freight that is the sum of freight rows, and not freight the document printed', () => {
    expect(resolveHeaderChargeAmounts({ freightAmountFromLines: 25 }).freightFromRows).toBe(true);
    expect(resolveHeaderChargeAmounts({ extractedFreightAmount: '  ', freightAmountFromLines: 25 }).freightFromRows).toBe(true);
    expect(resolveHeaderChargeAmounts({ extractedFreightAmount: '$510.86', extractedFreightLabel: 'Sales Tax', freightAmountFromLines: 15 }).freightFromRows).toBe(true);
    expect(resolveHeaderChargeAmounts({ extractedFreightAmount: '12.00', extractedFreightLabel: 'Shipping', freightAmountFromLines: 25 }).freightFromRows).toBeUndefined();
    expect(resolveHeaderChargeAmounts({ extractedFreightAmount: '0.00', extractedFreightLabel: 'Shipping', freightAmountFromLines: 25 }).freightFromRows).toBeUndefined();
    expect(resolveHeaderChargeAmounts({}).freightFromRows).toBeUndefined();
  });

  it('keeps freight cleared when a tax-field row labeled Shipping printed zero, even with shipping lines', () => {
    const result = resolveHeaderChargeAmounts({
      extractedFreightAmount: '510.86',
      extractedFreightLabel: 'Sales Tax',
      extractedTaxAmount: '0.00',
      extractedTaxLabel: 'Shipping',
      freightAmountFromLines: 15,
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.freightCleared).toBe(true);
    expect(result.extractedTaxAmount).toBe('510.86');
  });

  it('fills freight from lines only when the document showed no freight header', () => {
    expect(resolveHeaderChargeAmounts({ freightAmountFromLines: 25 }).extractedFreightAmount).toBe('25');
    expect(resolveHeaderChargeAmounts({
      extractedFreightAmount: '12.00',
      extractedFreightLabel: 'Shipping',
      freightAmountFromLines: 25,
    }).extractedFreightAmount).toBe('12.00');
  });

  it.each(['', '   '])('fills freight from lines when the freight header amount is blank (%p)', (amount) => {
    const result = resolveHeaderChargeAmounts({
      extractedFreightAmount: amount,
      extractedFreightLabel: 'Shipping',
      freightAmountFromLines: 25,
    });
    expect(result.extractedFreightAmount).toBe('25');
    expect(result.reviewNote).toBeUndefined();
  });

  it('keeps the existing freight instead of line freight when the header amount is withheld', () => {
    const result = resolveHeaderChargeAmounts({
      extractedFreightAmount: '12,34',
      extractedFreightLabel: 'Shipping',
      freightAmountFromLines: 25,
    });
    expect(result.extractedFreightAmount).toBeUndefined();
    expect(result.freightCleared).toBe(false);
    expect(result.reviewNote).toContain('freight amount "12,34"');
  });

  it('does not refill a cleared freight header from lines and drops a cleared tax amount', () => {
    expect(resolveHeaderChargeAmounts({
      extractedFreightAmount: '0.00',
      extractedFreightLabel: 'Shipping',
      extractedTaxAmount: '0.00',
      extractedTaxLabel: 'Sales Tax',
      freightAmountFromLines: 25,
    })).toEqual({
      extractedFreightAmount: undefined,
      extractedTaxAmount: undefined,
      freightCleared: true,
      taxCleared: true,
    });
  });
});


describe('amount-only lines linked to a quantity-based PO line (PO-414088)', () => {
  const PO_LINE = 'ITEM_ORDER_LINE-3-28584';
  const poLinked = (
    lineOrder: number,
    description: string,
    quantity: number | null,
    unitCost: number | null,
    extendedAmount: number
  ): FinalInvoiceLine => ({
    lineOrder,
    description,
    quantity,
    unitCost,
    extendedAmount,
    hasDiscount: false,
    purchaseOrderLineId: PO_LINE,
    purchaseOrderLineQuantity: 28000,
  });

  const septemberLines = (): FinalInvoiceLine[] => [
    poLinked(1, 'Orders', 1, 4.57, 4.57),
    poLinked(2, 'Units', 500, 0.1183, 59.15),
    poLinked(3, 'Storage', 5, 16, 80),
    poLinked(4, 'Receiving', 0.25, 37.31, 9.33),
    poLinked(5, 'Special Warehouse Labor', 90.96, 37.32, 3394.63),
    poLinked(6, 'Account Management Fee', 1, 799.59, 799.59),
    poLinked(7, 'Apprentice Kits', 195, 4.53, 883.35),
    poLinked(8, 'Member Kits', 50, 4.53, 226.5),
    poLinked(9, 'Membership Cards Printed', 6332, 1.17, 7408.44),
    poLinked(10, 'Printer Supplies Surcharge', null, null, 2222.53),
    poLinked(11, 'Member Letters/Certificates/Labels Printed', 345, 0.37, 127.65),
    poLinked(12, 'Data Transmissions', 17, 26.66, 453.22),
  ];

  const augustLines = (): FinalInvoiceLine[] => [
    poLinked(1, 'Units', 1200, 0.1183, 141.96),
    poLinked(2, 'Account Management Fee', 1, 799.59, 799.59),
    poLinked(3, 'Membership Cards Printed', 6000, 1.17, 7020),
    poLinked(4, 'Printer Supplies Surcharge', null, null, 6422.95),
  ];

  const SEPTEMBER_FREIGHT_CENTS = 292308;
  const SEPTEMBER_AMOUNT_DUE_CENTS = 1859204;
  const sumCents = (lines: FinalInvoiceLine[]) =>
    lines.reduce((sum, line) => sum + Math.round((line.extendedAmount ?? 0) * 100), 0);

  it('submits the September 8107 surcharge as one unit at its amount and leaves quantity lines alone', () => {
    const original = septemberLines();
    const result = normalizeSupplierInvoiceLineAmounts(original, true);

    expect(result[9]).toMatchObject({ quantity: 1, unitCost: 2222.53, extendedAmount: 2222.53, purchaseOrderLineId: PO_LINE });
    result.filter((_, index) => index !== 9).forEach((line, index) => {
      const source = original.filter((_, i) => i !== 9)[index];
      expect(line).toEqual(source);
    });
    expect(result.every(line => (line.quantity ?? 0) > 0)).toBe(true);
    expect(sumCents(result) + SEPTEMBER_FREIGHT_CENTS).toBe(SEPTEMBER_AMOUNT_DUE_CENTS);
  });

  it('submits the August 7998 surcharge as one unit at its amount', () => {
    const result = normalizeSupplierInvoiceLineAmounts(augustLines(), true);
    expect(result[3]).toMatchObject({ quantity: 1, unitCost: 6422.95, extendedAmount: 6422.95, purchaseOrderLineId: PO_LINE });
    expect(result.every(line => (line.quantity ?? 0) > 0)).toBe(true);
  });

  it('turns an already-zeroed PO-linked line into one unit', () => {
    const lines = [{ ...poLinked(1, 'Surcharge', 0, 0, 100) }];
    expect(alignSupplierInvoiceLineAmounts(lines)[0]).toMatchObject({ quantity: 1, unitCost: 100, extendedAmount: 100 });
  });

  it('sends one unit for every PO-linked line when the invoice prints no quantity column', () => {
    const lines = [poLinked(1, 'Service', null, 50, 250), poLinked(2, 'Fee', null, null, 75)];
    const result = normalizeSupplierInvoiceLineAmounts(lines, false);
    expect(result[0]).toMatchObject({ quantity: 1, unitCost: 250, extendedAmount: 250 });
    expect(result[1]).toMatchObject({ quantity: 1, unitCost: 75, extendedAmount: 75 });
  });

  it('sends one unit, not the printed quantity, when a PO-linked line mismatches its total', () => {
    const lines = [poLinked(1, 'Signs', 37, 29.88, 1110), poLinked(2, 'Service', null, 50, 250)];
    const [signs, service] = alignSupplierInvoiceLineAmounts(lines);
    expect(signs).toMatchObject({ quantity: 1, unitCost: 1110, extendedAmount: 1110 });
    expect(service).toMatchObject({ quantity: 1, unitCost: 250, extendedAmount: 250 });
  });

  it.each([
    ['a non-PO line', { purchaseOrderLineId: null, purchaseOrderLineQuantity: undefined }],
    ['an amount-based PO line', { purchaseOrderLineQuantity: undefined }],
    ['a PO line ordered with quantity 0', { purchaseOrderLineQuantity: 0 }],
    ['a line whose PO reference is omitted', { omitPurchaseOrderLineReference: true }],
  ])('still submits an amount-only line on %s as quantity 0', (_name, overrides) => {
    const line = { ...poLinked(1, 'Surcharge', null, null, 100), ...overrides } as FinalInvoiceLine;
    expect(requiresPositivePoQuantity(line)).toBe(false);
    expect(normalizeSupplierInvoiceLineAmounts([line], true)[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 100 });
  });

  it('leaves a credit on a quantity-based PO line untouched', () => {
    const credit = { ...poLinked(1, 'Credit', null, null, -50), hasDiscount: true };
    expect(requiresPositivePoQuantity(credit)).toBe(false);
    expect(alignSupplierInvoiceLineAmounts([credit])).toEqual([credit]);
  });

  it('leaves lines on a quantity-split PO line to the split-quantity rules', () => {
    const split = { quantity: 5, worktagReference: [] } as any;
    const line = { ...poLinked(1, 'Surcharge', null, null, 100), supplierInvoiceSplitLineData: [split, split] };
    expect(requiresPositivePoQuantity(line)).toBe(false);
    expect(alignSupplierInvoiceLineAmounts([line])[0]).toMatchObject({ quantity: 0, unitCost: 0 });
  });

  it('amount-only retry keeps a positive quantity on quantity-based PO lines and zeroes the rest', () => {
    const poLine = poLinked(1, 'Widgets', 10, 5, 50);
    const plain: FinalInvoiceLine = { lineOrder: 2, description: 'Widgets', quantity: 10, unitCost: 5, extendedAmount: 50 };
    const [first, second] = applyAmountOnlyLineRetry([poLine, plain]);
    expect(first).toMatchObject({ quantity: 1, unitCost: 50, extendedAmount: 50 });
    expect(second).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 50 });
  });

  it('positive-quantity retry rewrites only the named zero-quantity lines', () => {
    const zeroed = { ...poLinked(1, 'Surcharge', 0, 0, 100) };
    const untouched = poLinked(2, 'Units', 5, 2, 10);
    const [first, second] = applyPositivePoQuantityRetry([zeroed, untouched], new Set([1]));
    expect(first).toMatchObject({ quantity: 1, unitCost: 100, extendedAmount: 100, forcePositivePoQuantity: true });
    expect(second).toBe(untouched);
  });

  describe('totals that differ from quantity x PO unit cost only by rounding (Semicolon 26-2177)', () => {
    const splits = [{ quantity: 14, worktagReference: [] }, { quantity: 40, worktagReference: [] }] as any;
    const priced = (
      lineOrder: number,
      quantity: number | null,
      total: number,
      poQuantity: number,
      poUnitCost: number | null,
      overrides: Partial<FinalInvoiceLine> = {}
    ): FinalInvoiceLine => ({
      ...poLinked(lineOrder, `Line ${lineOrder}`, quantity, null, total),
      purchaseOrderLineQuantity: poQuantity,
      purchaseOrderLineUnitCost: poUnitCost,
      supplierInvoiceSplitLineData: splits,
      ...overrides,
    });

    it('keeps the printed quantity and takes the unit cost from the total on all three lines', () => {
      const result = normalizeSupplierInvoiceLineAmounts([
        priced(1, 54, 12888.71, 54, 238.68),
        priced(2, 12, 2550.39, 12, 212.54),
        priced(3, 76, 814.38, 76, 10.72),
      ], true);
      expect(result.map(line => [line.quantity, line.unitCost, line.extendedAmount])).toEqual([
        [54, 238.679815, 12888.71],
        [12, 212.5325, 2550.39],
        [76, 10.715526, 814.38],
      ]);
      expect(result.every(line => line.unitCostFromLineTotal && line.purchaseOrderLineId === PO_LINE)).toBe(true);
      expect(sumCents(result)).toBe(1625348);
    });

    it('also applies to a printed unit cost that misses the total by a few cents', () => {
      const [line] = alignSupplierInvoiceLineAmounts([{ ...priced(1, 54, 12888.71, 54, 238.68), unitCost: 238.68 }]);
      expect(line).toMatchObject({ quantity: 54, unitCost: 238.679815, extendedAmount: 12888.71 });
    });

    it('pins the per-unit bound: a gap under a cent a unit passes, a larger one is a price change', () => {
      const [under] = alignSupplierInvoiceLineAmounts([priced(1, 54, 12888.23, 54, 238.68)]);
      expect(under).toMatchObject({ quantity: 54, unitCost: 238.670926, unitCostFromLineTotal: true });
      const [over] = alignSupplierInvoiceLineAmounts([priced(1, 54, 12888, 54, 238.68)]);
      expect(over).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 12888 });
      expect(over.unitCostFromLineTotal).toBeUndefined();
    });

    it('leaves a non-split quantity PO line to the one-unit rule', () => {
      const [line] = alignSupplierInvoiceLineAmounts([
        priced(1, 54, 12888.71, 54, 238.68, { supplierInvoiceSplitLineData: undefined }),
      ]);
      expect(line).toMatchObject({ quantity: 1, unitCost: 12888.71, extendedAmount: 12888.71 });
      expect(line.unitCostFromLineTotal).toBeUndefined();
    });

    it.each([
      ['a quantity above the PO line quantity', priced(1, 60, 12888.71, 54, 238.68)],
      ['a misread quantity whose implied unit cost is far from the PO price', priced(1, 5, 12888.71, 54, 238.68)],
      ['a PO line with no unit cost', priced(1, 54, 12888.71, 54, null)],
      ['a line with no printed quantity', priced(1, null, 12888.71, 54, 238.68)],
      ['a line whose PO reference is omitted', priced(1, 54, 12888.71, 54, 238.68, { omitPurchaseOrderLineReference: true })],
    ])('keeps today\'s behavior for %s', (_name, line) => {
      const [result] = alignSupplierInvoiceLineAmounts([line]);
      expect(result.unitCostFromLineTotal).toBeUndefined();
      expect(result.unitCost === 0 || result.unitCost === 12888.71 || result.quantity === 1).toBe(true);
    });

    it('leaves a discounted line to the net unit cost rule', () => {
      const [line] = alignSupplierInvoiceLineAmounts([
        { ...priced(1, 45, 1966.95, 45, 46.5), unitCost: 46.5, hasDiscount: true },
      ]);
      expect(line).toMatchObject({ quantity: 45, unitCost: 43.71 });
      expect(line.unitCostFromLineTotal).toBeUndefined();
    });

    it('drops the marker when the amount-only retry rewrites the line', () => {
      const [line] = alignSupplierInvoiceLineAmounts([priced(1, 54, 12888.71, 54, 238.68)]);
      const [retried] = applyAmountOnlyLineRetry([line]);
      expect(retried.unitCostFromLineTotal).toBeUndefined();
    });

    it('names the lines in an AP note', () => {
      const result = normalizeSupplierInvoiceLineAmounts([priced(1, 54, 12888.71, 54, 238.68)], true);
      const note = unitCostFromLineTotalNote(result);
      expect(note).toContain('"Line 1" (54 x 238.679815 vs PO unit cost 238.68)');
      expect(note).toContain('by less than a cent a unit');
      expect(unitCostFromLineTotalNote([poLinked(1, 'Plain', 2, 5, 10)])).toBeUndefined();
    });
  });

  it('copies the PO unit cost with the quantity and drops it when the line is detached', () => {
    const base = {
      lineOfBusinessId: null, costCenterId: null, fundId: null, spendCategoryId: null,
      worktagsReference: [], description: null, memo: null, shipToAddressId: null, splitLineData: [],
    };
    const [matched] = overlayPoWorktagsFromPurchaseOrder(
      [{ lineOrder: 1, description: 'Goods', purchaseOrderLineId: 'GOODS-1' }],
      [{ ...base, lineOrder: 1, purchaseOrderLineId: 'GOODS-1', quantity: 54, unitCost: 238.68 }]
    );
    expect(matched).toMatchObject({ purchaseOrderLineQuantity: 54, purchaseOrderLineUnitCost: 238.68 });
    const [detached] = overlaySharedPoWorktagsOnUnmatchedLines([{ ...matched, unitCostFromLineTotal: true }], undefined);
    expect(detached.purchaseOrderLineUnitCost).toBeUndefined();
    expect(detached.unitCostFromLineTotal).toBeUndefined();
  });

  it('copies the PO line quantity onto matched invoice lines but not service lines', () => {
    const base = {
      lineOfBusinessId: null, costCenterId: null, fundId: null, spendCategoryId: null,
      worktagsReference: [], description: null, memo: null, shipToAddressId: null, splitLineData: [],
    };
    const result = overlayPoWorktagsFromPurchaseOrder(
      [
        { lineOrder: 1, description: 'Goods', purchaseOrderLineId: 'GOODS-1' },
        { lineOrder: 2, description: 'Service', purchaseOrderLineId: 'SERVICE-1' },
      ],
      [
        { ...base, lineOrder: 1, purchaseOrderLineId: 'GOODS-1', quantity: 28000 },
        { ...base, lineOrder: 2, purchaseOrderLineId: 'SERVICE-1', quantity: null },
      ]
    );
    expect(result[0].purchaseOrderLineQuantity).toBe(28000);
    expect(result[1].purchaseOrderLineQuantity).toBeNull();
  });

  it('drops the PO line quantity when the line is detached from the PO', () => {
    const [line] = overlaySharedPoWorktagsOnUnmatchedLines([poLinked(1, 'Fee', null, null, 10)], undefined);
    expect(line.purchaseOrderLineId).toBeNull();
    expect(line.purchaseOrderLineQuantity).toBeUndefined();
  });
});

describe('positivePoQuantityNote', () => {
  const poLine = (lineOrder: number, quantity: number | null, extendedAmount: number): FinalInvoiceLine => ({
    lineOrder,
    description: `Line ${lineOrder}`,
    quantity,
    unitCost: quantity == null ? null : extendedAmount / quantity,
    extendedAmount,
    purchaseOrderLineId: 'POL-1',
    purchaseOrderLineQuantity: 100,
  });

  it('names only the lines that changed to one unit', () => {
    const before = [poLine(1, 1, 10), poLine(2, null, 2222.53), poLine(3, 5, 25)];
    const note = positivePoQuantityNote(before, normalizeSupplierInvoiceLineAmounts(before, true));
    expect(note).toContain('"Line 2" ($2,222.53)');
    expect(note).toContain('Submitted as quantity 1 at the line amount');
    expect(note).not.toContain('Line 1');
    expect(note).not.toContain('Line 3');
  });

  it('names a line printed as quantity 1 whose unit cost did not match its total', () => {
    const before = [{ ...poLine(1, 1, 75), unitCost: 50 }, poLine(2, 1, 10)];
    const note = positivePoQuantityNote(before, normalizeSupplierInvoiceLineAmounts(before, true));
    expect(note).toContain('"Line 1" ($75.00)');
    expect(note).not.toContain('Line 2');
  });

  it('returns nothing when no line needed the change', () => {
    const before = [poLine(1, 2, 10)];
    expect(positivePoQuantityNote(before, normalizeSupplierInvoiceLineAmounts(before, true))).toBeUndefined();
    const plain: FinalInvoiceLine[] = [{ lineOrder: 1, description: 'Fee', quantity: null, unitCost: null, extendedAmount: 5 }];
    expect(positivePoQuantityNote(plain, normalizeSupplierInvoiceLineAmounts(plain, true))).toBeUndefined();
  });
});

describe('single price read as a unit price (SUPIN-471803)', () => {
  const base = { lineOrder: 1, description: 'Bank of America x Golf with Us/First Tee Programming Participant Fees' };

  it('submits quantity 9 at $75.00 once the line total is $675.00', () => {
    const [line] = normalizeSupplierInvoiceLineAmounts([{ ...base, quantity: 9, unitCost: 75, extendedAmount: 675 }], true);
    expect(line).toMatchObject({ quantity: 9, unitCost: 75, extendedAmount: 675 });
  });

  it('still goes amount-only when only the single price was read', () => {
    const [line] = normalizeSupplierInvoiceLineAmounts([{ ...base, quantity: 9, unitCost: null, extendedAmount: 75 }], true);
    expect(line).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 75 });
  });
});

describe('unit price beside a line total that is not their product (SUPIN-472062)', () => {
  const base = { lineOrder: 1, description: 'eSign Non 8879', quantity: 23, unitCost: 1.25 };

  it('submits quantity 23 at $1.25 once the line total is $28.75', () => {
    const [line] = normalizeSupplierInvoiceLineAmounts([{ ...base, extendedAmount: 28.75 }], true);
    expect(line).toMatchObject({ quantity: 23, unitCost: 1.25, extendedAmount: 28.75 });
  });

  it('still goes amount-only at the printed total when it is not the product', () => {
    const [line] = normalizeSupplierInvoiceLineAmounts([{ ...base, extendedAmount: 30.65 }], true);
    expect(line).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 30.65 });
  });
});

describe('free rows', () => {
  const row = (description: string, unitCost: string | null, totalPrice: string | null, extra: Partial<ExtractedInvoiceLine> = {}): ExtractedInvoiceLine => (
    { description, quantity: 1, unitCost, totalPrice, hasDiscount: null, ...extra }
  );
  const free = row('Business Approved Free Diagnostics', null, '$0.00');
  const priced = row('Display', null, '$659.00');

  it.each([
    ['a $0.00 total', row('Free diagnostics', null, '$0.00')],
    ['a zero total and unit cost', row('Free diagnostics', '0', '0.00')],
    ['a zero unit cost alone', row('Free diagnostics', '$0.00', null)],
    ['N/C', row('Forks', null, 'N/C')],
    ['a parenthesised zero', row('Free diagnostics', null, '($0.00)')],
    ['a plain 0', row('Free diagnostics', null, '0')],
    ['Included', row('Setup', null, 'Included')],
  ])('treats a row printed with %s as free', (_name, candidate) => {
    expect(isFreeRow(candidate)).toBe(true);
  });

  it.each([
    ['a priced row', priced],
    ['a comped row that prints a positive unit cost', row('Comped repair', '$50.00', '$0.00')],
    ['a row with no price', row('Note', null, null)],
    ['a row with an unreadable price', row('Misc', null, 'TBD')],
    ['text that merely contains a zero', row('Misc', null, 'TBD 0')],
    ['a tiny positive total', row('Pennies', null, '$0.0004')],
    ['a tiny positive unit cost', row('Pennies', '$0.0004', null)],
    ['a $0.00 freight row', row('Freight', null, '$0.00')],
    ['a $0.00 sales tax row', row('Sales Tax', null, '$0.00')],
    ['a discount-marked row', row('Courtesy discount', null, '$0.00', { hasDiscount: true })],
  ])('keeps %s', (_name, candidate) => {
    expect(isFreeRow(candidate)).toBe(false);
  });

  it('removes the free rows and names them', () => {
    const result = removeFreeRows([free, priced]);
    expect(result.rows).toEqual([priced]);
    expect(result.removed).toEqual([free]);
    expect(freeRowsNote(result.removed)).toBe(
      'Row "Business Approved Free Diagnostics" was left off the invoice lines because it prints no charge. '
      + 'It adds nothing to the total, and a zero-quantity line cannot be invoiced against a PO line ordered by quantity.'
    );
  });

  it('keeps every row when all of them are free', () => {
    expect(removeFreeRows([free, row('Setup', null, 'N/C')])).toEqual({ rows: [free, row('Setup', null, 'N/C')], removed: [] });
  });

  it('keeps every row when the only others print no price', () => {
    const unpriced = row('Note', null, null);
    expect(removeFreeRows([free, unpriced]).removed).toEqual([]);
  });

  it('lists a few rows and counts the rest', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(name => ({ description: name }));
    expect(freeRowsNote(many)).toContain('"A", "B", "C", "D", "E", 2 more');
    expect(freeRowsNote([])).toBeUndefined();
  });
});

describe('lines that bill nothing', () => {
  const PO_LINE = 'ITEM_ORDER_LINE-3-30291';
  const line = (lineOrder: number, description: string, quantity: number | null, unitCost: number | null, extendedAmount: number | null, extra: Partial<FinalInvoiceLine> = {}): FinalInvoiceLine => ({
    lineOrder, description, quantity, unitCost, extendedAmount, hasDiscount: false, purchaseOrderLineId: PO_LINE, purchaseOrderLineQuantity: 1, ...extra,
  });

  it('a $0.00 PO-linked row aligns to quantity 0, which is what removeZeroAmountLines takes out', () => {
    const aligned = normalizeSupplierInvoiceLineAmounts([line(1, 'Free diagnostics', 1, null, 0), line(2, 'Display', 1, null, 659)], true);
    expect(aligned[0]).toMatchObject({ quantity: 0, unitCost: 0, extendedAmount: 0 });
    expect(aligned[1]).toMatchObject({ quantity: 1, unitCost: 659, extendedAmount: 659 });

    const result = removeZeroAmountLines(aligned);
    expect(result.lines.map(kept => kept.description)).toEqual(['Display']);
    expect(result.removed.map(removed => removed.description)).toEqual(['Free diagnostics']);
  });

  it('keeps a $0.00 tax line', () => {
    const lines = [line(1, 'Display', 1, 659, 659), line(2, 'Sales Tax', 1, null, 0)];
    expect(removeZeroAmountLines(lines)).toEqual({ lines, removed: [] });
  });

  it('keeps a line with a nonzero three-decimal amount', () => {
    const lines = [line(1, 'Display', 1, 659, 659), line(2, 'Fraction of a cent', 1, null, 0.001)];
    expect(removeZeroAmountLines(lines)).toEqual({ lines, removed: [] });
  });

  it('describes merged zero lines as billing $0.00 as read', () => {
    expect(zeroAmountLinesNote([{ description: 'Comped repair' }])).toBe(
      'Line "Comped repair" bills $0.00 as read, so it was left off the invoice lines. '
      + 'It adds nothing to the total, and a zero-quantity line cannot be invoiced against a PO line ordered by quantity.'
    );
    expect(zeroAmountLinesNote([])).toBeUndefined();
  });

  it('positive-quantity retry keeps a credit while leaving off the $0.00 line', () => {
    const credit = line(3, 'Credit', 1, null, -10, { hasDiscount: true, purchaseOrderLineId: null });
    const result = applyPositivePoQuantityRetry([line(1, 'Free diagnostics', 0, 0, 0), line(2, 'Surcharge', 0, 0, 100), credit], new Set([1, 2]));
    expect(result.map(kept => kept.description)).toEqual(['Surcharge', 'Credit']);
  });

  it('leaves the invoice alone when no priced line would remain', () => {
    const lines = [line(1, 'Free diagnostics', 0, 0, 0), line(2, 'Setup', 0, 0, 0)];
    expect(removeZeroAmountLines(lines)).toEqual({ lines, removed: [] });
  });

  it('keeps credits, discount-marked lines, freight, and lines with an amount', () => {
    const lines = [
      line(1, 'Display', 1, 659, 659),
      line(2, 'Credit', 1, null, -10),
      line(3, 'Courtesy', 0, 0, 0, { hasDiscount: true }),
      line(4, 'Freight', 0, 0, 0),
      line(5, 'Unknown amount', null, null, null),
    ];
    expect(removeZeroAmountLines(lines)).toEqual({ lines, removed: [] });
  });

  it('positive-quantity retry leaves off a zero-amount line and keeps the priced ones', () => {
    const zeroFree = line(1, 'Free diagnostics', 0, 0, 0);
    const surcharge = line(2, 'Surcharge', 0, 0, 100);
    const result = applyPositivePoQuantityRetry([zeroFree, surcharge], new Set([1, 2]));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ description: 'Surcharge', quantity: 1, unitCost: 100, extendedAmount: 100, forcePositivePoQuantity: true });
  });

  it('positive-quantity retry keeps a zero-amount line when no priced line would remain', () => {
    const lines = [line(1, 'Free diagnostics', 0, 0, 0)];
    expect(applyPositivePoQuantityRetry(lines, new Set([1]))).toEqual(lines);
  });
});

describe('removeRateOnlyRows', () => {
  const priced = (description: string, quantity: number, unitCost: string, totalPrice: string, tableNumber = 1) =>
    ({ description, quantity, unitCost, totalPrice, hasDiscount: false, tableNumber });
  const labor = [
    priced('Lead Technician', 5, '$800.00', '$4,000.00'),
    priced('Audio Engineer', 4, '$700.00', '$2,800.00'),
    priced('Stagehand', 10, '$300.00', '$3,000.00'),
  ];
  const rateOnly = { description: 'Project Coordinator', quantity: null, unitCost: '$500.00', totalPrice: '', hasDiscount: false, tableNumber: 1 };

  it('leaves off a row that prints a rate and no amount in a table where the other rows print one', () => {
    const result = removeRateOnlyRows([...labor, rateOnly]);

    expect(result.rows).toEqual(labor);
    expect(result.removed).toEqual([rateOnly]);
    expect(rateOnlyRowsNote(result.removed)).toBe(
      'Row "Project Coordinator" ($500.00) prints a rate but no amount while the other rows in the table print an amount, so it was left off the invoice lines and adds nothing to the total. '
      + 'Confirm with the supplier whether it is billed before approving.'
    );
  });

  it('keeps a row that prints any quantity, a printed 1 and a fraction included, and leaves off one with a blank quantity cell', () => {
    const counted = { ...rateOnly, description: 'Consulting', unitCost: '$200.00' };

    for (const quantity of [2, 1, 0.5]) {
      expect(removeRateOnlyRows([...labor, { ...counted, quantity }])).toEqual({ rows: [...labor, { ...counted, quantity }], removed: [] });
    }
    expect(removeRateOnlyRows([...labor, counted]).removed).toEqual([counted]);
  });

  it('judges each table on its own rows', () => {
    const otherTable = [{ ...rateOnly, tableNumber: 2 }, priced('Rate card hourly', 1, '$95.00', '', 2)];

    expect(removeRateOnlyRows([...labor, ...otherTable])).toEqual({ rows: [...labor, ...otherTable], removed: [] });
  });

  it('keeps a row, and does not pool rows, when the table number is unknown', () => {
    const unknown = <T extends object>(row: T) => ({ ...row, tableNumber: null });
    const rows = [...labor.map(unknown), unknown(rateOnly)];

    expect(removeRateOnlyRows(rows)).toEqual({ rows, removed: [] });
    const mixed = [...labor, unknown(rateOnly)];
    expect(removeRateOnlyRows(mixed)).toEqual({ rows: mixed, removed: [] });
  });

  it('keeps the row when fewer than three rows print an amount', () => {
    const rows = [labor[0], labor[1], rateOnly];

    expect(removeRateOnlyRows(rows)).toEqual({ rows, removed: [] });
  });

  it('keeps the row when too many priced rows leave the amount blank', () => {
    const rows = [...labor, rateOnly, { ...rateOnly, description: 'Runner' }, { ...rateOnly, description: 'Driver' }];

    expect(removeRateOnlyRows(rows)).toEqual({ rows, removed: [] });
  });

  it('keeps a table that prints unit prices only', () => {
    const rows = [1, 2, 3, 4].map(n => ({ description: `Item ${n}`, quantity: n, unitCost: '$10.00', totalPrice: '', hasDiscount: false, tableNumber: 1 }));

    expect(removeRateOnlyRows(rows)).toEqual({ rows, removed: [] });
  });

  it('keeps freight, tax, discount, and zero-rate rows', () => {
    const kept = [
      { ...rateOnly, description: 'Freight' },
      { ...rateOnly, description: 'Sales Tax' },
      { ...rateOnly, description: 'Courtesy', hasDiscount: true },
      { ...rateOnly, description: 'Standby', unitCost: '$0.00' },
    ];

    expect(removeRateOnlyRows([...labor, ...kept]).removed).toEqual([]);
  });

  it('lists a few rows and counts the rest', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(description => ({ description }));

    expect(rateOnlyRowsNote(many)).toContain('"A", "B", "C", "D", "E", 2 more');
    expect(rateOnlyRowsNote([])).toBeUndefined();
  });
});

describe('chargeReconciliationMessages with an unitemized supplier summary', () => {
  const unreconciled = { lineTotal: 13900, freight: 400, tax: 900, amountDue: 16600 };
  const reconciliation = { lines: [], duplicateFreightLines: [], duplicateTaxLines: [], unreconciled };

  it('keeps the mismatch sentence and points at the unitemized amount when it is the whole difference', () => {
    expect(chargeReconciliationMessages(reconciliation, { unitemizedSummaryCents: 140000 })).toEqual([
      'Lines $13,900.00 + freight $400.00 + tax $900.00 = $15,200.00, but the amount due is $16,600.00. '
      + 'The $1,400.00 difference is the unitemized amount in the supplier\'s summary (see Supplier summary review); confirm it with the supplier before approving.',
    ]);
  });

  it('keeps the generic sentence when the difference is not the unitemized amount', () => {
    expect(chargeReconciliationMessages(reconciliation, { unitemizedSummaryCents: 130000 })).toEqual([
      'Lines $13,900.00 + freight $400.00 + tax $900.00 = $15,200.00, but the amount due is $16,600.00. Review lines and header charges.',
    ]);
    expect(chargeReconciliationMessages(reconciliation)).toEqual([
      'Lines $13,900.00 + freight $400.00 + tax $900.00 = $15,200.00, but the amount due is $16,600.00. Review lines and header charges.',
    ]);
  });
});
