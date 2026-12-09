import { getAiResponse } from '../lib/ai.js';
import {
  applyStatementSeries,
  formatStatementSeriesNotes,
  lookupDoublePaymentLeads,
  planStatementSeries,
  readStatementSeries,
  selectSeriesBudgets,
  statementSeriesAmountDueNote,
  statementSeriesContext,
  statementSeriesLines,
  type StatementFigures,
  type StatementSeriesContext,
  type SeriesResultFields,
} from '../lib/statement_series.js';

jest.mock('../lib/ai.js', () => ({ getAiResponse: jest.fn() }));
jest.mock('../lib/office_to_pdf.js', () => ({
  toModelDocument: jest.fn(async (doc: { contentType: string; buffer: Buffer }) => doc),
}));

const mockGetAiResponse = getAiResponse as jest.MockedFunction<typeof getAiResponse>;

// Fictional Lakeview Country Club statements for account 40417.
function figures(overrides: Partial<StatementFigures> & { statementDate: string; balanceDueCents: number }): StatementFigures {
  return {
    fileName: `${overrides.statementDate}.pdf`,
    accountNumber: '40417',
    previousBalanceCents: null,
    payments: [],
    newChargesCents: null,
    aging: null,
    ...overrides,
  };
}

const september = figures({ statementDate: '2026-09-25', balanceDueCents: 8_000_000 });
const october = figures({
  statementDate: '2026-10-25',
  previousBalanceCents: 8_000_000,
  payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amountCents: 6_000_000 }],
  newChargesCents: 2_500_000,
  balanceDueCents: 4_500_000,
});

function plan(figureList: StatementFigures[]) {
  const result = planStatementSeries(figureList);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe('planStatementSeries', () => {
  it('bills the earlier statement only for what the later statement shows is still owed', () => {
    const { statements } = plan([october, september]);

    expect(statements.map((statement) => [statement.statementDate, statement.owedCents])).toEqual([
      ['2026-09-25', 2_000_000],
      ['2026-10-25', 2_500_000],
    ]);
    expect(statements[0].settledBy).toEqual([
      { fileName: '2026-10-25.pdf', statementDate: '2026-10-25', payments: october.payments, appliedCents: 6_000_000 },
    ]);
    expect(statements[0].printedBalanceDueCents).toBe(8_000_000);
    expect(statements[1].printedBalanceDueCents).toBe(4_500_000);
    expect(statements[0].owedCents + statements[1].owedCents).toBe(4_500_000);
  });

  it('applies payments oldest first across a three statement chain and settles a fully paid statement', () => {
    const november = figures({
      statementDate: '2026-11-25',
      previousBalanceCents: 4_500_000,
      payments: [{ label: 'Payment', date: '2026-11-03', amountCents: 2_000_000 }],
      newChargesCents: 1_000_000,
      balanceDueCents: 3_500_000,
    });

    const { statements } = plan([september, october, november]);

    expect(statements.map((statement) => statement.owedCents)).toEqual([0, 2_500_000, 1_000_000]);
    expect(statements[0].settledBy.map((entry) => entry.appliedCents)).toEqual([6_000_000, 2_000_000]);
    expect(statements[1].settledBy).toEqual([]);
  });

  it('derives new charges from the balance when a statement prints no breakdown', () => {
    const { statements } = plan([september, october]);

    expect(statements[0].newChargesCents).toBe(8_000_000);
    expect(statements[0].previousBalanceCents).toBe(0);
  });

  it('keeps a balance carried in before the first statement out of what the first statement bills', () => {
    const first = figures({
      statementDate: '2026-09-25',
      previousBalanceCents: 1_000_000,
      payments: [{ label: 'Payment', date: null, amountCents: 1_000_000 }],
      newChargesCents: 500_000,
      balanceDueCents: 500_000,
    });
    const second = figures({ statementDate: '2026-10-25', previousBalanceCents: 500_000, newChargesCents: 300_000, balanceDueCents: 800_000 });

    expect(plan([first, second]).statements.map((statement) => statement.owedCents)).toEqual([500_000, 300_000]);
  });

  it('corroborates the owed amount with the next statement aging summary', () => {
    const withAging = { ...october, aging: { currentCents: 2_500_000, days30Cents: 2_000_000, days60Cents: 0, days90PlusCents: 0 } };

    expect(plan([september, withAging]).statements[0].agingCorroborated).toBe(true);
  });

  it.each([
    ['a single statement', [september], /fewer than two/],
    ['different accounts', [september, { ...october, accountNumber: '99999' }], /same account/],
    ['no account number', [{ ...september, accountNumber: null }, { ...october, accountNumber: null }], /same account/],
    ['two statements with one date', [september, { ...october, statementDate: '2026-09-25' }], /same date/],
    ['a statement that does not add up', [september, { ...october, balanceDueCents: 4_600_000 }], /does not add up/],
    ['a broken chain', [september, { ...october, previousBalanceCents: 7_900_000, newChargesCents: null, balanceDueCents: 1_900_000 + 2_500_000 }], /not the \$80,000\.00 balance due/],
    [
      'an overpayment',
      [september, { ...october, payments: [{ label: 'Payment', date: null, amountCents: 9_000_000 }], newChargesCents: 2_500_000, balanceDueCents: 1_500_000 }],
      /does not add up|more than the balance/,
    ],
    [
      'an aging summary that does not total the balance due',
      [september, { ...october, aging: { currentCents: 2_500_000, days30Cents: 1_000_000, days60Cents: 0, days90PlusCents: 0 } }],
      /aging summary/,
    ],
  ])('refuses %s', (_name, input, reason) => {
    const result = planStatementSeries(input as StatementFigures[]);

    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toMatch(reason);
  });
});

function contextFor(figureList: StatementFigures[], index: number): StatementSeriesContext {
  return statementSeriesContext(plan(figureList), index);
}

function readResult(overrides: Partial<SeriesResultFields> = {}): SeriesResultFields {
  return {
    extractedInvoiceDate: null,
    extractedAmountDue: '$80,000.00',
    extractedInvoiceLines: [
      { description: '1001 - Banquet', totalPrice: '70,000.00', tableNumber: 1 },
      { description: '1002 - Rooms', totalPrice: '10,000.00', tableNumber: 1 },
    ],
    extractedFreightAmount: null,
    extractedFreightLabel: null,
    extractedTaxAmount: '$4,000.00',
    extractedTaxLabel: 'Tax',
    extractedTaxRate: null,
    extractedOtherCharges: [{ label: '1001 - TAX', amount: '4,000.00' }],
    extractedSummaryCharges: [{ label: '1001 - SVC/GRAT', amount: '500.00' }],
    extractedSummaryCategories: null,
    extractedLineSubtotal: { label: 'Subtotal', amount: '80,000.00' },
    extractedPartialPayment: null,
    extractedPriorPayments: null,
    extractedStatementBalances: null,
    extractedRetainage: null,
    ...overrides,
  };
}

describe('applyStatementSeries', () => {
  it('replaces an earlier statement with one line for what is still owed', () => {
    const applied = applyStatementSeries(readResult(), contextFor([september, october], 0));

    expect(applied.extractedAmountDue).toBe('20000.00');
    expect(applied.extractedInvoiceDate).toBe('2026-09-25');
    expect(applied.extractedInvoiceLines).toHaveLength(1);
    expect(applied.extractedInvoiceLines?.[0]).toMatchObject({ totalPrice: '20000.00', quantity: null, unitCost: null });
    expect(applied.extractedInvoiceLines?.[0].description).toContain('Sep 2026 statement');
    expect(applied.extractedInvoiceLines?.[0].description).toContain('$60,000.00 paid per the Oct 25, 2026 statement');
    expect(applied.extractedTaxAmount).toBeNull();
    expect(applied.extractedOtherCharges).toBeNull();
    expect(applied.extractedSummaryCharges).toBeNull();
    expect(applied.extractedLineSubtotal).toBeNull();
  });

  it('books only the new charges of a statement that carries a balance forward, keeping its own lines', () => {
    const read = readResult({
      extractedAmountDue: '$45,000.00',
      extractedStatementBalances: { previousBalance: '$80,000.00', newCharges: '$25,000.00' },
      extractedPriorPayments: [{ label: 'ACH Payment Received', amount: '$60,000.00' }],
    });

    const applied = applyStatementSeries(read, contextFor([september, october], 1));

    expect(applied.extractedAmountDue).toBe('$25,000.00');
    expect(applied.extractedInvoiceLines).toBe(read.extractedInvoiceLines);
    expect(applied.extractedPriorPayments).toBeNull();
    expect(applied.extractedStatementBalances).toBeNull();
    expect(applied.extractedInvoiceDate).toBe('2026-10-25');
  });

  it('keeps an amount due that already equals the new charges', () => {
    const applied = applyStatementSeries(readResult({ extractedAmountDue: '$25,000.00' }), contextFor([september, october], 1));

    expect(applied.extractedAmountDue).toBe('$25,000.00');
    expect(applied.extractedStatementCarryForward).toBeNull();
  });

  it('refuses an amount due the series does not know', () => {
    expect(() => applyStatementSeries(readResult({ extractedAmountDue: '$51,000.00' }), contextFor([september, october], 0)))
      .toThrow(/matches none of the statement series figures/);
  });

  it('refuses a statement with nothing left to bill', () => {
    const november = figures({
      statementDate: '2026-11-25',
      previousBalanceCents: 4_500_000,
      payments: [{ label: 'Payment', date: null, amountCents: 2_000_000 }],
      newChargesCents: 1_000_000,
      balanceDueCents: 3_500_000,
    });

    expect(() => applyStatementSeries(readResult(), contextFor([september, october, november], 0))).toThrow(/nothing left to bill/);
  });
});

describe('statement series notes', () => {
  it('explains the remainder and flags a possible double payment', () => {
    const lines = statementSeriesLines(contextFor([september, october], 0));

    expect(lines[0]).toContain('Statement 1 of 2 from account 40417');
    expect(lines.join(' ')).toContain('prints $80,000.00');
    expect(lines.join(' ')).toContain('payments of $60,000.00 on 10/5 (ACH Payment Received)');
    expect(lines.join(' ')).toContain('Only the $20,000.00 still owed was booked, as one line.');
    expect(lines.join(' ')).toContain('Possible double payment');
  });

  it('names invoices that could already cover the paid part', () => {
    const text = formatStatementSeriesNotes(contextFor([september, october], 0), {
      sameAsPrintedBalance: { status: 'found', invoiceNumbers: ['SUPIN-1001'] },
      sameAsPayment: { status: 'none' },
    });

    expect(text).toContain('SUPIN-1001 from this supplier has the same total as the printed balance ($80,000.00)');
  });

  it('says the later statement carries earlier balances that are booked separately', () => {
    const lines = statementSeriesLines(contextFor([september, october], 1));

    expect(lines.join(' ')).toContain('includes $20,000.00 carried forward from earlier statements in this series');
    expect(lines.join(' ')).toContain("Only this statement's $25,000.00 of charges was booked.");
    expect(statementSeriesAmountDueNote(contextFor([september, october], 1))).toBe("this statement's charges only, $45,000.00 printed");
    expect(statementSeriesAmountDueNote(contextFor([september, october], 0))).toBe('balance still owed, $80,000.00 printed');
  });

  it('adds nothing for an invoice outside a series', () => {
    expect(formatStatementSeriesNotes(undefined)).toBe('');
  });
});

describe('lookupDoublePaymentLeads', () => {
  it('searches only a statement that later payments settled, for the printed balance and for the paid part', async () => {
    const find = jest.fn(async (_supplierWID: string, totalCents: number) => (totalCents === 8_000_000 ? ['SUPIN-1'] : []));
    const { statements } = plan([september, october]);

    const leads = await lookupDoublePaymentLeads(statements[0], { supplierWID: 'wid-1', find });
    const none = await lookupDoublePaymentLeads(statements[1], { supplierWID: 'wid-1', find });

    expect(leads).toEqual({ sameAsPrintedBalance: { status: 'found', invoiceNumbers: ['SUPIN-1'] }, sameAsPayment: { status: 'none' } });
    expect(none).toBeUndefined();
    expect(find.mock.calls.map(([, total]) => total)).toEqual([8_000_000, 6_000_000]);
  });

  it('never blocks when the supplier is the default supplier', async () => {
    const find = jest.fn();
    const leads = await lookupDoublePaymentLeads(plan([september, october]).statements[0], { supplierWID: 'default', defaultSupplierWID: 'default', find });

    expect(leads).toEqual({ sameAsPrintedBalance: { status: 'not_checked' }, sameAsPayment: { status: 'not_checked' } });
    expect(find).not.toHaveBeenCalled();
  });
});

describe('selectSeriesBudgets', () => {
  const series = contextFor([september, october], 0);
  const budgets = [
    { label: 'A', amount: '$12,000.00', sourceHeading: null },
    { label: 'B', amount: '$8,000.00', sourceHeading: null },
    { label: 'C', amount: '$15,000.00', sourceHeading: null },
    { label: 'D', amount: '$10,000.00', sourceHeading: null },
  ];

  it('picks the one set of budgets that totals what the statement bills', () => {
    expect(selectSeriesBudgets(budgets, series, []).splits.map((split) => split.label)).toEqual(['A', 'B']);
    expect(selectSeriesBudgets(budgets, contextFor([september, october], 1), []).splits.map((split) => split.label)).toEqual(['C', 'D']);
  });

  it('uses the heading the email lists each budget under when every budget has one', () => {
    const headed = [
      { label: 'A', amount: '$5,000.00', sourceHeading: 'From September Statement' },
      { label: 'B', amount: '$15,000.00', sourceHeading: 'From September Statement' },
      { label: 'C', amount: '$25,000.00', sourceHeading: 'From October Statement' },
    ];

    expect(selectSeriesBudgets(headed, series, []).splits.map((split) => split.label)).toEqual(['A', 'B']);
    expect(selectSeriesBudgets(headed, contextFor([september, october], 1), []).splits.map((split) => split.label)).toEqual(['C']);
  });

  it('does not override a heading with amounts that do not tie', () => {
    const headed = [
      { label: 'A', amount: '$5,000.00', sourceHeading: 'September' },
      { label: 'B', amount: '$1,000.00', sourceHeading: 'September' },
      { label: 'C', amount: '$25,000.00', sourceHeading: 'October' },
    ];

    const selection = selectSeriesBudgets(headed, series, []);

    expect(selection.splits.map((split) => split.label)).toEqual(['A', 'B']);
    expect(selection.review).toContain('total $6,000.00, not the $20,000.00 billed');
  });

  it('sets apart one printed row the email leaves uncoded', () => {
    const october25 = contextFor([september, october], 1);
    const partial = [
      { label: 'A', amount: '$12,000.00', sourceHeading: null },
      { label: 'B', amount: '$8,000.00', sourceHeading: null },
      { label: 'C', amount: '$14,800.00', sourceHeading: null },
      { label: 'D', amount: '$10,000.00', sourceHeading: null },
    ];

    const selection = selectSeriesBudgets(partial, october25, [2_480_000, 20_000]);

    expect(selection.splits.map((split) => split.label)).toEqual(['C', 'D']);
    expect(selection.uncodedResidualCents).toBe(20_000);
  });

  it('leaves the budgets alone when the difference matches no printed row', () => {
    const partial = [
      { label: 'A', amount: '$12,000.00', sourceHeading: null },
      { label: 'B', amount: '$7,800.00', sourceHeading: null },
    ];

    const selection = selectSeriesBudgets(partial, series, [10_000]);

    expect(selection.splits).toBe(partial);
    expect(selection.uncodedResidualCents).toBeUndefined();
  });

  it('reports budgets it cannot tell apart', () => {
    const twins = [
      { label: 'A', amount: '$10,000.00', sourceHeading: null },
      { label: 'B', amount: '$10,000.00', sourceHeading: null },
      { label: 'C', amount: '$10,000.00', sourceHeading: null },
    ];

    const selection = selectSeriesBudgets(twins, series, []);

    expect(selection.splits).toBe(twins);
    expect(selection.review).toContain('could not be told apart');
  });

  it('leaves percentage budgets to the usual checks', () => {
    const percent = [{ label: 'A', amount: null, sourceHeading: null }, { label: 'B', amount: null, sourceHeading: null }];

    expect(selectSeriesBudgets(percent, series, []).splits).toBe(percent);
  });
});

describe('readStatementSeries', () => {
  const documents = [
    { fileName: 'sep.pdf', contentType: 'application/pdf', buffer: Buffer.from('a') },
    { fileName: 'oct.pdf', contentType: 'application/pdf', buffer: Buffer.from('b') },
  ];
  const read = (overrides: { octPaymentAmount?: string } = {}) => ({
    statements: [
      {
        fileNumber: 1, statementDate: '2026-09-25', accountNumber: '40417', previousBalance: null, payments: [],
        newCharges: null, balanceDue: '80,000.00', agingCurrent: null, aging30: null, aging60: null, aging90Plus: null,
      },
      {
        fileNumber: 2, statementDate: '10/25/2026', accountNumber: '40417', previousBalance: '80,000.00',
        payments: [{ label: 'ACH Payment Received', date: '2026-10-05', amount: overrides.octPaymentAmount ?? '60,000.00' }],
        newCharges: '25,000.00', balanceDue: '45,000.00', agingCurrent: null, aging30: null, aging60: null, aging90Plus: null,
      },
    ],
  });

  beforeEach(() => mockGetAiResponse.mockReset());

  it('returns the figures when two reads agree on every one', async () => {
    mockGetAiResponse.mockResolvedValue(read() as never);

    const outcome = await readStatementSeries(documents);

    expect(outcome.status).toBe('agreed');
    expect(plan((outcome as { statements: StatementFigures[] }).statements).statements.map((statement) => statement.owedCents)).toEqual([2_000_000, 2_500_000]);
    expect(mockGetAiResponse).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the two reads disagree on a payment', async () => {
    mockGetAiResponse.mockResolvedValueOnce(read() as never).mockResolvedValueOnce(read({ octPaymentAmount: '63,000.00' }) as never);

    const outcome = await readStatementSeries(documents);

    expect(outcome).toEqual({ status: 'failed', reason: 'two reads of the statements disagree on the payments of oct.pdf' });
  });

  it('fails closed when a read cannot be used', async () => {
    mockGetAiResponse.mockResolvedValueOnce(read() as never).mockRejectedValueOnce(new Error('model down'));

    const outcome = await readStatementSeries(documents);

    expect(outcome.status).toBe('failed');
    expect((outcome as { reason: string }).reason).toContain('could not be read reliably');
  });

  it('fails closed when a balance due cannot be read', async () => {
    const unreadable = read();
    unreadable.statements[0].balanceDue = null as never;
    mockGetAiResponse.mockResolvedValue(unreadable as never);

    const outcome = await readStatementSeries(documents);

    expect(outcome.status).toBe('failed');
    expect((outcome as { reason: string }).reason).toContain('balance due of sep.pdf could not be read');
  });
});
