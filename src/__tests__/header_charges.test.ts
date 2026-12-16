import { applyStatementCurrentCharges } from '../lib/statement_balance.js';
import { applyPrintedLineDiscounts, applyPrintedTaxCharges, deriveTaxFromPrintedRate, hasPrintedSettlement, isPayrollRechargeInvoice, isPayrollTaxCharge, isTaxLikeChargeLabel, mergePrintedTaxRows, placePayrollTaxCharges, removeBreakdownRows, netSummaryCreditsIntoSingleLine, placeSummaryCharges, planSummaryTieOut, quantityOnlyRowCount, reinterpretSinglePriceLinesForCharges, settlePlacedSummaryLines, tieBalanceCharges } from '../lib/header_charges.js';
import { harborPikeDiscount, harborPikeHeader, harborPikeRows, harborPikeTimeEntries, harborPikeTimekeeper } from './fixtures/single_fee_discount.js';
import { preTaxRow, taxInclusiveCorrectedRow, taxInclusiveHeader, taxInclusiveRow } from './fixtures/tax_inclusive_row_total.js';
import { mobileKangarooCorrectedDisplayRow, mobileKangarooDisplayRow, mobileKangarooHeader } from './fixtures/mobile_kangaroo_2007056.js';
import { supin472062CorrectedEsignRow, supin472062EsignRow, supin472062Header, supin472062Rows } from './fixtures/supin_472062.js';
import { payrollRechargeHeader, payrollRechargePoLine, payrollRechargeRows, payrollRechargeSiblingRows, payrollTaxesCharge } from './fixtures/payroll_recharge.js';
import { chargeReconciliationMessages, prepareInvoiceCharges, reconcileSubmittedCharges, removeFreeRows, type FinalInvoiceLine } from '../lib/invoice_lines.js';
import { supin477515Detail, supin477515Header, supin477515Rows, supin477515Tax } from './fixtures/supin_477515.js';
import { acmeStagingCategories, acmeStagingDiscount, acmeStagingEquipmentRows, acmeStagingHeader, acmeStagingLaborRows } from './fixtures/supplier_summary_unitemized.js';
import { acmeCityTax, acmeHeader, acmeListRows, acmeListRowsWithAmounts, acmeNetRows } from './fixtures/line_discounts.js';
import { cityTaxRefundCityTax, cityTaxRefundHeader, cityTaxRefundRefund, cityTaxRefundRows, cityTaxRefundStateTax } from './fixtures/city_tax_and_refund.js';
import { payAppNoContractSumHeader, payAppNoContractSumRetainage, payAppNoContractSumRows } from './fixtures/pay_app_no_contract_sum.js';
import { supin477265CityTax, supin477265FlatFeeDescriptions, supin477265Header, supin477265Rows } from './fixtures/supin_477265.js';

// SUPIN-467011: two lines, Sales Tax $28.26, a printed EnvChg tax row of $17.00, amount due $387.76.
const lines = [
  { description: '4001 - Concierge Dry Clean & Laundry Ticket - KING', quantity: null, unitCost: '180.50', totalPrice: '180.50', hasDiscount: false },
  { description: '4001 - Concierge Dry Clean & Laundry Ticket - KARLESKNT', quantity: null, unitCost: '162.00', totalPrice: '162.00', hasDiscount: false },
];
const base = { amountDue: '$387.76', lines, tax: '$28.26', taxLabel: 'Sales Tax', taxCleared: false };
const envChg = { label: 'EnvChg Tax', amount: '$17.00' };

describe('isTaxLikeChargeLabel', () => {
  it.each(['5% EnvChg Tax', 'EnvChg Tax', 'Env Chg Tax', 'Environmental Tax 5%', 'Tax - EnvChg', 'Sales Tax', 'State Tax', 'VAT', 'Mixed Bev Tax', 'Mixed Beverage Tax'])(
    'treats %s as tax-like because it says tax', (label) => expect(isTaxLikeChargeLabel(label)).toBe(true)
  );

  it.each(['EnvChg', 'Environmental Charge', 'Recycling Fee', 'Fuel Surcharge', 'Service Charge', 'Delivery Surcharge', 'Subtotal', 'Balance Due', 'Tax ID', 'Tax Exempt', 'Taxable Amount', '', null])(
    'does not treat %s as tax-like', (label) => expect(isTaxLikeChargeLabel(label)).toBe(false)
  );
});

describe('applyPrintedTaxCharges', () => {
  it('today: leaves a $17.00 gap that the amount check reports', () => {
    const reconciled = reconcileSubmittedCharges(lines, { amountDue: '$387.76', tax: '$28.26' });
    expect(chargeReconciliationMessages(reconciled)).toEqual([
      'Lines $342.50 + freight $0.00 + tax $28.26 = $370.76, but the amount due is $387.76. Review lines and header charges.',
    ]);
  });

  it('adds the printed EnvChg to header tax so lines + freight + tax equal the amount due', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [envChg] });

    expect(applied.taxAmount).toBe('45.26');
    expect(applied.taxCleared).toBe(false);
    expect(applied.message).toBe('Added "EnvChg Tax" $17.00 to header Tax_Amount so lines, freight, and tax equal the amount due.');
    expect(applied.breakdown).toBe('"Sales Tax" $28.26 + "EnvChg Tax" $17.00');
    const prepared = prepareInvoiceCharges(lines, { amountDue: '$387.76', tax: applied.taxAmount }, { allowFreightAsLines: true, removeDuplicates: true });
    expect(prepared.reconciliation.unreconciled).toBeUndefined();
    expect(reconcileSubmittedCharges(lines, { amountDue: '$387.76', tax: applied.taxAmount }).unreconciled).toBeUndefined();
  });

  it('applies the label as printed on invoice 20256324, "5% EnvChg Tax" $17.00 beside "Sales Tax" 8.25% $28.26', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label: '5% EnvChg Tax', amount: '17.00' }] });

    expect(applied.taxAmount).toBe('45.26');
    expect(applied.message).toBe('Added "5% EnvChg Tax" $17.00 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });

  it('uses the charge as the tax when no tax was read', () => {
    const applied = applyPrintedTaxCharges({
      ...base, tax: undefined, taxLabel: undefined, amountDue: '$359.50', charges: [envChg],
    });

    expect(applied.taxAmount).toBe('17.00');
    expect(applied.breakdown).toBe('"EnvChg Tax" $17.00');
  });

  it('replaces a cleared zero tax instead of adding to it', () => {
    const applied = applyPrintedTaxCharges({ ...base, tax: undefined, taxCleared: true, amountDue: '$359.50', charges: [envChg] });

    expect(applied.taxAmount).toBe('17.00');
    expect(applied.taxCleared).toBe(false);
  });

  it('adds several tax-like charges when together they equal the gap', () => {
    const applied = applyPrintedTaxCharges({
      ...base, charges: [envChg, { label: 'Recycling Tax', amount: '$3.00' }], amountDue: '$390.76',
    });

    expect(applied.taxAmount).toBe('48.26');
    expect(applied.message).toBe('Added "EnvChg Tax" $17.00 and "Recycling Tax" $3.00 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });

  it('adds only the one charge that equals the gap', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label: 'Recycling Tax', amount: '$3.00' }, envChg] });

    expect(applied.taxAmount).toBe('45.26');
    expect(applied.message).toContain('"EnvChg Tax" $17.00');
    expect(applied.message).not.toContain('Recycling');
  });

  it('does nothing when the totals already reconcile', () => {
    const applied = applyPrintedTaxCharges({ ...base, tax: '$45.26', charges: [envChg] });

    expect(applied).toEqual({ taxAmount: '$45.26', taxCleared: false });
  });

  it('does not count a Total Tax row and its components twice', () => {
    const applied = applyPrintedTaxCharges({
      ...base,
      tax: '$45.26',
      taxLabel: 'Total Tax',
      charges: [{ label: 'Sales Tax', amount: '$28.26' }, envChg],
    });

    expect(applied.taxAmount).toBe('$45.26');
    expect(applied.message).toBeUndefined();
  });

  it('counts two different taxes that have the same amount', () => {
    const applied = applyPrintedTaxCharges({
      ...base,
      tax: '$10.00',
      taxLabel: 'State Tax',
      amountDue: '$362.50',
      charges: [{ label: 'County Tax', amount: '$10.00' }],
    });

    expect(applied.taxAmount).toBe('20.00');
    expect(applied.message).toBe('Added "County Tax" $10.00 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });

  it('skips a total-tax row with the same amount as the header tax', () => {
    const applied = applyPrintedTaxCharges({ ...base, tax: '$10.00', taxLabel: 'State Tax', amountDue: '$362.50', charges: [{ label: 'Total Tax', amount: '$10.00' }] });

    expect(applied).toEqual({ taxAmount: '$10.00', taxCleared: false });
  });

  it('skips a tax row that repeats the tax already read', () => {
    const applied = applyPrintedTaxCharges({ ...base, amountDue: '$398.76', charges: [{ label: 'Sales Tax', amount: '$28.26' }] });

    expect(applied).toEqual({ taxAmount: '$28.26', taxCleared: false });
  });

  it('leaves the gap for the amount check when the charge does not explain it, and names the row', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label: 'EnvChg Tax', amount: '$17.13' }] });

    expect(applied).toEqual({
      taxAmount: '$28.26',
      taxCleared: false,
      reviewNote: '"EnvChg Tax" $17.13 was printed as tax but not added to header Tax_Amount: it does not make lines, freight, and tax ($370.76) equal the amount due ($387.76). Check it against the document before approving.',
    });
  });

  it('never computes an amount from a printed rate', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label: 'EnvChg Tax 5%', amount: '' }] });

    expect(applied).toEqual({ taxAmount: '$28.26', taxCleared: false });
  });

  it('does not move a charge whose printed label has no tax word, even when it explains the gap', () => {
    for (const label of ['EnvChg', 'Environmental Fee', 'Fuel Surcharge']) {
      const applied = applyPrintedTaxCharges({ ...base, charges: [{ label, amount: '$17.00' }] });

      expect(applied).toEqual({ taxAmount: '$28.26', taxCleared: false });
    }
  });

  it('ignores unparseable amounts, and a credit that does not explain the gap is only named', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label: 'EnvChg Tax', amount: '-$17.00' }, { label: 'EnvChg Tax', amount: 'n/a' }] });

    expect(applied.taxAmount).toBe('$28.26');
    expect(applied.message).toBeUndefined();
    expect(applied.reviewNote).toContain('"EnvChg Tax" -$17.00 was printed as tax but not added');
    expect(applyPrintedTaxCharges({ ...base, charges: [{ label: 'EnvChg Tax', amount: 'n/a' }] })).toEqual({ taxAmount: '$28.26', taxCleared: false });
  });

  it('does nothing without an amount due, lines, charges, or when a charge was withheld', () => {
    const unchanged = { taxAmount: '$28.26', taxCleared: false };
    expect(applyPrintedTaxCharges({ ...base, amountDue: undefined, charges: [envChg] })).toEqual(unchanged);
    expect(applyPrintedTaxCharges({ ...base, lines: [], charges: [envChg] })).toEqual(unchanged);
    expect(applyPrintedTaxCharges({ ...base, charges: null })).toEqual(unchanged);
    expect(applyPrintedTaxCharges({ ...base, charges: [envChg], chargeWithheld: true })).toEqual(unchanged);
  });

  it('keeps header freight in the gap so a freight invoice still reconciles', () => {
    const balanced = applyPrintedTaxCharges({
      ...base,
      lines: [lines[0]],
      freight: '$10.00',
      amountDue: '$195.50',
      tax: '$5.00',
      charges: [{ label: 'EnvChg Tax', amount: '$3.00' }],
    });

    expect(balanced).toEqual({ taxAmount: '$5.00', taxCleared: false });
    const raised = applyPrintedTaxCharges({
      ...base,
      lines: [lines[0]],
      freight: '$10.00',
      amountDue: '$198.50',
      tax: '$5.00',
      charges: [{ label: 'EnvChg Tax', amount: '$3.00' }],
    });
    expect(raised.taxAmount).toBe('8.00');
  });
});

describe('applyPrintedTaxCharges with tax credits and refunds (fictional)', () => {
  const base = {
    amountDue: cityTaxRefundHeader.extractedAmountDue,
    lines: cityTaxRefundRows,
    tax: cityTaxRefundStateTax.amount,
    taxLabel: cityTaxRefundStateTax.label,
    taxCleared: false,
    lineSubtotal: cityTaxRefundHeader.extractedLineSubtotal,
  };
  const row = (description: string, totalPrice: string) => ({ description, quantity: null, unitCost: null, totalPrice, hasDiscount: null });

  it('today the state tax alone leaves a $3.00 gap', () => {
    const reconciled = reconcileSubmittedCharges(cityTaxRefundRows, { amountDue: '$172.88', tax: '$9.70' });
    expect(chargeReconciliationMessages(reconciled)).toEqual([
      'Lines $160.48 + freight $0.00 + tax $9.70 = $170.18, but the amount due is $172.88. Review lines and header charges.',
    ]);
  });

  it('folds the city tax and the signed refund into header tax so the invoice ties', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [cityTaxRefundCityTax, cityTaxRefundRefund] });

    expect(applied.taxAmount).toBe('12.40');
    expect(applied.taxCleared).toBe(false);
    expect(applied.message).toBe('Added "City Sales Tax" $3.12 and "State Tax Refund" -$0.42 to header Tax_Amount so lines, freight, and tax equal the amount due.');
    expect(applied.breakdown).toBe('"State Sales Tax" $9.70 + "City Sales Tax" $3.12 and "State Tax Refund" -$0.42');
    expect(applied.reviewNote).toBeUndefined();
    expect(reconcileSubmittedCharges(cityTaxRefundRows, { amountDue: '$172.88', tax: applied.taxAmount }).unreconciled).toBeUndefined();
  });

  it.each(['($0.42)', '$0.42-', '-0.42', '$ -0.42', '\u2212$0.42'])('reads a refund printed as %s as a credit', (amount) => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [cityTaxRefundCityTax, { label: 'State Tax Refund', amount }] });

    expect(applied.taxAmount).toBe('12.40');
    expect(applied.breakdown).toBe('"State Sales Tax" $9.70 + "City Sales Tax" $3.12 and "State Tax Refund" -$0.42');
  });

  it('counts a refund printed without a sign as a credit when that is the reading that ties', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [cityTaxRefundCityTax, { label: 'State Tax Refund', amount: '$0.42' }] });

    expect(applied.taxAmount).toBe('12.40');
    expect(applied.message).toBe('Added "City Sales Tax" $3.12 and "State Tax Refund" -$0.42 to header Tax_Amount so lines, freight, and tax equal the amount due. "State Tax Refund" is printed without a sign and was counted as a credit, the reading that makes the total tie.');
  });

  it('counts a credit-worded tax row without a sign as a charge when only that reading ties', () => {
    const applied = applyPrintedTaxCharges({ ...base, amountDue: '$173.72', charges: [cityTaxRefundCityTax, { label: 'Tax Rebate', amount: '$0.42' }] });

    expect(applied.taxAmount).toBe('13.24');
    expect(applied.message).toContain('"Tax Rebate" is printed without a sign and was counted as a charge');
  });

  it('adds nothing and names the rows when no reading of the credit-worded row ties', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [cityTaxRefundCityTax, { label: 'State Tax Refund', amount: '$0.50' }] });

    expect(applied.taxAmount).toBe('$9.70');
    expect(applied.message).toBeUndefined();
    expect(applied.reviewNote).toBe('"City Sales Tax" $3.12 and "State Tax Refund" $0.50 were printed as tax but not added to header Tax_Amount: they do not make lines, freight, and tax ($170.18) equal the amount due ($172.88). Check them against the document before approving.');
  });

  it('adds nothing when two readings of unsigned credit-worded rows tie', () => {
    const applied = applyPrintedTaxCharges({
      ...base,
      amountDue: '$173.18',
      charges: [{ label: 'Tax Refund', amount: '$1.00' }, { label: 'Tax Credit', amount: '$1.00' }, { label: 'Tax Adjustment', amount: '$3.00' }],
    });

    expect(applied.taxAmount).toBe('$9.70');
    expect(applied.reviewNote).toBe('"Tax Refund" $1.00 and "Tax Credit" $1.00 and "Tax Adjustment" $3.00 were printed as tax but not added to header Tax_Amount: they can be read as a charge or as a credit, and both readings make lines, freight, and tax equal the amount due. Check them against the document before approving.');
  });

  it('says adding the rows would leave header tax at or below zero when they do tie', () => {
    const applied = applyPrintedTaxCharges({
      lines: [{ description: 'Service', quantity: null, unitCost: null, totalPrice: '100.49', hasDiscount: null }],
      amountDue: '$100.00',
      charges: [{ label: 'State Tax Refund', amount: '-$0.49' }],
      taxCleared: false,
    });

    expect(applied.taxAmount).toBeUndefined();
    expect(applied.reviewNote).toBe('"State Tax Refund" -$0.49 was printed as tax but not added to header Tax_Amount: adding it would leave header tax at or below zero. Check it against the document before approving.');
  });

  it('does not count an unsigned adjustment or reversal as a credit', () => {
    const lines = [{ description: 'Service', quantity: null, unitCost: null, totalPrice: '100.00', hasDiscount: null }, { description: 'Part', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null }];
    const applied = applyPrintedTaxCharges({
      lines,
      amountDue: '$110.00',
      tax: '$10.00',
      charges: [{ label: 'Sales Tax Adjustment', amount: '$5.00' }],
      taxCleared: false,
    });

    expect(applied.taxAmount).toBe('$10.00');
    expect(applied.message).toBeUndefined();
    expect(applied.reviewNote).toContain('not added to header Tax_Amount');
  });

  it('folds an adjustment that prints its minus sign', () => {
    const applied = applyPrintedTaxCharges({
      lines: [{ description: 'Service', quantity: null, unitCost: null, totalPrice: '100.00', hasDiscount: null }, { description: 'Part', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null }],
      amountDue: '$110.00',
      tax: '$10.00',
      charges: [{ label: 'Sales Tax Adjustment', amount: '-$5.00' }],
      taxCleared: false,
    });

    expect(applied.taxAmount).toBe('5.00');
  });

  it('names a city tax that does not close the gap on its own', () => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [cityTaxRefundCityTax] });

    expect(applied.taxAmount).toBe('$9.70');
    expect(applied.reviewNote).toContain('"City Sales Tax" $3.12 was printed as tax but not added to header Tax_Amount');
  });

  it('lowers header tax by a refund when the refund is what the invoice is short of', () => {
    const applied = applyPrintedTaxCharges({ ...base, amountDue: '$169.76', charges: [cityTaxRefundRefund] });

    expect(applied.taxAmount).toBe('9.28');
    expect(applied.message).toBe('Added "State Tax Refund" -$0.42 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });

  it('never leaves header tax at or below zero', () => {
    const applied = applyPrintedTaxCharges({ ...base, tax: undefined, taxLabel: undefined, amountDue: '$160.06', charges: [cityTaxRefundRefund] });

    expect(applied.taxAmount).toBeUndefined();
    expect(applied.message).toBeUndefined();
    expect(applied.reviewNote).toContain('"State Tax Refund" -$0.42 was printed as tax but not added');
  });

  it('folds the city tax when the refund is already a line, and keeps the refund on that line', () => {
    const lines = [...cityTaxRefundRows, row('State Tax Refund', '-$0.42')];
    const applied = applyPrintedTaxCharges({ ...base, lines, charges: [cityTaxRefundCityTax] });

    expect(applied.taxAmount).toBe('12.82');
    expect(applied.message).toBe('Added "City Sales Tax" $3.12 to header Tax_Amount so lines, freight, and tax equal the amount due.');
    expect(reconcileSubmittedCharges(lines, { amountDue: '$172.88', tax: applied.taxAmount }).unreconciled).toBeUndefined();
  });

  it('uses the printed subtotal path when the lines are off and signed rows tie to the subtotal', () => {
    const lines = [row('Charges', '$170.00')];
    const applied = applyPrintedTaxCharges({
      ...base,
      lines,
      lineSubtotal: { label: 'Total excluding tax', amount: '$160.48' },
      charges: [cityTaxRefundCityTax, cityTaxRefundRefund],
    });

    expect(applied.taxAmount).toBe('12.40');
    expect(applied.message).toContain('so the printed "Total excluding tax" $160.48, freight, and tax equal the amount due');
  });

  it('says nothing when the totals already tie, even with tax rows printed', () => {
    const applied = applyPrintedTaxCharges({ ...base, tax: '$12.40', charges: [cityTaxRefundCityTax, cityTaxRefundRefund] });

    expect(applied).toEqual({ taxAmount: '$12.40', taxCleared: false });
  });

  it('never folds a payroll tax credit and does not name it', () => {
    const applied = applyPrintedTaxCharges({
      ...base,
      charges: [{ label: 'Employer Payroll Taxes', amount: '-$2.70' }, { label: 'FICA', amount: '($1.00)' }],
    });

    expect(applied).toEqual({ taxAmount: '$9.70', taxCleared: false });
  });

  it.each(['Franchise Fee', 'Reimbursement of MGRX', 'Utility Surcharge'])('never moves %s, which has no tax word', (label) => {
    const applied = applyPrintedTaxCharges({ ...base, charges: [{ label, amount: '$3.12' }, cityTaxRefundRefund] });

    expect(applied.taxAmount).toBe('$9.70');
    expect(applied.message).toBeUndefined();
    expect(applied.reviewNote).toMatch(/^"State Tax Refund" -\$0\.42 was printed as tax but not added/);
  });
});

describe('mergePrintedTaxRows', () => {
  it('adds tax-like totals rows with an amount, signed as printed, and ignores other totals rows', () => {
    const merged = mergePrintedTaxRows(
      [cityTaxRefundCityTax],
      [
        { label: 'State Tax Refund', amount: '-$0.42' },
        { label: 'Merchandise Discount', amount: '$13.80' },
        { label: 'EnvChg Tax 5%', amount: null },
        { label: 'Tax ID', amount: '12-3456' },
      ]
    );

    expect(merged).toEqual([cityTaxRefundCityTax, cityTaxRefundRefund]);
  });

  it('does not add a total or subtotal tax row, which restates the tax rows above it', () => {
    const rows = [cityTaxRefundCityTax];
    expect(mergePrintedTaxRows(rows, [{ label: 'Total Taxes', amount: '$12.40' }, { label: 'Tax Subtotal', amount: '$12.40' }])).toBe(rows);
  });

  it('does not repeat a row already listed with the same label and amount', () => {
    const rows = [cityTaxRefundCityTax];
    expect(mergePrintedTaxRows(rows, [{ label: 'city sales tax', amount: '$ 3.12' }])).toBe(rows);
  });

  it('keeps null and undefined other charges when no totals row is a tax row', () => {
    expect(mergePrintedTaxRows(null, [{ label: 'Decoration', amount: '$5.00' }])).toBeNull();
    expect(mergePrintedTaxRows(undefined, null)).toBeUndefined();
    expect(mergePrintedTaxRows(null, [cityTaxRefundRefund])).toEqual([cityTaxRefundRefund]);
  });
});

describe('placeSummaryCharges', () => {
  // SUPIN-470485, Summit Golf Brands 1654146: Merchandise $282.50, Decoration $5.00, Sub Total $287.50,
  // S&H $25.18, TOTAL $312.68. The Decoration row is printed only in the totals block.
  const summitLines = [
    { description: 'Polo - Navy', quantity: 12, unitCost: '15.00', totalPrice: '180.00', hasDiscount: null },
    { description: 'Cap - White', quantity: 10, unitCost: '10.25', totalPrice: '102.50', hasDiscount: null },
  ];
  const summit = { lines: summitLines, amountDue: '$312.68', freight: '$25.18', freightCleared: false, taxCleared: false };
  const summitTotals = [
    { label: 'Merchandise', amount: '$282.50' },
    { label: 'Decoration', amount: '$5.00' },
    { label: 'Sub Total', amount: '$287.50' },
    { label: 'S&H', amount: '$25.18' },
    { label: 'TOTAL', amount: '$312.68' },
  ];

  // SUPIN-467235 (Oct 13): $74.00 of lines including a Decoration row, $10.00 freight, and an unsigned
  // "Merchandise Discount" $13.80 in the totals block. $74.00 - $13.80 + $10.00 = $70.20 due.
  const discountLines = [
    { description: 'Towel - Tri-fold', quantity: 3, unitCost: '23.00', totalPrice: '69.00', hasDiscount: null },
    { description: 'Decoration', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null },
  ];
  const discountInvoice = { lines: discountLines, freight: '$10.00', freightCleared: false, taxCleared: false };
  const discountTotals = [
    { label: 'Decoration', amount: '$5.00' },
    { label: 'Merchandise Discount', amount: '$13.80' },
  ];

  it('adds the SUPIN-470485 Decoration $5.00 as a line so lines + S&H equal the $312.68 total', () => {
    const placed = placeSummaryCharges({ ...summit, charges: summitTotals });

    expect(placed.lines).toEqual([{ description: 'Decoration', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null }]);
    expect(placed.message).toBe('Added "Decoration" $5.00 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.');
    expect(placed.reviewNote).toBeUndefined();
    expect(reconcileSubmittedCharges([...summitLines, ...placed.lines], { amountDue: '$312.68', freight: '$25.18' }).unreconciled).toBeUndefined();
  });

  it('adds the SUPIN-469896 Decoration $13.00 that left lines $13.00 short of $373.81', () => {
    const placed = placeSummaryCharges({
      lines: [
        { description: 'Quarter-zip pullover', quantity: 10, unitCost: '18.50', totalPrice: '185.00', hasDiscount: null },
        { description: 'Golf towel', quantity: 1, unitCost: '175.81', totalPrice: '175.81', hasDiscount: null },
      ],
      amountDue: '$373.81',
      freightCleared: false,
      taxCleared: false,
      charges: [{ label: 'Decoration', amount: '$13.00' }, { label: 'Sub Total', amount: '$373.81' }],
    });

    expect(placed.lines).toEqual([expect.objectContaining({ description: 'Decoration', totalPrice: '13.00' })]);
  });

  it('applies the SUPIN-467235 unsigned Merchandise Discount as a credit when the credit makes $70.20', () => {
    const placed = placeSummaryCharges({ ...discountInvoice, amountDue: '$70.20', charges: discountTotals });

    expect(placed.lines).toEqual([{ description: 'Merchandise Discount', quantity: null, unitCost: null, totalPrice: '-13.80', hasDiscount: true }]);
    expect(placed.message).toBe('Added "Merchandise Discount" -$13.80 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.');
    expect(reconcileSubmittedCharges([...discountLines, ...placed.lines], { amountDue: '$70.20', freight: '$10.00' }).unreconciled).toBeUndefined();
  });

  it('adds nothing and gives both readings when only the charge reading of an unsigned discount adds up', () => {
    const placed = placeSummaryCharges({ ...discountInvoice, amountDue: '$97.80', charges: discountTotals });

    expect(placed.lines).toEqual([]);
    expect(placed.message).toBeUndefined();
    expect(placed.reviewNote).toBe('"Merchandise Discount" $13.80 was not added: as a credit, lines, freight, and tax would total $70.20; as a charge, $97.80, which matches the amount due. Check which it is before approving.');
  });

  it('leaves a discount that neither sign explains to the review note', () => {
    const placed = placeSummaryCharges({ ...discountInvoice, amountDue: '$75.00', charges: discountTotals });

    expect(placed.lines).toEqual([]);
    expect(placed.reviewNote).toBe('"Merchandise Discount" $13.80 was printed in the invoice totals but not added: it does not explain the $9.00 difference between lines, freight, and tax ($84.00) and the amount due ($75.00).');
  });

  it.each(['($13.80)', '-$13.80', '$-13.80', '13.80-'])('never reads the printed credit %s as a charge', (amount) => {
    const charges = [{ label: 'Merchandise Discount', amount }];

    expect(placeSummaryCharges({ ...discountInvoice, amountDue: '$70.20', charges }).lines)
      .toEqual([expect.objectContaining({ totalPrice: '-13.80', hasDiscount: true })]);
    const charge = placeSummaryCharges({ ...discountInvoice, amountDue: '$97.80', charges });
    expect(charge.lines).toEqual([]);
    expect(charge.reviewNote).toContain('"Merchandise Discount" -$13.80 was printed in the invoice totals but not added');
  });

  it('adds a fee and a discount together when both are needed to reach the amount due', () => {
    const placed = placeSummaryCharges({
      ...summit,
      amountDue: '$298.88',
      charges: [...summitTotals, { label: 'Merchandise Discount', amount: '$13.80' }],
    });

    expect(placed.lines.map(line => [line.description, line.totalPrice])).toEqual([['Decoration', '5.00'], ['Merchandise Discount', '-13.80']]);
    expect(placed.message).toBe('Added "Decoration" $5.00 and "Merchandise Discount" -$13.80 from the invoice totals as invoice lines so lines, freight, and tax equal the amount due.');
  });

  it('names the other rows when an unsigned discount only adds up as a charge alongside them', () => {
    const placed = placeSummaryCharges({
      ...summit,
      amountDue: '$326.48',
      charges: [{ label: 'Decoration', amount: '$5.00' }, { label: 'Promo', amount: '$13.80' }],
    });

    expect(placed.lines).toEqual([]);
    expect(placed.reviewNote).toBe('"Promo" $13.80 was not added: as a credit, lines, freight, and tax would total $298.88; as a charge with "Decoration" $5.00, $326.48, which matches the amount due. Check which it is before approving.');
  });

  it('skips a totals row that repeats a line or a discount the lines already carry', () => {
    expect(placeSummaryCharges({
      ...discountInvoice,
      lines: [...discountLines, { description: 'Merchandise Discount', quantity: null, unitCost: null, totalPrice: '-13.80', hasDiscount: true }],
      amountDue: '$80.00',
      charges: discountTotals,
    })).toEqual({ lines: [] });
    expect(placeSummaryCharges({
      ...discountInvoice,
      lines: [
        { description: 'Towel - Tri-fold', quantity: 3, unitCost: '23.00', totalPrice: '55.20', hasDiscount: true },
        discountLines[1],
      ],
      amountDue: '$75.00',
      charges: discountTotals,
    }).reviewNote).toBeUndefined();
  });

  it('adds nothing when the lines already equal the amount due', () => {
    const netLines = [{ description: 'Towel - Tri-fold', quantity: 3, unitCost: '23.00', totalPrice: '60.20', hasDiscount: true }];

    expect(placeSummaryCharges({ ...discountInvoice, lines: netLines, amountDue: '$70.20', charges: discountTotals })).toEqual({ lines: [] });
    expect(placeSummaryCharges({ ...summit, amountDue: '$307.68', charges: summitTotals })).toEqual({ lines: [] });
  });

  it('never computes an amount from a rate and says the row had no amount', () => {
    const placed = placeSummaryCharges({ ...summit, charges: [{ label: 'Discount 10%', amount: null }, { label: 'Setup', amount: '5%' }] });

    expect(placed.lines).toEqual([]);
    expect(placed.reviewNote).toBe('"Discount 10%" and "Setup" were printed in the invoice totals without an amount, so they were not added.');
  });

  it.each([
    ['Sub Total'], ['Merchandise'], ['Merchandise Total'], ['Grand Total'], ['Amount Paid'], ['Balance Due'], ['Deposit'],
    ['Less Payment'], ['Shipping & Handling'], ['Freight'], ['S&H'], ['S / H'], ['Sales Tax'], ['EnvChg Tax'],
  ])('ignores the %s row', (label) => {
    expect(placeSummaryCharges({ ...summit, charges: [{ label, amount: '$5.00' }] })).toEqual({ lines: [] });
  });

  it('ignores a charge row that restates the header freight under a label the freight matcher misses', () => {
    const placed = placeSummaryCharges({ ...summit, charges: [{ label: 'Frt', amount: '$25.18' }, { label: 'Decoration', amount: '$5.00' }] });

    expect(placed.lines).toEqual([expect.objectContaining({ description: 'Decoration' })]);
  });

  it.each([['Credit Applied'], ['Less Credit Memo 4411'], ['Prior Credit'], ['Account Credit'], ['Less Retainer'], ['Retainage'], ['Less 10% Retainage'], ['Retention'], ['Refund']])(
    'never adds the applied credit %s as a line and names it for review',
    (label) => {
      const placed = placeSummaryCharges({
        lines: [{ description: 'Consulting', quantity: null, unitCost: null, totalPrice: '100.00', hasDiscount: null }],
        amountDue: '$60.00',
        freightCleared: false,
        taxCleared: false,
        charges: [{ label, amount: '$40.00' }],
      });

      expect(placed.lines).toEqual([]);
      expect(placed.reviewNote).toBe(`"${label}" $40.00 in the invoice totals looks like an applied credit, credit memo, retainer, retainage, or refund, so it was not added as a line. Check whether the credit is already in Workday before approving.`);
    }
  );

  it('still names the rows it did not add when another row closes the gap', () => {
    const placed = placeSummaryCharges({
      lines: [{ description: 'Polo - Navy', quantity: null, unitCost: null, totalPrice: '100.00', hasDiscount: null }],
      amountDue: '$105.00',
      freightCleared: false,
      taxCleared: false,
      charges: [
        { label: 'Decoration', amount: '$5.00' },
        { label: 'Setup Charge', amount: '$25.00' },
        { label: 'Discount 10%', amount: null },
        { label: 'Credit Memo 88', amount: '$10.00' },
      ],
    });

    expect(placed.lines).toEqual([expect.objectContaining({ description: 'Decoration', totalPrice: '5.00' })]);
    expect(placed.reviewNote).toBe(
      '"Setup Charge" $25.00 was printed in the invoice totals but not added: lines, freight, and tax equal the amount due without it.'
      + ' "Credit Memo 88" $10.00 in the invoice totals looks like an applied credit, credit memo, retainer, retainage, or refund, so it was not added as a line. Check whether the credit is already in Workday before approving.'
      + ' "Discount 10%" was printed in the invoice totals without an amount, so it was not added.'
    );
  });

  it('reads a leading "Less" as a printed credit sign', () => {
    const invoice = {
      lines: [{ description: 'Consulting', quantity: null, unitCost: null, totalPrice: '100.00', hasDiscount: null }],
      freightCleared: false,
      taxCleared: false,
      charges: [{ label: 'Less Early Pay', amount: '$3.00' }],
    };

    expect(placeSummaryCharges({ ...invoice, amountDue: '$97.00' }).lines)
      .toEqual([expect.objectContaining({ description: 'Less Early Pay', totalPrice: '-3.00', hasDiscount: true })]);
    const charge = placeSummaryCharges({ ...invoice, amountDue: '$103.00' });
    expect(charge.lines).toEqual([]);
    expect(charge.reviewNote).toBe('"Less Early Pay" -$3.00 was printed in the invoice totals but not added: it does not explain the $3.00 difference between lines, freight, and tax ($100.00) and the amount due ($103.00).');
  });

  it.each([['Decoration Total'], ['Credit Card Fee'], ['Setup Charge']])('treats %s as a charge', (label) => {
    expect(placeSummaryCharges({ ...summit, charges: [{ label, amount: '$5.00' }] }).lines)
      .toEqual([expect.objectContaining({ description: label, totalPrice: '5.00' })]);
  });

  it('adds nothing for a row that is too large or ambiguous, and names it', () => {
    const placed = placeSummaryCharges({ ...summit, charges: [{ label: 'Setup', amount: '$25.00' }] });
    expect(placed.lines).toEqual([]);
    expect(placed.reviewNote).toBe('"Setup" $25.00 was printed in the invoice totals but not added: it does not explain the $5.00 difference between lines, freight, and tax ($307.68) and the amount due ($312.68).');

    const twoFees = placeSummaryCharges({ ...summit, charges: [{ label: 'Setup', amount: '$5.00' }, { label: 'Screen', amount: '$5.00' }] });
    expect(twoFees.lines).toEqual([]);
    expect(twoFees.reviewNote).toContain('"Setup" $5.00 and "Screen" $5.00 were printed in the invoice totals but not added');
  });

  it('does not let a discount take the lines to zero or below', () => {
    const placed = placeSummaryCharges({
      lines: [{ description: 'Sample', quantity: null, unitCost: null, totalPrice: '10.00', hasDiscount: null }],
      amountDue: '$0.00',
      freightCleared: false,
      taxCleared: false,
      charges: [{ label: 'Discount', amount: '-$10.00' }],
    });

    expect(placed.lines).toEqual([]);
    expect(placed.reviewNote).toContain('"Discount" -$10.00 was printed in the invoice totals but not added');
  });

  it('counts cleared freight and tax as zero and needs every line amount and the amount due', () => {
    expect(placeSummaryCharges({ ...summit, freightCleared: true, amountDue: '$287.50', charges: summitTotals }).lines).toHaveLength(1);
    expect(placeSummaryCharges({ ...summit, amountDue: null, charges: summitTotals })).toEqual({ lines: [] });
    expect(placeSummaryCharges({
      ...summit,
      lines: [...summitLines, { description: 'Gift box', quantity: null, unitCost: null, totalPrice: 'Included', hasDiscount: null }],
      charges: summitTotals,
    })).toEqual({ lines: [] });
  });
});

describe('settlePlacedSummaryLines', () => {
  const placedDiscount = { description: 'Merchandise Discount', quantity: null, unitCost: null, totalPrice: '-13.80', hasDiscount: true };
  const placed = {
    lines: [placedDiscount],
    message: 'Added "Merchandise Discount" -$13.80 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.',
  };
  const read = [{ description: 'Towel - Tri-fold', quantity: null, unitCost: null, totalPrice: '74.00', hasDiscount: null }, placedDiscount];
  const merchandise: FinalInvoiceLine = {
    lineOrder: 1,
    description: 'Towel - Tri-fold',
    extendedAmount: 74,
    costCenterId: 'CC-100',
    purchaseOrderLineId: 'POL-1',
    purchaseOrderLineQuantity: 3,
  };
  const discount: FinalInvoiceLine = {
    lineOrder: 2,
    description: 'Merchandise Discount',
    extendedAmount: -13.8,
    hasDiscount: true,
    costCenterId: 'CC-100',
    purchaseOrderLineId: 'POL-1',
    purchaseOrderLineQuantity: 3,
  };

  it('keeps the coding but drops the PO line link from a placed row and says so', () => {
    const settled = settlePlacedSummaryLines([merchandise, discount], placed, read);

    expect(settled.lines[0]).toBe(merchandise);
    expect(settled.lines[1]).toMatchObject({ costCenterId: 'CC-100', purchaseOrderLineId: null, purchaseOrderLineQuantity: null });
    expect(settled.message).toBe(`${placed.message} It is not linked to a PO line.`);
    expect(settled.reviewNote).toBeUndefined();
  });

  it('says a placed row is included when the merge folded it into another line of the same total', () => {
    const folded = { ...merchandise, extendedAmount: 60.2 };
    const settled = settlePlacedSummaryLines([folded], placed, read);

    expect(settled.lines).toEqual([folded]);
    expect(settled.message).toBe('Added "Merchandise Discount" -$13.80 from the invoice totals so lines, freight, and tax equal the amount due. "Merchandise Discount" -$13.80 is included in the submitted lines but not as a separate line.');
    expect(settled.reviewNote).toBeUndefined();
  });

  it('asks AP to check the lines when a placed row is missing and the submitted total differs', () => {
    const settled = settlePlacedSummaryLines([merchandise], placed, read);

    expect(settled.message).toBeUndefined();
    expect(settled.reviewNote).toBe('"Merchandise Discount" -$13.80 from the invoice totals was added before line coding, but the submitted lines do not show it. Check the lines before approving.');
  });

  it('unlinks the rows it finds even when another placed row is missing', () => {
    const decoration = { description: 'Decoration', quantity: null, unitCost: null, totalPrice: '5.00', hasDiscount: null };
    const settled = settlePlacedSummaryLines(
      [{ ...merchandise, extendedAmount: 60.2 }, { ...merchandise, lineOrder: 2, description: 'Decoration', extendedAmount: 5 }],
      { lines: [decoration, placedDiscount], message: 'Added two rows.' },
      [...read, decoration]
    );

    expect(settled.lines[1]).toMatchObject({ description: 'Decoration', costCenterId: 'CC-100', purchaseOrderLineId: null });
    expect(settled.message).toBe('Added "Decoration" $5.00 and "Merchandise Discount" -$13.80 from the invoice totals so lines, freight, and tax equal the amount due. "Merchandise Discount" -$13.80 is included in the submitted lines but not as a separate line. "Decoration" is not linked to a PO line.');
  });

  it('flags a placed discount beside lines on more than one cost center', () => {
    const settled = settlePlacedSummaryLines(
      [merchandise, { ...merchandise, lineOrder: 2, costCenterId: 'CC-200' }, { ...discount, lineOrder: 3, purchaseOrderLineId: null }],
      placed,
      read
    );

    expect(settled.message).toBe(placed.message);
    expect(settled.reviewNote).toBe('"Merchandise Discount" -$13.80 is a single line, but the invoice lines use more than one cost center. Check how the discount should be coded before approving.');
  });

  it('leaves lines unchanged when nothing was placed', () => {
    const lines = [merchandise];
    expect(settlePlacedSummaryLines(lines, { lines: [], reviewNote: 'note' }, read)).toEqual({ lines });
  });
});

// SUPIN-471803: First Tee - Greater Detroit invoice 81 prints quantity 9 and one $75.00 price; the amount due is $675.00.
describe('reinterpretSinglePriceLinesForCharges', () => {
  const participants = {
    description: 'Bank of America x Golf with Us/First Tee Programming Participant Fees',
    quantity: 9,
    unitCost: null,
    totalPrice: '$75.00',
    hasDiscount: false,
  };
  const context = { amountDue: '$675.00', freightCleared: false, taxCleared: false, summaryChargesPlaceable: true };

  it('reads the single price as the unit price when quantity x price is the amount due', () => {
    const result = reinterpretSinglePriceLinesForCharges([participants], context);

    expect(result.lines).toEqual([{ ...participants, unitCost: '$75.00', totalPrice: '$675.00' }]);
    expect(result.note).toBe(
      '"Bank of America x Golf with Us/First Tee Programming Part..." prints quantity 9 and one price of $75.00. '
      + 'Read as a line total, the lines do not add up to the amount due, but reading that price as a unit price does, so the line total was set to quantity x price.'
    );
    expect(chargeReconciliationMessages(reconcileSubmittedCharges(result.lines, { amountDue: '$675.00' }))).toEqual([]);
  });

  it('reconciles with header freight', () => {
    const result = reinterpretSinglePriceLinesForCharges(
      [{ ...participants, quantity: 4, totalPrice: '$25.00' }],
      { ...context, amountDue: '$120.00', freight: '$20.00' }
    );
    expect(result.lines[0]).toMatchObject({ unitCost: '$25.00', totalPrice: '$100.00' });
  });

  it('reconciles with header tax and another line', () => {
    const other = { description: 'Venue fee', quantity: 1, unitCost: '$45.00', totalPrice: '$45.00', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges(
      [{ ...participants, quantity: 3, totalPrice: '$10.00' }, other],
      { ...context, amountDue: '$78.00', tax: '$3.00' }
    );
    expect(result.lines[0]).toMatchObject({ unitCost: '$10.00', totalPrice: '$30.00' });
    expect(result.lines[1]).toBe(other);
  });

  it('only reads the lines that make the invoice reconcile', () => {
    const real = { description: 'Hat', quantity: null, unitCost: null, totalPrice: '$20.00', hasDiscount: false };
    const unit = { ...participants, quantity: 3, totalPrice: '$10.00' };
    const result = reinterpretSinglePriceLinesForCharges([real, unit], { ...context, amountDue: '$50.00' });
    expect(result.lines[0]).toBe(real);
    expect(result.lines[1]).toMatchObject({ unitCost: '$10.00', totalPrice: '$30.00' });
    expect(result.note).not.toContain('Hat');
  });

  it('keeps a single price that really is the line total', () => {
    const result = reinterpretSinglePriceLinesForCharges([participants], { ...context, amountDue: '$75.00' });
    expect(result.lines).toEqual([participants]);
    expect(result.note).toBeUndefined();
  });

  it('keeps the mismatch when neither reading reconciles', () => {
    const result = reinterpretSinglePriceLinesForCharges([participants], { ...context, amountDue: '$700.00' });
    expect(result.lines).toEqual([participants]);
    expect(result.note).toBeUndefined();
  });

  it('keeps a line total that a printed tax charge already explains', () => {
    const result = reinterpretSinglePriceLinesForCharges(
      [{ ...participants, quantity: 3, totalPrice: '$25.00' }],
      { ...context, amountDue: '$92.00', tax: '$5.00', printedTaxCharges: [{ label: 'EnvChg Tax', amount: '$62.00' }] }
    );
    expect(result.note).toBeUndefined();
  });

  it('keeps a line total that a totals-block charge already explains', () => {
    const result = reinterpretSinglePriceLinesForCharges(
      [{ ...participants, quantity: 3, totalPrice: '$25.00' }],
      { ...context, amountDue: '$30.00', printedSummaryCharges: [{ label: 'Decoration', amount: '$5.00' }] }
    );
    expect(result.note).toBeUndefined();
  });

  it('reads the price as a unit price when a totals-block charge closes the gap and the caller places it', () => {
    const result = reinterpretSinglePriceLinesForCharges([participants], {
      ...context,
      amountDue: '$725.00',
      printedSummaryCharges: [{ label: 'Service Fee', amount: '$50.00' }],
    });
    expect(result.lines[0]).toMatchObject({ unitCost: '$75.00', totalPrice: '$675.00' });
  });

  it('does not count a totals-block charge the caller will not place', () => {
    const result = reinterpretSinglePriceLinesForCharges([participants], {
      ...context,
      amountDue: '$725.00',
      summaryChargesPlaceable: false,
      printedSummaryCharges: [{ label: 'Service Fee', amount: '$50.00' }],
    });
    expect(result.lines).toEqual([participants]);
    expect(result.note).toBeUndefined();
  });

  it('leaves ambiguous readings alone', () => {
    const first = { ...participants, description: 'Session A', quantity: 2, totalPrice: '$50.00' };
    const second = { ...participants, description: 'Session B', quantity: 2, totalPrice: '$50.00' };
    const result = reinterpretSinglePriceLinesForCharges([first, second], { ...context, amountDue: '$150.00' });
    expect(result.lines).toEqual([first, second]);
    expect(result.note).toBeUndefined();
  });

  it.each([
    ['quantity 1', { quantity: 1 }],
    ['no quantity', { quantity: null }],
    ['a discount marker', { hasDiscount: true }],
    ['a printed credit', { totalPrice: '($75.00)' }],
    ['a freight description', { description: 'Shipping and Handling' }],
    ['a product that is not a whole-cent amount', { quantity: 2.5, totalPrice: '$0.33' }],
  ])('does not touch a line with %s', (_name, override) => {
    const line = { ...participants, ...override };
    const result = reinterpretSinglePriceLinesForCharges([line], { ...context, amountDue: '$675.00' });
    expect(result.lines).toEqual([line]);
  });

  it('does nothing while a header charge is withheld or the amount due is unreadable', () => {
    expect(reinterpretSinglePriceLinesForCharges([participants], { ...context, chargeWithheld: true }).note).toBeUndefined();
    expect(reinterpretSinglePriceLinesForCharges([participants], { ...context, amountDue: null }).note).toBeUndefined();
  });
});

// SUPIN-472062: CCH INCORPORATED prints quantity 23 at $1.25 and Subtotal $28.75; OCR read the line total as the $30.65 amount due.
describe('reinterpretSinglePriceLinesForCharges with a unit price beside a different line total', () => {
  const printedLines = supin472062Rows.filter(line => line.totalPrice || line.unitCost);
  const context = {
    amountDue: supin472062Header.extractedAmountDue,
    tax: supin472062Header.extractedTaxAmount,
    taxLabel: supin472062Header.extractedTaxLabel,
    freightCleared: false,
    taxCleared: false,
    summaryChargesPlaceable: printedLines.length === supin472062Rows.length,
  };

  it('keeps only the priced row and sets its total to quantity x unit price', () => {
    expect(printedLines).toEqual([supin472062EsignRow]);

    const result = reinterpretSinglePriceLinesForCharges(printedLines, context);

    expect(result.lines).toEqual([supin472062CorrectedEsignRow]);
    expect(result.note).toBe(
      '"eSign Non 8879" prints quantity 23 at $1.25 ($28.75) but a line total of $30.65. '
      + 'With the printed line total, the lines do not add up to the amount due, but with quantity x unit price they do, so the line total was set to quantity x unit price.'
    );
    expect(chargeReconciliationMessages(reconcileSubmittedCharges(result.lines, { amountDue: '$30.65', tax: '$1.90' }))).toEqual([]);
  });

  it('keeps the line total when it already reconciles', () => {
    const result = reinterpretSinglePriceLinesForCharges(printedLines, { ...context, amountDue: '$32.55' });
    expect(result.lines).toEqual(printedLines);
    expect(result.note).toBeUndefined();
  });

  it('keeps the mismatch when quantity x unit price does not reconcile either', () => {
    const result = reinterpretSinglePriceLinesForCharges(printedLines, { ...context, amountDue: '$40.00' });
    expect(result.lines).toEqual(printedLines);
    expect(result.note).toBeUndefined();
  });

  it('reads a quantity of 1 and a quantity above 1 alike', () => {
    const one = { ...supin472062EsignRow, quantity: 1, unitCost: '$28.75' };
    const result = reinterpretSinglePriceLinesForCharges([one], context);
    expect(result.lines).toEqual([{ ...one, totalPrice: '$28.75' }]);
  });

  it('reads a unit price of $75.00 beside a $75.00 total as quantity x unit price when that is the amount due', () => {
    const line = { description: 'Participant fees', quantity: 9, unitCost: '$75.00', totalPrice: '$75.00', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges([line], { amountDue: '$675.00', freightCleared: false, taxCleared: false, summaryChargesPlaceable: true });
    expect(result.lines).toEqual([{ ...line, totalPrice: '$675.00' }]);
  });

  it('reads each kind of line in one search and names both in the note', () => {
    const unitPrice = { description: 'Participants', quantity: 3, unitCost: null, totalPrice: '$10.00', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges([unitPrice, supin472062EsignRow], {
      ...context,
      amountDue: '$60.65',
    });
    expect(result.lines).toEqual([{ ...unitPrice, unitCost: '$10.00', totalPrice: '$30.00' }, supin472062CorrectedEsignRow]);
    expect(result.note).toContain('prints quantity 3 and one price of $10.00');
    expect(result.note).toContain('prints quantity 23 at $1.25 ($28.75) but a line total of $30.65');
  });

  it.each([
    ['a discount marker', { hasDiscount: true }],
    ['a printed credit total', { totalPrice: '($30.65)' }],
    ['a freight description', { description: 'Shipping and Handling' }],
    ['a tax description', { description: 'Sales Tax' }],
    ['no quantity', { quantity: null }],
    ['a zero quantity', { quantity: 0 }],
    ['a zero unit price', { unitCost: '$0.00' }],
    ['no line total', { totalPrice: null }],
    ['a product that is not a whole-cent amount', { quantity: 2.5, unitCost: '$0.333' }],
  ])('does not touch a line with %s', (_name, override) => {
    const line = { ...supin472062EsignRow, ...override };
    expect(reinterpretSinglePriceLinesForCharges([line], context).lines).toEqual([line]);
  });

  it('keeps a printed total that is within the rounding of a unit price printed to the cent', () => {
    const widget = { description: 'Widget', quantity: 3, unitCost: '$33.33', totalPrice: '$100.00', hasDiscount: false };
    const service = { description: 'Service', quantity: 1, unitCost: '$50.00', totalPrice: '$50.00', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges([widget, service], { ...context, amountDue: '$149.99', tax: undefined });
    expect(result.lines).toEqual([widget, service]);
    expect(result.note).toBeUndefined();
  });

  it('still reads a gap larger than the rounding of the unit price', () => {
    const widget = { description: 'Widget', quantity: 3, unitCost: '$33.33', totalPrice: '$100.03', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges([widget], { ...context, amountDue: '$99.99', tax: undefined });
    expect(result.lines).toEqual([{ ...widget, totalPrice: '$99.99' }]);
  });

  it('keeps the single-price reading when too many other rows are eligible for the new reading', () => {
    const participants = { description: 'Participants', quantity: 9, unitCost: null, totalPrice: '$75.00', hasDiscount: false };
    const priced = Array.from({ length: 8 }, (_, index) => ({ description: `Session ${index + 1}`, quantity: 2, unitCost: '$10.00', totalPrice: '$50.00', hasDiscount: false }));
    const result = reinterpretSinglePriceLinesForCharges([participants, ...priced], { ...context, amountDue: '$1,075.00', tax: undefined });
    expect(result.lines).toEqual([{ ...participants, unitCost: '$75.00', totalPrice: '$675.00' }, ...priced]);
    expect(result.note).toContain('prints quantity 9 and one price of $75.00');
    expect(result.note).not.toContain('at $10.00');
  });

  it('leaves the line alone when a deposit, payment, or balance due is printed', () => {
    const result = reinterpretSinglePriceLinesForCharges(printedLines, { ...context, settlementPrinted: true });
    expect(result.lines).toEqual(printedLines);
    expect(result.note).toBeUndefined();
  });

  it('leaves ambiguous readings alone', () => {
    const first = { ...supin472062EsignRow, description: 'Session A', quantity: 2, unitCost: '$10.00', totalPrice: '$99.00' };
    const second = { ...first, description: 'Session B' };
    const result = reinterpretSinglePriceLinesForCharges([first, second], { ...context, amountDue: '$60.00', tax: undefined });
    expect(result.lines).toEqual([first, second]);
    expect(result.note).toBeUndefined();
  });

  it('still reads a lone unit price beside a quantity as a unit price', () => {
    const line = { description: 'Participants', quantity: 9, unitCost: null, totalPrice: '$75.00', hasDiscount: false };
    const result = reinterpretSinglePriceLinesForCharges([line], { amountDue: '$675.00', freightCleared: false, taxCleared: false, summaryChargesPlaceable: true });
    expect(result.lines).toEqual([{ ...line, unitCost: '$75.00', totalPrice: '$675.00' }]);
  });
});

describe('hasPrintedSettlement', () => {
  const noSettlement = { extractedPartialPayment: null, extractedPriorPayments: null, emailBalanceDue: null };

  it.each([
    ['a partial payment', { extractedPartialPayment: { label: 'Deposit', percent: null, amount: '$10.00' } }],
    ['a prior payment', { extractedPriorPayments: [{ label: 'Payments Received', amount: '$10.00' }] }],
    ['retainage', { extractedRetainage: { label: 'Retainage', percent: '10%', amount: '$10.00' } }],
    ['an email balance due', { emailBalanceDue: { amount: '$10.00', phrase: 'remaining balance' } }],
  ])('is true for %s', (_name, override) => {
    expect(hasPrintedSettlement({ ...noSettlement, ...override })).toBe(true);
  });

  it('is false for an ordinary invoice', () => {
    expect(hasPrintedSettlement({ ...noSettlement, extractedPriorPayments: [] })).toBe(false);
    expect(hasPrintedSettlement(noSettlement)).toBe(false);
    expect(hasPrintedSettlement({ ...noSettlement, extractedPriorPayments: undefined })).toBe(false);
  });
});

// Mobile Kangaroo 2007056: the only priced row prints the $713.37 amount due as its price; the invoice prints Before taxes $659.00 and tax $54.37.
describe('reinterpretSinglePriceLinesForCharges with a tax-inclusive price beside a printed pre-tax subtotal', () => {
  const context = {
    amountDue: mobileKangarooHeader.extractedAmountDue,
    tax: mobileKangarooHeader.extractedTaxAmount,
    taxLabel: mobileKangarooHeader.extractedTaxLabel,
    lineSubtotal: mobileKangarooHeader.extractedLineSubtotal,
    freightCleared: false,
    taxCleared: false,
    summaryChargesPlaceable: true,
  };

  it('sets the line price and total to the printed subtotal', () => {
    const result = reinterpretSinglePriceLinesForCharges([mobileKangarooDisplayRow], context);

    expect(result.lines).toEqual([mobileKangarooCorrectedDisplayRow]);
    expect(result.note).toBe(
      '"Display" prints $713.37, the amount due, as its price, but the invoice prints "Before taxes" $659.00 and $54.37 of tax. '
      + 'Counted with that tax, the line overshoots the amount due, but the printed subtotal plus tax equals it, so the line total was set to $659.00 and the tax is not counted twice.'
    );
    expect(chargeReconciliationMessages(reconcileSubmittedCharges(result.lines, { amountDue: '$713.37', tax: '$54.37' }))).toEqual([]);
  });

  it('keeps a missing unit price missing', () => {
    const result = reinterpretSinglePriceLinesForCharges([{ ...mobileKangarooDisplayRow, unitCost: null }], context);
    expect(result.lines).toEqual([{ ...mobileKangarooCorrectedDisplayRow, unitCost: null }]);
  });

  it('also reads a line with no quantity', () => {
    const result = reinterpretSinglePriceLinesForCharges([{ ...mobileKangarooDisplayRow, quantity: null, unitCost: null }], context);
    expect(result.lines[0].totalPrice).toBe('$659.00');
  });

  it.each([
    ['a subtotal that with tax is not the amount due', { lineSubtotal: { label: 'Before taxes', amount: '$600.00' } }],
    ['no header tax', { tax: undefined }],
    ['a cleared header tax', { taxCleared: true }],
    ['a withheld charge', { chargeWithheld: true }],
    ['a printed deposit, payment, or balance', { settlementPrinted: true }],
    ['an unreadable amount due', { amountDue: null }],
  ])('leaves the line alone with %s', (_name, overrides) => {
    const result = reinterpretSinglePriceLinesForCharges([mobileKangarooDisplayRow], { ...context, ...overrides });
    expect(result.lines).toEqual([mobileKangarooDisplayRow]);
    expect(result.note).toBeUndefined();
  });

  it('leaves the line alone when its price is not the amount due', () => {
    const lines = [{ ...mobileKangarooDisplayRow, unitCost: '$700.00', totalPrice: '$700.00' }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('leaves a quantity above one to the unit price readings', () => {
    const lines = [{ ...mobileKangarooDisplayRow, quantity: 2, unitCost: null }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('leaves two priced lines alone', () => {
    const lines = [mobileKangarooDisplayRow, { ...mobileKangarooDisplayRow, description: 'Cable', totalPrice: '$5.00', unitCost: '$5.00' }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('keeps the printed total when the line already reconciles with tax', () => {
    const lines = [mobileKangarooCorrectedDisplayRow];
    const result = reinterpretSinglePriceLinesForCharges(lines, context);
    expect(result.lines).toEqual(lines);
    expect(result.note).toBeUndefined();
  });

  it('counts printed freight in the subtotal check', () => {
    const withFreight = { ...context, freight: '$10.00', amountDue: '$723.37' };
    const lines = [{ ...mobileKangarooDisplayRow, unitCost: '$723.37', totalPrice: '$723.37' }];
    expect(reinterpretSinglePriceLinesForCharges(lines, withFreight).lines[0].totalPrice).toBe('$659.00');
  });
});

describe('reinterpretSinglePriceLinesForCharges with a row total that already contains the header tax', () => {
  const context = {
    amountDue: taxInclusiveHeader.extractedAmountDue,
    tax: taxInclusiveHeader.extractedTaxAmount,
    taxLabel: taxInclusiveHeader.extractedTaxLabel,
    lineSubtotal: taxInclusiveHeader.extractedLineSubtotal,
    freightCleared: false,
    taxCleared: false,
    summaryChargesPlaceable: true,
  };

  it('books the amount before tax and keeps the tax once', () => {
    const result = reinterpretSinglePriceLinesForCharges([taxInclusiveRow], context);

    expect(result.lines).toEqual([taxInclusiveCorrectedRow]);
    expect(result.note).toBe(
      '"Payment Amount - Model X100 copier" prints $1,082.50 as its total and the invoice also prints $82.50 of tax. '
      + 'Counted with that tax, the line overshoots the amount due, but taking the tax out of the line makes the line plus the tax equal it, so the line total was set to $1,000.00 (the amount before tax) and the tax is not counted twice. '
      + 'If the invoice\'s amount due does not include this tax, set the line back to $1,082.50 and check the amount due.'
    );
    expect(chargeReconciliationMessages(reconcileSubmittedCharges(result.lines, { amountDue: '$1,082.50', tax: '$82.50' }))).toEqual([]);
  });

  it('works when no line subtotal is printed or the printed subtotal is the pre-tax amount', () => {
    expect(reinterpretSinglePriceLinesForCharges([taxInclusiveRow], { ...context, lineSubtotal: null }).lines).toEqual([taxInclusiveCorrectedRow]);
    expect(reinterpretSinglePriceLinesForCharges([taxInclusiveRow], { ...context, lineSubtotal: { label: ' ', amount: '$1,000.00' } }).lines).toEqual([taxInclusiveCorrectedRow]);
  });

  it('moves a unit cost that repeats the row total', () => {
    const result = reinterpretSinglePriceLinesForCharges([{ ...taxInclusiveRow, quantity: 1, unitCost: '$1,082.50' }], context);
    expect(result.lines).toEqual([{ ...taxInclusiveCorrectedRow, quantity: 1, unitCost: '$1,000.00' }]);
  });

  it('leaves the line alone when it already prints the amount before tax', () => {
    const result = reinterpretSinglePriceLinesForCharges([preTaxRow], context);
    expect(result.lines).toEqual([preTaxRow]);
    expect(result.note).toBeUndefined();
  });

  it('leaves a pre-tax line alone when the tax is only in the totals block', () => {
    const lines = [{ ...preTaxRow, totalPrice: '$250.00' }];
    const result = reinterpretSinglePriceLinesForCharges(lines, { ...context, amountDue: '$270.63', tax: '$20.63', lineSubtotal: { label: 'Subtotal', amount: '$250.00' } });
    expect(result.lines).toEqual(lines);
    expect(result.note).toBeUndefined();
  });

  it.each([
    ['no header tax', { tax: undefined }],
    ['a zero header tax', { tax: '$0.00' }],
    ['a cleared header tax', { taxCleared: true }],
    ['a withheld charge', { chargeWithheld: true }],
    ['a printed deposit, payment, or balance', { settlementPrinted: true }],
    ['an unreadable amount due', { amountDue: null }],
    ['an amount due the line does not match with the tax taken out', { amountDue: '$1,100.00' }],
    ['a printed line total that fits neither reading', { lineSubtotal: { label: 'Subtotal', amount: '$900.00' } }],
    ['a tax as large as the line', { tax: '$1,082.50' }],
  ])('leaves the line alone with %s', (_name, overrides) => {
    const result = reinterpretSinglePriceLinesForCharges([taxInclusiveRow], { ...context, ...overrides });
    expect(result.lines).toEqual([taxInclusiveRow]);
    expect(result.note).toBeUndefined();
  });

  it.each([
    ['a quantity above one', { quantity: 2 }],
    ['a discounted row', { hasDiscount: true }],
    ['a freight row', { description: 'Delivery' }],
    ['a tax row', { description: 'Sales Tax' }],
    ['a unit cost that is not the row total', { quantity: 1, unitCost: '$900.00' }],
  ])('leaves %s alone', (_name, overrides) => {
    const lines = [{ ...taxInclusiveRow, ...overrides }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('leaves two priced lines alone', () => {
    const lines = [taxInclusiveRow, { ...taxInclusiveRow, description: 'Cable', totalPrice: '$5.00' }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('counts header freight in the reconciliation', () => {
    const lines = [{ ...taxInclusiveRow, totalPrice: '$1,072.50' }];
    const result = reinterpretSinglePriceLinesForCharges(lines, { ...context, freight: '$10.00', lineSubtotal: null });
    expect(result.lines[0].totalPrice).toBe('$990.00');
  });

  it('leaves the line alone when another tax row is printed, because the split of the row total is unknown', () => {
    const result = reinterpretSinglePriceLinesForCharges([taxInclusiveRow], {
      ...context,
      tax: '$50.00',
      printedTaxCharges: [{ label: 'Local Tax', amount: '$32.50' }],
    });
    expect(result.lines).toEqual([taxInclusiveRow]);
    expect(result.note).toBeUndefined();
  });

  it.each([[null, true], [false, true], [true, false]])('with hasDiscount %s the row is %s to the reading', (hasDiscount, corrected) => {
    const lines = [{ ...taxInclusiveRow, hasDiscount }];
    const result = reinterpretSinglePriceLinesForCharges(lines, context);
    expect(result.lines).toEqual(corrected ? [{ ...taxInclusiveCorrectedRow, hasDiscount }] : lines);
  });

  it('keeps the printed row when an unpriced companion row is still among the lines (processors drop free rows first)', () => {
    const lines = [taxInclusiveRow, { ...taxInclusiveRow, description: 'Included service', totalPrice: null }];
    expect(reinterpretSinglePriceLinesForCharges(lines, context).lines).toEqual(lines);
  });

  it('names the other reading in the note, because a correct pre-tax line beside a misread amount due looks the same', () => {
    const lines = [{ ...preTaxRow, totalPrice: '$1,000.00' }];
    const result = reinterpretSinglePriceLinesForCharges(lines, { ...context, amountDue: '$1,000.00', lineSubtotal: null });
    expect(result.lines[0].totalPrice).toBe('$917.50');
    expect(result.note).toContain('If the invoice\'s amount due does not include this tax, set the line back to $1,000.00 and check the amount due.');
  });

  it.each([
    ['Use Tax', false],
    ['Consumer Use Tax', false],
    ['Self-Assessed Tax', false],
    ['Self-Assessed Sales Tax', false],
    ['Consumer Sales Tax', false],
    ['Sales and Use Tax', true],
    ['Sales Tax', true],
    ['Tax', true],
  ])('with a tax labeled "%s" the reading applies: %s', (taxLabel, applies) => {
    const result = reinterpretSinglePriceLinesForCharges([taxInclusiveRow], { ...context, taxLabel });
    expect(result.lines).toEqual(applies ? [taxInclusiveCorrectedRow] : [taxInclusiveRow]);
  });

  it('subtracts the tax in whole cents', () => {
    const lines = [{ ...taxInclusiveRow, totalPrice: '$10.31' }];
    const result = reinterpretSinglePriceLinesForCharges(lines, { ...context, amountDue: '$10.31', tax: '$0.31', lineSubtotal: null });
    expect(result.lines[0].totalPrice).toBe('$10.00');
  });

  it('prefers the printed pre-tax subtotal reading', () => {
    const result = reinterpretSinglePriceLinesForCharges([taxInclusiveRow], { ...context, lineSubtotal: { label: 'Before taxes', amount: '$1,000.00' } });
    expect(result.lines).toEqual([taxInclusiveCorrectedRow]);
    expect(result.note).toContain('the printed subtotal plus tax equals it');
  });

  it('does not touch a payroll Taxes row, which stays a line with no header tax', () => {
    const lines = [{ ...taxInclusiveRow, description: 'Taxes', totalPrice: '$500.00' }];
    expect(reinterpretSinglePriceLinesForCharges(lines, { ...context, amountDue: '$500.00', tax: '$0.00', taxCleared: true, lineSubtotal: null }).lines).toEqual(lines);
  });
});

describe('payroll tax is not header tax', () => {
  const siblingContext = { lines: payrollRechargeSiblingRows };
  const poContext = { poLines: [payrollRechargePoLine] };

  describe('isPayrollRechargeInvoice', () => {
    it('reads wages plus another payroll category as a payroll recharge', () => {
      expect(isPayrollRechargeInvoice(siblingContext)).toBe(true);
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Workers\u2019 Comp' }, { description: '401(k)' }] })).toBe(true);
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Salaries', descriptionCells: ['Week 1'] }, { description: 'Health Insurance' }] })).toBe(true);
    });

    it('needs more than one stray word or a benefits administrator bill', () => {
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Wages' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Benefits administration fee' }, { description: 'Medical premium' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Office supplies' }, { description: 'Taxes' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({})).toBe(false);
    });

    it('reads a PO line that recharges payroll or labor', () => {
      expect(isPayrollRechargeInvoice(poContext)).toBe(true);
      expect(isPayrollRechargeInvoice({ poLines: [{ description: 'Payroll recharge' }] })).toBe(true);
      expect(isPayrollRechargeInvoice({ poLines: [{ description: 'Staffing', memo: 'Monthly recharge of employee wages' }] })).toBe(true);
    });

    it('does not read a PO line that only names labor or payroll', () => {
      expect(isPayrollRechargeInvoice({ poLines: [{ description: 'Labor and materials' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({ poLines: [{ description: 'Payroll processing fees' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({ poLines: [{ description: 'Equipment recharge' }] })).toBe(false);
    });

    it('does not read a line that only names payroll in a service-fee context as wages', () => {
      // "Payroll Processing Fee" names "payroll" but bills for running payroll, not the wages themselves, so it
      // must not combine with a "Medical Premium" row to look like a two-category payroll recharge.
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Payroll Processing Fee' }, { description: 'Medical Premium' }] })).toBe(false);
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Payroll Administration Charge' }, { description: 'Workers Comp' }] })).toBe(false);
      // An explicit "Wages" word still counts even alongside a fee word.
      expect(isPayrollRechargeInvoice({ lines: [{ description: 'Wages Processing Fee' }, { description: 'Medical Premium' }] })).toBe(true);
    });
  });

  describe('isPayrollTaxCharge', () => {
    it.each(['Payroll Taxes', 'Employer Taxes', 'Employment Tax', 'FICA', 'Employer FICA Tax', 'Payroll Tax 7.65%'])(
      'treats %s as payroll tax on any invoice', (label) => expect(isPayrollTaxCharge(label, {})).toBe(true)
    );

    it.each(['Taxes', 'Tax'])('treats a bare %s label as payroll tax only on a payroll recharge', (label) => {
      expect(isPayrollTaxCharge(label, siblingContext)).toBe(true);
      expect(isPayrollTaxCharge(label, poContext)).toBe(true);
      expect(isPayrollTaxCharge(label, {})).toBe(false);
      expect(isPayrollTaxCharge(label, { lines: [{ description: 'Office supplies' }] })).toBe(false);
    });

    it.each(['Sales Tax', 'Use Tax', 'State Tax', 'VAT', 'Sales and Use Tax'])(
      'keeps %s eligible for header tax even on a payroll recharge', (label) => expect(isPayrollTaxCharge(label, siblingContext)).toBe(false)
    );

    it('does not treat a non-tax label as payroll tax without a payroll word', () => {
      expect(isPayrollTaxCharge('EnvChg Tax', {})).toBe(false);
      expect(isPayrollTaxCharge('Fuel Surcharge', siblingContext)).toBe(false);
      expect(isPayrollTaxCharge(null, siblingContext)).toBe(false);
    });

    it.each(['Unemployment Tax', 'FUTA', 'SUTA', 'State Unemployment Tax'])(
      'treats %s as payroll tax on any invoice', (label) => expect(isPayrollTaxCharge(label, {})).toBe(true)
    );

    it('never treats a payroll-worded fee or metadata row as payroll tax, even on a payroll recharge', () => {
      expect(isPayrollTaxCharge('Payroll Processing Fee', siblingContext)).toBe(false);
      expect(isPayrollTaxCharge('Employer Service Charge', siblingContext)).toBe(false);
      expect(isPayrollTaxCharge('Payroll Tax ID', siblingContext)).toBe(false);
      expect(isPayrollTaxCharge('Employer Tax Exempt', siblingContext)).toBe(false);
    });

    it('never treats an acronym-worded service fee as payroll tax, on any invoice', () => {
      // "FICA Processing Fee" names the acronym but bills for administering FICA, not the tax itself.
      expect(isPayrollTaxCharge('FICA Processing Fee', {})).toBe(false);
      expect(isPayrollTaxCharge('FUTA Filing Fee', siblingContext)).toBe(false);
      expect(isPayrollTaxCharge('SUTA Administration Charge', siblingContext)).toBe(false);
      // A core tax word alongside the acronym still reads as the tax, fee word or not.
      expect(isPayrollTaxCharge('FICA Tax Processing Fee', {})).toBe(true);
    });

    it('resolves mixed payroll- and transaction-tax-worded labels the same way on any invoice', () => {
      // A payroll qualifier (payroll, employee, employer, employment, unemployment) paired with a core tax
      // word always wins over a transaction-tax qualifier also present in the label, the same way the
      // "State Unemployment Tax" case above does ("unemployment" wins over "state").
      expect(isPayrollTaxCharge('County Employer Tax', {})).toBe(true);
      expect(isPayrollTaxCharge('Local Payroll Tax', {})).toBe(true);
      expect(isPayrollTaxCharge('Employee Taxes', {})).toBe(true);
      // An acronym paired with a fee word and no core tax word is still a fee, whatever else qualifies it.
      expect(isPayrollTaxCharge('State FICA Fee', siblingContext)).toBe(false);
    });
  });

  describe('placePayrollTaxCharges', () => {
    const base = { lines: payrollRechargeSiblingRows, tax: payrollRechargeHeader.extractedTaxAmount, taxLabel: payrollRechargeHeader.extractedTaxLabel };

    it('classifies from the full printed row set, so a free wages row still signals a payroll recharge', () => {
      // "Wages $0.00" is dropped from the rows that become lines (it bills nothing), but it is still the
      // printed signal that makes this a payroll recharge; without classificationLines, only "Benefits" and
      // "Medical" would be left (not wages or workers comp), and the bare "Taxes" row would stay header tax.
      const freeWagesRow = { description: 'Wages', quantity: null, unitCost: null, totalPrice: '0.00', hasDiscount: null };
      const otherRows = [
        { description: 'Benefits', quantity: null, unitCost: null, totalPrice: '300.00', hasDiscount: null },
        { description: 'Medical', quantity: null, unitCost: null, totalPrice: '250.00', hasDiscount: null },
      ];
      const placed = placePayrollTaxCharges({
        lines: otherRows,
        classificationLines: [freeWagesRow, ...otherRows],
        otherCharges: [payrollTaxesCharge],
      });

      expect(placed.addedLines).toBe(1);
      expect(placed.lines.at(-1)).toEqual({ description: 'Taxes', quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null });
    });

    it('falls back to the placement lines for classification when no broader row set is given', () => {
      const otherRows = [
        { description: 'Benefits', quantity: null, unitCost: null, totalPrice: '300.00', hasDiscount: null },
        { description: 'Medical', quantity: null, unitCost: null, totalPrice: '250.00', hasDiscount: null },
      ];
      const placed = placePayrollTaxCharges({ lines: otherRows, otherCharges: [payrollTaxesCharge] });

      expect(placed.addedLines).toBe(0);
      expect(placed.otherCharges).toEqual([payrollTaxesCharge]);
    });

    it('moves a Taxes row read as a separate charge onto the lines', () => {
      const placed = placePayrollTaxCharges({ ...base, otherCharges: [payrollTaxesCharge] });

      expect(placed.lines).toEqual(payrollRechargeRows.map(line => expect.objectContaining({ description: line.description, totalPrice: line.totalPrice })));
      expect(placed.lines.at(-1)).toEqual({ description: 'Taxes', quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null });
      expect(placed.otherCharges).toEqual([]);
      expect(placed.addedLines).toBe(1);
      expect(placed.message).toBe('Kept "Taxes" $500.00 on the invoice lines instead of header Tax_Amount: header tax is only sales and use tax, and this reads as payroll or employment tax.');
    });

    it('then leaves nothing for header tax and the lines equal the amount due', () => {
      const placed = placePayrollTaxCharges({ ...base, otherCharges: [payrollTaxesCharge] });
      const applied = applyPrintedTaxCharges({
        charges: placed.otherCharges,
        amountDue: payrollRechargeHeader.extractedAmountDue,
        lines: placed.lines,
        tax: payrollRechargeHeader.extractedTaxAmount,
        taxLabel: payrollRechargeHeader.extractedTaxLabel,
        taxCleared: false,
      });

      expect(applied).toEqual({ taxAmount: '$0.00', taxCleared: false });
      expect(reconcileSubmittedCharges(placed.lines, { amountDue: payrollRechargeHeader.extractedAmountDue, tax: applied.taxAmount }).unreconciled).toBeUndefined();
    });

    it('moves a Taxes row when the PO line says the recharge includes taxes and the rows name no categories', () => {
      const placed = placePayrollTaxCharges({
        lines: [{ description: 'Staff for September', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }],
        otherCharges: [payrollTaxesCharge],
        poLines: [payrollRechargePoLine],
      });

      expect(placed.lines).toHaveLength(2);
      expect(placed.otherCharges).toEqual([]);
    });

    it('moves an explicit payroll tax label even with no payroll rows or PO', () => {
      const placed = placePayrollTaxCharges({
        lines: [{ description: 'Services', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }],
        otherCharges: [{ label: 'Employer Payroll Taxes', amount: '500.00' }],
      });

      expect(placed.lines.at(-1)).toMatchObject({ description: 'Employer Payroll Taxes', totalPrice: '500.00' });
    });

    it('moves every payroll tax row and keeps the sales tax row for header tax', () => {
      const placed = placePayrollTaxCharges({
        ...base,
        otherCharges: [payrollTaxesCharge, { label: 'FICA', amount: '$30.00' }, { label: 'Sales Tax', amount: '$12.00' }],
      });

      expect(placed.addedLines).toBe(2);
      expect(placed.otherCharges).toEqual([{ label: 'Sales Tax', amount: '$12.00' }]);
      expect(placed.message).toContain('"Taxes" $500.00 and "FICA" $30.00');
      expect(placed.message).toContain('these read as payroll or employment tax');
    });

    it('does not add a charge a line already shows', () => {
      const placed = placePayrollTaxCharges({ ...base, lines: payrollRechargeRows, otherCharges: [payrollTaxesCharge] });

      expect(placed.lines).toEqual(payrollRechargeRows);
      expect(placed.addedLines).toBe(0);
      expect(placed.otherCharges).toEqual([]);
      expect(placed.message).toBeUndefined();
    });

    it('adds a charge whose amount only matches an unrelated line', () => {
      const placed = placePayrollTaxCharges({
        ...base,
        lines: [...payrollRechargeSiblingRows, { description: 'Parking', quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null }],
        otherCharges: [payrollTaxesCharge],
      });

      expect(placed.addedLines).toBe(1);
    });

    it('leaves a rate-only row and a credit alone', () => {
      const rate = { label: 'Taxes 7.65%', amount: '7.65%' };
      const credit = { label: 'Taxes', amount: '-$20.00' };
      const unchanged = placePayrollTaxCharges({ ...base, otherCharges: [rate, credit] });
      expect(unchanged.lines).toBe(base.lines);
      expect(unchanged.otherCharges).toEqual([rate, credit]);
    });

    it('clears a payroll tax read into the main Tax_Amount field and drops a duplicate charge that restates it', () => {
      // OCR put the payroll "Taxes" row straight into extractedTaxAmount instead of a line or a charge; a second,
      // identical copy also showed up in extractedOtherCharges (a common duplicate OCR read of the same totals row).
      const placed = placePayrollTaxCharges({ ...base, tax: '$500.00', taxLabel: 'Taxes', otherCharges: [payrollTaxesCharge] });

      expect(placed.taxCleared).toBe(true);
      expect(placed.addedLines).toBe(1);
      expect(placed.lines.at(-1)).toEqual({ description: 'Taxes', quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null });
      expect(placed.otherCharges).toEqual([]);
    });

    it('clears the main Tax_Amount field without duplicating a payroll tax already shown as a line', () => {
      const placed = placePayrollTaxCharges({ ...base, lines: payrollRechargeRows, tax: '$500.00', taxLabel: 'Taxes', otherCharges: null });

      expect(placed.taxCleared).toBe(true);
      expect(placed.addedLines).toBe(0);
      expect(placed.lines).toEqual(payrollRechargeRows);
    });

    it('does nothing for a bare Taxes row on an invoice with no payroll signal', () => {
      const lines = [{ description: 'Office supplies', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }];
      const placed = placePayrollTaxCharges({ lines, otherCharges: [payrollTaxesCharge] });

      expect(placed.lines).toBe(lines);
      expect(placed.otherCharges).toEqual([payrollTaxesCharge]);
      expect(placed.addedLines).toBe(0);
    });

    it('does nothing without printed other charges', () => {
      expect(placePayrollTaxCharges({ ...base, otherCharges: null })).toEqual({ lines: base.lines, otherCharges: null, addedLines: 0 });
    });

    it('matches a charge an existing line already shows by its description cells, not just its own description', () => {
      const lines = [...payrollRechargeSiblingRows, { description: 'Employer charges', descriptionCells: ['Taxes'], quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null }];
      const placed = placePayrollTaxCharges({ ...base, lines, otherCharges: [payrollTaxesCharge] });

      expect(placed.addedLines).toBe(0);
      expect(placed.lines).toEqual(lines);
    });

    it('does not let a negative existing line suppress a positive payroll charge of the same size', () => {
      const lines = [...payrollRechargeSiblingRows, { description: 'Taxes', quantity: null, unitCost: null, totalPrice: '-500.00', hasDiscount: null }];
      const placed = placePayrollTaxCharges({ ...base, lines, otherCharges: [payrollTaxesCharge] });

      expect(placed.addedLines).toBe(1);
      expect(placed.lines.at(-1)).toEqual({ description: 'Taxes', quantity: null, unitCost: null, totalPrice: '500.00', hasDiscount: null });
    });

    it('adds only one line for two duplicate copies of the same payroll charge', () => {
      const placed = placePayrollTaxCharges({ ...base, otherCharges: [payrollTaxesCharge, { ...payrollTaxesCharge }] });

      expect(placed.addedLines).toBe(1);
      expect(placed.lines.filter(line => line.description === 'Taxes')).toHaveLength(1);
      expect(placed.otherCharges).toEqual([]);
    });

    it('keeps every distinct payroll charge when more than one matches the amount just cleared', () => {
      // The amount-match dedupe below is for the common case of exactly one OCR-duplicated read of the header
      // row; with two or more other charges at that amount, a genuinely distinct payroll tax that happens to
      // match it in size is indistinguishable from a duplicate, so neither is dropped as a guess.
      const placed = placePayrollTaxCharges({
        ...base,
        tax: '$500.00',
        taxLabel: 'FICA',
        otherCharges: [{ label: 'Employer Payroll Taxes', amount: '$500.00' }, { label: 'FUTA', amount: '$500.00' }],
      });

      expect(placed.taxCleared).toBe(true);
      expect(placed.addedLines).toBe(3);
      expect(placed.lines.filter(line => line.totalPrice === '500.00').map(line => line.description)).toEqual(['FICA', 'Employer Payroll Taxes', 'FUTA']);
      expect(placed.otherCharges).toEqual([]);
    });

    it('drops a charge that repeats the amount just cleared off the header tax field under an unrelated label', () => {
      // OCR put the payroll tax row straight into extractedTaxAmount as "FICA" (so it is moved onto its own
      // line), and also printed a second, differently-labeled read of the same row as another charge. "FICA" and
      // "Employer Payroll Taxes" share no overlapping word, so this has to be caught by amount alone, not by the
      // token-overlap check that catches a merely re-worded duplicate of a line already on the invoice.
      const placed = placePayrollTaxCharges({
        ...base,
        tax: '$500.00',
        taxLabel: 'FICA',
        otherCharges: [{ label: 'Employer Payroll Taxes', amount: '$500.00' }],
      });

      expect(placed.taxCleared).toBe(true);
      expect(placed.addedLines).toBe(1);
      expect(placed.lines.filter(line => line.totalPrice === '500.00')).toHaveLength(1);
      expect(placed.otherCharges).toEqual([]);
    });
  });

  describe('applyPrintedTaxCharges', () => {
    const input = {
      amountDue: payrollRechargeHeader.extractedAmountDue,
      lines: payrollRechargeSiblingRows,
      tax: payrollRechargeHeader.extractedTaxAmount,
      taxLabel: payrollRechargeHeader.extractedTaxLabel,
      taxCleared: false,
    };

    it('adds a bare Taxes charge that closes the gap when nothing says payroll', () => {
      const applied = applyPrintedTaxCharges({ ...input, lines: [{ description: 'Staff for September', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }], charges: [payrollTaxesCharge] });

      expect(applied.taxAmount).toBe('500.00');
    });

    it('never adds a bare Taxes charge to header tax on a payroll recharge, even when it closes the gap', () => {
      const applied = applyPrintedTaxCharges({ ...input, charges: [payrollTaxesCharge] });

      expect(applied).toEqual({ taxAmount: '$0.00', taxCleared: false });
    });

    it('never adds a bare Taxes charge when the PO line is a payroll recharge', () => {
      const applied = applyPrintedTaxCharges({
        ...input,
        lines: [{ description: 'Staff for September', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }],
        charges: [payrollTaxesCharge],
        poLines: [payrollRechargePoLine],
      });

      expect(applied).toEqual({ taxAmount: '$0.00', taxCleared: false });
    });

    it('never adds a payroll-labeled charge to header tax', () => {
      const applied = applyPrintedTaxCharges({
        ...input,
        lines: [{ description: 'Services', quantity: null, unitCost: null, totalPrice: '4900.00', hasDiscount: null }],
        charges: [{ label: 'Employer Payroll Taxes', amount: '$500.00' }],
      });

      expect(applied.taxAmount).toBe('$0.00');
      expect(applied.message).toBeUndefined();
    });

    it('still adds a sales tax row on a payroll recharge', () => {
      const applied = applyPrintedTaxCharges({
        ...input,
        amountDue: '$5,412.00',
        lines: payrollRechargeRows,
        charges: [{ label: 'Use Tax', amount: '$12.00' }],
      });

      expect(applied.taxAmount).toBe('12.00');
    });

    it('still adds the environmental charge the SUPIN-467011 fix was built for', () => {
      const applied = applyPrintedTaxCharges({ ...base, charges: [envChg] });

      expect(applied.taxAmount).toBe('45.26');
    });
  });
});

describe('removeBreakdownRows', () => {
  const row = (description: string, totalPrice: string, extra: Record<string, unknown> = {}) => ({
    description, quantity: null, unitCost: null, totalPrice, hasDiscount: false, tableNumber: 1, sectionLabel: 'Usage', ...extra,
  });
  const subtotal = (amount: string) => ({ label: 'Subtotal', amount });

  describe('SUPIN-477265 usage total printed with its tier rows', () => {
    const printed = removeFreeRows(supin477265Rows).rows;
    const input = {
      lineSubtotal: supin477265Header.extractedLineSubtotal,
      amountDue: supin477265Header.extractedAmountDue,
      tax: supin477265Header.extractedTaxAmount,
      taxLabel: supin477265Header.extractedTaxLabel,
      printedTaxCharges: [supin477265CityTax],
    };

    it('books the summary row once and leaves its five flat-fee tier rows off', () => {
      const result = removeBreakdownRows(printed, input);

      expect(result.removed.map(line => line.description)).toEqual(supin477265FlatFeeDescriptions);
      expect(result.lines.map(line => line.totalPrice)).toEqual(['$1.80', '-$0.01', '$0.00', '$157.00']);
      expect(result.note).toBe(
        'Left off rows that break down a charge printed above them: "SMS Sent/Received US - Oct 21–Nov 21, 2026" $157.00 is already the sum of '
        + '"Flat fee for next 6,001 to 7,500" $33.00, "Flat fee for next 4,501 to 6,000" $33.00, "Flat fee for next 3,001 to 4,500" $33.00, '
        + '"Flat fee for next 1,501 to 3,000" $33.00, "Flat fee for next 2 to 1,500" $25.00. '
        + 'With them left off the lines total $158.79, the printed "Total excluding tax" $158.79.'
      );
    });

    it('lets the tax charge close the remaining gap once the lines are right', () => {
      const { lines } = removeBreakdownRows(printed, input);
      const applied = applyPrintedTaxCharges({
        charges: [supin477265CityTax], amountDue: input.amountDue, lines, tax: input.tax, taxLabel: input.taxLabel, taxCleared: false,
      });

      expect(applied.taxAmount).toBe('10.49');
      expect(chargeReconciliationMessages(reconcileSubmittedCharges(lines, { amountDue: input.amountDue, tax: applied.taxAmount }))).toEqual([]);
    });

    it('reconciles to the amount due less freight, tax, and every printed tax row when no subtotal is printed', () => {
      const result = removeBreakdownRows(printed, { ...input, lineSubtotal: null });

      expect(result.removed).toHaveLength(5);
      expect(result.note).toContain('the amount due less freight and tax, $158.79.');
    });

    it('leaves the rows when no subtotal is printed and the amount due is unreadable', () => {
      expect(removeBreakdownRows(printed, { ...input, lineSubtotal: null, amountDue: null }).removed).toEqual([]);
    });

    it('does not count the same tax twice when the tax row restates header tax', () => {
      const result = removeBreakdownRows(printed, {
        ...input, lineSubtotal: null, printedTaxCharges: [{ label: input.taxLabel, amount: '$7.94' }, supin477265CityTax],
      });
      expect(result.removed).toHaveLength(5);
    });
  });

  const group = [row('Usage total', '$100.00'), row('Tier 1', '$60.00'), row('Tier 2', '$40.00')];

  it('leaves every row when the lines already equal the printed subtotal', () => {
    const lines = [...group, row('Setup', '$100.00')];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$300.00') }).removed).toEqual([]);
  });

  it('leaves a coincidental sum alone when removing it does not reach the printed subtotal', () => {
    const lines = [...group, row('Setup', '$30.00')];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$150.00') }).removed).toEqual([]);
  });

  it('removes the tier rows of every group that has to go to reach the subtotal', () => {
    const second = [row('Storage total', '$50.00', { sectionLabel: 'Storage' }), row('Tier A', '$20.00', { sectionLabel: 'Storage' }), row('Tier B', '$30.00', { sectionLabel: 'Storage' })];
    const result = removeBreakdownRows([...group, ...second], { lineSubtotal: subtotal('$150.00') });

    expect(result.lines.map(line => line.description)).toEqual(['Usage total', 'Storage total']);
    expect(result.removed).toHaveLength(4);
  });

  it('leaves the rows when two different groups would each reconcile it', () => {
    const second = [row('Other total', '$100.00', { sectionLabel: 'Other' }), row('Other 1', '$50.00', { sectionLabel: 'Other' }), row('Other 2', '$50.00', { sectionLabel: 'Other' })];
    const lines = [...group, ...second];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$300.00') }).removed).toEqual([]);
  });

  it('does not group rows from another table or section', () => {
    const lines = [group[0], { ...group[1], sectionLabel: 'Other' }, { ...group[2], tableNumber: 2 }];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
  });

  it('does not treat a single matching row as a breakdown', () => {
    const lines = [row('Usage total', '$100.00'), row('Usage detail', '$100.00')];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
  });

  it('does not look for the breakdown above its total', () => {
    const lines = [group[1], group[2], group[0]];
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
  });

  it('never groups a credit, discount, or PO-pinned row', () => {
    expect(removeBreakdownRows([group[0], group[1], row('Credit', '-$10.00'), group[2]], { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
    expect(removeBreakdownRows([group[0], group[1], { ...group[2], hasDiscount: true }], { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
    expect(removeBreakdownRows([group[0], group[1], { ...group[2], pinnedPurchaseOrderLineId: 'L1' }], { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
  });

  describe('freight rows in the line table', () => {
    it('leaves a trailing freight row out of the search when the lines already reconcile', () => {
      const lines = [row('Site survey', '100.00'), row('Labor', '60.00'), row('Materials', '40.00'), row('Shipping', '100.00')];
      const result = removeBreakdownRows(lines, { lineSubtotal: subtotal('200.00'), amountDue: '300.00', freight: '100.00' });
      expect(result.removed).toEqual([]);
      expect(result.lines).toBe(lines);
    });

    it('leaves the rows when freight read from the line table is the header freight and no subtotal is printed', () => {
      const lines = [row('Widget kit', '50.00'), row('Part A', '30.00'), row('Part B', '20.00'), row('Shipping', '50.00')];
      expect(removeBreakdownRows(lines, { amountDue: '150.00', freight: '50.00' }).removed).toEqual([]);
    });

    it('does not count a freight row as a breakdown row of the total above it', () => {
      const lines = [row('Order total', '100.00'), row('Parts', '60.00'), row('Shipping', '40.00'), row('Setup', '40.00')];
      expect(removeBreakdownRows(lines, { amountDue: '240.00', freight: '40.00' }).removed).toEqual([]);
    });

    it('ends a breakdown at a freight row printed between its rows', () => {
      const lines = [row('Order total', '100.00'), row('Parts', '60.00'), row('Shipping', '40.00'), row('Setup', '40.00')];
      const result = removeBreakdownRows(lines, { lineSubtotal: subtotal('100.00'), amountDue: '140.00', freight: '40.00' });

      expect(result.removed).toEqual([]);
      expect(result.lines).toBe(lines);
    });

    it('still removes a real breakdown and keeps the freight row in place', () => {
      const lines = [row('Order total', '100.00'), row('Parts', '60.00'), row('Labor', '40.00'), row('Shipping', '25.00')];
      const result = removeBreakdownRows(lines, { lineSubtotal: subtotal('$100.00'), amountDue: '$125.00', freight: '25.00' });

      expect(result.lines.map(line => line.description)).toEqual(['Order total', 'Shipping']);
      expect(result.removed.map(line => line.description)).toEqual(['Parts', 'Labor']);
    });
  });

  it('keeps the parent even when open PO lines are passed, because the printed subtotal counts the charge once', () => {
    const poLines = [{ description: 'Tier 1 usage' }, { description: 'Tier 2 usage' }] as any;
    const result = removeBreakdownRows(group, { lineSubtotal: subtotal('$100.00'), poLines });

    expect(result.lines.map(line => line.description)).toEqual(['Usage total']);
    expect(result.removed.map(line => line.description)).toEqual(['Tier 1', 'Tier 2']);
  });

  it('leaves the rows when a deposit, payment, or balance is printed', () => {
    expect(removeBreakdownRows(group, { lineSubtotal: subtotal('$100.00'), settlementPrinted: true }).removed).toEqual([]);
  });

  it('leaves the rows when a row has no readable amount or no description', () => {
    expect(removeBreakdownRows([...group, row('Included item', 'Included')], { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
    expect(removeBreakdownRows([...group, row('', '$5.00')], { lineSubtotal: subtotal('$100.00') }).removed).toEqual([]);
  });

  it('ignores an unlabeled or unreadable subtotal and falls back to the amount due', () => {
    const lines = [...group];
    expect(removeBreakdownRows(lines, { lineSubtotal: { label: ' ', amount: '$100.00' }, amountDue: '$100.00' }).removed).toHaveLength(2);
    expect(removeBreakdownRows(lines, { lineSubtotal: subtotal('n/a') }).removed).toEqual([]);
  });
});

describe('applyPrintedTaxCharges judged from the printed subtotal', () => {
  const row = (description: string, totalPrice: string) => ({ description, quantity: null, unitCost: null, totalPrice, hasDiscount: false });
  // SUPIN-477266 shape: lines overshoot the printed subtotal, so the line total cannot say what tax is missing.
  const sibling = {
    amountDue: '$134,979.27',
    lines: [row('Seats', '$194,364.00')],
    tax: '$6,331.12',
    taxLabel: 'TX STATE TAX - TEXAS (6.25% on $101,297.76)',
    taxCleared: false,
    lineSubtotal: { label: 'Subtotal', amount: '$126,622.20' },
    charges: [{ label: 'TX CITY TAX - FRISCO (2% on $101,297.76)', amount: '$2,025.95' }],
  };

  it('adds the city tax when the printed subtotal, tax, and city tax equal the amount due', () => {
    const applied = applyPrintedTaxCharges(sibling);

    expect(applied.taxAmount).toBe('8357.07');
    expect(applied.taxCleared).toBe(false);
    expect(applied.message).toBe(
      'Added "TX CITY TAX - FRISCO (2% on $101,297.76)" $2,025.95 to header Tax_Amount so the printed "Subtotal" $126,622.20, freight, and tax equal the amount due. The invoice lines did not match that subtotal and are checked separately.'
    );
    expect(applied.breakdown).toBe('"TX STATE TAX - TEXAS (6.25% on $101,297.76)" $6,331.12 + "TX CITY TAX - FRISCO (2% on $101,297.76)" $2,025.95');
  });

  it('adds state, county, and city tax rows together', () => {
    const applied = applyPrintedTaxCharges({
      ...sibling,
      amountDue: '$1,100.00',
      lines: [row('Service', '$2,000.00')],
      lineSubtotal: { label: 'Subtotal', amount: '$1,000.00' },
      tax: '$60.00',
      charges: [{ label: 'County Tax', amount: '$25.00' }, { label: 'City Tax', amount: '$15.00' }],
    });
    expect(applied.taxAmount).toBe('100.00');
  });

  it('counts printed freight in the subtotal check', () => {
    const applied = applyPrintedTaxCharges({ ...sibling, freight: '$100.00', amountDue: '$135,079.27' });
    expect(applied.taxAmount).toBe('8357.07');
  });

  it.each([
    ['no printed subtotal', { lineSubtotal: null }],
    ['an unlabeled subtotal', { lineSubtotal: { label: '', amount: '$126,622.20' } }],
    ['a subtotal that with the taxes is not the amount due', { lineSubtotal: { label: 'Subtotal', amount: '$126,000.00' } }],
    ['a printed deposit, payment, or balance', { settlementPrinted: true }],
    ['a withheld charge', { chargeWithheld: true }],
    ['a tax row that restates the header tax', { charges: [{ label: 'TX STATE TAX - TEXAS (6.25% on $101,297.76)', amount: '$6,331.12' }] }],
    ['a rate with no amount', { charges: [{ label: 'City Tax 2%', amount: '' }] }],
    ['a row that is not tax', { charges: [{ label: 'Service Charge', amount: '$2,025.95' }] }],
  ])('leaves tax alone with %s', (_name, overrides) => {
    const applied = applyPrintedTaxCharges({ ...sibling, ...overrides });
    expect(applied.taxAmount).toBe('$6,331.12');
    expect(applied.message).toBeUndefined();
  });

  it('keeps the original wording when the lines themselves explain the gap', () => {
    const applied = applyPrintedTaxCharges({
      ...sibling,
      amountDue: '$169.28',
      lines: [row('Usage', '$158.79')],
      tax: '$7.94',
      taxLabel: 'TX STATE TAX - TEXAS',
      lineSubtotal: { label: 'Total excluding tax', amount: '$158.79' },
      charges: [supin477265CityTax],
    });
    expect(applied.taxAmount).toBe('10.49');
    expect(applied.message).toBe('Added "TX CITY TAX - FRISCO (2% on $127.03)" $2.55 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });
});

describe('reinterpretSinglePriceLinesForCharges with a tax-inclusive price and two printed tax rows', () => {
  const row = { description: 'Hosting', quantity: 1, unitCost: '$169.28', totalPrice: '$169.28', hasDiscount: false };
  const context = {
    amountDue: '$169.28',
    tax: '$7.94',
    taxLabel: 'TX STATE TAX',
    lineSubtotal: { label: 'Total excluding tax', amount: '$158.79' },
    printedTaxCharges: [supin477265CityTax],
    freightCleared: false,
    taxCleared: false,
    summaryChargesPlaceable: true,
  };

  it('sets the line to the printed subtotal when it plus both taxes is the amount due', () => {
    const result = reinterpretSinglePriceLinesForCharges([row], context);
    expect(result.lines[0].totalPrice).toBe('$158.79');
    expect(result.note).toContain('and $10.49 of tax');
  });

  it('leaves the line alone when the two taxes do not close the gap', () => {
    const result = reinterpretSinglePriceLinesForCharges([row], { ...context, printedTaxCharges: [{ label: 'City Tax', amount: '$1.00' }] });
    expect(result.lines).toEqual([row]);
  });
});

describe('deriveTaxFromPrintedRate', () => {
  const none: { taxAmount?: string; taxCleared: boolean } = { taxAmount: undefined, taxCleared: false };
  const row = (totalPrice: string, description = 'Catering') => ({ description, quantity: null, unitCost: null, totalPrice, hasDiscount: null });
  // A $100.00 line at 5% with the amount due that adds $5.00 of tax.
  const simple = { rate: '5%', amountDue: '$105.00', lines: [row('100.00')] };
  const derive = (overrides: Partial<Parameters<typeof deriveTaxFromPrintedRate>[1]> = {}, applied = none) =>
    deriveTaxFromPrintedRate(applied, { ...simple, ...overrides });

  it('books the tax the amount due leaves after the lines, within a cent or two of the printed rate', () => {
    const derived = deriveTaxFromPrintedRate(none, {
      rate: supin477515Header.extractedTaxRate,
      amountDue: supin477515Header.extractedAmountDue,
      lines: supin477515Rows,
      summaryCharges: supin477515Header.extractedSummaryCharges,
    });

    expect(derived).toEqual({
      taxAmount: supin477515Tax,
      taxCleared: false,
      message: `${supin477515Detail}, so lines, freight, and tax equal the amount due.`,
      breakdown: supin477515Detail,
      computedFromRate: true,
    });
    const reconciled = reconcileSubmittedCharges(supin477515Rows, { amountDue: supin477515Header.extractedAmountDue, tax: derived.taxAmount });
    expect(reconciled.unreconciled).toBeUndefined();
  });

  it('leaves the amount check to report the gap when the rate does not explain it', () => {
    const wrongRate = deriveTaxFromPrintedRate(none, {
      rate: '7.5%',
      amountDue: supin477515Header.extractedAmountDue,
      lines: supin477515Rows,
    });
    const roundedRate = deriveTaxFromPrintedRate(none, {
      rate: '7.875%',
      amountDue: supin477515Header.extractedAmountDue,
      lines: supin477515Rows,
    });

    expect(wrongRate).toEqual(none);
    expect(roundedRate).toEqual(none);
  });

  it('accepts a difference of two cents and rejects three', () => {
    expect(derive({ amountDue: '$105.02' }).taxAmount).toBe('5.02');
    expect(derive({ amountDue: '$104.98' }).taxAmount).toBe('4.98');
    expect(derive({ amountDue: '$105.03' })).toEqual(none);
    expect(derive({ amountDue: '$104.97' })).toEqual(none);
  });

  it('counts header freight in the pre-tax subtotal', () => {
    const derived = derive({ lines: [row('100.00')], freight: '$20.00', amountDue: '$126.00' });

    expect(derived.taxAmount).toBe('6.00');
    expect(derived.breakdown).toBe('Sales tax $6.00 computed from printed rate 5% on $120.00 pre-tax subtotal');
    expect(derive({ lines: [row('100.00')], freight: '$20.00', amountDue: '$125.00' })).toEqual(none);
  });

  it('counts a discount printed only in the totals block in the pre-tax subtotal', () => {
    const derived = derive({
      rate: '10%',
      lines: [row('1000.00')],
      amountDue: '$990.00',
      summaryCharges: [{ label: 'Merchandise Discount', amount: '-$100.00' }],
    });

    expect(derived.taxAmount).toBe('90.00');
    expect(derived.breakdown).toBe('Sales tax $90.00 computed from printed rate 10% on $900.00 pre-tax subtotal');
  });

  it('counts a fee printed only in the totals block in the pre-tax subtotal', () => {
    const derived = derive({ lines: [row('100.00')], amountDue: '$126.00', summaryCharges: [{ label: 'Decoration', amount: '$20.00' }] });

    expect(derived.taxAmount).toBe('6.00');
  });

  it('does nothing when both readings of the totals block would pass the rate check', () => {
    const ambiguous = derive({
      rate: '10%',
      lines: [row('100.00')],
      amountDue: '$110.00',
      summaryCharges: [{ label: 'Decoration', amount: '$0.01' }],
    });

    expect(ambiguous).toEqual(none);
  });

  it('keeps a printed tax amount and never replaces it with the rate', () => {
    const read = { taxAmount: '$4.00', taxCleared: false, message: 'Added "County Tax" $1.00 to header Tax_Amount so lines, freight, and tax equal the amount due.' };

    expect(derive({}, read)).toBe(read);
  });

  it('does nothing after a printed zero or a cleared payroll tax', () => {
    const cleared = { taxAmount: undefined, taxCleared: true };

    expect(derive({}, cleared)).toBe(cleared);
  });

  it.each([
    ['no rate', { rate: null }],
    ['an empty rate', { rate: '' }],
    ['a rate without a percent sign', { rate: '5' }],
    ['a zero rate', { rate: '0%' }],
    ['a rate above the sales tax range', { rate: '45%' }],
    ['more than one rate', { rate: '5% state, 2% city' }],
    ['no amount due', { amountDue: null }],
    ['an amount due that is not above the lines', { amountDue: '$100.00' }],
    ['no lines', { lines: [] }],
    ['a withheld charge', { chargeWithheld: true }],
    ['a printed deposit, payment, or balance', { settlementPrinted: true }],
    ['payroll tax moved onto the lines', { payrollTaxPlaced: true }],
    ['another printed tax row', { taxCharges: [{ label: 'EnvChg Tax', amount: '$1.00' }] }],
  ])('does nothing with %s', (_name, overrides) => {
    expect(derive(overrides)).toEqual(none);
  });

  it('does nothing on a payroll recharge invoice, where header tax is not sales or use tax', () => {
    const lines = payrollRechargeSiblingRows;
    const derived = deriveTaxFromPrintedRate(none, { rate: '5%', amountDue: '$5,145.00', lines });

    expect(derived).toEqual(none);
  });

  it('reads the rate out of the printed rate text', () => {
    expect(derive({ rate: 'Tax Rate 5.0%' }).taxAmount).toBe('5.00');
  });

  it('keeps an unlabeled printed zero tax, which normalization does not mark as cleared', () => {
    const zero = { taxAmount: '0.00', taxCleared: false };

    expect(derive({}, zero)).toBe(zero);
  });

  it.each(['.5%', '7,5%', '112.5%', '1.5.5%'])('does not read the rate from "%s", which has a stray digit, dot, or comma before it', rate => {
    expect(derive({ rate }).computedFromRate).toBeUndefined();
  });

  it('reads a rate with a leading text and a space before the percent sign', () => {
    expect(derive({ rate: 'TAX (5 %)' }).taxAmount).toBe('5.00');
  });
});

describe('applyPrintedLineDiscounts', () => {
  const input = {
    lineSubtotal: acmeHeader.extractedLineSubtotal,
    amountDue: acmeHeader.extractedAmountDue,
    tax: acmeHeader.extractedTaxAmount,
    taxLabel: acmeHeader.extractedTaxLabel,
    printedTaxCharges: [acmeCityTax],
  };
  const totals = (lines: Array<{ totalPrice?: string | null }>) => lines.map(line => line.totalPrice);

  it('books list-priced rows at their discounted amounts when that makes them equal the printed subtotal', () => {
    const result = applyPrintedLineDiscounts(acmeListRows, input);

    expect(totals(result.lines)).toEqual(['800.00', '$0.00', '225.00', '$200.00']);
    expect(result.lines[0]).toMatchObject({ quantity: 10, unitCost: '$100.00', hasDiscount: true, lineDiscount: '20%' });
    expect(result.note).toBe(
      'Booked 2 rows at the discounted amount the invoice prints a discount on, not the list price: list $1,250.00 less discounts $225.00 is $1,025.00. '
      + 'With them the lines total $1,225.00, which equals the printed "Subtotal" $1,225.00.'
    );
  });

  it('reads a discount printed as an amount, with a minus sign or in parentheses', () => {
    const result = applyPrintedLineDiscounts(acmeListRowsWithAmounts, input);

    expect(totals(result.lines)).toEqual(['800.00', '$0.00', '225.00', '$200.00']);
  });

  it.each([
    ['a discount phrase', 'Discount: -$200.00', ['800.00', '$0.00', '225.00', '$200.00']],
    ['the word percent', '20 percent off', ['800.00', '$0.00', '225.00', '$200.00']],
    ['an amount with no currency symbol', 'Discount: -200.00', ['800.00', '$0.00', '225.00', '$200.00']],
    ['a bare amount in parentheses', '(200.00)', ['800.00', '$0.00', '225.00', '$200.00']],
  ])('reads %s on the first row', (_name, printed, expected) => {
    const rows = acmeListRows.map((row, index) => (index === 2 ? { ...row, lineDiscount: '10%' } : index === 0 ? { ...row, lineDiscount: printed } : row));

    expect(totals(applyPrintedLineDiscounts(rows, input).lines)).toEqual(expected);
  });

  it.each([
    ['prose around the amount', 'special pricing -$200.00 subject to renewal'],
    ['an amount and a percentage together', '20% off (-$200.00)'],
    ['an unbalanced parenthesis', '($200.00'],
    ['two amounts', 'list $1,000.00 less $200.00'],
    ['a trailing plus sign', '+$200.00 off'],
    ['a second number in the text', 'Discount 3 of -200.00'],
  ])('leaves every row as read for %s', (_name, printed) => {
    const rows = acmeListRows.map((row, index) => (index === 0 ? { ...row, lineDiscount: printed } : row));

    expect(applyPrintedLineDiscounts(rows, input).lines).toBe(rows);
  });

  it('keeps a $0.00 row and a row with no discount exactly as read', () => {
    const result = applyPrintedLineDiscounts(acmeListRows, input);

    expect(result.lines[1]).toBe(acmeListRows[1]);
    expect(result.lines[3]).toBe(acmeListRows[3]);
  });

  it('leaves rows that already carry the discounted amount alone', () => {
    const result = applyPrintedLineDiscounts(acmeNetRows, input);

    expect(result.lines).toBe(acmeNetRows);
    expect(result.note).toBeUndefined();
  });

  it('falls back to the amount due less freight, tax, and every printed tax row without a printed subtotal', () => {
    const result = applyPrintedLineDiscounts(acmeListRows, { ...input, lineSubtotal: null });

    expect(totals(result.lines)).toEqual(['800.00', '$0.00', '225.00', '$200.00']);
    expect(result.note).toContain('equals the amount due less freight and tax, $1,225.00');
  });

  it('changes nothing when the netted rows do not reach the printed subtotal, so the amount check still flags it', () => {
    const result = applyPrintedLineDiscounts(acmeListRows, { ...input, lineSubtotal: { label: 'Subtotal', amount: '$1,300.00' }, amountDue: '$1,401.06' });

    expect(result.lines).toBe(acmeListRows);
    expect(result.note).toBeUndefined();
  });

  it('changes nothing when a row prints a discount the code cannot read', () => {
    const rows = acmeListRows.map((line, index) => (index === 0 ? { ...line, lineDiscount: 'volume pricing' } : line));

    expect(applyPrintedLineDiscounts(rows, input).lines).toBe(rows);
  });

  it('changes nothing when OCR gave no discount for the rows', () => {
    const rows = acmeListRows.map(line => ({ ...line, lineDiscount: '' }));

    expect(applyPrintedLineDiscounts(rows, input).lines).toBe(rows);
  });

  it('changes nothing when the row total is not quantity times unit price, so it already is a net amount', () => {
    const rows = acmeListRows.map((line, index) => (index === 0 ? { ...line, totalPrice: '$900.00' } : line));

    expect(applyPrintedLineDiscounts(rows, input).lines).toBe(rows);
  });

  it('changes nothing when the lines as read already equal the printed subtotal', () => {
    const listSubtotal = { label: 'Subtotal', amount: '$1,450.00' };

    expect(applyPrintedLineDiscounts(acmeListRows, { ...input, lineSubtotal: listSubtotal, amountDue: '$1,551.06' }).lines).toBe(acmeListRows);
  });

  it('changes nothing when a deposit, payment, or retainage is printed', () => {
    expect(applyPrintedLineDiscounts(acmeListRows, { ...input, settlementPrinted: true }).lines).toBe(acmeListRows);
  });

  it('does not net the progress percents on pay application rows, with or without the retainage read', () => {
    const settlementPrinted = hasPrintedSettlement({
      extractedPartialPayment: null,
      extractedPriorPayments: null,
      extractedRetainage: payAppNoContractSumRetainage,
      emailBalanceDue: null,
    });
    expect(settlementPrinted).toBe(true);
    const input = { amountDue: payAppNoContractSumHeader.extractedAmountDue };

    expect(applyPrintedLineDiscounts(payAppNoContractSumRows, { ...input, settlementPrinted }).lines).toBe(payAppNoContractSumRows);
    expect(applyPrintedLineDiscounts(payAppNoContractSumRows, input).lines).toBe(payAppNoContractSumRows);
  });

  it('rounds a percentage discount to the cent, half up', () => {
    const rows = [
      { description: 'Widgets', quantity: 3, unitCost: '$3.35', totalPrice: '$10.05', hasDiscount: true, lineDiscount: '10%' },
      { description: 'Gadgets', quantity: 1, unitCost: '$5.00', totalPrice: '$5.00', hasDiscount: false },
    ];
    const result = applyPrintedLineDiscounts(rows, { lineSubtotal: { label: 'Subtotal', amount: '$14.05' } });

    expect(totals(result.lines)).toEqual(['9.05', '$5.00']);
    expect(result.note).toContain('Booked 1 row at the discounted amount');
    expect(result.note).toContain('With it the lines total $14.05');
  });

  it('does not net a discount printed only in the totals block, which stays a negative line', () => {
    const rows = [{ description: 'Mugs', quantity: 10, unitCost: '$5.00', totalPrice: '$50.00', hasDiscount: false, lineDiscount: '' }];
    const printed = { label: 'Merchandise Discount', amount: '-$5.00' };

    expect(applyPrintedLineDiscounts(rows, { lineSubtotal: { label: 'Subtotal', amount: '$45.00' } }).lines).toBe(rows);
    const placed = placeSummaryCharges({ charges: [printed], amountDue: '$45.00', lines: rows, freightCleared: true, taxCleared: true });
    expect(placed.lines.map(line => line.totalPrice)).toEqual(['-5.00']);
  });

  it('is the only missing piece on the SUPIN-477266 shape: netted rows, both tax rows, and the amount due reconcile', () => {
    const netted = applyPrintedLineDiscounts(acmeListRows, input).lines;
    const tax = applyPrintedTaxCharges({
      charges: [acmeCityTax],
      amountDue: acmeHeader.extractedAmountDue,
      lines: netted,
      tax: acmeHeader.extractedTaxAmount,
      taxLabel: acmeHeader.extractedTaxLabel,
      taxCleared: false,
      lineSubtotal: acmeHeader.extractedLineSubtotal,
    });

    expect(tax.taxAmount).toBe('101.06');
    const reconciled = reconcileSubmittedCharges(netted, { amountDue: acmeHeader.extractedAmountDue, tax: tax.taxAmount }, { removeDuplicates: false });
    expect(reconciled.unreconciled).toBeUndefined();
  });
});

// A fictional member statement: previous balance $800.00 + payments $0.00 + new charges $1,091.00 = balance due $1,891.00.
// The new charges are lines $1,000.00 + a membership sales tax of $60.00 + folio taxes of $31.00 that the printed "Subtotal" of $1,031.00 already holds.
describe('statement new charges with folio taxes', () => {
  const statementLines = [{ description: 'Dining and pro shop charges', quantity: null, unitCost: null, totalPrice: '1000.00', hasDiscount: false }];
  const folioTaxes = [
    { label: 'Membership Sales Tax', amount: '$60.00' },
    { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
    { label: 'Folio 100 - Local Tax 2%', amount: '$5.00' },
    { label: 'Folio 200 - Local Tax 2%', amount: '$10.00' },
    { label: 'Folio 200 - Sales Tax 6%', amount: '$11.00' },
  ];
  const statement = {
    amountDue: '$1,891.00',
    extractedStatementBalances: { previousBalance: '$800.00', newCharges: '$1,091.00' },
    extractedPriorPayments: [{ label: 'Payments', amount: '$0.00' }],
    extractedPartialPayment: null,
    extractedRetainage: null,
  };

  it('puts every printed tax row, repeats included, into header tax and closes the new-charges total', () => {
    const { extractedAmountDue, extractedPriorPayments } = applyStatementCurrentCharges({ ...statement, extractedAmountDue: statement.amountDue });
    expect(extractedAmountDue).toBe('$1,091.00');
    expect(extractedPriorPayments).toBeNull();

    const applied = applyPrintedTaxCharges({
      charges: folioTaxes,
      amountDue: extractedAmountDue,
      lines: statementLines,
      taxCleared: false,
      lineSubtotal: { label: 'Subtotal', amount: '$1,031.00' },
      settlementPrinted: false,
    });

    expect(applied.taxAmount).toBe('91.00');
    expect(applied.message).toBe(
      'Added 5 printed tax rows totaling $91.00 to header Tax_Amount so lines, freight, and tax equal the amount due. $31.00 of that is already inside the printed "Subtotal" $1,031.00, which is why the lines come to less than that subtotal.'
    );
    expect(reconcileSubmittedCharges(statementLines, { amountDue: extractedAmountDue, tax: applied.taxAmount }).unreconciled).toBeUndefined();
  });

  it('keeps the one-per-label-and-amount reading when it already closes the gap', () => {
    const applied = applyPrintedTaxCharges({
      charges: [{ label: 'City Tax', amount: '$10.00' }, { label: 'City Tax', amount: '$10.00' }],
      amountDue: '$1,010.00',
      lines: statementLines,
      taxCleared: false,
    });

    expect(applied.taxAmount).toBe('10.00');
  });

  it('counts repeated rows together with a printed refund when the signed total is exactly the gap', () => {
    const applied = applyPrintedTaxCharges({
      charges: [{ label: 'City Tax', amount: '$10.00' }, { label: 'City Tax', amount: '$10.00' }, { label: 'State Tax Refund', amount: '-$5.00' }],
      amountDue: '$1,015.00',
      lines: statementLines,
      taxCleared: false,
    });

    expect(applied.taxAmount).toBe('15.00');
  });

  it('never counts repeats unless every printed row is exactly the gap', () => {
    const applied = applyPrintedTaxCharges({
      charges: folioTaxes,
      amountDue: '$1,090.00',
      lines: statementLines,
      taxCleared: false,
    });

    expect(applied.taxAmount).toBeUndefined();
    expect(applied.message).toBeUndefined();
  });

  it('lists a few tax rows by label and amount', () => {
    const applied = applyPrintedTaxCharges({
      charges: folioTaxes.slice(0, 1),
      amountDue: '$1,060.00',
      lines: statementLines,
      taxCleared: false,
    });

    expect(applied.message).toBe('Added "Membership Sales Tax" $60.00 to header Tax_Amount so lines, freight, and tax equal the amount due.');
  });
});

describe('tieBalanceCharges (fictional final event bill)', () => {
  const rows = [{ description: 'Banquet', quantity: 1, unitCost: '$10,000.00', totalPrice: '$10,000.00', hasDiscount: null }];
  const tie = (overrides: Partial<Parameters<typeof tieBalanceCharges>[0]> = {}) => tieBalanceCharges({
    summaryCharges: [{ label: 'Administratve Fee', amount: '$1,500.00' }],
    otherCharges: [{ label: 'Mixed Bev Tax', amount: '$200.00' }],
    lines: rows,
    taxLabel: 'Sales Tax',
    headerTaxCents: 80000,
    freightCents: 0,
    needCents: 170000,
    ...overrides,
  });

  it('ties the fee and the mixed beverage tax together, and never counts the main tax again', () => {
    const result = tie();
    expect(result.status).toBe('tied');
    if (result.status === 'tied') {
      expect(result.reading.chargeCents).toBe(150000);
      expect(result.reading.extraTaxCents).toBe(20000);
      expect(result.reading.taxRows).toEqual([{ label: 'Mixed Bev Tax', cents: 20000 }]);
    }
  });

  it('does not tie when a printed charge is left out of the need', () => {
    expect(tie({ needCents: 150000 }).status).toBe('none');
  });

  it('skips a row that restates the main tax', () => {
    const result = tie({ otherCharges: [{ label: 'Sales Tax', amount: '$800.00' }, { label: 'Mixed Bev Tax', amount: '$200.00' }] });
    expect(result.status).toBe('tied');
  });

  it('never ties a payroll Taxes row on a payroll invoice or any bare payroll tax row', () => {
    const payroll = [{ description: 'Wages', quantity: null, unitCost: null, totalPrice: '$4,000.00', hasDiscount: null }, { description: '401K', quantity: null, unitCost: null, totalPrice: '$200.00', hasDiscount: null }];
    const result = tie({ lines: payroll, summaryCharges: null, otherCharges: [{ label: 'Taxes', amount: '$500.00' }], needCents: 50000 });
    expect(result.status).toBe('none');
  });
});

describe('planSummaryTieOut (fictional staging invoice with an unitemized summary amount)', () => {
  const lines = [...acmeStagingLaborRows, ...acmeStagingEquipmentRows];
  const input = {
    categories: acmeStagingCategories,
    charges: [acmeStagingDiscount],
    amountDue: acmeStagingHeader.extractedAmountDue,
    lines,
    freight: acmeStagingHeader.extractedFreightAmount,
    tax: acmeStagingHeader.extractedTaxAmount,
    freightCleared: false,
    taxCleared: false,
  };

  it('places the printed discount, leaves the unitemized amount off, and names it for AP', () => {
    const plan = planSummaryTieOut(input);

    expect(plan?.lines).toEqual([{ description: 'Discount', quantity: null, unitCost: null, totalPrice: '-1500.00', hasDiscount: true }]);
    expect(plan?.unitemized?.cents).toBe(140000);
    expect(plan?.unitemized?.note).toBe(
      'The supplier\'s summary bills Labor $9,800.00 and Equipment $7,000.00 ($16,800.00), but the rows printed on the invoice add up to $15,400.00, '
      + 'so $1,400.00 is not itemized on any row. That amount was not added as a line. '
      + 'The rows add up to Labor $9,800.00 exactly, so the difference is likely in Equipment. '
      + 'Confirm the $1,400.00 with the supplier before approving.'
    );
    expect(plan?.message).toBe(
      'Added "Discount" -$1,500.00 from the invoice totals as an invoice line.'
    );
  });

  it('flags the unitemized amount without any line when the summary ties out with no totals-block rows', () => {
    const plan = planSummaryTieOut({ ...input, charges: null, amountDue: '$18,100.00' });

    expect(plan?.lines).toEqual([]);
    expect(plan?.message).toBeUndefined();
    expect(plan?.unitemized?.cents).toBe(140000);
  });

  it('does nothing without categories, with one category, or when the categories do not tie to the amount due', () => {
    expect(planSummaryTieOut({ ...input, categories: null })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, categories: [acmeStagingCategories[0]] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, categories: [acmeStagingCategories[0], { label: 'Equipment', amount: '$7,100.00' }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, amountDue: '$16,650.00' })).toBeUndefined();
  });

  it('does nothing when the rows already cover the summary', () => {
    const covered = [...lines, { description: 'Additional Equipment', quantity: 1, unitCost: '$1,400.00', totalPrice: '$1,400.00', hasDiscount: false, tableNumber: 2 }];

    expect(planSummaryTieOut({ ...input, lines: covered })).toBeUndefined();
  });

  it('does nothing when a totals-block row has no amount or looks like an applied credit', () => {
    expect(planSummaryTieOut({ ...input, charges: [acmeStagingDiscount, { label: 'Late Fee', amount: null }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, charges: [acmeStagingDiscount, { label: 'Credit Memo', amount: '$50.00' }] })).toBeUndefined();
  });

  it('does nothing when a category carries a sign or a percent, or a line has no amount', () => {
    expect(planSummaryTieOut({ ...input, categories: [acmeStagingCategories[0], { label: 'Equipment', amount: '-$7,000.00' }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, categories: [acmeStagingCategories[0], { label: 'Equipment', amount: '40%' }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, lines: [...lines, { description: 'Misc', quantity: null, unitCost: null, totalPrice: null }] })).toBeUndefined();
  });

  it('does nothing when a category is repeated or a freight or tax row is also among the lines', () => {
    expect(planSummaryTieOut({ ...input, categories: [...acmeStagingCategories, { label: ' equipment ', amount: '$7,000.00' }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, lines: [...lines, { description: 'Freight', quantity: null, unitCost: null, totalPrice: '$400.00', hasDiscount: false, tableNumber: 2 }] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, lines: [...lines, { description: 'Sales Tax', quantity: null, unitCost: null, totalPrice: '$900.00', hasDiscount: false, tableNumber: 2 }] })).toBeUndefined();
  });

  it('does nothing when a row prints no extended amount or a credit row is already among the lines', () => {
    const blank = { description: 'Project Coordinator', quantity: 2, unitCost: '$500.00', totalPrice: '', hasDiscount: false, tableNumber: 1 };
    const credit = { description: 'Discount', quantity: null, unitCost: null, totalPrice: '-$1,500.00', hasDiscount: true, tableNumber: 1 };
    expect(planSummaryTieOut({ ...input, lines: [...lines, blank] })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, charges: [], lines: [...lines, credit] })).toBeUndefined();
  });

  it('skips a zero-valued category instead of rejecting the set, and does not name a category from rows with no table', () => {
    const plan = planSummaryTieOut({
      ...input,
      categories: [...acmeStagingCategories, { label: 'Rentals', amount: '$0.00' }],
      lines: lines.map(line => ({ ...line, tableNumber: null })),
    });

    expect(plan?.unitemized?.cents).toBe(140000);
    expect(plan?.unitemized?.note).not.toContain('exactly');
  });

  it('does nothing when a row already carries a discount that the totals-block discount may include', () => {
    const discounted = lines.map((line, index) => (index === 0 ? { ...line, lineDiscount: '10%' } : line));
    const flagged = lines.map((line, index) => (index === 0 ? { ...line, hasDiscount: true } : line));

    expect(planSummaryTieOut({ ...input, lines: discounted })).toBeUndefined();
    expect(planSummaryTieOut({ ...input, lines: flagged })).toBeUndefined();
    for (const zero of ['0%', '$0.00', '-']) {
      expect(planSummaryTieOut({ ...input, lines: lines.map((line, index) => (index === 0 ? { ...line, lineDiscount: zero } : line)) })?.unitemized?.cents).toBe(140000);
    }
  });

  it('removes a totals row that repeats a category only once the categories are accepted', () => {
    const repeat = { label: ' EQUIPMENT ', amount: '$ 7000' };
    expect(planSummaryTieOut({ ...input, charges: [acmeStagingDiscount, repeat] })?.lines.map(line => line.description)).toEqual(['Discount']);
    // An unusable category (here an estimate) leaves the plan undefined, and the totals rows stay untouched for the exact-gap rule.
    expect(planSummaryTieOut({ ...input, categories: [acmeStagingCategories[0], { label: 'Equipment', amount: '$7,000.00 (estimate)' }], charges: [acmeStagingDiscount, repeat] })).toBeUndefined();
  });

  it('ignores summary rows that are not categories and does not name a category when no table ties to one', () => {
    const plan = planSummaryTieOut({
      ...input,
      categories: [...acmeStagingCategories, { label: 'Freight', amount: '$400.00' }, { label: 'Sub Total', amount: '$16,800.00' }],
      lines: lines.map(line => ({ ...line, tableNumber: 1 })),
    });

    expect(plan?.unitemized?.cents).toBe(140000);
    expect(plan?.unitemized?.note).not.toContain('exactly');
  });
});

describe('totals credits on a bill with quantity-only rows and one priced row (fictional Harbor & Pike bill)', () => {
  const base = { charges: [harborPikeDiscount], amountDue: harborPikeHeader.extractedAmountDue, freightCleared: false, taxCleared: false };
  const discountLine = { description: 'Less Negotiated Discount', quantity: null, unitCost: null, totalPrice: '-184.00', hasDiscount: true };

  describe('placeSummaryCharges', () => {
    it('places the discount although three rows print hours and no price', () => {
      const placed = placeSummaryCharges({ ...base, lines: harborPikeRows });

      expect(placed.lines).toEqual([discountLine]);
      expect(placed.message).toBe('Added "Less Negotiated Discount" -$184.00 from the invoice totals as an invoice line so lines, freight, and tax equal the amount due.');
    });

    it('places the same discount when the bill prints only the priced row', () => {
      expect(placeSummaryCharges({ ...base, lines: [harborPikeTimekeeper] }).lines).toEqual([discountLine]);
    });

    it('needs one priced row beside the quantity-only rows', () => {
      expect(placeSummaryCharges({ ...base, lines: harborPikeTimeEntries })).toEqual({ lines: [] });
    });

    it('still adds nothing when a row prints a price that cannot be read, or has no quantity and no price', () => {
      const unreadable = { ...harborPikeTimeEntries[0], totalPrice: 'Included' };
      expect(placeSummaryCharges({ ...base, lines: [unreadable, harborPikeTimekeeper] })).toEqual({ lines: [] });
      const bare = { ...harborPikeTimeEntries[0], quantity: null };
      expect(placeSummaryCharges({ ...base, lines: [bare, harborPikeTimekeeper] })).toEqual({ lines: [] });
    });

    it('does not read a row whose price is only whitespace as quantity-only, as the callers keep such a row as a line', () => {
      const blank = { ...harborPikeTimeEntries[0], totalPrice: ' ' };
      expect(quantityOnlyRowCount([blank, harborPikeTimekeeper])).toBe(0);
      expect(quantityOnlyRowCount(harborPikeRows)).toBe(3);
      expect(placeSummaryCharges({ ...base, lines: [blank, harborPikeTimekeeper] })).toEqual({ lines: [] });
    });

    it('adds nothing when the discount does not close the gap exactly', () => {
      const placed = placeSummaryCharges({ ...base, amountDue: '$1,650.00', lines: harborPikeRows });

      expect(placed.lines).toEqual([]);
      expect(placed.reviewNote).toContain('does not explain');
    });
  });

  describe('netSummaryCreditsIntoSingleLine', () => {
    const placedFor = (lines: typeof harborPikeRows, overrides: Partial<Parameters<typeof placeSummaryCharges>[0]> = {}) =>
      placeSummaryCharges({ ...base, lines, ...overrides });

    it('takes the discount off the only priced row and keeps the hours rows and the unit price', () => {
      const netted = netSummaryCreditsIntoSingleLine(placedFor(harborPikeRows), harborPikeRows);

      expect(netted?.lines).toEqual([
        ...harborPikeTimeEntries,
        { ...harborPikeTimekeeper, totalPrice: '1656.00', hasDiscount: true },
      ]);
      expect(netted?.placed).toEqual({
        lines: [],
        netted: {
          description: 'Marlowe, A. - Partner',
          listCents: 184000,
          netCents: 165600,
          credits: [{ label: 'Less Negotiated Discount', cents: 18400 }],
        },
      });
    });

    it('nets several credits into the one row when together they close the gap', () => {
      const charges = [harborPikeDiscount, { label: 'Less Early Pay', amount: '($16.00)' }];
      const placed = placeSummaryCharges({ ...base, amountDue: '$1,640.00', charges, lines: harborPikeRows });
      const netted = netSummaryCreditsIntoSingleLine(placed, harborPikeRows);

      expect(netted?.lines.at(-1)).toMatchObject({ totalPrice: '1640.00', hasDiscount: true });
      expect(netted?.placed.netted).toMatchObject({
        netCents: 164000,
        credits: [{ label: 'Less Negotiated Discount', cents: 18400 }, { label: 'Less Early Pay', cents: 1600 }],
      });
    });

    it('does not mutate the rows it was given', () => {
      const rows = harborPikeRows.map(row => ({ ...row }));
      netSummaryCreditsIntoSingleLine(placedFor(rows), rows);

      expect(rows).toEqual(harborPikeRows);
    });

    it('keeps the separate negative line when two rows are priced', () => {
      const second = { ...harborPikeTimekeeper, description: 'Pike, B. - Associate', quantity: 1, unitCost: '$500.00', totalPrice: '$500.00' };
      const lines = [...harborPikeRows, second];
      const placed = placeSummaryCharges({ ...base, amountDue: '$2,156.00', lines });

      expect(placed.lines).toEqual([discountLine]);
      expect(netSummaryCreditsIntoSingleLine(placed, lines)).toBeUndefined();
    });

    it('keeps the separate lines when a fee is placed beside the credit', () => {
      const charges = [{ label: 'Filing Fee', amount: '$25.00' }, harborPikeDiscount];
      const placed = placeSummaryCharges({ ...base, amountDue: '$1,681.00', charges, lines: harborPikeRows });

      expect(placed.lines.map(line => line.totalPrice)).toEqual(['25.00', '-184.00']);
      expect(netSummaryCreditsIntoSingleLine(placed, harborPikeRows)).toBeUndefined();
    });

    it('keeps the separate line when the net would not stay above zero', () => {
      const placed = { lines: [{ ...discountLine, totalPrice: '-1840.00' }] };

      expect(netSummaryCreditsIntoSingleLine(placed, harborPikeRows)).toBeUndefined();
      expect(netSummaryCreditsIntoSingleLine({ lines: [{ ...discountLine, totalPrice: '-2000.00' }] }, harborPikeRows)).toBeUndefined();
    });

    it('keeps the separate line when the only priced row is a freight row', () => {
      const freight = { description: 'Shipping and Handling', quantity: null, unitCost: null, totalPrice: '$100.00', hasDiscount: null };
      const placed = { lines: [{ ...discountLine, totalPrice: '-10.00' }] };

      expect(netSummaryCreditsIntoSingleLine(placed, [freight])).toBeUndefined();
    });

    it('leaves a supplier-summary tie-out, a placed charge, and a row with an unreadable price alone', () => {
      expect(netSummaryCreditsIntoSingleLine({ lines: [discountLine], unitemized: { cents: 100, note: 'x' } }, [harborPikeTimekeeper])).toBeUndefined();
      expect(netSummaryCreditsIntoSingleLine({ lines: [discountLine], equalsClause: 'so the rows equal the amount due' }, [harborPikeTimekeeper])).toBeUndefined();
      expect(netSummaryCreditsIntoSingleLine({ lines: [{ ...discountLine, totalPrice: '25.00', hasDiscount: null }] }, [harborPikeTimekeeper])).toBeUndefined();
      expect(netSummaryCreditsIntoSingleLine({ lines: [discountLine] }, [{ ...harborPikeTimeEntries[0], totalPrice: 'Included' }, harborPikeTimekeeper])).toBeUndefined();
      expect(netSummaryCreditsIntoSingleLine({ lines: [] }, [harborPikeTimekeeper])).toBeUndefined();
    });

    it('does not net an applied credit or credit memo: those are never placed', () => {
      const charges = [{ label: 'Less Credit Memo 4411', amount: '($184.00)' }];
      const placed = placeSummaryCharges({ ...base, charges, lines: harborPikeRows });

      expect(placed.lines).toEqual([]);
      expect(placed.reviewNote).toContain('looks like an applied credit');
      expect(netSummaryCreditsIntoSingleLine(placed, harborPikeRows)).toBeUndefined();
    });
  });

  describe('settlePlacedSummaryLines for a netted credit', () => {
    const netted = netSummaryCreditsIntoSingleLine(placeSummaryCharges({ ...base, lines: harborPikeRows }), harborPikeRows)!.placed;
    const candidates = [...harborPikeTimeEntries, { ...harborPikeTimekeeper, totalPrice: '1656.00', hasDiscount: true }];
    const feeLine = (extendedAmount: number, overrides: Partial<FinalInvoiceLine> = {}): FinalInvoiceLine => ({
      lineOrder: 1, description: 'Marlowe, A. - Partner', quantity: 0, unitCost: 0, extendedAmount, costCenterId: 'CC-Legal', purchaseOrderLineId: 'POL-1', ...overrides,
    });
    const arithmetic = '"Marlowe, A. - Partner" $1,840.00 less "Less Negotiated Discount" $184.00 from the invoice totals is $1,656.00';

    it('says one line was booked at the net amount, and keeps its PO link and coding', () => {
      const line = feeLine(1656);
      const settled = settlePlacedSummaryLines([line], netted, candidates);

      expect(settled.lines).toEqual([line]);
      expect(settled.message).toBe(`Booked one line at the net amount: ${arithmetic}, so lines, freight, and tax equal the amount due.`);
      expect(settled.reviewNote).toBeUndefined();
    });

    it('says the net amount is split when email budgets turn the line into several lines that total it', () => {
      const settled = settlePlacedSummaryLines([feeLine(1000), feeLine(656, { lineOrder: 2, costCenterId: 'CC-Other' })], netted, candidates);

      expect(settled.message).toBe(`Booked the net amount, submitted as 2 lines that total it: ${arithmetic}, so lines, freight, and tax equal the amount due.`);
    });

    it('does not claim the net amount when the submitted lines total something else', () => {
      const settled = settlePlacedSummaryLines([feeLine(1840)], netted, candidates);

      expect(settled.message).toBeUndefined();
      expect(settled.reviewNote).toBe(`${arithmetic}, and it was netted into the line before line coding, but the submitted lines total $1,840.00. Check the lines before approving.`);
    });

    it('does not claim the net amount when a submitted line has no amount', () => {
      const settled = settlePlacedSummaryLines([feeLine(1656, { extendedAmount: undefined, unitCost: undefined })], netted, candidates);

      expect(settled.message).toBeUndefined();
      expect(settled.reviewNote).toContain('the submitted lines do not show it');
    });
  });
});
