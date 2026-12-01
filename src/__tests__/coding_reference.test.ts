jest.mock('@pga/logger', () => ({ debug: jest.fn() }));
jest.mock('../lib/workday.js', () => ({
  executeWorkdayQuery: jest.fn(),
  getSupplierInvoice: jest.fn(),
}));

import {
  applyCodingReference,
  codingReferenceReviewLine,
  explicitCoding,
  formatCodingReferenceNotes,
  lookupCodingReference,
  parseReferenceInvoice,
  reconcileLineFallbacks,
  type ExplicitCoding,
  type ReferenceInvoiceCoding,
} from '../lib/coding_reference.js';
import {
  detectCodingReference,
  dropInvoiceNumberWorktags,
  redactCodingReferences,
} from '../lib/coding_reference_text.js';
import { sourceEmailBody } from '../lib/email_coding_text.js';
import type { FinalInvoiceLine } from '../lib/invoice_lines.js';
import { executeWorkdayQuery, getSupplierInvoice } from '../lib/workday.js';

const AP_NOTE = 'Use exact same coding as SUPIN-900124 for Company, CC, SC, LOB, Memo';

const ref = (descriptor: string | undefined, ...ids: Array<[string, string]>) => ({
  ...(descriptor ? { $attributes: { Descriptor: descriptor } } : {}),
  ID: ids.map(([type, value]) => ({ $attributes: { type }, $value: value })),
});

const noneExplicit: ExplicitCoding = {
  company: false, costCenter: false, spendCategory: false, lineOfBusiness: false, fund: false, event: false,
};

function referenceInvoice(overrides: Partial<ReferenceInvoiceCoding> = {}): ReferenceInvoiceCoding {
  return {
    invoiceNumber: 'SUPIN-900124',
    workdayId: 'ref-wid',
    canceled: false,
    company: { workdayId: 'company-alpha-wid', referenceId: '801', name: 'Sample Company Alpha', origin: 'reference' },
    lines: [
      { costCenterId: 'CC-A', fundId: 'FUND-A', spendCategoryId: 'SC-A', lineOfBusiness: { id: 'LOB-A', type: 'Organization_Reference_ID' }, memo: 'Alpha memo', otherWorktags: [] },
      { costCenterId: 'CC-B', fundId: 'FUND-B', spendCategoryId: 'SC-B', lineOfBusiness: { id: 'LOB-B', type: 'Custom_Organization_Reference_ID' }, memo: 'Beta memo', eventWid: 'event-wid-b', otherWorktags: [] },
    ],
    ...overrides,
  };
}

const lines = (): FinalInvoiceLine[] => [
  { lineOrder: 1, description: 'Widgets', costCenterId: 'CC0000', fundId: null, spendCategoryId: null, lineOfBusinessId: 'Default_Line_Of_Business', memo: 'Own memo 1' },
  { lineOrder: 2, description: 'Gadgets', costCenterId: 'CC0000', fundId: null, spendCategoryId: null, lineOfBusinessId: 'Default_Line_Of_Business', memo: 'Own memo 2' },
];

describe('detectCodingReference', () => {
  it('reads the invoice number and the fields an AP note lists', () => {
    const detection = detectCodingReference({ adminConversationParts: `<p>${AP_NOTE}</p>` });
    expect(detection.request).toEqual({
      invoiceNumber: 'SUPIN-900124',
      fields: ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'memo'],
    });
  });

  it('copies every field but the memo for a bare "same coding"', () => {
    const detection = detectCodingReference({ adminConversationParts: 'Please code this the same as SUPIN-900124.' });
    expect(detection.request?.fields).toEqual(['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'fund', 'event']);
  });

  it('reads a note in the email body too', () => {
    const detection = detectCodingReference({ plainTextBody: 'Hello\nCoding: same as supin 900124 for fund and event' });
    expect(detection.request).toEqual({ invoiceNumber: 'SUPIN-900124', fields: ['fund', 'event'] });
  });

  it('ignores an invoice number that is not about coding', () => {
    expect(detectCodingReference({ adminConversationParts: 'Possible duplicate of SUPIN-900124, please check.' })).toEqual({});
  });

  it.each([
    'This replaces SUPIN-900124; please match the PO.',
    'Attached is a copy. SUPIN-900124 was the original.',
    'Duplicate of SUPIN-900124, the company resent it.',
    'The same company resent SUPIN-900124 with the events list.',
    'SUPIN-900124 was coded to the wrong cost center.',
    'SUPIN-900124 was coded as a capital expense.',
    "Don't use the CC from SUPIN-900124.",
    "Don't use the coding from SUPIN-900124.",
    'SUPIN-900124 has the wrong tax code.',
    'SUPIN-900124 is the zip code lookup job.',
  ])('does not read "%s" as a coding request', (note) => {
    expect(detectCodingReference({ adminConversationParts: note })).toEqual({});
    const email = { adminConversationParts: note };
    expect(redactCodingReferences(email, detectCodingReference(email))).toBe(email);
  });

  it.each([
    ['Use the CC and SC from SUPIN-900124', ['costCenter', 'spendCategory']],
    ['Same company as SUPIN-900124', ['company']],
    ['Please copy the memo from SUPIN-900124', ['memo']],
    ['Please use the coding from SUPIN-900124', ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'fund', 'event']],
    ['Code it like SUPIN-900124', ['company', 'costCenter', 'spendCategory', 'lineOfBusiness', 'fund', 'event']],
  ])('reads "%s" as a coding request', (note, fields) => {
    expect(detectCodingReference({ adminConversationParts: note }).request).toEqual({ invoiceNumber: 'SUPIN-900124', fields });
  });

  it('ignores the invoice own number', () => {
    expect(detectCodingReference({ adminConversationParts: AP_NOTE }, { ownInvoiceNumber: 'SUPIN-900124' })).toEqual({});
  });

  it('reports several different invoices as ambiguous', () => {
    const detection = detectCodingReference({
      adminConversationParts: 'Use the same coding as SUPIN-900124.\nActually, copy the coding from SUPIN-900125.',
    });
    expect(detection.request).toBeUndefined();
    expect(detection.ambiguous).toEqual(['SUPIN-900124', 'SUPIN-900125']);
  });
});

describe('redactCodingReferences', () => {
  it('removes the invoice number everywhere and keeps the source email boundary', () => {
    const emailContext = {
      plainTextBody: `Please find the invoice attached.\n\n${AP_NOTE}`,
      conversationParts: AP_NOTE,
      adminConversationParts: AP_NOTE,
    };
    const redacted = redactCodingReferences(emailContext, detectCodingReference(emailContext));
    expect(JSON.stringify(redacted)).not.toContain('900124');
    expect(redacted?.adminConversationParts).toContain('[earlier invoice]');
    expect(sourceEmailBody(redacted)).toBe('Please find the invoice attached.');
  });

  it('leaves text alone when no coding reference was found', () => {
    const emailContext = { plainTextBody: 'Duplicate of SUPIN-900124?' };
    expect(redactCodingReferences(emailContext, detectCodingReference(emailContext))).toBe(emailContext);
  });
});

describe('dropInvoiceNumberWorktags', () => {
  it('clears a worktag the model read from an invoice number', () => {
    const result = {
      emailWorktags: {
        company: { extracted: 'SUPIN-900124', name: null, workdayId: null, referenceId: null },
        costCenter: { extracted: 'Marketing', name: 'Marketing', code: '4100' },
      },
      emailBudgetSplits: null,
    } as any;
    const cleaned = dropInvoiceNumberWorktags(result) as any;
    expect(cleaned.emailWorktags.company).toBeNull();
    expect(cleaned.emailWorktags.costCenter.code).toBe('4100');
  });
});

describe('parseReferenceInvoice', () => {
  it('reads company and line coding in line order', () => {
    const parsed = parseReferenceInvoice({
      Company_Reference: ref('Sample Company Alpha', ['WID', 'company-alpha-wid'], ['Company_Reference_ID', '801']),
      Invoice_Line_Replacement_Data: [
        {
          Line_Order: 2,
          Memo: 'Beta memo',
          Spend_Category_Reference: ref(undefined, ['Spend_Category_ID', 'SC-B']),
          Worktags_Reference: [ref(undefined, ['Cost_Center_Reference_ID', 'CC-B']), ref(undefined, ['Fund_ID', 'FUND-B'])],
        },
        {
          Line_Order: 1,
          Memo: 'Alpha memo',
          Spend_Category_Reference: ref(undefined, ['Spend_Category_ID', 'SC-A']),
          Worktags_Reference: [
            ref(undefined, ['Cost_Center_Reference_ID', 'CC-A']),
            ref(undefined, ['Custom_Organization_Reference_ID', 'LOB-A']),
            ref(undefined, ['WID', 'event-wid-a'], ['Organization_Reference_ID', 'EVT-A']),
          ],
        },
      ],
    }, { invoiceNumber: 'SUPIN-900124', workdayId: 'ref-wid' });

    expect(parsed.company).toEqual({ workdayId: 'company-alpha-wid', referenceId: '801', name: 'Sample Company Alpha', origin: 'reference' });
    expect(parsed.lines.map((line) => line.costCenterId)).toEqual(['CC-A', 'CC-B']);
    expect(parsed.lines[0]).toMatchObject({
      spendCategoryId: 'SC-A',
      memo: 'Alpha memo',
      lineOfBusiness: { id: 'LOB-A', type: 'Custom_Organization_Reference_ID' },
    });
    expect(parsed.lines[0].otherWorktags).toEqual([{ ids: ['event-wid-a', 'EVT-A'], wid: 'event-wid-a', refId: 'EVT-A' }]);
    expect(parsed.lines[1].fundId).toBe('FUND-B');
  });
});

describe('lookupCodingReference', () => {
  const context = { workdayConfig: {} as any };
  const request = { invoiceNumber: 'SUPIN-900124', fields: ['costCenter' as const] };
  const invoiceBody = {
    Invoice_Line_Replacement_Data: [{
      Line_Order: 1,
      Worktags_Reference: [ref(undefined, ['Cost_Center_Reference_ID', 'CC-A']), ref(undefined, ['WID', 'event-wid-a'])],
    }],
  };

  beforeEach(() => {
    jest.mocked(executeWorkdayQuery).mockReset();
    jest.mocked(getSupplierInvoice).mockReset();
  });

  it('finds the invoice by number and picks the event out of the other worktags', async () => {
    jest.mocked(executeWorkdayQuery).mockResolvedValue({ data: [{ workdayID: 'ref-wid', invoiceNumber: 'SUPIN-900124', isCanceled: false }] });
    jest.mocked(getSupplierInvoice).mockResolvedValue(invoiceBody);

    const lookup = await lookupCodingReference(context, request, {
      resolveOrgWorktagKinds: async () => new Map([['event-wid-a', 'event' as const]]),
    });

    expect(jest.mocked(executeWorkdayQuery).mock.calls[0][1]).toContain("invoiceNumber = 'SUPIN-900124'");
    expect(lookup.status).toBe('found');
    if (lookup.status === 'found') {
      expect(lookup.coding.lines[0]).toMatchObject({ costCenterId: 'CC-A', eventWid: 'event-wid-a' });
    }
  });

  it('reports a missing invoice', async () => {
    jest.mocked(executeWorkdayQuery).mockResolvedValue({ data: [] });
    expect(await lookupCodingReference(context, request)).toEqual({ status: 'not_found' });
    expect(getSupplierInvoice).not.toHaveBeenCalled();
  });

  it('never reads the invoice being coded', async () => {
    jest.mocked(executeWorkdayQuery).mockResolvedValue({ data: [{ workdayID: 'own-wid', isCanceled: false }] });
    expect(await lookupCodingReference(context, request, { excludeWorkdayId: 'own-wid' })).toEqual({ status: 'not_found' });
  });

  it('prefers the live invoice over a canceled one and refuses two live ones', async () => {
    jest.mocked(getSupplierInvoice).mockResolvedValue(invoiceBody);
    jest.mocked(executeWorkdayQuery).mockResolvedValueOnce({ data: [
      { workdayID: 'canceled-wid', isCanceled: true },
      { workdayID: 'live-wid', isCanceled: false },
    ] });
    const live = await lookupCodingReference(context, request);
    expect(live.status === 'found' && live.coding.workdayId).toBe('live-wid');

    jest.mocked(executeWorkdayQuery).mockResolvedValueOnce({ data: [
      { workdayID: 'live-1', isCanceled: false },
      { workdayID: 'live-2', isCanceled: false },
    ] });
    expect(await lookupCodingReference(context, request)).toEqual({ status: 'ambiguous', matches: 2 });
  });

  it('lets a Workday error propagate so the run fails', async () => {
    jest.mocked(executeWorkdayQuery).mockRejectedValue(new Error('Workday unavailable'));
    await expect(lookupCodingReference(context, request)).rejects.toThrow('Workday unavailable');
  });
});

describe('applyCodingReference', () => {
  const request = (fields: Array<'company' | 'costCenter' | 'spendCategory' | 'lineOfBusiness' | 'fund' | 'event' | 'memo'>) =>
    ({ invoiceNumber: 'SUPIN-900124', fields });

  it('copies line N onto line N for the requested fields only', () => {
    const { lines: next, outcome, relatedLobByCostCenter } = applyCodingReference({
      lines: lines(),
      reference: referenceInvoice(),
      request: request(['costCenter', 'spendCategory', 'lineOfBusiness', 'memo']),
      explicit: noneExplicit,
    });

    expect(outcome).toMatchObject({ status: 'applied', copied: ['costCenter', 'spendCategory', 'lineOfBusiness', 'memo'] });
    expect(next.map((line) => [line.costCenterId, line.spendCategoryId, line.lineOfBusinessId, line.memo])).toEqual([
      ['CC-A', 'SC-A', 'LOB-A', 'Alpha memo'],
      ['CC-B', 'SC-B', 'LOB-B', 'Beta memo'],
    ]);
    expect(next.every((line) => !line.fundId && !line.eventWid)).toBe(true);
    expect(relatedLobByCostCenter.get('CC-B')?.defaultIds).toEqual([{ type: 'Custom_Organization_Reference_ID', value: 'LOB-B' }]);
    expect(relatedLobByCostCenter.has('CC-A')).toBe(false);
  });

  it('copies fund and event when asked', () => {
    const { lines: next, outcome } = applyCodingReference({
      lines: lines(),
      reference: referenceInvoice(),
      request: request(['fund', 'event']),
      explicit: noneExplicit,
    });
    expect(outcome.copied).toEqual(['fund', 'event']);
    expect(next.map((line) => [line.fundId, line.eventWid ?? null])).toEqual([['FUND-A', null], ['FUND-B', 'event-wid-b']]);
  });

  it('leaves every line untouched when the line counts differ', () => {
    const original = lines();
    const { lines: next, outcome } = applyCodingReference({
      lines: original.slice(0, 1),
      reference: referenceInvoice(),
      request: request(['costCenter']),
      explicit: noneExplicit,
    });
    expect(outcome).toMatchObject({ status: 'line_count_mismatch', lineCount: 1, referenceLineCount: 2 });
    expect(next).toEqual(original.slice(0, 1));
  });

  it('keeps coding the note names itself, and keeps a cost center with its line of business', () => {
    const { lines: next, outcome } = applyCodingReference({
      lines: lines(),
      reference: referenceInvoice(),
      request: request(['costCenter', 'lineOfBusiness', 'spendCategory', 'fund']),
      explicit: { ...noneExplicit, costCenter: true, fund: true },
    });
    expect(outcome.copied).toEqual(['spendCategory']);
    expect(outcome.keptExplicit).toEqual(['costCenter', 'lineOfBusiness', 'fund']);
    expect(next.map((line) => [line.costCenterId, line.lineOfBusinessId, line.spendCategoryId, line.fundId ?? null])).toEqual([
      ['CC0000', 'Default_Line_Of_Business', 'SC-A', null],
      ['CC0000', 'Default_Line_Of_Business', 'SC-B', null],
    ]);
  });

  it('moves the line of business with a copied cost center when only the cost center was asked for', () => {
    const { lines: next, relatedLobByCostCenter, outcome } = applyCodingReference({
      lines: lines(), reference: referenceInvoice(), request: request(['costCenter']), explicit: noneExplicit,
    });
    expect(outcome.copied).toEqual(['costCenter', 'lineOfBusiness']);
    expect(next.map((line) => [line.costCenterId, line.lineOfBusinessId])).toEqual([['CC-A', 'LOB-A'], ['CC-B', 'LOB-B']]);
    expect(relatedLobByCostCenter.get('CC-B')?.allowedIds).toEqual([{ type: 'Custom_Organization_Reference_ID', value: 'LOB-B' }]);
  });

  it('clears the line of business when the earlier line has a cost center and none', () => {
    const reference = referenceInvoice();
    reference.lines[0].lineOfBusiness = undefined;
    const { lines: next } = applyCodingReference({ lines: lines(), reference, request: request(['costCenter']), explicit: noneExplicit });
    expect(next.map((line) => [line.costCenterId, line.lineOfBusinessId])).toEqual([['CC-A', null], ['CC-B', 'LOB-B']]);
  });

  it('leaves the line of business alone when the earlier line has no cost center to copy', () => {
    const reference = referenceInvoice();
    reference.lines[0].costCenterId = undefined;
    const { lines: next } = applyCodingReference({ lines: lines(), reference, request: request(['costCenter']), explicit: noneExplicit });
    expect(next.map((line) => [line.costCenterId, line.lineOfBusinessId])).toEqual([['CC0000', 'Default_Line_Of_Business'], ['CC-B', 'LOB-B']]);
  });

  it('adds a copied custom line of business to a cost center that already has related entries', () => {
    const existing = new Map([['CC-B', {
      requiredOnTransaction: false,
      defaultReferenceId: 'LOB-X',
      allowedReferenceIds: ['LOB-X'],
      defaultIds: [{ type: 'Organization_Reference_ID', value: 'LOB-X' }],
      allowedIds: [{ type: 'Organization_Reference_ID', value: 'LOB-X' }],
    }]]);
    const { relatedLobByCostCenter } = applyCodingReference({
      lines: lines(), reference: referenceInvoice(), request: request(['costCenter', 'lineOfBusiness']), explicit: noneExplicit, relatedLobByCostCenter: existing,
    });
    const entry = relatedLobByCostCenter.get('CC-B');
    expect(entry?.defaultReferenceId).toBe('LOB-X');
    expect(entry?.allowedReferenceIds).toEqual(['LOB-X', 'LOB-B']);
    expect(entry?.allowedIds).toContainEqual({ type: 'Custom_Organization_Reference_ID', value: 'LOB-B' });
  });

  it('says the copy depends on line order only when the earlier lines differ from each other', () => {
    const differing = applyCodingReference({ lines: lines(), reference: referenceInvoice(), request: request(['costCenter']), explicit: noneExplicit }).outcome;
    expect(differing.orderSensitive).toBe(true);
    expect(formatCodingReferenceNotes(differing)).toContain('matched to this invoice by line position');
    expect(codingReferenceReviewLine(differing)).toContain('check the line order');

    const reference = referenceInvoice();
    reference.lines[1] = { ...reference.lines[0] };
    const same = applyCodingReference({ lines: lines(), reference, request: request(['costCenter']), explicit: noneExplicit }).outcome;
    expect(same.orderSensitive).toBeUndefined();
    expect(codingReferenceReviewLine(same)).toBeUndefined();
  });

  it('does not blank a line memo the earlier invoice never had', () => {
    const reference = referenceInvoice();
    reference.lines[0].memo = undefined;
    const { lines: next } = applyCodingReference({ lines: lines(), reference, request: request(['memo']), explicit: noneExplicit });
    expect(next.map((line) => line.memo)).toEqual(['Own memo 1', 'Beta memo']);
  });

  it('does not copy onto lines split across purchase order rows', () => {
    const split = lines();
    split[0] = { ...split[0], supplierInvoiceSplitLineData: [{} as any] };
    const { outcome } = applyCodingReference({ lines: split, reference: referenceInvoice(), request: request(['costCenter']), explicit: noneExplicit });
    expect(outcome.status).toBe('split_lines');
  });
});

describe('explicitCoding', () => {
  it('marks what the note and email name', () => {
    expect(explicitCoding({ costCenterId: '4100', fundReferenceId: null }, { workdayId: 'wid' })).toEqual({
      company: true, costCenter: true, spendCategory: false, lineOfBusiness: false, fund: false, event: false,
    });
    expect(explicitCoding(undefined, undefined).company).toBe(false);
  });
});

describe('reconcileLineFallbacks', () => {
  it('drops a fallback flag once every line has the value', () => {
    const coded: FinalInvoiceLine[] = [
      { lineOrder: 1, description: 'A', costCenterId: 'CC-A', fundId: 'FUND-A', spendCategoryId: 'SC-A', lineOfBusinessId: 'LOB-A' },
      { lineOrder: 2, description: 'B', costCenterId: 'CC-B', fundId: null, spendCategoryId: 'SC-B', lineOfBusinessId: 'LOB-B' },
    ];
    expect(reconcileLineFallbacks({ fund: true, costCenter: true, spendCategory: true, lineOfBusiness: true }, coded))
      .toEqual({ fund: true, costCenter: false, spendCategory: false, lineOfBusiness: false });
  });
});

describe('formatCodingReferenceNotes', () => {
  const applied = {
    status: 'applied' as const,
    invoiceNumber: 'SUPIN-900124',
    copied: ['company' as const, 'costCenter' as const, 'lineOfBusiness' as const],
    keptExplicit: ['fund' as const],
    lineCount: 2,
    referenceLineCount: 2,
  };

  it('says what was copied and what was kept', () => {
    const note = formatCodingReferenceNotes(applied);
    expect(note).toContain('copied Company, Cost Center, Line of Business from SUPIN-900124, line by line across 2 lines');
    expect(note).toContain('Kept the coding the note or email names for Fund.');
  });

  it('does not claim a worktag the accepted payload left off', () => {
    const note = formatCodingReferenceNotes(applied, [{ field: 'worktag:lob', label: 'omitted Line of Business worktag' }]);
    expect(note).toContain('copied Company, Cost Center from SUPIN-900124');
    expect(note).toContain('Workday did not accept Line of Business');
  });

  it('flags a repair retry that dropped worktags', () => {
    const note = formatCodingReferenceNotes(applied, [{ field: 'duplicateWorktags', label: 'dropped duplicate worktags' }]);
    expect(note).toContain('A repair retry changed worktags');
  });

  it('explains a line count mismatch', () => {
    const note = formatCodingReferenceNotes({ status: 'line_count_mismatch', invoiceNumber: 'SUPIN-900124', copied: [], keptExplicit: [], lineCount: 3, referenceLineCount: 2, companyDropped: true });
    expect(note).toContain('it has 2 lines and this invoice has 3');
    expect(note).toContain('could not be matched line by line');
    expect(note).toContain('Its company was not used either.');
  });

  it('explains a missing invoice and gives the review line', () => {
    const outcome = { status: 'not_found' as const, invoiceNumber: 'SUPIN-900124', copied: [], keptExplicit: [] };
    expect(formatCodingReferenceNotes(outcome)).toContain('no invoice with that number was found in Workday');
    expect(codingReferenceReviewLine(outcome)).toContain('SUPIN-900124');
    expect(codingReferenceReviewLine(applied)).toBeUndefined();
  });

  it('writes nothing when no coding reference was named', () => {
    expect(formatCodingReferenceNotes(undefined)).toBe('');
  });
});
