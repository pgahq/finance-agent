import { foldPerRowServiceCharges, type PerRowChargeInput } from '../lib/per_row_charges.js';

// A fictional house-account statement: each row prints its own service/gratuity and tax amounts.
function statementInput(overrides: Partial<PerRowChargeInput> = {}): PerRowChargeInput {
  return {
    lines: [
      { description: '5001 - Welcome Dinner', totalPrice: '1,000.00', tableNumber: 1 },
      { description: '5002 - Golf Shop', totalPrice: '500.00', tableNumber: 1 },
      { description: '5003 - Banquet Room', totalPrice: '200.00', tableNumber: 1 },
    ],
    summaryCharges: [
      { label: '5001 - SVC/GRAT', amount: '180.00' },
      { label: '5003 - Service Charge', amount: '36.00' },
    ],
    otherCharges: [
      { label: '5001 - TAX', amount: '70.00' },
      { label: '5002 - TAX', amount: '30.00' },
    ],
    amountDue: '$2,016.00',
    freight: null,
    tax: null,
    ...overrides,
  };
}

describe('foldPerRowServiceCharges', () => {
  it('adds each row Service/Gratuity amount to its row and leaves the per-row tax for the tax placement', () => {
    const folded = foldPerRowServiceCharges(statementInput());

    expect(folded?.lines.map((line) => line.totalPrice)).toEqual(['1180.00', '500.00', '236.00']);
    expect(folded?.summaryCharges).toBeNull();
    expect(folded?.note).toContain('2 rows, $216.00 in total');
    expect(folded?.note).toContain('printed per-row tax ($100.00 in total) was left for the invoice tax checks');
  });

  it('keeps summary rows that are not service charges', () => {
    const folded = foldPerRowServiceCharges(statementInput({
      summaryCharges: [
        { label: '5001 - SVC/GRAT', amount: '180.00' },
        { label: '5003 - Service Charge', amount: '36.00' },
        { label: 'Paper statement fee', amount: '0.00' },
      ],
    }));

    expect(folded?.summaryCharges).toEqual([{ label: 'Paper statement fee', amount: '0.00' }]);
  });

  it('folds when the service amounts alone close the gap and no tax is printed', () => {
    const folded = foldPerRowServiceCharges(statementInput({ otherCharges: [], amountDue: '$1,916.00' }));

    expect(folded?.lines.map((line) => line.totalPrice)).toEqual(['1180.00', '500.00', '236.00']);
    expect(folded?.note).not.toContain('per-row tax');
  });

  it('leaves everything alone when the amounts do not close the gap to the cent', () => {
    expect(foldPerRowServiceCharges(statementInput({ amountDue: '$2,020.00' }))).toBeUndefined();
  });

  it('ignores a service charge that matches no row', () => {
    expect(foldPerRowServiceCharges(statementInput({ summaryCharges: [{ label: '9999 - SVC/GRAT', amount: '216.00' }] }))).toBeUndefined();
  });

  it('ignores rows that repeat a key, because the charge cannot be tied to one of them', () => {
    const input = statementInput();
    input.lines = [...(input.lines ?? []), { description: '5001 - Welcome Dinner (second page)', totalPrice: '0.00', tableNumber: 1 }];

    expect(foldPerRowServiceCharges(input)).toBeUndefined();
  });

  it('does nothing for a bill whose rows carry quantities and unit costs', () => {
    const input = statementInput();
    input.lines = (input.lines ?? []).map((line) => ({ ...line, quantity: 2, unitCost: '500.00' }));

    expect(foldPerRowServiceCharges(input)).toBeUndefined();
  });

  it('does nothing without a service-like label', () => {
    expect(foldPerRowServiceCharges(statementInput({ summaryCharges: [{ label: '5001 - Decoration', amount: '216.00' }] }))).toBeUndefined();
  });

  it('does not count a non-tax fee toward the gap, so the note never says it was booked as tax', () => {
    const input = statementInput({
      otherCharges: [{ label: '5001 - TAX', amount: '70.00' }, { label: 'Insurance fee', amount: '30.00' }],
    });

    expect(foldPerRowServiceCharges(input)).toBeUndefined();
  });

  it('does not fold when a non-tax summary row with an amount is left over', () => {
    const input = statementInput({
      summaryCharges: [
        { label: '5001 - SVC/GRAT', amount: '180.00' },
        { label: '5003 - Service Charge', amount: '36.00' },
        { label: 'Insurance fee', amount: '30.00' },
      ],
      otherCharges: [{ label: '5001 - TAX', amount: '70.00' }],
      amountDue: '$2,016.00',
    });

    expect(foldPerRowServiceCharges(input)).toBeUndefined();
  });
});
