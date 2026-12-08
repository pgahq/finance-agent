import {
  creditAdjustmentNote,
  creditAdjustmentSlackLine,
  detectCreditMemo,
  findOriginalInvoiceCandidates,
  resolveOriginalInvoice,
  toCreditAdjustmentLines,
} from '../lib/credit_memo.js';
import { creditMemoOriginal } from './fixtures/credit_memo.js';

const creditLine = { lineOrder: 1, description: 'Credit for overbilled circuit', quantity: 1, unitCost: -1250, extendedAmount: -1250 };

describe('detectCreditMemo', () => {
  it('detects a credit memo from the document title', () => {
    expect(detectCreditMemo({ fileNames: ['Credit Memo CM-20417.pdf'], extractedAmountDue: '$1,250.00', lines: [], extractedLineCount: 1 }))
      .toEqual({ isCreditMemo: true, basis: 'title' });
    expect(detectCreditMemo({ fileNames: ['lakeside_credit_note.pdf'], extractedAmountDue: null, lines: [], extractedLineCount: 0 }).isCreditMemo).toBe(true);
  });

  it('does not trust a credit title when another file in the cluster is titled like an invoice', () => {
    const lines = [{ quantity: 1, unitCost: 10, extendedAmount: 10 }];
    expect(detectCreditMemo({ fileNames: ['Credit Memo.pdf', 'Invoice 9.pdf'], extractedAmountDue: '$10.00', lines, extractedLineCount: 1 }).isCreditMemo).toBe(false);
    expect(detectCreditMemo({ fileNames: ['INV-1042.pdf', 'Credit Memo.pdf'], extractedAmountDue: '$10.00', lines, extractedLineCount: 1 }).isCreditMemo).toBe(false);
  });

  it('keeps a credit title when the rest of the cluster is backup', () => {
    const lines = [{ quantity: 1, unitCost: 10, extendedAmount: 10 }];
    expect(detectCreditMemo({ fileNames: ['Credit Memo.pdf', 'W-9.pdf', 'Credit Memo page 2.pdf'], extractedAmountDue: '$10.00', lines, extractedLineCount: 1 }).isCreditMemo).toBe(true);
  });

  it('detects a negative amount due whose lines agree', () => {
    expect(detectCreditMemo({ fileNames: ['scan.pdf'], extractedAmountDue: '-$1,250.00', lines: [creditLine], extractedLineCount: 1 }))
      .toEqual({ isCreditMemo: true, basis: 'negative_total' });
    expect(detectCreditMemo({ fileNames: ['scan.pdf'], extractedAmountDue: '($1,250.00)', lines: [], extractedLineCount: 0 }).isCreditMemo).toBe(true);
  });

  it('keeps an invoice an invoice when a stray minus does not agree with its lines', () => {
    const lines = [{ quantity: 1, unitCost: 400, extendedAmount: 400 }, { quantity: 1, unitCost: -25, extendedAmount: -25 }];
    expect(detectCreditMemo({ fileNames: ['invoice.pdf'], extractedAmountDue: '-$375.00', lines, extractedLineCount: 2 }).isCreditMemo).toBe(false);
  });

  it('keeps an invoice with a discount line an invoice', () => {
    const lines = [{ quantity: 1, unitCost: 400, extendedAmount: 400 }, { quantity: 1, unitCost: -25, extendedAmount: -25 }];
    expect(detectCreditMemo({ fileNames: ['invoice.pdf'], extractedAmountDue: '$375.00', lines, extractedLineCount: 2 }).isCreditMemo).toBe(false);
  });

  it('does not flag a missing amount due', () => {
    expect(detectCreditMemo({ fileNames: ['invoice.pdf'], extractedAmountDue: null, lines: [], extractedLineCount: 0 }).isCreditMemo).toBe(false);
  });
});

describe('toCreditAdjustmentLines', () => {
  it('flips lines printed as credits to positive amounts and marks them as credit lines', () => {
    const [line] = toCreditAdjustmentLines([creditLine]);
    expect(line).toMatchObject({ quantity: 1, unitCost: 1250, extendedAmount: 1250, creditAdjustmentLine: true });
  });

  it('keeps lines already printed positive', () => {
    const [line] = toCreditAdjustmentLines([{ ...creditLine, unitCost: 1250, extendedAmount: 1250 }]);
    expect(line).toMatchObject({ unitCost: 1250, extendedAmount: 1250, creditAdjustmentLine: true });
  });

  it('sets the extended amount of a credit printed as quantity times price with no line total', () => {
    const [positive] = toCreditAdjustmentLines([{ lineOrder: 1, description: 'Credit', quantity: 2, unitCost: 25 }]);
    expect(positive).toMatchObject({ quantity: 2, unitCost: 25, extendedAmount: 50, creditAdjustmentLine: true });
    const [negative] = toCreditAdjustmentLines([{ lineOrder: 1, description: 'Credit', quantity: -2, unitCost: 25 }]);
    expect(negative).toMatchObject({ extendedAmount: 50 });
    const [priced] = toCreditAdjustmentLines([{ lineOrder: 1, description: 'Credit', quantity: 2, unitCost: -25 }]);
    expect(priced).toMatchObject({ quantity: 2, unitCost: 25, extendedAmount: 50 });
  });

  it('does not produce negative zero', () => {
    const [line] = toCreditAdjustmentLines([{ ...creditLine, unitCost: 0, extendedAmount: 0 }, creditLine]);
    expect(Object.is(line.extendedAmount, -0)).toBe(false);
  });
});

describe('findOriginalInvoiceCandidates', () => {
  it('reads a SUPIN named in the AP note about the adjustment', () => {
    expect(findOriginalInvoiceCandidates(['This credit memo will be an invoice adjustment against SUPIN-400001.']))
      .toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
  });

  it('ignores a SUPIN mentioned only for coding', () => {
    expect(findOriginalInvoiceCandidates(['Please code this like SUPIN-400002, same cost center and worktags.'])).toEqual([]);
  });

  it('reads the supplier invoice number a credit memo says it credits', () => {
    expect(findOriginalInvoiceCandidates(['Credit for invoice LNS-90210 dated 2026-10-02'], ['CM-20417']))
      .toEqual([{ kind: 'supplier_number', value: 'LNS-90210' }]);
  });

  it('reads the supplier statement that a credit was for an invoice, but not an offer to apply it elsewhere', () => {
    const thread = 'Hello, this credit was for invoice LNS-90210, but that was paid. We can apply it to invoice LNS-90999 or to the December invoice.';
    expect(findOriginalInvoiceCandidates([thread], ['CM-20417'])).toEqual([{ kind: 'supplier_number', value: 'LNS-90210' }]);
  });

  it('counts a SUPIN with no credit word beside it only in AP notes', () => {
    expect(findOriginalInvoiceCandidates(['SUPIN-400003'])).toEqual([]);
    expect(findOriginalInvoiceCandidates(['SUPIN-400003'], [], { anySupin: true })).toEqual([{ kind: 'supin', value: 'SUPIN-400003' }]);
  });

  it('never counts a SUPIN in a coding request, even in AP notes', () => {
    expect(findOriginalInvoiceCandidates(['Use the same coding as SUPIN-400003'], [], { anySupin: true })).toEqual([]);
  });

  it('does not name an original from a remark about another request or from an offer', () => {
    expect(findOriginalInvoiceCandidates(['SUPIN-400002 is unrelated to this request.'], [], { anySupin: true })).toEqual([]);
    expect(findOriginalInvoiceCandidates(['We can apply this credit to SUPIN-400002.'])).toEqual([]);
    expect(findOriginalInvoiceCandidates(['We could apply it against SUPIN-400002.'], [], { anySupin: true })).toEqual([]);
    expect(findOriginalInvoiceCandidates(['Happy to apply it to invoice 88466 or the next one.'])).toEqual([]);
  });

  it('reads only the id the sentence names as the original, never one it rules out', () => {
    expect(findOriginalInvoiceCandidates(['SUPIN-400002 is not the original invoice.'], [], { anySupin: true })).toEqual([]);
    expect(findOriginalInvoiceCandidates(['This is not the original invoice SUPIN-400002.'])).toEqual([]);
    expect(findOriginalInvoiceCandidates(['This is not the original invoice 88466.'])).toEqual([]);
    expect(findOriginalInvoiceCandidates(['The original is SUPIN-400001, not SUPIN-400002.']))
      .toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
    expect(findOriginalInvoiceCandidates(['SUPIN-400001 is the original invoice, see also SUPIN-400002.']))
      .toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
  });

  it('counts an AP line that is only the SUPIN, and prose that names it as the original', () => {
    expect(findOriginalInvoiceCandidates(['Please book this.\nSUPIN-400001'], [], { anySupin: true })).toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
    expect(findOriginalInvoiceCandidates(['SUPIN-400001.'], [], { anySupin: true })).toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
    expect(findOriginalInvoiceCandidates(['Adjustment against SUPIN-400001.'])).toEqual([{ kind: 'supin', value: 'SUPIN-400001' }]);
    expect(findOriginalInvoiceCandidates(['SUPIN-400001'])).toEqual([]);
  });

  it('keeps a period inside a supplier invoice number and rejects a number it cannot read in full', () => {
    expect(findOriginalInvoiceCandidates(['Original invoice INV-123.4'])).toEqual([{ kind: 'supplier_number', value: 'INV-123.4' }]);
    expect(findOriginalInvoiceCandidates(['This is the credit for invoice INV-123.'])).toEqual([{ kind: 'supplier_number', value: 'INV-123' }]);
    expect(findOriginalInvoiceCandidates([`Original invoice ${'A1'.repeat(25)}`])).toEqual([]);
  });

  it('drops the credit memo own SUPIN from the candidates', () => {
    expect(findOriginalInvoiceCandidates(['Adjustment against SUPIN-400003'], ['SUPIN-400003'])).toEqual([]);
  });

  it('drops the credit memo own number and values without a digit', () => {
    expect(findOriginalInvoiceCandidates(['Original invoice CM-20417', 'Applies to invoice number pending'], ['CM-20417'])).toEqual([]);
  });

  it('returns nothing when no original is named', () => {
    expect(findOriginalInvoiceCandidates(['Please process this credit.', null, undefined])).toEqual([]);
  });

  it('does not list the same candidate twice', () => {
    expect(findOriginalInvoiceCandidates(['Adjustment against SUPIN-400001', 'Credit against supin-400001'])).toHaveLength(1);
  });
});

describe('resolveOriginalInvoice', () => {
  const supin = { kind: 'supin' as const, value: 'SUPIN-400001' };
  const number = { kind: 'supplier_number' as const, value: 'LNS-90210' };

  it('links one exact match', async () => {
    const lookup = jest.fn().mockResolvedValue({ status: 'found', original: creditMemoOriginal });
    expect(await resolveOriginalInvoice([supin], lookup)).toEqual({ status: 'linked', original: creditMemoOriginal });
  });

  it('links when two references name the same invoice', async () => {
    const lookup = jest.fn().mockResolvedValue({ status: 'found', original: creditMemoOriginal });
    expect(await resolveOriginalInvoice([supin, number], lookup)).toMatchObject({ status: 'linked' });
  });

  it('does not link when the references name different invoices', async () => {
    const lookup = jest.fn()
      .mockResolvedValueOnce({ status: 'found', original: creditMemoOriginal })
      .mockResolvedValueOnce({ status: 'found', original: { ...creditMemoOriginal, workdayId: 'b'.repeat(32), invoiceNumber: 'SUPIN-400002' } });
    const result = await resolveOriginalInvoice([supin, number], lookup);
    expect(result).toMatchObject({ status: 'unlinked' });
    expect((result as { reason: string }).reason).toContain('SUPIN-400001, SUPIN-400002');
  });

  it('does not link a partial match', async () => {
    const lookup = jest.fn()
      .mockResolvedValueOnce({ status: 'found', original: creditMemoOriginal })
      .mockResolvedValueOnce({ status: 'not_found' });
    expect(await resolveOriginalInvoice([supin, number], lookup)).toMatchObject({ status: 'unlinked' });
  });

  it.each([
    ['not_found', 'was not found in Workday for this supplier'],
    ['ambiguous', 'matches more than one invoice in Workday'],
    ['other_supplier', 'is on a different supplier in Workday'],
    ['error', 'the Workday lookup for SUPIN-400001 failed'],
    ['incomplete', 'did not finish, so a second invoice with that number could not be ruled out'],
  ])('leaves the credit unlinked on %s', async (status, reason) => {
    const result = await resolveOriginalInvoice([supin], jest.fn().mockResolvedValue({ status }));
    expect(result).toMatchObject({ status: 'unlinked' });
    expect((result as { reason: string }).reason).toContain(reason);
  });

  it('leaves the credit unlinked, without a lookup, when nothing is named or too much is', async () => {
    const lookup = jest.fn();
    expect(await resolveOriginalInvoice([], lookup)).toMatchObject({ status: 'unlinked', reason: expect.stringContaining('do not name an original invoice') });
    const many = ['A-1111', 'B-2222', 'C-3333', 'D-4444'].map(value => ({ kind: 'supplier_number' as const, value }));
    expect(await resolveOriginalInvoice(many, lookup)).toMatchObject({ status: 'unlinked' });
    expect(lookup).not.toHaveBeenCalled();
  });
});

describe('credit adjustment wording', () => {
  it('names the original in the note and the Slack line', () => {
    expect(creditAdjustmentNote({ original: creditMemoOriginal })).toContain('Adjusts SUPIN-400001 (supplier invoice number LNS-90210).');
    expect(creditAdjustmentSlackLine({ original: creditMemoOriginal })).toBe('Entered as a credit adjustment against SUPIN-400001 (supplier invoice number LNS-90210).');
  });

  it('says no original was linked, and why', () => {
    const outcome = { unlinkedReason: 'the credit memo and the conversation do not name an original invoice' };
    expect(creditAdjustmentNote(outcome)).toContain('No original invoice was linked: the credit memo and the conversation do not name an original invoice.');
    expect(creditAdjustmentSlackLine(outcome)).toContain('No original invoice was linked');
  });
});
