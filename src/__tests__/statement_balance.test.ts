import {
  applyStatementCurrentCharges,
  earlierInvoiceWindow,
  formatStatementNotes,
  lookupPriorInvoices,
  statementAmountDueNote,
  statementCarryForwardNote,
  statementLookupFor,
  statementNotesFor,
  type StatementBalanceInput,
  type StatementCarryForward,
} from '../lib/statement_balance.js';

// Fictional bills: a member statement, a phone bill, and a utility bill, all laid out as previous balance + payments + new charges.
const memberStatement: StatementBalanceInput = {
  extractedAmountDue: '$1,891.00',
  extractedStatementBalances: { previousBalance: '$800.00', newCharges: '$1,091.00' },
  extractedPriorPayments: [{ label: 'Payments', amount: '$0.00' }],
  extractedPartialPayment: null,
  extractedRetainage: null,
};

const phoneBill: StatementBalanceInput = {
  extractedAmountDue: '$129.10',
  extractedStatementBalances: { previousBalance: '$142.50', newCharges: '$86.60' },
  extractedPriorPayments: [{ label: 'Payment Received', amount: '($100.00)' }],
  extractedPartialPayment: null,
  extractedRetainage: null,
};

const utilityBill: StatementBalanceInput = {
  extractedAmountDue: '$238.15',
  extractedStatementBalances: { previousBalance: '$118.40', newCharges: '$119.75' },
  extractedPriorPayments: null,
  extractedPartialPayment: null,
  extractedRetainage: null,
};

describe('applyStatementCurrentCharges', () => {
  it('books only the new charges when the previous balance and a $0.00 payment row are printed', () => {
    const applied = applyStatementCurrentCharges(memberStatement);

    expect(applied.extractedAmountDue).toBe('$1,091.00');
    expect(applied.extractedPriorPayments).toBeNull();
    expect(applied.extractedStatementCarryForward).toEqual({
      previousBalance: '$800.00',
      previousBalanceCents: 80000,
      payments: '$0.00',
      paymentsCents: 0,
      newCharges: '$1,091.00',
      newChargesCents: 109100,
      printedBalanceDue: '$1,891.00',
    });
  });

  it('books only the new charges on a phone bill whose payment covers part of the previous balance', () => {
    const applied = applyStatementCurrentCharges(phoneBill);

    expect(applied.extractedAmountDue).toBe('$86.60');
    expect(applied.extractedStatementCarryForward).toMatchObject({ previousBalanceCents: 14250, paymentsCents: 10000, payments: '$100.00' });
  });

  it('books only the new charges on a utility bill with no payment row', () => {
    const applied = applyStatementCurrentCharges(utilityBill);

    expect(applied.extractedAmountDue).toBe('$119.75');
    expect(applied.extractedStatementCarryForward).toMatchObject({ payments: null, paymentsCents: 0 });
  });

  it('leaves an overpayment or credit alone', () => {
    const overpaid: StatementBalanceInput = {
      extractedAmountDue: '$20.00',
      extractedStatementBalances: { previousBalance: '$100.00', newCharges: '$70.00' },
      extractedPriorPayments: [{ label: 'Payment', amount: '$150.00' }],
      extractedPartialPayment: null,
      extractedRetainage: null,
    };

    expect(applyStatementCurrentCharges(overpaid)).toBe(overpaid);
  });

  it('leaves a bill alone when the payments match the previous balance, because the balance due is already the new charges', () => {
    const settled: StatementBalanceInput = {
      extractedAmountDue: '$86.60',
      extractedStatementBalances: { previousBalance: '$142.50', newCharges: '$86.60' },
      extractedPriorPayments: [{ label: 'Payment Received', amount: '$142.50' }],
      extractedPartialPayment: null,
      extractedRetainage: null,
    };

    expect(applyStatementCurrentCharges(settled)).toBe(settled);
  });

  it('leaves a bill alone when the printed figures do not add up to the balance due', () => {
    const offByACent: StatementBalanceInput = { ...phoneBill, extractedAmountDue: '$129.11' };

    expect(applyStatementCurrentCharges(offByACent)).toBe(offByACent);
  });

  it('leaves a bill alone when a payment amount is unreadable', () => {
    const unreadable: StatementBalanceInput = { ...phoneBill, extractedPriorPayments: [{ label: 'Payment Received', amount: 'see attached' }] };

    expect(applyStatementCurrentCharges(unreadable)).toBe(unreadable);
  });

  it('leaves a bill alone when only one of the two figures is printed', () => {
    const noBalances: StatementBalanceInput = { ...phoneBill, extractedStatementBalances: null };

    expect(applyStatementCurrentCharges(noBalances)).toBe(noBalances);
  });

  it('leaves a deposit invoice and a pay application alone', () => {
    const deposit: StatementBalanceInput = { ...memberStatement, extractedPartialPayment: { label: 'Deposit', percent: '50%', amount: '$500.00' } };
    const payApplication: StatementBalanceInput = { ...memberStatement, extractedRetainage: { label: 'Retainage Held', amount: '$50.00' } };

    expect(applyStatementCurrentCharges(deposit)).toBe(deposit);
    expect(applyStatementCurrentCharges(payApplication)).toBe(payApplication);
  });

  it('does not depend on any supplier or label wording', () => {
    const relabeled: StatementBalanceInput = {
      ...phoneBill,
      extractedPriorPayments: [{ label: 'Remittance posted', amount: '$100.00' }],
    };

    expect(applyStatementCurrentCharges(relabeled).extractedAmountDue).toBe('$86.60');
  });
});

describe('statementCarryForwardNote', () => {
  const carry = applyStatementCurrentCharges(memberStatement).extractedStatementCarryForward as StatementCarryForward;

  it('names the earlier invoice as a lead to confirm, and drops the ask-supplier sentence, when one with that total is found', () => {
    const note = statementCarryForwardNote(carry, { status: 'found', invoiceNumbers: ['SUPIN-100001'] });

    expect(note).toBe(
      'The document prints a previous balance of $800.00 but the payments shown ($0.00) do not cover it ($800.00 short), so the previous balance was left off as prior-period charges and only the $1,091.00 of new charges was booked. The printed balance due of $1,891.00 includes that previous balance. SUPIN-100001 from this supplier has the same total ($800.00) and is probably the bill for that period; confirm it covers the previous balance.'
    );
    expect(note).not.toContain('Ask the supplier');
    expect(note).not.toContain('already in Workday');
  });

  it('asks AP to request the missing statement when no earlier invoice has that total', () => {
    const note = statementCarryForwardNote(carry, { status: 'none' });

    expect(note).toContain('No earlier invoice from this supplier with a total of $800.00 was found in Workday');
    expect(note).toContain('Ask the supplier for the missing statement or bill for that period.');
  });

  it('asks AP to request the missing statement when Workday was not searched', () => {
    const note = statementCarryForwardNote(carry, { status: 'not_checked' });

    expect(note).toContain('Workday was not searched for an earlier invoice');
    expect(note).toContain('Ask the supplier for the missing statement or bill for that period.');
  });

  it('lists several matching invoices without claiming one', () => {
    const note = statementCarryForwardNote(carry, { status: 'found', invoiceNumbers: ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'] });

    expect(note).toContain('each have a total of $800.00: A-1, A-2, A-3, and 2 more. Confirm which one, if any, covers the previous balance.');
  });

  it('names the supplier first matched when a repair retry saved the invoice under the default supplier', () => {
    const found = statementCarryForwardNote(carry, { status: 'found', invoiceNumbers: ['SUPIN-100001'] }, { supplierChanged: true });
    const none = statementCarryForwardNote(carry, { status: 'none' }, { supplierChanged: true });

    expect(found).toContain('SUPIN-100001 from the supplier first matched (this invoice was saved under the default supplier) has the same total');
    expect(none).toContain('No earlier invoice from the supplier first matched (this invoice was saved under the default supplier)');
  });

  it('says no payment is shown when the bill prints no payment row', () => {
    const utility = applyStatementCurrentCharges(utilityBill).extractedStatementCarryForward as StatementCarryForward;

    expect(statementCarryForwardNote(utility, { status: 'none' })).toContain('and no payment is shown against it');
  });

  it('prefixes the Workday notes and annotates the Slack amount due', () => {
    expect(formatStatementNotes('x')).toBe('\n\nPrevious balance: x');
    expect(formatStatementNotes(undefined)).toBe('');
    expect(statementAmountDueNote(carry)).toBe('new charges only, $800.00 previous balance left off');
  });
});

describe('lookupPriorInvoices', () => {
  const carry = applyStatementCurrentCharges(memberStatement).extractedStatementCarryForward as StatementCarryForward;

  it('searches the supplier for the previous balance in cents', async () => {
    const find = jest.fn().mockResolvedValue(['SUPIN-100001', 'SUPIN-100001']);

    await expect(lookupPriorInvoices(carry, { supplierWID: 'supplier-1', defaultSupplierWID: 'default', find })).resolves.toEqual({
      status: 'found',
      invoiceNumbers: ['SUPIN-100001'],
    });
    expect(find).toHaveBeenCalledWith('supplier-1', 80000);
  });

  it('reports none when the search finds nothing', async () => {
    await expect(lookupPriorInvoices(carry, { supplierWID: 'supplier-1', find: async () => [] })).resolves.toEqual({ status: 'none' });
  });

  it('does not search the default supplier or an unresolved supplier', async () => {
    const find = jest.fn();

    await expect(lookupPriorInvoices(carry, { supplierWID: 'default', defaultSupplierWID: 'default', find })).resolves.toEqual({ status: 'not_checked' });
    await expect(lookupPriorInvoices(carry, { supplierWID: undefined, find })).resolves.toEqual({ status: 'not_checked' });
    expect(find).not.toHaveBeenCalled();
  });

  it('gives up after the time budget so a slow Workday cannot push the invoice past the Lambda timeout', async () => {
    jest.useFakeTimers();
    try {
      const find = jest.fn().mockReturnValue(new Promise(() => undefined));
      const lookup = lookupPriorInvoices(carry, { supplierWID: 'supplier-1', find, timeoutMs: 5_000 });

      await jest.advanceTimersByTimeAsync(5_000);

      await expect(lookup).resolves.toEqual({ status: 'not_checked' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('clears the timer when the search finishes first', async () => {
    jest.useFakeTimers();
    try {
      await lookupPriorInvoices(carry, { supplierWID: 'supplier-1', find: async () => ['SUPIN-1'] });

      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never blocks the invoice when Workday fails', async () => {
    const find = jest.fn().mockRejectedValue(new Error('SOAP fault'));

    await expect(lookupPriorInvoices(carry, { supplierWID: 'supplier-1', find })).resolves.toEqual({ status: 'not_checked' });
  });
});

describe('statementLookupFor and statementNotesFor', () => {
  it('search and note nothing for a bill that carried no balance forward', async () => {
    const find = jest.fn();

    await expect(statementLookupFor(undefined, { supplierWID: 's', find })).resolves.toBeUndefined();
    await expect(statementLookupFor(null, { supplierWID: 's', find })).resolves.toBeUndefined();
    expect(find).not.toHaveBeenCalled();
    expect(statementNotesFor(null, undefined)).toBe('');
    expect(statementNotesFor(undefined, { status: 'none' })).toBe('');
  });

  it('builds the note block from the lookup result', async () => {
    const carry = applyStatementCurrentCharges(phoneBill).extractedStatementCarryForward as StatementCarryForward;
    const lookup = await statementLookupFor(carry, { supplierWID: 's', find: async () => [] });
    const notes = statementNotesFor(carry, lookup);

    expect(notes.startsWith('\n\nPrevious balance: The document prints a previous balance of $142.50')).toBe(true);
    expect(notes).toContain('($42.50 short)');
    expect(notes).toContain('Ask the supplier for the missing statement or bill for that period.');
  });
});

describe('earlierInvoiceWindow', () => {
  it('reaches five months before the invoice date', () => {
    expect(earlierInvoiceWindow('2026-11-01')).toEqual({ onOrAfter: '2026-06-04', onOrBefore: '2026-11-01' });
  });

  it('falls back to today when the date is missing or unreadable', () => {
    const now = new Date('2026-12-01T12:00:00Z');

    expect(earlierInvoiceWindow(undefined, now).onOrBefore).toBe('2026-12-01');
    expect(earlierInvoiceWindow('not a date', now).onOrBefore).toBe('2026-12-01');
  });
});
