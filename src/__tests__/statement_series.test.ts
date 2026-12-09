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
    [
      'an aging summary that shows nothing past due although earlier charges are unpaid',
      [september, { ...october, aging: { currentCents: 4_500_000, days30Cents: 0, days60Cents: 0, days90PlusCents: 0 } }],
      /shows \$0\.00 past due, but the payments it lists leave \$20,000\.00 unpaid/,
    ],
    [
      'an aging summary whose past due is more than the plan leaves unpaid',
      [september, { ...october, aging: { currentCents: 2_000_000, days30Cents: 2_500_000, days60Cents: 0, days90PlusCents: 0 } }],
      /shows \$25,000\.00 past due/,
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

  it('drops a per-row charge note that described the lines it replaced', () => {
    const applied = applyStatementSeries(readResult({ extractedPerRowChargeNote: 'Service charges were folded into the rows.' }), contextFor([september, october], 0));

    expect(applied.extractedPerRowChargeNote).toBeNull();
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
    expect(lines.join(' ')).toContain('Only the $20,000.00 still owed was billed.');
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

describe('statements dated in the same month', () => {
  it('are refused because their generated invoice numbers would collide', () => {
    const result = planStatementSeries([
      figures({ statementDate: '2026-10-05', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, newChargesCents: 5_000, balanceDueCents: 15_000 }),
    ]);

    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toContain('same month');
  });
});

describe('a final statement that pays the account in full', () => {
  it('marks both statements settled when the printed balance is zero', () => {
    const { statements } = plan([
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, payments: [{ label: 'Payment', date: '2026-10-05', amountCents: 10_000 }], newChargesCents: 0, balanceDueCents: 0 }),
    ]);

    expect(statements.map((statement) => statement.owedCents)).toEqual([0, 0]);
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

  it('applies no budget when the heading budgets do not tie to what the statement bills', () => {
    const headed = [
      { label: 'A', amount: '$5,000.00', sourceHeading: 'September' },
      { label: 'B', amount: '$1,000.00', sourceHeading: 'September' },
      { label: 'C', amount: '$25,000.00', sourceHeading: 'October' },
    ];

    const selection = selectSeriesBudgets(headed, series, []);

    expect(selection.splits).toEqual([]);
    expect(selection.review).toContain('cannot be divided among the statements');
  });

  it('never hands one undersized budget on as the coding of a whole statement', () => {
    const sixtyOfHundred = contextFor(
      [figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }), figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, payments: [{ label: 'Payment', date: null, amountCents: 10_000 }], newChargesCents: 10_000, balanceDueCents: 10_000 })],
      0
    );
    const headed = [
      { label: 'A', amount: '$60.00', sourceHeading: 'September' },
      { label: 'B', amount: '$100.00', sourceHeading: 'October' },
    ];

    const selection = selectSeriesBudgets(headed, sixtyOfHundred, [10_000]);

    expect(selection.splits).toEqual([]);
    expect(selection.review).toBeDefined();
  });

  it('gives two statements with equal totals the same pair of budgets to neither', () => {
    const equal = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, newChargesCents: 10_000, balanceDueCents: 20_000 }),
    ];
    const pair = [
      { label: 'A', amount: '$30.00', sourceHeading: null },
      { label: 'B', amount: '$70.00', sourceHeading: null },
    ];

    for (const index of [0, 1]) {
      const selection = selectSeriesBudgets(pair, contextFor(equal, index), []);
      expect(selection.splits).toEqual([]);
      expect(selection.review).toBeDefined();
    }
  });

  it('divides interchangeable budgets only when exactly one division fits, and never gives a budget to two statements', () => {
    const equal = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 20_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 20_000, newChargesCents: 20_000, balanceDueCents: 40_000 }),
    ];
    const four = ['A', 'B', 'C', 'D'].map((label) => ({ label, amount: '$100.00', sourceHeading: null }));

    const first = selectSeriesBudgets(four, contextFor(equal, 0), []);
    const second = selectSeriesBudgets(four, contextFor(equal, 1), []);

    expect(first.splits).toEqual([]);
    expect(first.review).toContain('could not be told apart');
    expect(second.splits).toEqual([]);
  });

  it('keeps a known heading for one budget when other budgets have no heading', () => {
    const mixed = [
      { label: 'A', amount: '$7,000.00', sourceHeading: 'From October Statement' },
      { label: 'B', amount: '$12,000.00', sourceHeading: null },
      { label: 'C', amount: '$8,000.00', sourceHeading: null },
      { label: 'D', amount: '$18,000.00', sourceHeading: null },
    ];

    expect(selectSeriesBudgets(mixed, series, []).splits.map((split) => split.label)).toEqual(['B', 'C']);
    expect(selectSeriesBudgets(mixed, contextFor([september, october], 1), []).splits.map((split) => split.label)).toEqual(['A', 'D']);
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

  it('applies no budget when the difference matches no printed row', () => {
    const partial = [
      { label: 'A', amount: '$12,000.00', sourceHeading: null },
      { label: 'B', amount: '$7,800.00', sourceHeading: null },
    ];

    const selection = selectSeriesBudgets(partial, series, [10_000]);

    expect(selection.splits).toEqual([]);
    expect(selection.uncodedResidualCents).toBeUndefined();
    expect(selection.review).toBeDefined();
  });

  it('reports budgets it cannot tell apart', () => {
    const twins = [
      { label: 'A', amount: '$10,000.00', sourceHeading: null },
      { label: 'B', amount: '$10,000.00', sourceHeading: null },
      { label: 'C', amount: '$10,000.00', sourceHeading: null },
    ];

    const selection = selectSeriesBudgets(twins, series, []);

    expect(selection.splits).toEqual([]);
    expect(selection.review).toBeDefined();
  });

  it('never applies percentage or amount-less splits to one statement of several', () => {
    const percent = [{ label: 'A', amount: null, sourceHeading: 'September' }, { label: 'B', amount: null, sourceHeading: 'September' }];

    for (const index of [0, 1]) {
      const selection = selectSeriesBudgets(percent, contextFor([september, october], index), []);
      expect(selection.splits).toEqual([]);
      expect(selection.review).toBeDefined();
    }
  });

  it('leaves percentage splits to the usual checks when only one statement is billed', () => {
    const settled = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, payments: [{ label: 'Payment', date: null, amountCents: 10_000 }], newChargesCents: 5_000, balanceDueCents: 5_000 }),
    ];
    const percent = [{ label: 'A', amount: null, sourceHeading: null }, { label: 'B', amount: null, sourceHeading: null }];

    expect(selectSeriesBudgets(percent, contextFor(settled, 1), []).splits).toBe(percent);
  });

  it('does not hand a lone budget headed to another statement to this statement', () => {
    const lone = [{ label: 'A', amount: '$6,000.00', sourceHeading: 'September' }];

    for (const index of [0, 1]) {
      expect(selectSeriesBudgets(lone, contextFor([september, october], index), []).splits).toEqual([]);
    }
  });

  it('keeps a heading that names no statement apart from an unheaded budget', () => {
    const absentMonth = [
      { label: 'A', amount: '$20,000.00', sourceHeading: 'November Statement' },
      { label: 'B', amount: '$25,000.00', sourceHeading: null },
    ];

    for (const index of [0, 1]) {
      const selection = selectSeriesBudgets(absentMonth, contextFor([september, october], index), []);
      expect(selection.splits).toEqual([]);
      expect(selection.review).toContain('does not name exactly one of these statements');
    }
  });

  it('requires a full date in a heading to match the statement day, and accepts a month alone', () => {
    const book = (heading: string) => [
      { label: 'A', amount: '$20,000.00', sourceHeading: heading },
      { label: 'B', amount: '$25,000.00', sourceHeading: 'October 25, 2026 statement' },
    ];
    const sep = (heading: string) => selectSeriesBudgets(book(heading), contextFor([september, october], 0), []);

    expect(sep('September 5, 2026 statement').splits).toEqual([]);
    expect(sep('5th of September').splits).toEqual([]);
    expect(sep('September 25, 2026 statement').splits.map((split) => split.label)).toEqual(['A']);
    expect(sep('Sep 25').splits.map((split) => split.label)).toEqual(['A']);
    expect(sep('September 2026 statement').splits.map((split) => split.label)).toEqual(['A']);
  });

  it('compares a whole numeric date in a heading, including a two-digit year', () => {
    const sep = (heading: string) => selectSeriesBudgets([
      { label: 'A', amount: '$20,000.00', sourceHeading: heading },
      { label: 'B', amount: '$25,000.00', sourceHeading: 'October 25, 2026 statement' },
    ], contextFor([september, october], 0), []);

    expect(sep('09/25/26').splits.map((split) => split.label)).toEqual(['A']);
    expect(sep('09/25/2026').splits.map((split) => split.label)).toEqual(['A']);
    expect(sep('09/25/25').splits).toEqual([]);
    expect(sep('9-25-2025').splits).toEqual([]);
    expect(sep('09/05/26').splits).toEqual([]);
  });

  describe('a single dollar budget when only one statement is billed', () => {
    const settled = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, payments: [{ label: 'Payment', date: null, amountCents: 10_000 }], newChargesCents: 10_000, balanceDueCents: 10_000 }),
    ];
    const lone = (amount: string) => [{ label: 'A', amount, sourceHeading: null }];

    it('codes the statement when the budget matches what it bills', () => {
      expect(selectSeriesBudgets(lone('$100.00'), contextFor(settled, 1), []).splits).toHaveLength(1);
    });

    it('codes it with the remainder uncoded when a printed row explains the gap', () => {
      const selection = selectSeriesBudgets(lone('$60.00'), contextFor(settled, 1), [4_000]);

      expect(selection.splits).toHaveLength(1);
      expect(selection.uncodedResidualCents).toBe(4_000);
    });

    it('applies no budget when no printed row explains the gap', () => {
      const selection = selectSeriesBudgets(lone('$60.00'), contextFor(settled, 1), [1_500]);

      expect(selection.splits).toEqual([]);
      expect(selection.review).toBeDefined();
    });
  });

  it('gives a budget headed to a statement that is not billed to nobody', () => {
    const settled = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, payments: [{ label: 'Payment', date: null, amountCents: 10_000 }], newChargesCents: 5_000, balanceDueCents: 5_000 }),
    ];
    const headed = [
      { label: 'A', amount: '$100.00', sourceHeading: 'September' },
      { label: 'B', amount: '$50.00', sourceHeading: 'October' },
    ];

    expect(selectSeriesBudgets(headed, contextFor(settled, 1), []).splits).toEqual([]);
  });

  it('never lets two workers take the same budget when only one of them can explain its shortfall', () => {
    const hundreds = [
      figures({ statementDate: '2026-09-25', balanceDueCents: 10_000 }),
      figures({ statementDate: '2026-10-25', previousBalanceCents: 10_000, newChargesCents: 10_000, balanceDueCents: 20_000 }),
    ];
    const ninetyAndSeventy = [
      { label: 'A', amount: '$90.00', sourceHeading: null },
      { label: 'B', amount: '$70.00', sourceHeading: null },
    ];
    const hundredAndNinety = [
      { label: 'A', amount: '$100.00', sourceHeading: null },
      { label: 'B', amount: '$90.00', sourceHeading: null },
    ];

    for (const index of [0, 1]) {
      expect(selectSeriesBudgets(ninetyAndSeventy, contextFor(hundreds, index), [1_000]).splits).toEqual([]);
    }
    const earlier = selectSeriesBudgets(hundredAndNinety, contextFor(hundreds, 0), [1_000]);
    const later = selectSeriesBudgets(hundredAndNinety, contextFor(hundreds, 1), [1_000]);
    expect(earlier.splits.map((split) => split.label)).toEqual(['A']);
    expect(later.splits.map((split) => split.label)).toEqual(['B']);
    expect(later.uncodedResidualCents).toBe(1_000);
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

  it('fails closed when the two reads disagree on the aging summary', async () => {
    const withAging = (current: string, past: string) => {
      const result = read();
      Object.assign(result.statements[1], { agingCurrent: current, aging30: past, aging60: '0', aging90Plus: '0' });
      return result;
    };
    mockGetAiResponse.mockResolvedValueOnce(withAging('25,000.00', '20,000.00') as never).mockResolvedValueOnce(withAging('45,000.00', '0') as never);

    const outcome = await readStatementSeries(documents);

    expect(outcome).toEqual({ status: 'failed', reason: 'two reads of the statements disagree on the aging summary of oct.pdf' });
  });

  it('fails closed when a read cannot be used', async () => {
    mockGetAiResponse.mockResolvedValueOnce(read() as never).mockRejectedValueOnce(new Error('model down'));

    const outcome = await readStatementSeries(documents);

    expect(outcome.status).toBe('failed');
    expect((outcome as { reason: string }).reason).toContain('could not be read reliably');
  });

  it('accepts a printed zero balance but not a credit balance', async () => {
    const zero = read();
    zero.statements[1].balanceDue = '0.00' as never;
    mockGetAiResponse.mockResolvedValue(zero as never);
    expect((await readStatementSeries(documents)).status).toBe('agreed');

    const credit = read();
    credit.statements[1].balanceDue = '-5.00' as never;
    mockGetAiResponse.mockResolvedValue(credit as never);
    const outcome = await readStatementSeries(documents);
    expect(outcome.status).toBe('failed');
    expect((outcome as { reason: string }).reason).toContain('balance due of oct.pdf could not be read');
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
