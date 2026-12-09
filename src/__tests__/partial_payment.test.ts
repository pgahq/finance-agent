import {
  amountDueGapCents,
  hasPrintedRetainage,
  amountDueShortfallCents,
  formatLineSubtotalNotes,
  formatPartialPaymentNotes,
  lineSubtotalReviewNote,
  poTotalReviewNote,
  lineSubtotalShortfallCents,
  planBalanceInvoice,
  planPartialPayment,
  resolveBalancePoLineTie,
  resolveLumpSumPoLine,
  reviewAmountDueGapCents,
  secondReadRowsNote,
  subtotalFreightCents,
  selectBalancePoLine,
  selectDepositPoLine,
  sumExtractedLineCents,
  type BalanceInvoiceInput,
  type PartialPaymentInput,
  verifiedBalanceReason,
} from '../lib/partial_payment.js';
import { smallDueConsumedPoLine, smallDueEmailBalance, smallDueEmailBody, smallDueHeader, smallDueOpenPoLine, smallDueRows } from './fixtures/event_final_balance_small_due.js';
import {
  supin470584Header,
  supin470584PoLines,
  supin470584ProductionRows,
  supin470584Rows,
} from './fixtures/supin_470584.js';

import { supin472322Header, supin472322PoLines, supin472322ProductionRows, supin472322Rows } from './fixtures/supin_472322.js';
import { summaryCreditCents } from '../lib/header_charges.js';
import { eventFinalBalanceHeader as tiedFinalBillHeader, eventFinalBalanceLineAmount as tiedFinalBillLineAmount, eventFinalBalanceRows as tiedFinalBillRows } from './fixtures/event_final_balance.js';
import { TIED_APRIL_PO_LINE_ID, TIED_JANUARY_PO_LINE_ID, tiedBalanceHeader, tiedBalancePoLines, tiedBalanceRows } from './fixtures/remaining_balance_tied_po_lines.js';
import { supin472108Header, supin472108ProductionRows, supin472108Rows } from './fixtures/supin_472108.js';
import { supin471692Header, supin471692Payments, supin471692Rows } from './fixtures/supin_471692.js';
import {
  payAppNoContractSumHeader,
  payAppNoContractSumPoLines,
  payAppNoContractSumRetainage,
  payAppNoContractSumRows,
  payAppNoContractSumSinglePoLine,
} from './fixtures/pay_app_no_contract_sum.js';
import { supin474922Header, supin474922Payments, supin474922PrintedHeader, supin474922PrintedRetainage, supin474922Retainage, supin474922Rows } from './fixtures/supin_474922.js';
import {
  remainingBalanceAmbiguousPoLines,
  remainingBalanceFinalPaymentPoLine,
  remainingBalanceOverageDeposits,
  remainingBalanceOverageHeader,
  remainingBalanceOverageRows,
  remainingBalanceShortPoLine,
  remainingBalanceUnlabeledSinglePoLine,
} from './fixtures/remaining_balance_po_overage.js';
import { eventFinalBalanceHeader, eventFinalBalanceLineAmount, eventFinalBalancePoLine, eventFinalBalanceRows } from './fixtures/event_final_balance.js';

const poLines = supin470584PoLines as any[];

function input(overrides: Partial<PartialPaymentInput> = {}): PartialPaymentInput {
  return {
    partialPayment: supin470584Header.extractedPartialPayment,
    lineSubtotal: supin470584Header.extractedLineSubtotal,
    amountDue: supin470584Header.extractedAmountDue,
    lines: supin470584Rows,
    poLines,
    ...overrides,
  };
}

describe('SUPIN-470584 fixture', () => {
  it('has 28 rows that total the printed $38,255.00, and the production read is one row short', () => {
    expect(supin470584Rows).toHaveLength(28);
    expect(sumExtractedLineCents(supin470584Rows)).toBe(3825500);
    expect(supin470584ProductionRows).toHaveLength(27);
    expect(sumExtractedLineCents(supin470584ProductionRows)).toBe(3420500);
  });

  it('prints two identical Fresh Cut Floral Centerpieces rows under different headings', () => {
    const floral = supin470584Rows.filter(line => line.description === 'Fresh Cut Floral Centerpieces');
    expect(floral).toHaveLength(2);
    expect(floral[0]).toMatchObject({ quantity: 30, unitCost: '$135.00', totalPrice: '$4,050.00' });
    expect(floral[1]).toMatchObject({ quantity: 30, unitCost: '$135.00', totalPrice: '$4,050.00' });
    expect(floral[0].sectionLabel).not.toBe(floral[1].sectionLabel);
  });
});

describe('lineSubtotalShortfallCents and lineSubtotalReviewNote', () => {
  const subtotal = supin470584Header.extractedLineSubtotal;

  it('reports the $4,050.00 missing from the production read', () => {
    expect(lineSubtotalShortfallCents(supin470584ProductionRows, subtotal)).toBe(405000);
  });

  it('reports nothing when the rows total the printed subtotal', () => {
    expect(lineSubtotalShortfallCents(supin470584Rows, subtotal)).toBeUndefined();
    expect(lineSubtotalReviewNote(supin470584Rows, subtotal)).toBeUndefined();
  });

  it('names the row whose amount equals the gap', () => {
    expect(lineSubtotalReviewNote(supin470584ProductionRows, subtotal)).toBe(
      'The extracted lines total $34,205.00, but the document prints $38,255.00 as "Total Cost of Contracted Services".'
      + ' The $4,050.00 difference equals "Fresh Cut Floral Centerpieces"; check whether that row is printed more than once.'
    );
  });

  it('says a row may not have been read when no row equals the gap', () => {
    const lines = supin470584Rows.filter((_, index) => index !== 0);
    expect(lineSubtotalReviewNote(lines, subtotal)).toContain('The $750.00 difference may be a row that was not read.');
  });

  it('flags rows that total more than the printed subtotal', () => {
    const lines = [...supin470584Rows, supin470584Rows[0]];
    expect(lineSubtotalReviewNote(lines, subtotal)).toContain('Check for a row that was read twice or a charge that is not a line.');
    expect(lineSubtotalShortfallCents(lines, subtotal)).toBeUndefined();
  });

  it('does nothing without a printed subtotal or with a row that has no total', () => {
    expect(lineSubtotalReviewNote(supin470584ProductionRows, null)).toBeUndefined();
    expect(lineSubtotalReviewNote(supin470584ProductionRows, { label: 'Sub Total', amount: 'see below' })).toBeUndefined();
    expect(lineSubtotalReviewNote([{ description: 'Travel', totalPrice: null }], subtotal)).toBeUndefined();
    expect(lineSubtotalReviewNote([], subtotal)).toBeUndefined();
  });

  it('tells AP which rows only a second read found', () => {
    expect(secondReadRowsNote(null)).toBeUndefined();
    expect(secondReadRowsNote([])).toBeUndefined();
    expect(secondReadRowsNote([{ description: 'Fresh Cut Floral Centerpieces', totalPrice: '$4,050.00' }]))
      .toBe('A second read of the document added a row the first read missed: "Fresh Cut Floral Centerpieces" $4,050.00. Check it against the PDF.');
    const many = Array.from({ length: 7 }, (_, index) => ({ description: `Row ${index + 1}`, totalPrice: null }));
    expect(secondReadRowsNote(many)).toBe('A second read of the document added 7 rows the first read missed: "Row 1", "Row 2", "Row 3", "Row 4", "Row 5", and 2 more. Check them against the PDF.');
  });

  it('formats the Workday note', () => {
    expect(formatLineSubtotalNotes(undefined)).toBe('');
    expect(formatLineSubtotalNotes('x')).toBe('\n\nLine subtotal review: x');
    expect(formatPartialPaymentNotes(undefined)).toBe('');
    expect(formatPartialPaymentNotes('x')).toBe('\n\nDeposit invoice: x');
  });
});

describe('amount due gap (SUPIN-472108)', () => {
  const base = {
    amountDue: supin472108Header.extractedAmountDue,
    tax: supin472108Header.extractedTaxAmount,
  };
  const subtotal = supin472108Header.extractedLineSubtotal;

  it('counts a no-charge row as $0 instead of making the sum unreadable', () => {
    expect(sumExtractedLineCents([
      { description: 'Forks', totalPrice: 'N/C' },
      { description: 'Rental', totalPrice: '$10.00' },
      { description: 'Standard Fee', totalPrice: 'Included' },
    ])).toBe(1000);
    expect(sumExtractedLineCents([{ description: 'Rental', totalPrice: 'TBD' }])).toBeUndefined();
  });

  it('reports the $417.32 the delivery and pickup rows are worth', () => {
    expect(amountDueGapCents({ ...base, lines: supin472108ProductionRows })).toBe(41732);
    expect(amountDueShortfallCents({ ...base, lines: supin472108ProductionRows })).toBe(41732);
  });

  it('reports zero once the rows reconcile, and nothing when they overshoot', () => {
    expect(amountDueGapCents({ ...base, lines: supin472108Rows })).toBe(0);
    expect(amountDueShortfallCents({ ...base, lines: supin472108Rows })).toBeUndefined();
    expect(amountDueGapCents({ ...base, lines: [...supin472108Rows, supin472108Rows[1]] })).toBeLessThan(0);
  });

  it('subtracts the printed freight and other charges', () => {
    expect(amountDueGapCents({ ...base, lines: supin472108ProductionRows, freight: '$208.66' })).toBe(20866);
    expect(amountDueGapCents({ ...base, lines: supin472108ProductionRows, otherCharges: [{ amount: '$417.32' }] })).toBe(0);
    // A row that repeats the header tax is the same money, so it is not taken out twice.
    const tax = '$298.11';
    const withTax = { ...base, lines: supin472108ProductionRows, tax, taxLabel: 'Tax' };
    const untaxed = amountDueGapCents({ ...withTax, otherCharges: null });
    expect(amountDueGapCents({ ...withTax, otherCharges: [{ label: 'Tax', amount: tax }] })).toBe(untaxed);
    expect(amountDueGapCents({ ...withTax, otherCharges: [{ label: 'Total Tax', amount: tax }] })).toBe(untaxed);
    expect(amountDueGapCents({ ...withTax, otherCharges: [{ label: 'County Tax', amount: tax }] })).toBe((untaxed ?? 0) - 29811);
  });

  it('does not check deposit invoices, prior payments, or unreadable amounts', () => {
    expect(amountDueGapCents({ ...base, lines: supin472108ProductionRows, partialPayment: { amount: '$1.00' } })).toBeUndefined();
    expect(amountDueGapCents({ ...base, lines: supin472108ProductionRows, priorPayments: [{}] })).toBeUndefined();
    expect(amountDueGapCents({ ...base, amountDue: null, lines: supin472108ProductionRows })).toBeUndefined();
    expect(amountDueGapCents({ ...base, lines: [{ description: 'x', totalPrice: null }] })).toBeUndefined();
  });

  it('leaves a gap that a totals-block row explains to that row', () => {
    const lines = supin472108ProductionRows;
    expect(amountDueShortfallCents({ ...base, lines, summaryCharges: [{ amount: '$417.32' }] })).toBeUndefined();
    expect(amountDueShortfallCents({ ...base, lines, summaryCharges: [{ amount: '$200.00' }, { amount: '$217.32' }] })).toBeUndefined();
    expect(amountDueShortfallCents({ ...base, lines, summaryCharges: [{ amount: '$5.00' }] })).toBe(41732);
  });

  it('reads a gap that a totals-block row explains as zero for the review note', () => {
    const lines = supin472108ProductionRows;
    expect(reviewAmountDueGapCents({ ...base, lines })).toBe(41732);
    expect(reviewAmountDueGapCents({ ...base, lines, summaryCharges: [{ amount: '$417.32' }] })).toBe(0);
    expect(reviewAmountDueGapCents({ ...base, lines, otherCharges: [{ amount: '$417.32' }] })).toBe(0);
    expect(reviewAmountDueGapCents({ ...base, lines: supin472108Rows })).toBe(0);
    expect(reviewAmountDueGapCents({ ...base, lines, partialPayment: { amount: '$1.00' } })).toBeUndefined();
  });

  it('words the review note from the amount due, not the partial printed subtotal', () => {
    const production = supin472108ProductionRows;
    expect(lineSubtotalReviewNote(production, subtotal, 41732)).toBe(
      'The extracted lines total $3,330.56, but the document prints $3,591.67 as "Agreement Subtotal".'
      + ' Lines, freight, and tax are $417.32 short of the amount due, so charges that the document prints (for example delivery, pickup, or other rows) were probably not read.'
    );
    expect(lineSubtotalReviewNote(production, subtotal, 0)).toBeUndefined();
    expect(lineSubtotalReviewNote(production, subtotal)).toContain('The $261.11 difference may be a row that was not read.');
    expect(lineSubtotalReviewNote(production, subtotal, 26111)).toContain('The $261.11 difference may be a row that was not read.');
  });
});

describe('freight inside the subtotal and an unlined discount (SUPIN-472322)', () => {
  const header = supin472322Header;
  const credit = summaryCreditCents(header.extractedSummaryCharges, supin472322ProductionRows);
  const base = { amountDue: header.extractedAmountDue, freight: header.extractedFreightAmount, tax: header.extractedTaxAmount, creditCents: credit };

  it('reads the unsigned discount as a $8,866.66 credit', () => {
    expect(credit).toBe(886666);
    expect(summaryCreditCents([{ label: 'Service Fee', amount: '8866.66' }], supin472322ProductionRows)).toBe(0);
    expect(summaryCreditCents([{ label: 'Discount', amount: '-$100.00' }], [])).toBe(10000);
    expect(summaryCreditCents(null, [])).toBe(0);
  });

  it('counts the credit when the rows overshoot the amount due, giving the real $1,388.00 gap', () => {
    expect(amountDueGapCents({ ...base, lines: supin472322ProductionRows })).toBe(138800);
    expect(amountDueShortfallCents({ ...base, lines: supin472322ProductionRows })).toBe(138800);
    expect(amountDueGapCents({ ...base, lines: supin472322ProductionRows, creditCents: 0 })).toBe(-747866);
    expect(amountDueGapCents({ ...base, lines: supin472322Rows })).toBe(0);
  });

  it('leaves a totals-block fee alongside an unsigned discount to placeSummaryCharges instead of asking for a second read', () => {
    const summaryCharges = [{ label: 'Discount', amount: '200.00' }, { label: 'Service Fee', amount: '50.00' }];
    const input = {
      lines: [{ description: 'Rental', totalPrice: '1,000.00' }],
      amountDue: '$850.00',
      summaryCharges,
      creditCents: summaryCreditCents(summaryCharges, [{ description: 'Rental', totalPrice: '1,000.00' }]),
    };
    expect(input.creditCents).toBe(20000);
    expect(amountDueGapCents(input)).toBe(5000);
    expect(amountDueShortfallCents(input)).toBeUndefined();
    expect(reviewAmountDueGapCents(input)).toBe(0);
  });

  it('ignores the credit when the rows do not overshoot', () => {
    expect(amountDueGapCents({ ...base, lines: supin472108Rows, amountDue: '$4,045.99', freight: null, tax: '$298.11' })).toBe(0);
    expect(amountDueGapCents({ ...base, lines: supin472322Rows.slice(0, 20), creditCents: 100 })).toBeGreaterThan(0);
  });

  it('finds the freight inside the printed subtotal from the document arithmetic', () => {
    expect(subtotalFreightCents({ subtotal: header.extractedLineSubtotal, ...base })).toBe(200000);
    expect(subtotalFreightCents({ subtotal: { label: 'Subtotal', amount: '46102.66' }, ...base })).toBeUndefined();
    expect(subtotalFreightCents({ subtotal: header.extractedLineSubtotal, ...base, freight: null })).toBeUndefined();
    expect(subtotalFreightCents({ subtotal: null, ...base })).toBeUndefined();
    // A repeated header tax row is not a second tax, so it does not hide the freight inside the subtotal.
    const repeatedTax = { subtotal: { label: 'Subtotal', amount: '1,100.00' }, amountDue: '$1,150.00', freight: '$100.00', tax: '$50.00', taxLabel: 'Sales Tax', creditCents: 0 };
    expect(subtotalFreightCents({ ...repeatedTax, otherCharges: [{ label: 'Sales Tax', amount: '$50.00' }] })).toBe(10000);
    expect(subtotalFreightCents({ ...repeatedTax, otherCharges: [{ label: 'County Tax', amount: '$50.00' }] })).toBeUndefined();
  });

  it('measures the subtotal shortfall without the freight inside it', () => {
    expect(lineSubtotalShortfallCents(supin472322ProductionRows, header.extractedLineSubtotal)).toBe(338800);
    expect(lineSubtotalShortfallCents(supin472322ProductionRows, header.extractedLineSubtotal, 200000)).toBe(138800);
    expect(lineSubtotalShortfallCents(supin472322Rows, header.extractedLineSubtotal, 200000)).toBeUndefined();
  });

  it('words the note around the rows without freight', () => {
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000)).toBe(
      'The extracted lines total $44,714.66, but the document prints $48,102.66 as "Subtotal", $46,102.66 without the $2,000.00 freight it includes.'
      + ' The $1,388.00 difference may be a row that was not read.'
    );
    expect(lineSubtotalReviewNote(supin472322Rows, header.extractedLineSubtotal, undefined, 200000)).toBeUndefined();
    expect(lineSubtotalReviewNote(supin472322Rows, header.extractedLineSubtotal, 0, 200000)).toBeUndefined();
  });

  it('says no row carries the $1,388.00 once a second read found none, and that the second read was skipped when it was', () => {
    const head = 'The extracted lines total $44,714.66, but the document prints $48,102.66 as "Subtotal", $46,102.66 without the $2,000.00 freight it includes.';
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000, 'rejected')).toBe(
      `${head} A second read of the document found no row that makes up the $1,388.00, so the document's own totals may not agree (a section or summary total that is higher than its rows).`
      + ' Check the PDF; if no row carries the $1,388.00, it is not missing from the lines.'
    );
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000, 'skipped')).toBe(
      `${head} The $1,388.00 difference may be a row that was not read. A second read was skipped because the first read was slow.`
    );
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000, 'inconclusive')).toBe(
      `${head} The $1,388.00 difference may be a row that was not read. A second read changed or added rows but did not make up the difference, so it was not used.`
    );
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000, 'not_lines')).toBe(
      `${head} A second read returned a row that would make up the shortfall, but its label reads as tax, a balance, a payment, or a finance charge, so it was not added as a line. Check the PDF for what that row is.`
    );
    expect(lineSubtotalReviewNote(supin472322ProductionRows, header.extractedLineSubtotal, 138800, 200000, 'failed')).toBe(
      `${head} The $1,388.00 difference may be a row that was not read.`
    );
    expect(lineSubtotalReviewNote(supin472322Rows, header.extractedLineSubtotal, 0, 200000, 'rejected')).toBeUndefined();
  });
});

describe('poTotalReviewNote (SUPIN-472322)', () => {
  const due = supin472322Header.extractedAmountDue;

  it('names six PO lines that total the amount due beside 59 submitted rows', () => {
    expect(poTotalReviewNote(supin472322PoLines as any[], due, 59)).toBe(
      "The PO's 6 lines total $41,590.16, which is the amount due, so the supplier may have billed what the PO lists rather than the 59 rows read from the PDF."
      + ' The invoice lines were not changed to match the PO; AP may need to book one line per PO line.'
    );
  });

  it('says nothing when the PO total is not the amount due, a PO line has no amount, or the line counts match', () => {
    expect(poTotalReviewNote(supin472322PoLines as any[], '$41,590.17', 59)).toBeUndefined();
    expect(poTotalReviewNote([...supin472322PoLines, { lineOrder: 7, purchaseOrderLineId: 'X' }] as any[], due, 59)).toBeUndefined();
    expect(poTotalReviewNote(supin472322PoLines as any[], due, 6)).toBeUndefined();
    expect(poTotalReviewNote(undefined, due, 59)).toBeUndefined();
    expect(poTotalReviewNote([], due, 59)).toBeUndefined();
    expect(poTotalReviewNote(supin472322PoLines as any[], null, 59)).toBeUndefined();
  });

  it('reads a PO line from quantity times unit cost when it has no extended amount', () => {
    const lines = [{ lineOrder: 1, purchaseOrderLineId: 'A', quantity: 2, unitCost: 50 }, { lineOrder: 2, purchaseOrderLineId: 'B', quantity: 1, unitCost: 25 }] as any[];
    expect(poTotalReviewNote(lines, '$125.00', 5)).toContain("The PO's 2 lines total $125.00");
  });
});

describe('selectDepositPoLine', () => {
  it('picks the one PO line that is the deposit amount', () => {
    expect(selectDepositPoLine(poLines, 3442950)).toEqual({ status: 'matched', line: poLines[0], consumed: false });
  });

  it('reads a service line from its extended amount', () => {
    const service = [{ lineOrder: 1, purchaseOrderLineId: 'S1', extendedAmount: '34429.50' }] as any[];
    expect(selectDepositPoLine(service, 3442950)).toEqual({ status: 'matched', line: service[0], consumed: false });
  });

  it('has no PO to pin when the PO has no lines', () => {
    expect(selectDepositPoLine(undefined, 3442950)).toEqual({ status: 'no_po' });
    expect(selectDepositPoLine([], 3442950)).toEqual({ status: 'no_po' });
  });

  it('does not pin when no line or several open lines have that amount', () => {
    expect(selectDepositPoLine(poLines, 100)).toEqual({ status: 'unmatched', reason: 'no PO line is for $1.00' });
    const twins = [poLines[0], { ...poLines[0], purchaseOrderLineId: 'OTHER', lineOrder: 3 }];
    expect(selectDepositPoLine(twins, 3442950)).toEqual({ status: 'unmatched', reason: 'several PO lines are for $34,429.50', ambiguous: true });
  });

  it('prefers the open line over a consumed one with the same amount', () => {
    const consumed = { ...poLines[0], purchaseOrderLineId: 'USED', lineOrder: 3, availableForInvoicing: false };
    expect(selectDepositPoLine([consumed, poLines[0]], 3442950)).toEqual({ status: 'matched', line: poLines[0], consumed: false });
  });

  it('keeps a lone consumed line so the link is dropped downstream', () => {
    const consumed = { ...poLines[0], availableForInvoicing: false };
    expect(selectDepositPoLine([consumed, poLines[1]], 3442950)).toEqual({ status: 'matched', line: consumed, consumed: true });
  });
});

describe('selectBalancePoLine', () => {
  it('matches an exact amount the same way selectDepositPoLine does, with no "final payment" wording needed', () => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Rooms block', extendedAmount: 1200 } as any;
    expect(selectBalancePoLine([line], 120000)).toEqual({ status: 'matched', line, consumed: false, exact: true, described: false });
  });

  it('still reports several exact matches as ambiguous without relaxing to the covering rule', () => {
    const a = { lineOrder: 1, purchaseOrderLineId: 'L1', extendedAmount: 1200 } as any;
    const b = { lineOrder: 2, purchaseOrderLineId: 'L2', extendedAmount: 1200 } as any;
    expect(selectBalancePoLine([a, b], 120000)).toEqual({ status: 'unmatched', reason: 'several PO lines are for $1,200.00', ambiguous: true });
  });

  it('has no PO to pick from when there are no lines', () => {
    expect(selectBalancePoLine(undefined, 120000)).toEqual({ status: 'no_po' });
    expect(selectBalancePoLine([], 120000)).toEqual({ status: 'no_po' });
  });

  describe('a line description, matched or not', () => {
    const covers = (description: string | undefined) => {
      const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description, extendedAmount: 13500 } as any;
      const other = { lineOrder: 2, purchaseOrderLineId: 'L2', description: 'Unrelated rooms block', extendedAmount: 20000 } as any;
      return selectBalancePoLine([line, other], 1200000).status === 'matched';
    };

    it.each([
      ['Final payment for all remaining event charges', true],
      ['Final Payment', true],
      ['Remaining Balance', true],
      ['Remaining balance due on final invoice', true],
      ['Final remaining balance', true],
      ['FINAL PAYMENT - EVENT SERVICES', true],
      ['Final-Payment', true],
      ['Final/Payment', true],
      ['Final,Payment', true],
      ['Final   Payment', true],
      ['Final walkthrough', false],
      ['Remaining rooms to block', false],
      ['Payment', false],
      ['Balance', false],
      ['Event services', false],
      [undefined, false],
    ])('description %j is treated as a final-payment line: %s', (description, expected) => {
      expect(covers(description)).toBe(expected);
    });
  });

  it('picks the one final-payment line even when other, unrelated PO lines are present', () => {
    const final = remainingBalanceFinalPaymentPoLine[0];
    const other = { lineOrder: 2, purchaseOrderLineId: 'OTHER', description: 'Rooms block', extendedAmount: 5000 } as any;
    expect(selectBalancePoLine([other, final], 1200000)).toEqual({ status: 'matched', line: final, consumed: false, exact: false, described: true });
  });

  it('falls back to the PO\'s one line when nothing is described as a final payment', () => {
    const line = remainingBalanceUnlabeledSinglePoLine[0];
    expect(selectBalancePoLine([line], 1200000)).toEqual({ status: 'matched', line, consumed: false, exact: false, described: false });
  });

  it('does not use the sole-line fallback when the PO has more than one line and none is described', () => {
    const a = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Rooms block', extendedAmount: 20000 } as any;
    const b = { lineOrder: 2, purchaseOrderLineId: 'L2', description: 'Catering', extendedAmount: 20000 } as any;
    expect(selectBalancePoLine([a, b], 1200000)).toEqual({ status: 'unmatched', reason: 'no PO line is for $12,000.00' });
  });

  it('does not guess between several lines that could be the final payment', () => {
    expect(selectBalancePoLine(remainingBalanceAmbiguousPoLines, 1200000)).toEqual({
      status: 'unmatched',
      reason: '2 PO lines could be the remaining-balance line; check which one applies',
    });
  });

  it('refuses a final-payment line that is smaller than the balance', () => {
    expect(selectBalancePoLine(remainingBalanceShortPoLine, 1200000)).toEqual({
      status: 'unmatched',
      reason: "the PO's final-payment line is only $9,000.00, less than the $12,000.00 amount due",
    });
  });

  it('does not match a consumed final-payment line on a non-exact amount', () => {
    // Unlike the deposit rule's exact-match case, a non-exact match never takes a consumed line: the final
    // invoice line would be coded from it but not linked to it (`markConsumedPoLineReferences` drops the
    // reference), which would make the overage note's "booked on this line" claim false.
    const consumed = { ...remainingBalanceFinalPaymentPoLine[0], availableForInvoicing: false };
    expect(selectBalancePoLine([consumed], 1200000)).toEqual({
      status: 'unmatched',
      reason: "the PO's final-payment line is already fully invoiced or closed",
    });
  });

  it('is ambiguous between two described candidates even when one is consumed and only the open one covers the balance', () => {
    // Being described as a final payment is what makes a line a candidate at all; which one actually applies
    // is not something the amount or availableForInvoicing flag can settle, so this must stay ambiguous rather
    // than quietly preferring the open, covering line.
    const consumedShort = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment, rooms', extendedAmount: 5000, availableForInvoicing: false } as any;
    const openCovering = { lineOrder: 2, purchaseOrderLineId: 'L2', description: 'Remaining balance, catering', extendedAmount: 13500 } as any;
    expect(selectBalancePoLine([consumedShort, openCovering], 1200000)).toEqual({
      status: 'unmatched',
      reason: '2 PO lines could be the remaining-balance line; check which one applies',
    });
  });

  it('falls back to the exact-match reason when the one final-payment line has no readable amount', () => {
    const unreadable = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment for all remaining event charges', extendedAmount: undefined } as any;
    expect(selectBalancePoLine([unreadable], 1200000)).toEqual({ status: 'unmatched', reason: 'no PO line is for $12,000.00' });
  });

  it('does not treat NaN or non-finite amounts as readable', () => {
    const nanAmount = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment', extendedAmount: Number.NaN } as any;
    expect(selectBalancePoLine([nanAmount], 1200000)).toEqual({ status: 'unmatched', reason: 'no PO line is for $12,000.00' });
  });

  it.each([
    ['one cent over the balance', 1200001, true],
    ['exactly the balance', 1200000, true],
    ['one cent under the balance', 1199999, false],
  ])('a final-payment line that is %s: matched=%s', (_name, lineCents, matched) => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment for all remaining event charges', extendedAmount: lineCents / 100 } as any;
    const result = selectBalancePoLine([line], 1200000);
    expect(result.status).toBe(matched ? 'matched' : 'unmatched');
    if (matched) {
      // At the boundary (lineCents === balanceCents) selectDepositPoLine's exact-match rule already matched it
      // before the final-payment description was even considered, so exact is true both at and above the boundary
      // only when the amounts are actually equal.
      expect((result as { exact: boolean }).exact).toBe(lineCents === 1200000);
    }
  });

  it('derives a covering amount from quantity x unit cost when extendedAmount is absent', () => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment', quantity: 2, unitCost: 6750 } as any;
    expect(selectBalancePoLine([line], 1200000)).toEqual({ status: 'matched', line, consumed: false, exact: false, described: true });
  });

  it('refuses a quantity-derived amount that is short of the balance', () => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment', quantity: 2, unitCost: 4000 } as any;
    expect(selectBalancePoLine([line], 1200000)).toEqual({
      status: 'unmatched',
      reason: "the PO's final-payment line is only $8,000.00, less than the $12,000.00 amount due",
    });
  });

  it.each([
    ['Infinity extendedAmount', { extendedAmount: Number.POSITIVE_INFINITY }],
    ['missing quantity with a unit cost', { quantity: undefined, unitCost: 100 }],
    ['missing unit cost with a quantity', { quantity: 2, unitCost: undefined }],
    ['non-finite quantity', { quantity: Number.POSITIVE_INFINITY, unitCost: 100 }],
  ])('treats %s as unreadable, not as a match', (_name, overrides) => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment', ...overrides } as any;
    expect(selectBalancePoLine([line], 1200000)).toEqual({ status: 'unmatched', reason: 'no PO line is for $12,000.00' });
  });

  it.each([
    ['a zero amount', 0],
    ['a negative amount', -500],
  ])('does not treat %s as covering the balance', (_name, extendedAmount) => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment', extendedAmount } as any;
    const result = selectBalancePoLine([line], 1200000);
    expect(result.status).toBe('unmatched');
    expect((result as { reason: string }).reason).toContain("the PO's final-payment line is only");
  });

  it('lets an exact match win even when another line also reads as a final payment', () => {
    // selectDepositPoLine's exact rule runs first and returns as soon as it finds the one line at the exact
    // amount, before the several-described-candidates ambiguity check ever looks at the other line.
    const exact = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Final payment, exact', extendedAmount: 12000 } as any;
    const other = { lineOrder: 2, purchaseOrderLineId: 'L2', description: 'Remaining balance, unrelated', extendedAmount: 20000 } as any;
    expect(selectBalancePoLine([exact, other], 1200000)).toEqual({ status: 'matched', line: exact, consumed: false, exact: true, described: false });
  });

  it('does not allow a non-exact match when the caller has not confirmed it for this signal', () => {
    // planBalanceInvoice passes this false for every trigger except printed deposits reconciling the gap.
    const final = remainingBalanceFinalPaymentPoLine[0];
    expect(selectBalancePoLine([final], 1200000, false)).toEqual({ status: 'unmatched', reason: 'no PO line is for $12,000.00' });
  });

  it('still reports an exact match when non-exact matching is disallowed', () => {
    const line = { lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Rooms block', extendedAmount: 1200 } as any;
    expect(selectBalancePoLine([line], 120000, false)).toEqual({ status: 'matched', line, consumed: false, exact: true, described: false });
  });
});

describe('planPartialPayment', () => {
  it('replaces the SUPIN-470584 lines with one deposit line pinned to the deposit PO line', () => {
    const plan = planPartialPayment(input())!;

    expect(plan.applied).toBe(true);
    expect(plan.line).toEqual({
      description: 'Advance Deposit Due (90% of $38,255.00)',
      quantity: 1,
      unitCost: '$34,429.50',
      totalPrice: '$34,429.50',
      hasDiscount: null,
      tableNumber: 1,
    });
    expect(plan.poLines).toEqual([poLines[0]]);
    expect(plan.amountDueNote).toBe('90% deposit of $38,255.00');
    expect(plan.note).toBe(
      '"Advance Deposit Due" $34,429.50 is 90% of $38,255.00 for the contract total (28 printed lines).'
      + ' The invoice bills the deposit, so it was submitted as one $34,429.50 line instead of the printed lines.'
      + ' The full line list is below and on the attached PDF.'
    );
    expect(plan.slackLines).toEqual(['Advance Deposit Due: $34,429.50 is 90% of $38,255.00. Submitted as one deposit line, not the printed lines.']);
  });

  it('applies the same deposit when the production read dropped a row, since the printed amount is what is billed', () => {
    const plan = planPartialPayment(input({ lines: supin470584ProductionRows }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$34,429.50');
    expect(plan.note).toContain('(27 printed lines)');
  });

  it('applies the deposit but tells AP when the only PO line with that amount is already fully invoiced', () => {
    const consumed = [{ ...poLines[0], availableForInvoicing: false }, poLines[1]];
    const plan = planPartialPayment(input({ poLines: consumed }))!;

    expect(plan.applied).toBe(true);
    expect(plan.poLines).toEqual([consumed[0]]);
    const warning = 'The PO line for this amount is already fully invoiced or closed; check whether this deposit was billed before approving.';
    expect(plan.note).toContain(warning);
    expect(plan.slackLines).toContain(warning);
    expect(planPartialPayment(input())!.note).not.toContain('already fully invoiced');
  });

  it('applies a deposit with no PO and leaves the PO lines out', () => {
    const plan = planPartialPayment(input({ poLines: undefined }))!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toBeUndefined();
  });

  it('applies a fixed-amount deposit that prints no percentage', () => {
    const plan = planPartialPayment(input({
      partialPayment: { label: 'Deposit Due', percent: null, amount: '$34,429.50' },
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Deposit Due (part of $38,255.00)');
    expect(plan.amountDueNote).toBe('deposit of $38,255.00');
  });

  it('uses the extracted rows as the contract total when no line total is printed', () => {
    const plan = planPartialPayment(input({ lineSubtotal: null }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('is 90% of $38,255.00');
  });

  it('accepts a one-cent rounding difference from the percentage', () => {
    const plan = planPartialPayment(input({
      lineSubtotal: { label: 'Total', amount: '$38,255.01' },
    }))!;
    expect(plan.applied).toBe(true);
  });

  it('does not touch a document with no deposit row or a label that is not a deposit', () => {
    expect(planPartialPayment(input({ partialPayment: null }))).toBeUndefined();
    expect(planPartialPayment(input({ partialPayment: undefined }))).toBeUndefined();
    expect(planPartialPayment(input({ partialPayment: { label: 'Balance Due', percent: null, amount: '$34,429.50' } }))).toBeUndefined();
    expect(planPartialPayment(input({ partialPayment: { label: 'Retainer', percent: null, amount: '$34,429.50' } }))).toBeUndefined();
  });

  it.each([
    'Less Deposit Paid',
    'Deposit Received',
    'Deposit Applied',
    'Credit for Deposit',
    'Remaining Balance After Deposit',
  ])('does not treat "%s" as the amount this invoice bills', (label) => {
    expect(planPartialPayment(input({ partialPayment: { label, percent: null, amount: '$34,429.50' } }))).toBeUndefined();
  });

  it.each([
    ['the deposit is not the amount due', { amountDue: '$30,000.00' }, 'the printed deposit $34,429.50 is not the amount due $30,000.00'],
    ['the amount due cannot be read', { amountDue: null }, 'the amount due is not a readable amount'],
    ['the deposit cannot be read', { partialPayment: { label: 'Advance Deposit Due', percent: '90%', amount: 'TBD' } }, 'the deposit amount is not a readable amount'],
    ['freight is also printed', { freightAmount: '$25.00' }, 'freight is also printed'],
    ['tax is also printed', { taxAmount: '$10.00' }, 'a tax amount is printed, and AP does not pay tax on a deposit (it is paid with the balance invoice), so check whether the amount due includes it'],
    ['there is no contract total', { lineSubtotal: null, lines: [] }, 'the document prints no contract total to compare it with'],
    ['the contract total is not larger', { lineSubtotal: { label: 'Total', amount: '$34,429.50' } }, 'the deposit $34,429.50 is not less than the contract total $34,429.50'],
    ['the percentage does not match', { partialPayment: { label: 'Advance Deposit Due', percent: '50%', amount: '$34,429.50' } }, '50% of $38,255.00 is $19,127.50, not the printed $34,429.50'],
    ['no PO line is the deposit', { poLines: [poLines[1]] }, 'no PO line is for $34,429.50'],
  ] as Array<[string, Partial<PartialPaymentInput>, string]>)('leaves the lines alone when %s', (_name, overrides, reason) => {
    const plan = planPartialPayment(input(overrides))!;

    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.poLines).toBeUndefined();
    expect(plan.note).toBe(
      `"${(overrides.partialPayment as any)?.label ?? 'Advance Deposit Due'}" looks like a deposit or partial payment, but ${reason},`
      + ' so the printed lines were submitted unchanged. The submitted lines may not match the amount due; check before approving.'
    );
    expect(plan.slackLines).toEqual([`Deposit or partial payment not applied: ${reason}.`]);
  });

  it('does not treat a percentage of 100 or more as a share', () => {
    const plan = planPartialPayment(input({
      partialPayment: { label: 'Advance Deposit Due', percent: '100%', amount: '$34,429.50' },
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Advance Deposit Due (part of $38,255.00)');
  });
});

describe('planBalanceInvoice', () => {
  const balanceInput = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: null,
    emailBalanceDue: supin471692Header.emailBalanceDue,
    lineSubtotal: supin471692Header.extractedLineSubtotal,
    amountDue: supin471692Header.extractedAmountDue,
    lines: supin471692Rows,
    poLines: undefined,
    ...overrides,
  });

  it('replaces the SUPIN-471692 lines with one balance line when the email calls the amount due the remaining balance', () => {
    const plan = planBalanceInvoice(balanceInput())!;

    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Balance invoice');
    expect(plan.line).toEqual({
      description: 'Total Contract Price (balance due of $23,887.00)',
      quantity: 1,
      unitCost: '$5,909.50',
      totalPrice: '$5,909.50',
      hasDiscount: null,
      tableNumber: 1,
    });
    expect(plan.poLines).toBeUndefined();
    expect(plan.amountDueNote).toBe('remaining balance of $23,887.00');
    expect(plan.note).toContain('"Total Contract Price" is $23,887.00 but the amount due is $5,909.50, and the email calls $5,909.50 the remaining balance (3 printed lines).');
    expect(plan.note).toContain('The document prints no payments that account for the difference.');
    expect(plan.note).toContain('submitted as one $5,909.50 line instead of the printed lines');
    expect(plan.slackLines).toEqual(['Total Contract Price: $23,887.00 contract total, $5,909.50 due (remaining balance per the email). Submitted as one balance line, not the printed lines.']);
  });

  it('applies on printed payments alone when they account for the gap to the cent', () => {
    const plan = planBalanceInvoice(balanceInput({ emailBalanceDue: null, priorPayments: supin471692Payments }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('"Total Contract Price" is $23,887.00, and $17,977.50 was already paid, which leaves the $5,909.50 amount due (3 printed lines).');
    expect(plan.slackLines[0]).toContain('after $17,977.50 paid');
  });

  it('adds several printed payment rows together', () => {
    const plan = planBalanceInvoice(balanceInput({
      emailBalanceDue: null,
      priorPayments: [{ label: 'Deposit', amount: '$10,000.00' }, { label: 'Second payment', amount: '($7,977.50)' }],
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('$17,977.50 was already paid');
  });

  it('uses the extracted rows as the contract total only when printed payments account for the gap', () => {
    const plan = planBalanceInvoice(balanceInput({ lineSubtotal: null, emailBalanceDue: null, priorPayments: supin471692Payments }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Motorcoach transportation - event shuttles (balance due of $23,887.00)');
  });

  it('does not trust the email alone without a printed contract total', () => {
    expect(planBalanceInvoice(balanceInput({ lineSubtotal: null }))).toBeUndefined();
  });

  it('says so when printed payments disagree with the amount due but the email matches', () => {
    const plan = planBalanceInvoice(balanceInput({ priorPayments: [{ label: 'Payments Received', amount: '$10,000.00' }] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('The document prints $10,000.00 in payments, which leaves $13,887.00, not the amount due; check the payments against the PDF.');
    expect(plan.slackLines[0]).toContain('the PDF prints $10,000.00 in payments, which does not match, so check them');
    expect(plan.note).not.toContain('prints no payments');
  });

  it('does not apply when printed payments do not reconcile and the email does not match', () => {
    const plan = planBalanceInvoice(balanceInput({
      emailBalanceDue: null,
      priorPayments: [{ label: 'Payments Received', amount: '$10,000.00' }],
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.note).toContain('the printed payments total $10,000.00, which leaves $13,887.00 of the $23,887.00 contract total, not the amount due $5,909.50');
    expect(plan.note).toContain('so the printed lines were submitted unchanged');
  });

  it('lets an exact email balance win over payments that do not reconcile', () => {
    const plan = planBalanceInvoice(balanceInput({ priorPayments: [{ label: 'Payments Received', amount: '$10,000.00' }] }))!;
    expect(plan.applied).toBe(true);
  });

  it('is silent with no signal', () => {
    expect(planBalanceInvoice(balanceInput({ emailBalanceDue: null }))).toBeUndefined();
    expect(planBalanceInvoice(balanceInput({ emailBalanceDue: { amount: '$5,909.50', phrase: '  ' } }))).toBeUndefined();
  });

  it('ignores an email balance that is not the printed amount due to the cent', () => {
    expect(planBalanceInvoice(balanceInput({ emailBalanceDue: { amount: '$5,909.51', phrase: 'remaining balance' } }))).toBeUndefined();
    expect(planBalanceInvoice(balanceInput({ emailBalanceDue: { amount: 'about $5,900', phrase: 'remaining balance' } }))).toBeUndefined();
  });

  it('is silent when the lines or contract total do not exceed the amount due', () => {
    expect(planBalanceInvoice(balanceInput({ amountDue: '$23,887.00' }))).toBeUndefined();
    expect(planBalanceInvoice(balanceInput({ amountDue: '$30,000.00', emailBalanceDue: { amount: '$30,000.00', phrase: 'balance' } }))).toBeUndefined();
    expect(planBalanceInvoice(balanceInput({ lines: [supin471692Rows[2]] }))).toBeUndefined();
    expect(planBalanceInvoice(balanceInput({ amountDue: null }))).toBeUndefined();
  });

  it('does not apply when tax or freight is also printed', () => {
    for (const charges of [{ taxAmount: '$100.00' }, { freightAmount: '$50.00' }]) {
      const plan = planBalanceInvoice(balanceInput(charges))!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('tax or freight is also printed');
      expect(plan.slackLines).toEqual(['Remaining-balance invoice not applied: tax or freight is also printed, and balance invoices with header charges are not booked automatically.']);
    }
  });

  describe('with a PO', () => {
    const balancePo = [
      { lineOrder: 1, purchaseOrderLineId: 'L1', quantity: 1, unitCost: 17977.5 },
      { lineOrder: 2, purchaseOrderLineId: 'L2', quantity: 1, unitCost: 5909.5 },
    ] as any[];

    it('pins the balance line to the PO line with that amount', () => {
      const plan = planBalanceInvoice(balanceInput({ poLines: balancePo }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([balancePo[1]]);
    });

    it('does not apply when the PO has several lines and none is the balance or described as a final payment', () => {
      // Two unlabeled lines, neither exactly the balance: not a single-line PO and no final-payment wording,
      // so this is still the "no eligible candidate" case, unchanged from before this PO line was added.
      const other = { lineOrder: 3, purchaseOrderLineId: 'L3', quantity: 1, unitCost: 100 } as any;
      const plan = planBalanceInvoice(balanceInput({ poLines: [balancePo[0], other] }))!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('no PO line is for $5,909.50');
    });

    it('applies but warns when the only matching PO line is already invoiced', () => {
      const plan = planBalanceInvoice(balanceInput({ poLines: [balancePo[0], { ...balancePo[1], availableForInvoicing: false }] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.note).toContain('check whether this balance was billed before approving');
      expect(plan.slackLines).toHaveLength(2);
    });

    it('books the balance on a final-payment PO line that is larger than the balance, noting the amount it came in under', () => {
      // Driven by printed deposits that reconcile the subtotal to the amount due (not an email balance).
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceFinalPaymentPoLine,
      })!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([remainingBalanceFinalPaymentPoLine[0]]);
      expect(plan.line).toMatchObject({ quantity: 1, unitCost: '$12,000.00', totalPrice: '$12,000.00' });
      expect(plan.note).toContain('The invoice was booked for $12,000.00 on the PO\'s "Final payment for all remaining event charges" line ($13,500.00), $1,500.00 under that line; AP should follow up with the PO owner about the difference.');
      expect(plan.note).not.toContain('check before approving');
      expect(plan.slackLines).toContainEqual(
        'Booked $12,000.00 on the PO\'s "Final payment for all remaining event charges" line ($13,500.00), $1,500.00 under that line.'
      );
    });

    it('books the balance on the PO\'s only line even with no final-payment wording, with no "follow up" framing', () => {
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceUnlabeledSinglePoLine,
      })!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([remainingBalanceUnlabeledSinglePoLine[0]]);
      expect(plan.note).toContain('under that line.');
      // The sole-line fallback carries no "final payment" description, so unlike the described-line case above,
      // the note does not tell AP to follow up with the PO owner: an undescribed line reading larger can have a
      // cause the code has not checked (for example, see the next test, a deposit already billed on this line).
      expect(plan.note).not.toContain('follow up with the PO owner');
    });

    it('does not claim an overage to follow up on when the PO\'s one line is sized for the full contract', () => {
      // A one-line PO for the whole $42,650.00 contract, with the $30,650.00 in deposits already billed against
      // that same line, reads as a $30,650.00 overage once the $12,000.00 balance books on it. That overage is
      // exactly the deposits, not unexplained headroom, so the note must not send AP to the PO owner for it.
      const fullContractLine = [{ lineOrder: 1, purchaseOrderLineId: 'PL-EX1', description: 'Event services', extendedAmount: 42650 }] as any[];
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: fullContractLine,
      })!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([fullContractLine[0]]);
      expect(plan.note).toContain('$30,650.00 under that line.');
      expect(plan.note).not.toContain('follow up with the PO owner');
      expect(plan.slackLines).toContainEqual(expect.stringContaining('$30,650.00 under that line.'));
    });

    it('does not guess when several PO lines could be the final-payment line', () => {
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceAmbiguousPoLines,
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('2 PO lines could be the remaining-balance line; check which one applies');
    });

    it('does not take a covering-but-not-exact PO line when the signal is the email, not printed payments', () => {
      // AP confirmed the non-exact PO-line match only for the signal where printed deposits reconcile the
      // gap; an email-only balance signal keeps the pre-PR exact-match-only rule until AP sees that case too.
      const plan = planBalanceInvoice({
        priorPayments: null,
        emailBalanceDue: { amount: remainingBalanceOverageHeader.extractedAmountDue, phrase: 'remaining balance' },
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceFinalPaymentPoLine,
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.poLines).toBeUndefined();
      expect(plan.note).toContain('no PO line is for $12,000.00');
    });

    it('still takes an exact PO-line match when the signal is the email, not printed payments', () => {
      const exactLine = { lineOrder: 1, purchaseOrderLineId: 'PL-EXACT', description: 'Event services', extendedAmount: 12000 } as any;
      const plan = planBalanceInvoice({
        priorPayments: null,
        emailBalanceDue: { amount: remainingBalanceOverageHeader.extractedAmountDue, phrase: 'remaining balance' },
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: [exactLine],
      })!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([exactLine]);
      expect(plan.note).not.toContain('under that line');
    });

    it('falls back to the pre-PR exact-match-only reason for several non-exact lines when the signal is the email', () => {
      // The ambiguity check never runs for this signal, since selectBalancePoLine returns the plain
      // exact-match result before looking at any line's description.
      const plan = planBalanceInvoice({
        priorPayments: null,
        emailBalanceDue: { amount: remainingBalanceOverageHeader.extractedAmountDue, phrase: 'remaining balance' },
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceAmbiguousPoLines,
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('no PO line is for $12,000.00');
      expect(plan.note).not.toContain('could be the remaining-balance line');
    });

    it('does not book a final-payment PO line that is smaller than the balance', () => {
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: remainingBalanceShortPoLine,
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain("the PO's final-payment line is only $9,000.00, less than the $12,000.00 amount due");
    });

    it('does not pick the covering line when another described candidate is undersized', () => {
      const covering = { ...remainingBalanceFinalPaymentPoLine[0], purchaseOrderLineId: 'PL-EX1' };
      const undersized = { lineOrder: 2, purchaseOrderLineId: 'PL-EX5', description: 'Remaining balance, catering', extendedAmount: 9000 } as any;
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: [covering, undersized],
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
      expect(plan.poLines).toBeUndefined();
      expect(plan.note).toContain('2 PO lines could be the remaining-balance line; check which one applies');
    });

    it('does not pick the covering line when another described candidate has an unreadable amount', () => {
      const covering = { ...remainingBalanceFinalPaymentPoLine[0], purchaseOrderLineId: 'PL-EX1' };
      const unreadable = { lineOrder: 2, purchaseOrderLineId: 'PL-EX6', description: 'Remaining balance, catering', extendedAmount: undefined } as any;
      const plan = planBalanceInvoice({
        priorPayments: remainingBalanceOverageDeposits,
        emailBalanceDue: null,
        lineSubtotal: remainingBalanceOverageHeader.extractedLineSubtotal,
        amountDue: remainingBalanceOverageHeader.extractedAmountDue,
        lines: remainingBalanceOverageRows,
        poLines: [covering, unreadable],
      })!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
      expect(plan.poLines).toBeUndefined();
      expect(plan.note).toContain('2 PO lines could be the remaining-balance line; check which one applies');
    });
  });
});

describe('planBalanceInvoice for the SUPIN-474922 pay application as printed', () => {
  // The PDF prints Total Completed and Stored to Date $551,250.00 (90% of the $612,500.00 contract), Total retainage $0.00,
  // previous certificates $367,500.00, current payment due $183,750.00, and a $61,250.00 Balance to Finish.
  const printed = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: supin474922Payments,
    retainage: supin474922PrintedRetainage,
    emailBalanceDue: null,
    lineSubtotal: supin474922PrintedHeader.extractedLineSubtotal,
    amountDue: '$183,750.00',
    lines: supin474922Rows,
    poLines: undefined,
    ...overrides,
  });
  const poLine = (id: string, amount: number) => ({ lineOrder: 1, purchaseOrderLineId: id, quantity: 1, unitCost: amount, extendedAmount: amount }) as any;

  it('books $183,750.00 from the completed-to-date total, with no retainage held back', () => {
    const plan = planBalanceInvoice(printed())!;
    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.line).toMatchObject({ quantity: 1, totalPrice: '$183,750.00' });
    expect(plan.note).toContain('"Total Completed and Stored to Date" is $551,250.00, less "Total retainage" $0.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due');
  });

  it('pins the single PO line for the $612,500.00 contract even though the base is the completed total', () => {
    const contractLine = poLine('L1', 612500);
    const plan = planBalanceInvoice(printed({ poLines: [contractLine] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toEqual([contractLine]);
  });

  it('books the same when the model lists no $0.00 retainage row, and pins the contract-sum PO line', () => {
    const contractLine = poLine('L1', 612500);
    const plan = planBalanceInvoice(printed({ retainage: null, poLines: [contractLine] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.poLines).toEqual([contractLine]);
    expect(plan.note).toContain('"Total Completed and Stored to Date" is $551,250.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due');
    expect(plan.slackLines[0]).toBe('Total Completed and Stored to Date: $551,250.00 to date, less $367,500.00 previous payments, $183,750.00 current payment due. Submitted as one pay-application line, not the printed lines.');
  });

  it('keeps the plain balance rule for other subtotal labels, with two PO lines that neither match', () => {
    // Two lines, neither an exact match nor described as a final/remaining payment: the generic balance rule's
    // sole-line fallback (#271) does not apply here either, so this still leaves the PO line unmatched.
    const plan = planBalanceInvoice(printed({ retainage: null, lineSubtotal: { label: 'Subtotal', amount: '$551,250.00' }, poLines: [poLine('L1', 612500), poLine('L2', 900000)] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Balance invoice');
  });

  it('books a plain balance invoice on its only PO line under the remaining-balance rule, not the pay-application rule', () => {
    // Not a pay application (the subtotal label is "Subtotal", not completed-to-date), so this goes through
    // #271's selectBalancePoLine, whose sole-line fallback books the PO's only line even though nothing describes
    // it as a final or remaining payment, because payments reconcile the contract total to the amount due.
    const line = poLine('L1', 612500);
    const plan = planBalanceInvoice(printed({ retainage: null, lineSubtotal: { label: 'Subtotal', amount: '$551,250.00' }, poLines: [line] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Balance invoice');
    expect(plan.poLines).toEqual([line]);
  });

  it('leaves the PO line to the merge, naming the base, when a several-line PO has a $612,500.00 line', () => {
    const plan = planBalanceInvoice(printed({ poLines: [poLine('L1', 612500), poLine('L2', 12000)] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toBeUndefined();
    expect(plan.note).toContain('No PO line is for $183,750.00, and no open PO line can be picked for the $551,250.00 total to date (an only line must cover it), so the PO line was left to the line merge; check the PO line coding before approving.');
  });

  it('is what the old contract-sum base got wrong: $612,500.00 less payments is $245,000.00, not the amount due', () => {
    const plan = planBalanceInvoice(printed({ lineSubtotal: { label: 'REPORT TOTALS', amount: '$612,500.00' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('$612,500.00 contract total less $0.00 retainage and $367,500.00 in previous payments is $245,000.00');
  });

  it('books a first application, which prints no previous certificates, at the current payment due', () => {
    const first = { retainage: null, lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '$183,750.00' } };
    const plan = planBalanceInvoice(printed({ ...first, priorPayments: [] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line!.totalPrice).toBe('$183,750.00');
    expect(plan.note).toContain('"Total Completed and Stored to Date" is $183,750.00 and no previous payments are printed, which leaves the $183,750.00 current payment due');
    expect(plan.slackLines[0]).toContain('$183,750.00 to date, no previous payments, $183,750.00 current payment due');
    const zero = planBalanceInvoice(printed({ ...first, priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '$0.00' }] }))!;
    expect(zero.applied).toBe(true);
    expect(zero.note).toContain('and the printed previous payments total $0.00, which leaves');
    expect(zero.slackLines[0]).toContain('previous payments $0.00');
    expect(planBalanceInvoice(printed({ ...first, priorPayments: supin474922Payments }))).toBeUndefined();
  });

  it('says no previous payments were read when the completed total is above the due and none were returned', () => {
    const plan = planBalanceInvoice(printed({ retainage: null, priorPayments: [] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain('the work completed to date $551,250.00 is not the current payment due $183,750.00, and no previous payments were read');
  });

  it('warns when a previous payment amount cannot be read', () => {
    const plan = planBalanceInvoice(printed({ priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: 'TBD' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
  });

  it('does not book an unrelated payment row that fails to reconcile', () => {
    const plan = planBalanceInvoice(printed({ priorPayments: [{ label: 'Less deposit paid', amount: '$50,000.00' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
  });

  it('keeps the plain remaining-balance rule for a subtotal that is not a completed-to-date total', () => {
    const plan = planBalanceInvoice(printed({ retainage: null, lineSubtotal: { label: 'Completed and Stored Materials', amount: '$551,250.00' } }))!;
    expect(plan.noteLabel).toBe('Balance invoice');
  });

  it('does not treat the $61,250.00 Balance to Finish as retainage', () => {
    expect(61250).toBeCloseTo(612500 - 551250, 2);
    const plan = planBalanceInvoice(printed({ retainage: { label: 'Balance to Finish, including retainage', percent: null, amount: '$61,250.00' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('the printed row "Balance to Finish, including retainage" is not labeled as retainage held');
  });
});

describe('planBalanceInvoice for a pay application with retainage (SUPIN-474922)', () => {
  const payAppInput = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: supin474922Payments,
    retainage: supin474922Retainage,
    emailBalanceDue: null,
    lineSubtotal: supin474922Header.extractedLineSubtotal,
    amountDue: supin474922Header.extractedAmountDue,
    lines: supin474922Rows,
    poLines: undefined,
    ...overrides,
  });
  const poLine = (id: string, amount: number, extra: Record<string, unknown> = {}) => ({ lineOrder: 1, purchaseOrderLineId: id, quantity: 1, unitCost: amount, extendedAmount: amount, ...extra }) as any;

  it('has contract sum, retainage, and previous certificates that reconcile to the current payment due', () => {
    expect(61250).toBeCloseTo(612500 * 0.1, 2);
    expect(612500.0 - 61250 - 367500).toBeCloseTo(183750, 2);
  });

  it('books one line at the current payment due with the breakdown note', () => {
    const plan = planBalanceInvoice(payAppInput())!;

    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.line).toEqual({
      description: 'Pay application - current payment due (Contract Sum to Date $612,500.00)',
      quantity: 1,
      unitCost: '$183,750.00',
      totalPrice: '$183,750.00',
      hasDiscount: null,
      tableNumber: 1,
    });
    expect(plan.poLines).toBeUndefined();
    expect(plan.note).toContain('"Contract Sum to Date" is $612,500.00, less "Retainage" (10%) $61,250.00, after "Less Previous Certificates for Payment" $367,500.00, which leaves the $183,750.00 current payment due (1 printed line).');
    expect(plan.note).toContain('submitted as one $183,750.00 line instead of the printed lines');
    expect(plan.amountDueNote).toBe('pay application, $612,500.00 to date');
    expect(plan.slackLines).toEqual(['Contract Sum to Date: $612,500.00 to date, less $61,250.00 retainage, less $367,500.00 previous payments, $183,750.00 current payment due. Submitted as one pay-application line, not the printed lines.']);
  });

  it('does not apply the incident reading, where the retainage was not extracted', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: null }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Balance invoice');
    expect(plan.line).toBeUndefined();
    expect(plan.note).toContain('the printed payments total $367,500.00, which leaves $245,000.00 of the $612,500.00 contract total, not the amount due $183,750.00');
  });

  it('applies a first pay application that has retainage and no previous certificates', () => {
    const plan = planBalanceInvoice(payAppInput({ priorPayments: null, amountDue: '$551,250.00' }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('"Contract Sum to Date" is $612,500.00, less "Retainage" (10%) $61,250.00, which leaves the $551,250.00 current payment due');
    expect(plan.slackLines[0]).toBe('Contract Sum to Date: $612,500.00 to date, less $61,250.00 retainage, $551,250.00 current payment due. Submitted as one pay-application line, not the printed lines.');
  });

  it('reads retainage printed in parentheses or without a percent', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { label: 'Less Retainage', percent: null, amount: '($61,250.00)' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('after "Less Retainage" $61,250.00');
  });

  it('does not apply and shows the arithmetic when the figures do not reconcile', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, amount: '$61,250.01' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.line).toBeUndefined();
    expect(plan.note).toBe('This looks like a construction pay application, but the $612,500.00 contract total less $61,250.01 retainage and $367,500.00 in previous payments is $183,749.99, not the current payment due $183,750.00, so the printed lines were submitted unchanged. The submitted lines may not match the current payment due; check before approving.');
    expect(plan.slackLines).toEqual(['Pay application not applied: the $612,500.00 contract total less $61,250.01 retainage and $367,500.00 in previous payments is $183,749.99, not the current payment due $183,750.00.']);
  });

  it('does not apply when a printed amount is off by the retainage alone', () => {
    const plan = planBalanceInvoice(payAppInput({ priorPayments: null }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('the $612,500.00 contract total less $61,250.00 retainage is $551,250.00, not the current payment due $183,750.00');
  });

  it('applies but mentions a printed percent that does not match the retainage amount', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, percent: '5%' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('5% of $612,500.00 is $30,625.00, not the printed retainage $61,250.00; check the retainage against the PDF.');
  });

  it.each([['TBD'], ['see attached'], ['--']])('does not apply and names the unreadable retainage %s', (amount) => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, amount } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain(`the printed retainage "${amount}" is not a readable amount, so the figures cannot be checked, so the printed lines were submitted unchanged`);
    expect(plan.slackLines).toEqual([`Pay application not applied: the printed retainage "${amount}" is not a readable amount, so the figures cannot be checked.`]);
  });

  it.each([['Tax'], [''], ['Retainage Release'], ['Less Retainage Released']])('does not apply when the retainage row is labeled "%s"', (label) => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, label } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain(`the printed row "${label}" is not labeled as retainage held, so the figures cannot be checked`);
  });

  it.each([['Retainage'], ['Less 10% Retainage'], ['Retention'], ['Less Retention Held'], ['Retainage Held']])('accepts the retainage label "%s"', (label) => {
    expect(planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, label } }))!.applied).toBe(true);
  });

  it('does not apply when the document prints no contract sum or completed-to-date total, which a line sum cannot stand in for', () => {
    const plan = planBalanceInvoice(payAppInput({ lineSubtotal: null }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('the document prints no contract sum or completed-to-date total to reconcile the figures against');
  });

  it.each(['TBD 61,250.00', 'see attached 61250.00', '10% 61,250.00'])('does not apply when the retainage "%s" only contains digits', (amount) => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, amount } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('is not a readable amount');
  });

  it('does not apply when a previous payment only contains digits', () => {
    const plan = planBalanceInvoice(payAppInput({ priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: 'TBD 367,500.00' }] }))!;
    expect(plan.applied).toBe(false);
  });

  it('counts a $0.00 previous payment row as none and still sums the other rows', () => {
    const plan = planBalanceInvoice(payAppInput({ priorPayments: [{ label: 'Prior', amount: '$0.00' }, ...supin474922Payments] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$183,750.00');
  });

  it('words a no-retainage mismatch by the work completed to date, without mentioning retainage', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: null, lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '$551,250.00' }, priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '$367,500.01' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain('This looks like a construction pay application, but the work completed to date $551,250.00 less $367,500.01 in previous payments is $183,749.99, not the current payment due $183,750.00');
    expect(plan.note).not.toContain('retainage');
  });

  it('keeps the plain-invoice rule that a $0.00 payment row makes the payments unreadable', () => {
    const plain = { lineSubtotal: { label: 'Total Contract Price', amount: '$23,887.00' }, amountDue: '$23,387.00', priorPayments: [{ label: 'Prior', amount: '$0.00' }, { label: 'Payments Received', amount: '$500.00' }] };
    expect(planBalanceInvoice(payAppInput({ retainage: null, lines: [], poLines: undefined, ...plain }))).toBeUndefined();
  });

  it('leaves the PO line to the merge when the only line cannot cover the contract total billed to date', () => {
    for (const amount of [100000, 300000, 612499.99]) {
      const plan = planBalanceInvoice(payAppInput({ poLines: [poLine('L1', amount)] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toBeUndefined();
      expect(plan.note).toContain('check the PO line coding before approving');
    }
  });

  it('pins an only line that covers the contract total billed to date', () => {
    const line = poLine('L1', 700000);
    expect(planBalanceInvoice(payAppInput({ poLines: [line] }))!.poLines).toEqual([line]);
  });

  it('does not review the line subtotal against rows when the subtotal is a completed-to-date total', () => {
    expect(lineSubtotalReviewNote(supin474922Rows, { label: 'Total Completed and Stored to Date', amount: '$551,250.00' })).toBeUndefined();
  });

  it('does not take a "Customer Retention Services" row for retainage held', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, label: 'Customer Retention Services' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('is not labeled as retainage held');
  });

  it('does not apply when a printed previous payment is not a readable amount', () => {
    const plan = planBalanceInvoice(payAppInput({ priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: 'TBD' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('a printed previous payment is not a readable amount, so the figures cannot be checked');
  });

  it('treats a printed $0.00 previous payment as none on a first pay application', () => {
    const plan = planBalanceInvoice(payAppInput({
      priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '$0.00' }],
      amountDue: '$551,250.00',
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('less "Retainage" (10%) $61,250.00, which leaves the $551,250.00 current payment due');
  });

  it('still reconciles a printed $0.00 retainage against the contract total', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, percent: null, amount: '$0.00' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain('$612,500.00 contract total less $0.00 retainage and $367,500.00 in previous payments is $245,000.00');
  });

  it('books without a PO link when the PO has no lines', () => {
    const none = planBalanceInvoice(payAppInput({ poLines: [] as any[] }))!;
    expect(none.applied).toBe(true);
    expect(none.noteLabel).toBe('Pay application');
  });

  it('is silent when the lines or contract total do not exceed the amount due', () => {
    expect(planBalanceInvoice(payAppInput({ amountDue: '$612,500.00' }))).toBeUndefined();
    expect(planBalanceInvoice(payAppInput({ amountDue: null }))).toBeUndefined();
  });

  it('does not apply when tax or freight is also printed', () => {
    for (const charges of [{ taxAmount: '$100.00' }, { freightAmount: '$50.00' }]) {
      const plan = planBalanceInvoice(payAppInput(charges))!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('pay applications with header charges are not booked automatically');
    }
  });

  it('does not let an email balance book a pay application whose figures do not reconcile', () => {
    const plan = planBalanceInvoice(payAppInput({
      retainage: { ...supin474922Retainage, amount: '$50,000.00' },
      emailBalanceDue: { amount: '$183,750.00', phrase: 'remaining balance' },
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('is $195,000.00, not the current payment due $183,750.00');
    expect(plan.note).toContain('so the printed lines were submitted unchanged');
  });

  it('books from the Total Completed and Stored to Date label and shows it in the line and note', () => {
    const plan = planBalanceInvoice(payAppInput({
      lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '$612,500.00' },
      emailBalanceDue: null,
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Pay application - current payment due (Total Completed and Stored to Date $612,500.00)');
    expect(plan.note).toContain('"Total Completed and Stored to Date" is $612,500.00, less "Retainage" (10%) $61,250.00');
  });

  it('flags the contract sum as the base when the completed work is smaller', () => {
    const plan = planBalanceInvoice(payAppInput({
      lineSubtotal: { label: 'Contract Sum to Date', amount: '$700,000.00' },
      emailBalanceDue: null,
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('the $700,000.00 contract total less $61,250.00 retainage and $367,500.00 in previous payments is $271,250.00, not the current payment due $183,750.00');
  });

  it('reports a percent mismatch when the arithmetic reconciles', () => {
    const plan = planBalanceInvoice(payAppInput({ retainage: { ...supin474922Retainage, percent: '5%' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('5% of $612,500.00 is $30,625.00, not the printed retainage $61,250.00');
  });

  describe('with a PO', () => {
    it('pins the one open PO line for the contract sum to date', () => {
      const contractLine = poLine('L1', 612500);
      const plan = planBalanceInvoice(payAppInput({ poLines: [contractLine, poLine('L2', 12000)] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([contractLine]);
      expect(plan.note).not.toContain('PO line');
    });

    it('pins a PO line that equals the current payment due first', () => {
      const dueLine = poLine('L2', 183750);
      const plan = planBalanceInvoice(payAppInput({ poLines: [poLine('L1', 612500), dueLine] }))!;
      expect(plan.poLines).toEqual([dueLine]);
    });

    it('pins the only PO line whatever its amount', () => {
      const only = poLine('L1', 700000);
      const plan = planBalanceInvoice(payAppInput({ poLines: [only] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([only]);
    });

    it('warns when the only PO line is already fully invoiced', () => {
      const plan = planBalanceInvoice(payAppInput({ poLines: [poLine('L1', 612500, { availableForInvoicing: false })] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.note).toContain('The PO line for this pay application is already fully invoiced or closed; check whether this pay application was billed before approving.');
      expect(plan.slackLines).toHaveLength(2);
    });

    it('leaves the line unpinned for the merge, and says so, when several PO lines could fit', () => {
      const plan = planBalanceInvoice(payAppInput({ poLines: [poLine('L1', 300000), poLine('L2', 291532)] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toBeUndefined();
      expect(plan.note).toContain('No PO line is for $183,750.00, and no open PO line can be picked for the $612,500.00 total to date (an only line must cover it), so the PO line was left to the line merge; check the PO line coding before approving.');
      expect(plan.slackLines).toHaveLength(2);
    });
  });
});

describe('hasPrintedRetainage', () => {
  it.each([
    [{ label: 'Retainage', percent: '10%', amount: '$61,250.00' }, true],
    [{ label: 'Less Retention Held', percent: null, amount: '($61,250.00)' }, true],
    [{ label: 'Retainage', percent: null, amount: 'TBD' }, false],
    [{ label: 'Retainage', percent: null, amount: '$0.00' }, true],
    [{ label: 'Tax', percent: null, amount: '$61,250.00' }, false],
    [{ label: 'Retainage Release', percent: null, amount: '$61,250.00' }, false],
    [null, false],
    [undefined, false],
  ])('reads %j as %s', (retainage, expected) => {
    expect(hasPrintedRetainage(retainage as any)).toBe(expected);
  });
});

describe('amountDueGapCents with retainage', () => {
  it('is not a meaningful check on a pay application', () => {
    expect(amountDueGapCents({ lines: supin474922Rows, amountDue: '$183,750.00', retainage: supin474922Retainage })).toBeUndefined();
  });

  it('still checks the gap when the retainage row is unreadable or not a retainage row', () => {
    expect(amountDueGapCents({ lines: supin474922Rows, amountDue: '$183,750.00', retainage: { ...supin474922Retainage, amount: 'TBD' } })).toBe(183750 * 100 - 612500 * 100);
  });
});

describe('formatPartialPaymentNotes label', () => {
  it('defaults to the deposit label and takes a balance label', () => {
    expect(formatPartialPaymentNotes('Text.')).toContain('Deposit invoice: Text.');
    expect(formatPartialPaymentNotes('Text.', 'Balance invoice')).toContain('Balance invoice: Text.');
    expect(formatPartialPaymentNotes(undefined, 'Balance invoice')).toBe('');
  });
});

describe('non-USD documents (fictional euro figures)', () => {
  const euroRow = (description: string, amount: string) => ({
    description, descriptionCells: null, quantity: 1, unitCost: amount, totalPrice: amount, hasDiscount: null, tableNumber: 1, sectionLabel: null,
  });

  const depositInput = (overrides: Partial<PartialPaymentInput> = {}): PartialPaymentInput => ({
    currency: 'EUR',
    partialPayment: { label: 'Deposit Due', percent: '40%', amount: '€4,000.00' },
    lineSubtotal: { label: 'Total Contract Price', amount: '€10,000.00' },
    amountDue: '€4,000.00',
    lines: [euroRow('Hospitality tent rental', '€10,000.00')],
    poLines: undefined,
    ...overrides,
  });

  it('writes the deposit line description, note, and Slack lines with the euro symbol', () => {
    const plan = planPartialPayment(depositInput())!;

    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Deposit Due (40% of €10,000.00)');
    expect(plan.amountDueNote).toBe('40% deposit of €10,000.00');
    expect(plan.note).toContain('"Deposit Due" €4,000.00 is 40% of €10,000.00');
    expect(plan.note).toContain('submitted as one €4,000.00 line');
    expect(plan.slackLines).toEqual(['Deposit Due: €4,000.00 is 40% of €10,000.00. Submitted as one deposit line, not the printed lines.']);
    expect(plan.note).not.toContain('$');
  });

  it('keeps the submitted line amount in the plain format the line parsers read', () => {
    const plan = planPartialPayment(depositInput())!;

    expect(plan.line?.unitCost).toBe('$4,000.00');
    expect(plan.line?.totalPrice).toBe('$4,000.00');
  });

  it('names the currency in a deposit that is not applied', () => {
    const plan = planPartialPayment(depositInput({ partialPayment: { label: 'Deposit Due', percent: '40%', amount: '€3,000.00' }, amountDue: '€3,000.00' }))!;

    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('40% of €10,000.00 is €4,000.00, not the printed €3,000.00');
  });

  it('names the currency in the PO line reasons', () => {
    const plan = planPartialPayment(depositInput({ poLines: [{ lineOrder: 1, description: 'Other', extendedAmount: 7000, availableForInvoicing: true } as any] }))!;

    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('no PO line is for €4,000.00');
  });

  it('still shows dollars when no currency is given', () => {
    const plan = planPartialPayment(depositInput({ currency: undefined }))!;

    expect(plan.line?.description).toBe('Deposit Due (40% of $10,000.00)');
    expect(plan.note).not.toContain('€');
  });

  it('writes a balance invoice with the pound symbol', () => {
    const plan = planBalanceInvoice({
      currency: 'GBP',
      priorPayments: [{ label: 'Payments Received', amount: '£6,000.00' }],
      emailBalanceDue: null,
      lineSubtotal: { label: 'Total Contract Price', amount: '£10,000.00' },
      amountDue: '£4,000.00',
      lines: [euroRow('Staging and lighting', '£10,000.00')],
      poLines: undefined,
    })!;

    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Total Contract Price (balance due of £10,000.00)');
    expect(plan.amountDueNote).toBe('remaining balance of £10,000.00');
    expect(plan.note).toContain('£6,000.00 was already paid');
    expect(plan.note).not.toContain('$');
  });

  it('writes a pay application with the euro symbol', () => {
    const applied = planBalanceInvoice({
      currency: 'EUR',
      priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '€2,000.00' }],
      emailBalanceDue: null,
      lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '€5,000.00' },
      amountDue: '€3,000.00',
      lines: [euroRow('Site works', '€20,000.00')],
      poLines: undefined,
    })!;

    expect(applied.noteLabel).toBe('Pay application');
    expect(applied.line?.description).toBe('Pay application - current payment due (Total Completed and Stored to Date €5,000.00)');
    expect(applied.note).toContain('after "Less Previous Certificates for Payment" €2,000.00');
    expect(applied.note).not.toContain('$');
  });

  const trailing = (previous: string, retainage: string) => planBalanceInvoice({
    currency: 'EUR',
    priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: previous }],
    retainage: { label: 'Retainage', percent: null, amount: retainage },
    emailBalanceDue: null,
    lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '5,000.00 €' },
    amountDue: '2,500.00 €',
    lines: [euroRow('Site works', '€20,000.00')],
    poLines: undefined,
  })!;

  it.each([
    ['2,000.00 €', '500.00 €'],
    ['2,000.00 EUR', '500.00 EUR'],
    ['€-2,000.00', '€ 500.00'],
  ])('reads a pay application whose amounts print as %s and %s', (previous, retainage) => {
    const plan = trailing(previous, retainage);
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$2,500.00');
    expect(plan.note).toContain('€2,500.00 current payment due');
  });

  it.each(['2.000,00 €', 'TBD 0', 'see attached'])('keeps the printed lines when a previous payment prints as "%s"', previous => {
    const plan = trailing(previous, '500.00 €');
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('a printed previous payment is not a readable amount');
  });

  it('writes a pay application that holds retainage with the euro symbol', () => {
    const applied = planBalanceInvoice({
      currency: 'EUR',
      priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '€2,000.00' }],
      retainage: { label: 'Retainage', percent: '10%', amount: '€500.00' },
      emailBalanceDue: null,
      lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '€5,000.00' },
      amountDue: '€2,500.00',
      lines: [euroRow('Site works', '€20,000.00')],
      poLines: undefined,
    })!;

    expect(applied.applied).toBe(true);
    expect(applied.line?.totalPrice).toBe('$2,500.00');
    expect(applied.note).toContain('less "Retainage" (10%) €500.00');
    expect(applied.note).toContain('€2,500.00 current payment due');
    expect(applied.note).not.toContain('$');
  });

  it('writes a first pay application, which prints no previous payments, with the euro symbol', () => {
    const first = planBalanceInvoice({
      currency: 'EUR',
      priorPayments: [{ label: 'Less Previous Certificates for Payment', amount: '€0.00' }],
      emailBalanceDue: null,
      lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '€5,000.00' },
      amountDue: '€5,000.00',
      lines: [euroRow('Site works', '€20,000.00')],
      poLines: undefined,
    })!;

    expect(first.note).toContain('the printed previous payments total €0.00');
    expect(first.slackLines[0]).toContain('previous payments €0.00');
    expect(first.note).not.toContain('$');
  });
});

describe('planBalanceInvoice with every printed charge and tax (final event bill, fictional fixture)', () => {
  const finalBill = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: eventFinalBalanceHeader.extractedPriorPayments,
    emailBalanceDue: null,
    lineSubtotal: eventFinalBalanceHeader.extractedLineSubtotal,
    amountDue: eventFinalBalanceHeader.extractedAmountDue,
    freightAmount: null,
    taxAmount: eventFinalBalanceHeader.extractedTaxAmount,
    taxLabel: eventFinalBalanceHeader.extractedTaxLabel,
    lines: eventFinalBalanceRows,
    summaryCharges: eventFinalBalanceHeader.extractedSummaryCharges,
    otherCharges: eventFinalBalanceHeader.extractedOtherCharges,
    poLines: undefined,
    ...overrides,
  });
  const simple = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => finalBill({
    lineSubtotal: { label: 'Charges', amount: '$10,000.00' },
    lines: [eventFinalBalanceRows[3]].map(line => ({ ...line, unitCost: '$10,000.00', totalPrice: '$10,000.00' })),
    amountDue: '$6,800.00',
    taxAmount: '$800.00',
    summaryCharges: null,
    otherCharges: null,
    priorPayments: [{ label: 'Payments Received', amount: '$4,000.00' }],
    ...overrides,
  });

  it('counts the administrative fee and the mixed beverage tax, and books one line with all taxes in the header', () => {
    const plan = planBalanceInvoice(finalBill({ poLines: eventFinalBalancePoLine }))!;

    expect(plan.applied).toBe(true);
    expect(plan.line).toEqual(expect.objectContaining({ quantity: 1, totalPrice: '$27,200.00' }));
    expect(Number(String(plan.line?.totalPrice).replace(/[$,]/g, ''))).toBe(eventFinalBalanceLineAmount);
    expect(plan.headerTax).toEqual({ amount: '4100.00', breakdown: '"Sales Tax" $3,400.00 + "Mixed Beverage Tax" $700.00' });
    expect(plan.poLines).toEqual([eventFinalBalancePoLine[0]]);
    expect(plan.line?.description).toBe('Final balance due after payments received of $20,000.00 ("Charges" $41,300.00 + "Administratve Fee" $5,900.00; taxes $4,100.00 in header tax)');
    expect(plan.note).toContain('The printed charges and taxes ("Charges" $41,300.00 + "Administratve Fee" $5,900.00, taxes $4,100.00 ("Sales Tax" $3,400.00 + "Mixed Beverage Tax" $700.00)) total $51,300.00, and $20,000.00 was already paid, which leaves the $31,300.00 amount due (5 printed lines).');
    expect(plan.note).toContain('submitted as one $27,200.00 line (the amount due less tax) with all taxes in header Tax_Amount instead of the printed lines. No printed charge was dropped.');
    expect(plan.note).toContain('The invoice was booked for $27,200.00 on the PO\'s "Venue and catering - holiday event" line ($45,000.00), $17,800.00 under that line.');
    expect(plan.amountDueNote).toBe('final balance after $20,000.00 paid');
    expect(plan.slackLines.join(' ')).toContain('Submitted as one $27,200.00 balance line with all taxes in header Tax_Amount, not the printed lines.');
  });

  it('books the balance line without a PO link when no PO line is used', () => {
    const plan = planBalanceInvoice(finalBill())!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toBeUndefined();
  });

  it('does not depend on the words of the administrative charge', () => {
    const plan = planBalanceInvoice(finalBill({ summaryCharges: [{ label: 'Venue Svc', amount: '$5,900.00' }] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$27,200.00');
  });

  it('ties a bill with tax only, no other charge', () => {
    const plan = planBalanceInvoice(simple())!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$6,000.00');
    expect(plan.headerTax).toEqual({ amount: '800.00', breakdown: '"Sales Tax" $800.00' });
    expect(plan.line?.description).toBe('Final balance due after payments received of $4,000.00 ("Charges" $10,000.00; taxes $800.00 in header tax)');
  });

  it('keeps header freight in the header and takes it off the balance line', () => {
    const plan = planBalanceInvoice(simple({ amountDue: '$7,000.00', freightAmount: '$200.00' }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$6,000.00');
    expect(plan.headerTax?.amount).toBe('800.00');
    expect(plan.note).toContain('and the freight in header Freight_Amount');
  });

  it('counts a printed tax refund against header tax', () => {
    const plan = planBalanceInvoice(simple({ amountDue: '$6,750.00', otherCharges: [{ label: 'State Tax Refund', amount: '-$50.00' }] }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$6,000.00');
    expect(plan.headerTax?.amount).toBe('750.00');
  });

  it('clears the header tax, instead of leaving it as printed, when a tax refund cancels it', () => {
    const plan = planBalanceInvoice(simple({
      amountDue: '$6,500.00',
      summaryCharges: [{ label: 'Service Charge', amount: '$500.00' }],
      otherCharges: [{ label: 'Sales Tax Refund', amount: '-$800.00' }],
    }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.totalPrice).toBe('$6,500.00');
    expect(plan.headerTax).toEqual({ amount: '0.00', breakdown: '"Sales Tax" $800.00 + "Sales Tax Refund" -$800.00', cleared: true });
    expect(plan.line?.description).toBe('Final balance due after payments received of $4,000.00 ("Charges" $10,000.00 + "Service Charge" $500.00; taxes $0.00 in header tax)');
    expect(plan.note).toContain('taxes $0.00 ("Sales Tax" $800.00 + "Sales Tax Refund" -$800.00)');
    expect(plan.note).toContain('the amount due less tax) with all taxes in header Tax_Amount');
  });

  it('names only the rows that can be read either way when a bill is ambiguous', () => {
    const plan = planBalanceInvoice(simple({
      amountDue: '$7,500.00',
      summaryCharges: [{ label: 'Service Charge', amount: '$500.00' }, { label: 'Promo Discount', amount: '$100.00' }, { label: 'Coupon Discount', amount: '$100.00' }],
      otherCharges: [{ label: 'Mixed Beverage Tax', amount: '$200.00' }],
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('"Promo Discount" and "Coupon Discount" can be read as a charge or as a credit');
    expect(plan.note).not.toContain('"Service Charge" and');
    expect(plan.note).not.toContain('and "Mixed Beverage Tax"');
  });

  it('counts a signed discount in the totals block', () => {
    const credit = planBalanceInvoice(simple({ amountDue: '$6,300.00', summaryCharges: [{ label: 'Loyalty Allowance', amount: '($500.00)' }] }))!;
    expect(credit.applied).toBe(true);
    expect(credit.line?.totalPrice).toBe('$5,500.00');
    expect(credit.headerTax?.amount).toBe('800.00');
  });

  it('is not applied, and says what counting every charge gives, when the payments do not tie', () => {
    const plan = planBalanceInvoice(finalBill({ priorPayments: [{ label: 'Payments Received', amount: '$12,000.00' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.headerTax).toBeUndefined();
    expect(plan.note).toContain('the printed payments total $12,000.00, which leaves $29,300.00 of the $41,300.00 contract total, not the amount due $31,300.00; counting every printed charge and tax ($10,000.00 beyond the contract total) as well leaves $39,300.00, which is not the amount due either');
    expect(plan.note).toContain('so the printed lines were submitted unchanged');
  });

  it('is not applied when both readings of two unsigned discounts tie', () => {
    const plan = planBalanceInvoice(simple({
      amountDue: '$6,800.00',
      summaryCharges: [{ label: 'Promo Discount', amount: '$500.00' }, { label: 'Coupon Discount', amount: '$500.00' }],
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('"Promo Discount" and "Coupon Discount" can be read as a charge or as a credit, and both readings make the printed charges, taxes, and payments equal the amount due $6,800.00');
  });

  it('does not apply when an applied credit memo is printed in the totals block', () => {
    const plan = planBalanceInvoice(finalBill({ summaryCharges: [...eventFinalBalanceHeader.extractedSummaryCharges, { label: 'Credit Memo', amount: '$300.00' }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
  });

  it('does not use it on a payroll recharge, whose taxes stay on the lines', () => {
    const plan = planBalanceInvoice(simple({ payrollInvoice: true }))!;
    expect(plan.applied).toBe(false);
    expect(plan.headerTax).toBeUndefined();
  });

  it('does not use it on a pay application with tax', () => {
    const plan = planBalanceInvoice(simple({ retainage: { label: 'Retainage', percent: null, amount: '$0.00' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.headerTax).toBeUndefined();
  });

  it('is silent when lines, freight, and tax already equal the amount due', () => {
    expect(planBalanceInvoice(simple({ amountDue: '$10,800.00' }))).toBeUndefined();
  });

  it('keeps the payments-only rule for a bill with no other charge or tax', () => {
    const plan = planBalanceInvoice(simple({ taxAmount: null, amountDue: '$6,000.00' }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Charges (balance due of $10,000.00)');
    expect(plan.headerTax).toBeUndefined();
  });

  it('still does not book a bill whose payments alone tie while a tax is printed', () => {
    const plan = planBalanceInvoice(simple({ amountDue: '$6,000.00' }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('tax or freight is also printed');
  });

  it('leaves the bill unchanged when the only PO line is smaller than the balance line', () => {
    const plan = planBalanceInvoice(finalBill({ poLines: [{ ...eventFinalBalancePoLine[0], extendedAmount: 20000 }] }))!;
    expect(plan.applied).toBe(false);
    expect(plan.note).toContain('is only $20,000.00, less than the $27,200.00 amount due');
  });
});

describe('planBalanceInvoice for a pay application that prints retainage but no contract sum (SUPIN-479572)', () => {
  const lumpSumInput = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: null,
    retainage: payAppNoContractSumRetainage,
    emailBalanceDue: null,
    lineSubtotal: null,
    amountDue: payAppNoContractSumHeader.extractedAmountDue,
    lines: payAppNoContractSumRows,
    poLines: undefined,
    ...overrides,
  });

  it('has work lines less the printed retainage that equal the amount due to the cent', () => {
    expect(120534 + 500000 + 21000000 - 1081027).toBe(20539507);
    expect(sumExtractedLineCents(payAppNoContractSumRows)).toBe(21620534);
  });

  it('books one lump-sum line for the payment due and lists the work lines and retainage in the note', () => {
    const plan = planBalanceInvoice(lumpSumInput())!;

    expect(plan.applied).toBe(true);
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.line).toEqual({
      description: 'Pay application - current payment due (3 work lines $216,205.34 less "5% Retainage" $10,810.27)',
      quantity: 1,
      unitCost: '$205,395.07',
      totalPrice: '$205,395.07',
      hasDiscount: null,
      tableNumber: 1,
    });
    expect(plan.note).toBe([
      'The document prints no contract sum or completed-to-date total. Its 3 work lines total $216,205.34, less "5% Retainage" $10,810.27 is $205,395.07, which is the current payment due. The invoice bills the current payment due, so it was submitted as one $205,395.07 line instead of the 3 work lines.',
      'Breakdown:',
      '1. "Services - P1 SITE CLEARING AND GRADING" $1,205.34',
      '2. "Services - P2 DRAINAGE SWALE INSTALL" $5,000.00',
      '3. "Services - P3 BASE COURSE W/ GEOGRID" $210,000.00',
      '"5% Retainage" -$10,810.27',
      'Current payment due $205,395.07',
    ].join('\n'));
    expect(plan.amountDueNote).toBe('pay application, $216,205.34 work less retainage');
    expect(plan.slackLines).toEqual(['3 work lines $216,205.34, less $10,810.27 retainage, $205,395.07 current payment due (no contract sum printed). Submitted as one pay-application line, not the printed lines.']);
  });

  it('never reads the progress percents under the work lines as discounts', () => {
    expect(payAppNoContractSumRows.every(row => row.hasDiscount === true && row.lineDiscount)).toBe(true);
    const plan = planBalanceInvoice(lumpSumInput())!;
    expect(plan.applied).toBe(true);
    expect(plan.note).not.toContain('-10%');
    expect(plan.note).toContain('"Services - P3 BASE COURSE W/ GEOGRID" $210,000.00');
  });

  it('keeps a long work line name whole in the breakdown and caps the listed rows', () => {
    const longName = 'Services - P2 GENERAL SITE PREPARATION (INCLUDING TREE REMOVAL AND HAULING OF DEBRIS)';
    const rows = Array.from({ length: 22 }, (_, index) => ({ ...payAppNoContractSumRows[0], description: index === 0 ? longName : `Services - Phase ${index}`, totalPrice: '100.00' }));
    const plan = planBalanceInvoice(lumpSumInput({ lines: rows, amountDue: '$2,189.99', retainage: { ...payAppNoContractSumRetainage, amount: '-10.01' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain(`1. "${longName}" $100.00`);
    expect(plan.note).toContain('20. "Services - Phase 19" $100.00\nand 2 more work lines totaling $200.00 (see the PDF)\n"5% Retainage" -$10.01');
    expect(plan.note).not.toContain('21. ');
  });

  it.each([['-10,810.27'], ['($10,810.27)'], ['10,810.27'], ['$10,810.27']])('reads retainage printed as %s', (amount) => {
    expect(planBalanceInvoice(lumpSumInput({ retainage: { ...payAppNoContractSumRetainage, amount } }))!.applied).toBe(true);
  });

  it('applies but cross-checks a printed percent that does not match the retainage', () => {
    const plan = planBalanceInvoice(lumpSumInput({ retainage: { ...payAppNoContractSumRetainage, label: 'Retainage', percent: '10%' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.note).toContain('10% of $216,205.34 is $21,620.53, not the printed retainage $10,810.27; check the retainage against the PDF.');
    expect(plan.note).toContain('less "Retainage" (10%) $10,810.27');
  });

  it('does not apply, and shows the arithmetic, when the figures are a cent apart', () => {
    const plan = planBalanceInvoice(lumpSumInput({ retainage: { ...payAppNoContractSumRetainage, amount: '-10,810.28' } }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.noteLabel).toBe('Pay application');
    expect(plan.note).toContain('the document prints no contract sum or completed-to-date total to reconcile the figures against, and the 3 printed lines ($216,205.34) less $10,810.28 retainage is $205,395.06, not the current payment due $205,395.07, so the printed lines were submitted unchanged');
  });

  it.each([
    ['previous payments are printed', { priorPayments: [{ label: 'Less previous payments', amount: '$1,000.00' }], amountDue: '$204,395.07' }],
    ['freight is printed', { freightAmount: '$25.00', amountDue: '$205,420.07' }],
    ['tax is printed', { taxAmount: '$10.00', amountDue: '$205,405.07' }],
    ['a priced totals row is printed', { summaryCharges: [{ label: 'Admin fee', amount: '$25.00' }], amountDue: '$205,420.07' }],
  ] as Array<[string, Partial<BalanceInvoiceInput>]>)('keeps the printed lines when %s', (_name, overrides) => {
    const plan = planBalanceInvoice(lumpSumInput(overrides))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
  });

  it('keeps the printed lines when a row has no readable total', () => {
    expect(planBalanceInvoice(lumpSumInput({ lines: [...payAppNoContractSumRows, { ...payAppNoContractSumRows[0], totalPrice: null }] }))).toBeUndefined();
  });

  it('leaves a printed $0.00 retainage and an unlabeled row to the existing rules', () => {
    expect(planBalanceInvoice(lumpSumInput({ retainage: { ...payAppNoContractSumRetainage, amount: '$0.00' } }))!.applied).toBe(false);
    expect(planBalanceInvoice(lumpSumInput({ retainage: { ...payAppNoContractSumRetainage, label: 'Tax' } }))!.note).toContain('is not labeled as retainage held');
  });

  it('does nothing when the lines already equal the amount due', () => {
    expect(planBalanceInvoice(lumpSumInput({ amountDue: '$216,205.34' }))).toBeUndefined();
  });

  it('keeps the contract-sum path when a completed-to-date total is printed, even if the lines tie', () => {
    const plan = planBalanceInvoice(lumpSumInput({ lineSubtotal: { label: 'Total Completed and Stored to Date', amount: '$216,205.34' } }))!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Pay application - current payment due (Total Completed and Stored to Date $216,205.34)');
    expect(plan.lumpSum).toBeUndefined();
  });

  describe('PO line', () => {
    const due = 20539507;
    it('pins nothing and needs no PO line when the invoice has no PO lines', () => {
      const plan = planBalanceInvoice(lumpSumInput())!;
      expect(plan.poLines).toBeUndefined();
      expect(plan.lumpSum).toBeUndefined();
    });

    it('pins the only PO line when it covers the payment due', () => {
      const plan = planBalanceInvoice(lumpSumInput({ poLines: payAppNoContractSumSinglePoLine }))!;
      expect(plan.poLines).toEqual(payAppNoContractSumSinglePoLine);
      expect(plan.lumpSum).toBeUndefined();
      expect(plan.note).not.toContain('PO line');
    });

    it('pins the only PO line an AP note already narrowed the PO to, even when it is the second line', () => {
      const plan = planBalanceInvoice(lumpSumInput({ poLines: [payAppNoContractSumPoLines[1]] }))!;
      expect(plan.poLines).toEqual([payAppNoContractSumPoLines[1]]);
    });

    it('pins a PO line equal to the payment due', () => {
      const exact = { ...payAppNoContractSumPoLines[1], extendedAmount: due / 100 };
      const plan = planBalanceInvoice(lumpSumInput({ poLines: [payAppNoContractSumPoLines[0], exact] }))!;
      expect(plan.poLines).toEqual([exact]);
      expect(plan.lumpSum).toBeUndefined();
    });

    it('pins a consumed only line and warns', () => {
      const consumed = { ...payAppNoContractSumSinglePoLine[0], availableForInvoicing: false };
      const plan = planBalanceInvoice(lumpSumInput({ poLines: [consumed] }))!;
      expect(plan.poLines).toEqual([consumed]);
      expect(plan.note).toContain('The PO line for this pay application is already fully invoiced or closed');
      expect(plan.slackLines).toHaveLength(2);
    });

    it('leaves an only line that cannot cover the payment due to the merge and warns', () => {
      const small = { ...payAppNoContractSumSinglePoLine[0], extendedAmount: 100000 };
      const plan = planBalanceInvoice(lumpSumInput({ poLines: [small] }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toBeUndefined();
      expect(plan.lumpSum).toBeUndefined();
      expect(plan.note).toContain("The PO's only line is $100,000.00, less than the $205,395.07 current payment due, so the PO line was left to the line merge; check the PO line coding before approving.");
    });

    it('defers the PO line to the work lines\' coding when several PO lines are open', () => {
      const plan = planBalanceInvoice(lumpSumInput({ poLines: payAppNoContractSumPoLines }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toBeUndefined();
      expect(plan.lumpSum?.itemizedLines).toEqual(payAppNoContractSumRows);
    });
  });
});

describe('resolveLumpSumPoLine', () => {
  const plan = () => planBalanceInvoice({
    priorPayments: null,
    retainage: payAppNoContractSumRetainage,
    emailBalanceDue: null,
    lineSubtotal: null,
    amountDue: payAppNoContractSumHeader.extractedAmountDue,
    lines: payAppNoContractSumRows,
    poLines: payAppNoContractSumPoLines,
  })!;
  const coded = (...ids: Array<string | null>) => jest.fn().mockResolvedValue({ lines: ids.map(purchaseOrderLineId => ({ purchaseOrderLineId })) });

  it('pins the PO line every work line was coded to', async () => {
    const code = coded('POL-SOUTH', 'POL-SOUTH', 'POL-SOUTH');
    const resolved = await resolveLumpSumPoLine(plan(), payAppNoContractSumPoLines, code);

    expect(code).toHaveBeenCalledWith(payAppNoContractSumRows, payAppNoContractSumPoLines);
    expect(resolved.poLines).toEqual([payAppNoContractSumPoLines[1]]);
    expect(resolved.lumpSum).toBeUndefined();
    expect(resolved.note).toBe(plan().note);
    expect(resolved.slackLines).toEqual(plan().slackLines);
  });

  it('warns when the pinned PO line is already fully invoiced or closed', async () => {
    const consumed = [payAppNoContractSumPoLines[0], { ...payAppNoContractSumPoLines[1], availableForInvoicing: false }];
    const resolved = await resolveLumpSumPoLine(plan(), consumed, coded('POL-SOUTH', 'POL-SOUTH', 'POL-SOUTH'));
    expect(resolved.poLines).toEqual([consumed[1]]);
    expect(resolved.note).toContain('The PO line the work lines are coded to is already fully invoiced or closed; check whether this pay application was billed before approving.\nBreakdown:');
  });

  it('leaves the PO line to the merge and warns when the coded PO line is smaller than the payment due', async () => {
    const small = [payAppNoContractSumPoLines[0], { ...payAppNoContractSumPoLines[1], extendedAmount: 100000 }];
    const resolved = await resolveLumpSumPoLine(plan(), small, coded('POL-SOUTH', 'POL-SOUTH', 'POL-SOUTH'));
    expect(resolved.poLines).toBeUndefined();
    expect(resolved.note).toContain('The PO line the work lines were coded to is $100,000.00, less than the $205,395.07 line, so the PO line was left to the line merge; check the PO line coding before approving.\nBreakdown:');
    expect(resolved.slackLines).toHaveLength(2);
  });

  it('leaves the PO line to the merge and warns when the coded PO line has no readable amount', async () => {
    const unreadable = [payAppNoContractSumPoLines[0], { ...payAppNoContractSumPoLines[1], extendedAmount: undefined, quantity: undefined, unitCost: undefined }];
    const resolved = await resolveLumpSumPoLine(plan(), unreadable, coded('POL-SOUTH', 'POL-SOUTH', 'POL-SOUTH'));
    expect(resolved.poLines).toBeUndefined();
    expect(resolved.note).toContain('The PO line the work lines were coded to has no readable amount to compare with the $205,395.07 line, so the PO line was left to the line merge; check the PO line coding before approving.\nBreakdown:');
  });

  it.each([
    ['split across PO lines', ['POL-NORTH', 'POL-SOUTH', 'POL-NORTH'], 'The work lines were coded to several PO lines'],
    ['linked to none', [null, null, null], 'The work lines were coded to no PO line'],
    ['partly unlinked', ['POL-NORTH', null, 'POL-NORTH'], 'Some work lines were coded to a PO line and some to none'],
  ])('leaves the PO line to the merge and warns when the work lines are %s', async (_name, ids, words) => {
    const resolved = await resolveLumpSumPoLine(plan(), payAppNoContractSumPoLines, coded(...(ids as Array<string | null>)));
    expect(resolved.applied).toBe(true);
    expect(resolved.poLines).toBeUndefined();
    expect(resolved.lumpSum).toBeUndefined();
    expect(resolved.note).toContain(`${words}, so no single PO line could be picked for the $205,395.07 line and it was left to the line merge; check the PO line coding before approving.\nBreakdown:`);
    expect(resolved.slackLines).toHaveLength(2);
  });

  it('returns other plans untouched without coding anything', async () => {
    const code = coded();
    const noLumpSum = { ...plan(), lumpSum: undefined };
    expect(await resolveLumpSumPoLine(noLumpSum, payAppNoContractSumPoLines, code)).toBe(noLumpSum);
    expect(code).not.toHaveBeenCalled();
  });
});

describe('several PO lines for the balance amount (fictional fixture)', () => {
  const tiedInput = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: tiedBalanceHeader.extractedPriorPayments,
    emailBalanceDue: null,
    lineSubtotal: tiedBalanceHeader.extractedLineSubtotal,
    amountDue: tiedBalanceHeader.extractedAmountDue,
    taxAmount: tiedBalanceHeader.extractedTaxAmount,
    lines: tiedBalanceRows,
    poLines: tiedBalancePoLines,
    ...overrides,
  });
  const april = tiedBalancePoLines.find(line => line.purchaseOrderLineId === TIED_APRIL_PO_LINE_ID);
  const codedTo = (...ids: Array<string | null>) => jest.fn().mockResolvedValue({ lines: ids.map(id => ({ purchaseOrderLineId: id })) });

  describe('selectBalancePoLine', () => {
    it('breaks the tie with the linked line when it is one of the tied lines and open', () => {
      expect(selectBalancePoLine(tiedBalancePoLines, 500000, true, undefined, TIED_APRIL_PO_LINE_ID)).toEqual({
        status: 'matched', line: april, consumed: false, exact: true, described: false, linked: true,
      });
      expect(selectBalancePoLine(tiedBalancePoLines, 500000, false, undefined, TIED_APRIL_PO_LINE_ID)).toEqual({ status: 'unmatched', reason: 'several PO lines are for $5,000.00', ambiguous: true });
    });

    it('keeps the tie when there is no linked line, it is consumed, or it is not for that amount', () => {
      const tie = { status: 'unmatched', reason: 'several PO lines are for $5,000.00', ambiguous: true };
      expect(selectBalancePoLine(tiedBalancePoLines, 500000)).toEqual(tie);
      expect(selectBalancePoLine(tiedBalancePoLines, 500000, true, undefined, TIED_JANUARY_PO_LINE_ID)).toEqual(tie);
      expect(selectBalancePoLine(tiedBalancePoLines, 500000, true, undefined, 'NOT-A-LINE')).toEqual(tie);
      const other = [...tiedBalancePoLines, { lineOrder: 13, purchaseOrderLineId: 'PL-TIE-13', description: 'Setup', extendedAmount: 700 }] as any[];
      expect(selectBalancePoLine(other, 500000, true, undefined, 'PL-TIE-13')).toEqual(tie);
    });

    it('does not use the linked line when the amount is not tied', () => {
      const single = [{ lineOrder: 1, purchaseOrderLineId: 'L1', description: 'Rooms', extendedAmount: 1200 }, { lineOrder: 2, purchaseOrderLineId: 'L2', description: 'Food', extendedAmount: 900 }] as any[];
      expect(selectBalancePoLine(single, 120000, true, undefined, 'L2')).toEqual({ status: 'matched', line: single[0], consumed: false, exact: true, described: false });
    });
  });

  describe('planBalanceInvoice', () => {
    it('is not applied, and flags the tie for the resolver, when several PO lines are for the amount due', () => {
      const plan = planBalanceInvoice(tiedInput())!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('several PO lines are for $5,000.00');
      expect(plan.slackLines).toEqual(['Remaining-balance invoice not applied: several PO lines are for $5,000.00.']);
      expect(plan.poLineTie).toEqual({
        candidateIds: tiedBalancePoLines.map(line => line.purchaseOrderLineId),
        reason: 'several PO lines are for $5,000.00',
      });
    });

    it('books one amount-due line on the linked PO line, with the subtotal less payments in its description and note', () => {
      const plan = planBalanceInvoice(tiedInput({ linkedPoLineId: TIED_APRIL_PO_LINE_ID }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLineTie).toBeUndefined();
      expect(plan.poLines).toEqual([april]);
      expect(plan.line).toEqual(expect.objectContaining({
        pinnedPurchaseOrderLineId: TIED_APRIL_PO_LINE_ID,
        description: 'Example Network Service - April 2026 Installment: $6,200.00 less $1,200.00 Payments/Credits',
        quantity: 1,
        unitCost: '$5,000.00',
        totalPrice: '$5,000.00',
      }));
      expect(plan.note).toContain('"Subtotal" is $6,200.00, and $1,200.00 was already paid, which leaves the $5,000.00 amount due (1 printed line).');
      expect(plan.note).toContain('Several PO lines are for $5,000.00, so the PO line the printed line was matched to ("APRIL 2026 - Retainer") was picked for the balance line.');
      expect(plan.note).not.toContain('check before approving');
      expect(plan.note.split('was picked for the balance line').length).toBe(2);
      expect(plan.slackLines).toContain('Several PO lines are for $5,000.00, so the PO line the printed line was matched to ("APRIL 2026 - Retainer") was picked for the balance line.');
    });

    it('names the printed subtotal when there are several printed lines', () => {
      const lines = [tiedBalanceRows[0], { ...tiedBalanceRows[0], description: 'Second row', totalPrice: '0.00', unitCost: '0.00' }];
      const plan = planBalanceInvoice(tiedInput({ lines, linkedPoLineId: TIED_APRIL_PO_LINE_ID }))!;
      expect(plan.line?.description).toBe('Subtotal: $6,200.00 less $1,200.00 Payments/Credits');
      expect(plan.note).toContain('so the PO line the printed lines were matched to ("APRIL 2026 - Retainer") was picked for the balance line.');
    });

    it('keeps the tie for an email-only balance signal (AP has not confirmed that trigger) and for a pay application', () => {
      const emailOnly = planBalanceInvoice(tiedInput({
        priorPayments: null,
        emailBalanceDue: { amount: '$5,000.00', phrase: 'remaining balance' },
        linkedPoLineId: TIED_APRIL_PO_LINE_ID,
      }))!;
      expect(emailOnly.applied).toBe(false);
      expect(emailOnly.poLineTie).toBeUndefined();
      expect(emailOnly.note).toContain('several PO lines are for $5,000.00');

      const payApp = planBalanceInvoice(tiedInput({
        retainage: { label: 'Retainage Held', percent: null, amount: '$0.00' },
        linkedPoLineId: TIED_APRIL_PO_LINE_ID,
      }))!;
      expect(payApp.poLineTie).toBeUndefined();
    });

    it('also breaks the tie on the full-charge path, with the explanation once in the note', () => {
      const lineCents = tiedFinalBillLineAmount;
      const tiedLines = ['A', 'B', 'C'].map((id, index) => ({ lineOrder: index + 1, purchaseOrderLineId: `PL-FC-${id}`, description: `Event block ${id}`, extendedAmount: lineCents })) as any[];
      const finalBill = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
        priorPayments: tiedFinalBillHeader.extractedPriorPayments,
        emailBalanceDue: null,
        lineSubtotal: tiedFinalBillHeader.extractedLineSubtotal,
        amountDue: tiedFinalBillHeader.extractedAmountDue,
        freightAmount: null,
        taxAmount: tiedFinalBillHeader.extractedTaxAmount,
        taxLabel: tiedFinalBillHeader.extractedTaxLabel,
        lines: tiedFinalBillRows,
        summaryCharges: tiedFinalBillHeader.extractedSummaryCharges,
        otherCharges: tiedFinalBillHeader.extractedOtherCharges,
        poLines: tiedLines,
        ...overrides,
      });
      const tie = planBalanceInvoice(finalBill())!;
      expect(tie.applied).toBe(false);
      expect(tie.poLineTie?.candidateIds).toEqual(['PL-FC-A', 'PL-FC-B', 'PL-FC-C']);

      const linked = planBalanceInvoice(finalBill({ linkedPoLineId: 'PL-FC-B' }))!;
      expect(linked.applied).toBe(true);
      expect(linked.poLines).toEqual([tiedLines[1]]);
      expect(linked.line).toEqual(expect.objectContaining({ pinnedPurchaseOrderLineId: 'PL-FC-B' }));
      const clause = 'the PO line the printed lines were matched to ("Event block B") was picked for the balance line';
      expect(linked.note.split(clause)).toHaveLength(2);
      expect(linked.slackLines.filter(line => line.includes(clause))).toHaveLength(1);
    });

    it('is unchanged for a single matching PO line, with or without a linked line', () => {
      const one = [{ lineOrder: 1, purchaseOrderLineId: 'ONLY', description: 'Retainer', extendedAmount: 5000 }, { lineOrder: 2, purchaseOrderLineId: 'OTHER', description: 'Setup', extendedAmount: 900 }] as any[];
      const plain = planBalanceInvoice(tiedInput({ poLines: one }))!;
      const withLink = planBalanceInvoice(tiedInput({ poLines: one, linkedPoLineId: 'OTHER' }))!;
      expect(plain.applied).toBe(true);
      expect(plain.poLines).toEqual([one[0]]);
      expect(plain.line?.description).toBe('Subtotal (balance due of $6,200.00)');
      expect(plain.poLineTie).toBeUndefined();
      expect(withLink).toEqual(plain);
    });

    it('treats one open line among consumed lines of the same amount as before', () => {
      const lines = tiedBalancePoLines.map(line => (line.purchaseOrderLineId === TIED_APRIL_PO_LINE_ID ? line : { ...line, availableForInvoicing: false }));
      const plan = planBalanceInvoice(tiedInput({ poLines: lines }))!;
      expect(plan.applied).toBe(true);
      expect(plan.poLines).toEqual([april]);
      expect(plan.poLineTie).toBeUndefined();
    });
  });

  describe('resolveBalancePoLineTie', () => {
    it('plans again on the PO line the printed line was coded to', async () => {
      const input = tiedInput();
      const code = codedTo(TIED_APRIL_PO_LINE_ID);
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, code);
      expect(code).toHaveBeenCalledWith(tiedBalanceRows, tiedBalancePoLines);
      expect(resolved?.applied).toBe(true);
      expect(resolved?.poLines).toEqual([april]);
      expect(resolved?.line?.totalPrice).toBe('$5,000.00');
    });

    it('stays not applied, saying why, when the printed line is coded to a consumed tied line', async () => {
      const input = tiedInput();
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(TIED_JANUARY_PO_LINE_ID));
      expect(resolved?.applied).toBe(false);
      expect(resolved?.poLineTie).toBeUndefined();
      expect(resolved?.note).toContain('several PO lines are for $5,000.00, and the printed line matched the PO line "JANUARY 2026 - Retainer", which is already fully invoiced or closed, so the printed lines were submitted unchanged.');
      expect(resolved?.slackLines).toEqual(['Remaining-balance invoice not applied: several PO lines are for $5,000.00, and the printed line matched the PO line "JANUARY 2026 - Retainer", which is already fully invoiced or closed.']);
    });

    it.each([
      ['no PO line', [null], 'the printed line matched no PO line'],
      ['several PO lines', ['PL-TIE-4', 'PL-TIE-5'], 'the printed line matched several PO lines, so none was picked'],
      ['one PO line and no PO line', ['PL-TIE-4', null], 'the printed line matched a PO line only in part, so none was picked'],
      ['a PO line that is not tied', ['PL-NOT-HERE'], 'the printed line matched a PO line that is not on this PO'],
    ])('does not guess when the printed lines are coded to %s', async (_name, ids, why) => {
      const input = tiedInput({ lines: ids.length > 1 ? [tiedBalanceRows[0], tiedBalanceRows[0]] : tiedBalanceRows });
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(...(ids as Array<string | null>)));
      expect(resolved?.applied).toBe(false);
      expect(resolved?.note).toContain(`several PO lines are for $5,000.00, and ${ids.length > 1 ? why.replace('the printed line', 'the printed lines') : why}`);
    });

    it('does not guess when the coding drops or merges a printed line', async () => {
      const input = tiedInput({ lines: [tiedBalanceRows[0], tiedBalanceRows[0]] });
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(TIED_APRIL_PO_LINE_ID));
      expect(resolved?.applied).toBe(false);
      expect(resolved?.note).toContain('several PO lines are for $5,000.00, and the printed lines did not come back as the same number of coded lines, so no PO line was picked');
    });

    it('leaves the tie unresolved, saying so, when the coding pass fails', async () => {
      const input = tiedInput();
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, jest.fn().mockRejectedValue(new Error('lookup failed')));
      expect(resolved?.applied).toBe(false);
      expect(resolved?.poLineTie).toBeUndefined();
      expect(resolved?.note).toContain('several PO lines are for $5,000.00, and the printed line could not be coded against the PO lines to break the tie');
    });

    it('leaves the tie unresolved when the coding pass returns no lines', async () => {
      const input = tiedInput();
      const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, jest.fn().mockResolvedValue({ lines: undefined }));
      expect(resolved?.applied).toBe(false);
      expect(resolved?.note).toContain('the printed line could not be coded against the PO lines to break the tie');
    });

    it('lets a deadline abort stop the invoice instead of swallowing it', async () => {
      const input = tiedInput();
      const controller = new AbortController();
      controller.abort();
      const aborted = new Error('aborted');
      await expect(resolveBalancePoLineTie(planBalanceInvoice(input), input, jest.fn().mockRejectedValue(aborted), controller.signal)).rejects.toBe(aborted);
    });

    it('stops when the deadline fires while the coding pass was finishing', async () => {
      const input = tiedInput();
      const controller = new AbortController();
      const code = jest.fn().mockImplementation(async () => {
        controller.abort();
        return { lines: [{ purchaseOrderLineId: TIED_APRIL_PO_LINE_ID }] };
      });
      await expect(resolveBalancePoLineTie(planBalanceInvoice(input), input, code, controller.signal)).rejects.toThrow();
    });

    describe('when the invoice does not single out the PO line the model picked', () => {
      const twins = [
        { lineOrder: 1, purchaseOrderLineId: 'PL-TW-1', description: 'Network retainer', extendedAmount: 5000 },
        { lineOrder: 2, purchaseOrderLineId: 'PL-TW-2', description: 'Network retainer', extendedAmount: 5000 },
      ] as any[];

      it('does not take one of two indistinguishable open lines just because the model returned it', async () => {
        const input = tiedInput({ poLines: twins });
        const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo('PL-TW-2'));
        expect(resolved?.applied).toBe(false);
        expect(resolved?.note).toContain('the printed line matched the PO line "Network retainer", but nothing on the invoice (a distinguishing word in the description) singles it out from the other PO lines for that amount');
      });

      it('does not take the picked line when its distinguishing word is not printed on the invoice', async () => {
        const input = tiedInput({ lines: [{ ...tiedBalanceRows[0], description: 'Example Network Service - Installment' }] });
        const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(TIED_APRIL_PO_LINE_ID));
        expect(resolved?.applied).toBe(false);
        expect(resolved?.note).toContain('singles it out from the other PO lines for that amount');
      });

      it('leaves the tie open when one printed row names two of the tied lines', async () => {
        const input = tiedInput({ lines: [{ ...tiedBalanceRows[0], description: 'Example Network Service - April and May 2026 Installment' }] });
        for (const picked of [TIED_APRIL_PO_LINE_ID, 'PL-TIE-5']) {
          const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(picked));
          expect(resolved?.applied).toBe(false);
          expect(resolved?.note).toContain('singles it out from the other PO lines for that amount');
        }
      });

      it('counts a month that several tied lines share, and a month whose line is already invoiced, as evidence', async () => {
        const line = (id: string, description: string, consumed = false) => ({
          lineOrder: 1, purchaseOrderLineId: id, description, extendedAmount: 5000,
          ...(consumed ? { availableForInvoicing: false, invoiceStatus: { id: 'FULLY_INVOICED', descriptor: 'Fully Invoiced' } } : {}),
        }) as any;
        const twoMonthRow = [{ ...tiedBalanceRows[0], description: 'Example Network Service - April and May 2026 Installment' }];
        const sharedApril = [line('PL-S-1', 'APRIL 2026 - Retainer'), line('PL-S-2', 'APRIL 2026 - Retainer, phase 2'), line('PL-S-3', 'MAY 2026 - Retainer')];
        const invoicedApril = [line('PL-I-1', 'APRIL 2026 - Retainer', true), line('PL-I-2', 'MAY 2026 - Retainer'), line('PL-I-3', 'JUNE 2026 - Retainer')];

        for (const [poLines, picked] of [[sharedApril, 'PL-S-3'], [invoicedApril, 'PL-I-2']] as const) {
          const input = tiedInput({ poLines: [...poLines], lines: twoMonthRow });
          const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo(picked));
          expect(resolved?.applied).toBe(false);
        }

        const aprilOnly = tiedInput({ poLines: sharedApril });
        const unresolved = await resolveBalancePoLineTie(planBalanceInvoice(aprilOnly), aprilOnly, codedTo('PL-S-1'));
        expect(unresolved?.applied).toBe(false);
      });

      it('reads months, not ordinary wording, and folds month abbreviations', async () => {
        const line = (id: string, description: string) => ({ lineOrder: 1, purchaseOrderLineId: id, description, extendedAmount: 5000 }) as any;
        const monthly = [line('PL-M-4', 'APRIL 2026 - Retainer'), line('PL-M-5', 'MAY 2026 - Premium retainer')];
        const row = (description: string) => [{ ...tiedBalanceRows[0], description }];

        const verb = tiedInput({ poLines: monthly, lines: row('Example Network Service - Installment, rates may vary') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(verb), verb, codedTo('PL-M-5')))?.applied).toBe(false);

        const abbreviated = tiedInput({ poLines: monthly, lines: row('Example Network Service - Apr retainer (premium rate)') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(abbreviated), abbreviated, codedTo('PL-M-5')))?.applied).toBe(false);
        const resolved = await resolveBalancePoLineTie(planBalanceInvoice(abbreviated), abbreviated, codedTo('PL-M-4'));
        expect(resolved?.applied).toBe(true);
        expect(resolved?.poLines).toEqual([monthly[0]]);

        const bare = [line('PL-B-4', 'APRIL RETAINER'), line('PL-B-5', 'MAY RETAINER')];
        const twoMonths = tiedInput({ poLines: bare, lines: row('Example Network Service - April and May retainer') });
        for (const picked of ['PL-B-4', 'PL-B-5']) {
          expect((await resolveBalancePoLineTie(planBalanceInvoice(twoMonths), twoMonths, codedTo(picked)))?.applied).toBe(false);
        }

        const years = [line('PL-Y-25', 'APRIL 2025 RETAINER'), line('PL-Y-26', 'MAY 2026 RETAINER')];
        const wrongYear = tiedInput({ poLines: years, lines: row('Example Network Service - April 2026 retainer') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(wrongYear), wrongYear, codedTo('PL-Y-25')))?.applied).toBe(false);
        const withDay = tiedInput({ poLines: years, lines: row('Example Network Service - Retainer for April 30, 2026') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(withDay), withDay, codedTo('PL-Y-25')))?.applied).toBe(false);

        const withRange = tiedInput({ poLines: years, lines: row('Example Network Service - Retainer for April 1-30, 2026') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(withRange), withRange, codedTo('PL-Y-25')))?.applied).toBe(false);

        const gap = [line('PL-G-4', 'APRIL 2026 RETAINER'), line('PL-G-6', 'JUNE 2026 RETAINER'), { ...line('PL-G-5', 'MAY 2026 RETAINER'), extendedAmount: 7000 }];
        const secondMonth = tiedInput({ poLines: gap, lines: row('Example Network Service - April and May 2026 retainer') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(secondMonth), secondMonth, codedTo('PL-G-4')))?.applied).toBe(false);

        const twoYears = [line('PL-T-26', 'APRIL 2026 RETAINER'), line('PL-T-6', 'JUNE 2026 RETAINER'), { ...line('PL-T-25', 'APRIL 2025 RETAINER'), extendedAmount: 7000 }];
        const sameMonthTwice = tiedInput({ poLines: twoYears, lines: row('Example Network Service - April 2025 and April 2026 retainer') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(sameMonthTwice), sameMonthTwice, codedTo('PL-T-26')))?.applied).toBe(false);
        const bareAndDated = tiedInput({ poLines: twoYears, lines: row('Example Network Service - April retainer, April 2026') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(bareAndDated), bareAndDated, codedTo('PL-T-26')))?.applied).toBe(true);
        const bareThenDatedPeriod = tiedInput({ poLines: years, lines: row('Example Network Service - April retainer (service period: April 2026)') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(bareThenDatedPeriod), bareThenDatedPeriod, codedTo('PL-Y-25')))?.applied).toBe(false);

        const inherited = tiedInput({ poLines: monthly, lines: row('Example Network Service - constructor toString __proto__ hasOwnProperty April') });
        const inheritedResolved = await resolveBalancePoLineTie(planBalanceInvoice(inherited), inherited, codedTo('PL-M-4'));
        expect(inheritedResolved?.applied).toBe(true);

        const undated = [line('PL-D-25', 'APRIL 2025'), line('PL-D-26', 'APRIL 2026'), line('PL-D-X', 'APRIL RETAINER')];
        const sameMonth = tiedInput({ poLines: undated, lines: row('Example Network Service - April 2025 retainer') });
        for (const picked of ['PL-D-25', 'PL-D-X']) {
          expect((await resolveBalancePoLineTie(planBalanceInvoice(sameMonth), sameMonth, codedTo(picked)))?.applied).toBe(false);
        }

        const rightYear = tiedInput({ poLines: years, lines: row('Example Network Service - April 2025 retainer') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(rightYear), rightYear, codedTo('PL-Y-25')))?.applied).toBe(true);

        const unreadable = [line('PL-U-4', 'APRIL 2026 - Retainer'), line('PL-U-X', 'Retainer, site two')];
        const unknownPeriod = tiedInput({ poLines: unreadable, lines: row('Example Network Service - April 2026 Installment') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(unknownPeriod), unknownPeriod, codedTo('PL-U-4')))?.applied).toBe(false);

        const may = tiedInput({ poLines: monthly, lines: row('Example Network Service - May 2026 Installment') });
        expect((await resolveBalancePoLineTie(planBalanceInvoice(may), may, codedTo('PL-M-5')))?.applied).toBe(true);
      });

      it('ignores service windows and dates, which only the description can settle', async () => {
        const windowed = twins.map((line, index) => ({ ...line, startDate: index === 0 ? '2026-03-01' : '2026-04-01', endDate: index === 0 ? '2026-03-31' : '2026-04-30' }));
        const input = tiedInput({ poLines: windowed });
        const resolved = await resolveBalancePoLineTie(planBalanceInvoice(input), input, codedTo('PL-TW-2'));
        expect(resolved?.applied).toBe(false);
      });
    });

    it('does not code anything for a plan that is not a tie', async () => {
      const code = codedTo(TIED_APRIL_PO_LINE_ID);
      const applied = planBalanceInvoice(tiedInput({ linkedPoLineId: TIED_APRIL_PO_LINE_ID }));
      expect(await resolveBalancePoLineTie(applied, tiedInput(), code)).toBe(applied);
      const notTie = planBalanceInvoice(tiedInput({ poLines: [{ lineOrder: 1, purchaseOrderLineId: 'X', extendedAmount: 900 }] as any[] }));
      expect(await resolveBalancePoLineTie(notTie, tiedInput(), code)).toBe(notTie);
      expect(await resolveBalancePoLineTie(undefined, tiedInput(), code)).toBeUndefined();
      expect(code).not.toHaveBeenCalled();
    });
  });
});

describe('planBalanceInvoice when the amount due is not more than the printed taxes (settled final bill, fictional fixture)', () => {
  const settledBill = (overrides: Partial<BalanceInvoiceInput> = {}): BalanceInvoiceInput => ({
    priorPayments: smallDueHeader.extractedPriorPayments,
    emailBalanceDue: null,
    lineSubtotal: smallDueHeader.extractedLineSubtotal,
    amountDue: smallDueHeader.extractedAmountDue,
    freightAmount: null,
    taxAmount: smallDueHeader.extractedTaxAmount,
    taxLabel: smallDueHeader.extractedTaxLabel,
    lines: smallDueRows,
    summaryCharges: smallDueHeader.extractedSummaryCharges,
    otherCharges: smallDueHeader.extractedOtherCharges,
    poLines: smallDueConsumedPoLine,
    ...overrides,
  });

  it('books the whole amount due as one line with no header tax, coded from the PO but not linked to its fully invoiced line', () => {
    const plan = planBalanceInvoice(settledBill({ emailBalanceDue: smallDueEmailBalance, balanceReason: 'gratuity increased' }))!;

    expect(plan.applied).toBe(true);
    expect(plan.line).toEqual(expect.objectContaining({
      description: 'Final balance - gratuity increased',
      quantity: 1,
      unitCost: '$200.00',
      totalPrice: '$200.00',
      pinnedPurchaseOrderLineId: 'PL-SD1',
    }));
    expect(plan.headerTax).toEqual({ amount: '0.00', breakdown: '"Sales Tax" $2,400.00 + "Mixed Beverage Tax" $600.00', cleared: true, settled: true });
    expect(plan.poLines).toEqual([smallDueConsumedPoLine[0]]);
    expect(plan.amountDueNote).toBe('final balance after $36,800.00 paid');
    expect(plan.note).toContain('The printed charges and taxes ("Charges" $30,000.00 + "Service Fee" $4,000.00, taxes $3,000.00 ("Sales Tax" $2,400.00 + "Mixed Beverage Tax" $600.00)) total $37,000.00, and $36,800.00 was already paid, which leaves the $200.00 amount due (4 printed lines).');
    expect(plan.note).toContain('The amount due is not more than the $3,000.00 of printed taxes, so the invoice bills only the $200.00 balance with no header tax or freight, instead of the printed lines and taxes.');
    expect(plan.note).toContain('The printed taxes are not booked on this invoice.');
    expect(plan.note).toContain('The email gives the reason as "gratuity increased".');
    expect(plan.note).toContain('The PO line "Event venue and catering" is already fully invoiced or closed, so the balance line was coded from it and no new link to it was added');
    expect(plan.note).not.toContain('No printed charge was dropped');
    expect(plan.note).not.toContain('under that line');
    expect(plan.slackLines[0]).toContain('$37,000.00 less $36,800.00 already paid is the $200.00 due. Submitted as a $200.00 balance with no header tax (the $3,000.00 of printed taxes is not billed), not the printed lines.');
  });

  it('uses the generic description when no reason is given', () => {
    const plan = planBalanceInvoice(settledBill())!;
    expect(plan.applied).toBe(true);
    expect(plan.line?.description).toBe('Final balance');
    expect(plan.note).not.toContain('The email gives the reason');
  });

  it('books the balance with no PO link when no PO line is used', () => {
    const plan = planBalanceInvoice(settledBill({ poLines: undefined }))!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toBeUndefined();
    expect(plan.line).not.toHaveProperty('pinnedPurchaseOrderLineId');
  });

  it('links an open PO line larger than the balance and notes how far under it the invoice came in', () => {
    const plan = planBalanceInvoice(settledBill({ poLines: smallDueOpenPoLine }))!;
    expect(plan.applied).toBe(true);
    expect(plan.poLines).toEqual([smallDueOpenPoLine[0]]);
    expect(plan.line).not.toHaveProperty('pinnedPurchaseOrderLineId');
    expect(plan.note).toContain('The invoice was booked for $200.00 on the PO\'s "Event venue and catering" line ($37,000.00), $36,800.00 under that line.');
    expect(plan.note).not.toContain('already fully invoiced');
  });

  it('does not guess among several PO lines that are all fully invoiced', () => {
    const plan = planBalanceInvoice(settledBill({
      poLines: [...smallDueConsumedPoLine, { ...smallDueConsumedPoLine[0], lineOrder: 2, purchaseOrderLineId: 'PL-SD2', description: 'Event staffing' }],
    }))!;
    expect(plan.applied).toBe(false);
    expect(plan.line).toBeUndefined();
    expect(plan.headerTax).toBeUndefined();
  });

  describe('boundary with the amount due less tax', () => {
    // Taxes are $3,000.00, so a $3,000.00 amount due leaves nothing after tax.
    const due = (amountDue: string, paid: string) => settledBill({ amountDue, priorPayments: [{ label: 'Payments Received', amount: paid }], poLines: smallDueOpenPoLine });

    it('applies when the amount due equals the taxes', () => {
      const plan = planBalanceInvoice(due('$3,000.00', '$34,000.00'))!;
      expect(plan.applied).toBe(true);
      expect(plan.line?.totalPrice).toBe('$3,000.00');
      expect(plan.headerTax?.cleared).toBe(true);
    });

    it('applies when the amount due is one cent under the taxes', () => {
      const plan = planBalanceInvoice(due('$2,999.99', '$34,000.01'))!;
      expect(plan.applied).toBe(true);
      expect(plan.line?.totalPrice).toBe('$2,999.99');
    });

    it('keeps the line plus header tax when the amount due is one cent over the taxes', () => {
      const plan = planBalanceInvoice(due('$3,000.01', '$33,999.99'))!;
      expect(plan.applied).toBe(true);
      expect(plan.line?.totalPrice).toBe('$0.01');
      expect(plan.headerTax).toEqual({ amount: '3000.00', breakdown: '"Sales Tax" $2,400.00 + "Mixed Beverage Tax" $600.00' });
      expect(plan.note).toContain('No printed charge was dropped');
    });
  });

  describe('fails closed', () => {
    it('when the payments are one cent off, so the printed total does not reconcile', () => {
      const plan = planBalanceInvoice(settledBill({ priorPayments: [{ label: 'Payments Received', amount: '($36,799.99)' }] }))!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
      expect(plan.headerTax).toBeUndefined();
      expect(plan.note).toContain('so the printed lines were submitted unchanged');
    });

    it('when no payments are printed', () => {
      expect(planBalanceInvoice(settledBill({ priorPayments: null, emailBalanceDue: smallDueEmailBalance }))?.applied ?? false).toBe(false);
    });

    it('when header freight is printed, which is not cleared automatically', () => {
      const plan = planBalanceInvoice(settledBill({ freightAmount: '$100.00', amountDue: '$300.00', priorPayments: [{ label: 'Payments Received', amount: '($36,800.00)' }] }))!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
    });

    it('when the draft being updated already carries freight that would stay above the amount due', () => {
      const plan = planBalanceInvoice(settledBill({ savedFreightAmount: 125 }))!;
      expect(plan.applied).toBe(false);
      expect(plan.line).toBeUndefined();
      expect(plan.note).toContain('already carries $125.00 of freight');
      const credit = planBalanceInvoice(settledBill({ savedFreightAmount: -25 }))!;
      expect(credit.applied).toBe(false);
      expect(credit.note).toContain('already carries a freight credit of $25.00');
      expect(planBalanceInvoice(settledBill({ savedFreightAmount: 0 }))!.applied).toBe(true);
    });

    it('when the email calls a different amount the remaining balance', () => {
      const plan = planBalanceInvoice(settledBill({ emailBalanceDue: { amount: '$250.00', phrase: 'a remaining $250.00' } }))!;
      expect(plan.applied).toBe(false);
      expect(plan.note).toContain('the email calls $250.00 the remaining balance, not the amount due $200.00');
    });

    it('when an unsigned discount can be read as a charge or a credit and both readings tie', () => {
      const plan = planBalanceInvoice(settledBill({
        summaryCharges: [{ label: 'Promo Discount', amount: '$500.00' }, { label: 'Coupon Discount', amount: '$500.00' }],
        priorPayments: [{ label: 'Payments Received', amount: '($29,800.00)' }],
      }));
      expect(plan?.applied ?? false).toBe(false);
    });

    it('on a payroll recharge and on a pay application', () => {
      expect(planBalanceInvoice(settledBill({ payrollInvoice: true }))?.applied ?? false).toBe(false);
      expect(planBalanceInvoice(settledBill({ retainage: { label: 'Retainage', percent: null, amount: '$0.00' } }))?.applied ?? false).toBe(false);
    });
  });
});

describe('verifiedBalanceReason', () => {
  it('keeps a reason that is words in the email, ignoring case, spacing, and curly quotes', () => {
    expect(verifiedBalanceReason('Gratuity  increased', 'Payment was received except the remaining $200 because the gratuity increased.')).toBe('Gratuity increased');
    expect(verifiedBalanceReason('the client\u2019s tip rose', "because the client's tip rose")).toBe("the client\u2019s tip rose");
  });

  it('drops a reason the email does not contain, an empty one, or one that is too long', () => {
    expect(verifiedBalanceReason('champagne tower surcharge', smallDueEmailBody)).toBeUndefined();
    expect(verifiedBalanceReason(null, smallDueEmailBody)).toBeUndefined();
    expect(verifiedBalanceReason('gratuity increased', undefined)).toBeUndefined();
    const long = 'a'.repeat(121);
    expect(verifiedBalanceReason(long, long)).toBeUndefined();
  });

  it('keeps a verified phrase from the fixture email', () => {
    expect(verifiedBalanceReason(smallDueEmailBalance.reason, smallDueEmailBody)).toBe('gratuity increased');
  });
});
