jest.mock('@pga/logger', () => ({ debug: jest.fn() }));
jest.mock('../lib/database.js', () => ({
  findDocumentsContainingWords: jest.fn(),
  findSuppliersByNameWord: jest.fn(),
}));

import { findDocumentsContainingWords } from '../lib/database.js';
import { decideReimbursement, reimbursementNote, reimbursementSlackLines, type ReimbursementPacket } from '../lib/reimbursement_packet.js';

// Runs the real payee lookup (supplier_match + po_supplier name rules) against a small fictional supplier cache.
// Only the SQL is replaced: the stand-in below keeps a document when it contains every word, like the real
// `content ILIKE ALL(...)` query, so what the lookup does with the candidates is the real code.
const findDocuments = findDocumentsContainingWords as jest.Mock;

const supplier = (workdayId: string, name: string, supplierId: string, alternateNames: string[] = []) => ({
  workday_id: workdayId,
  content: [`Company Name: ${name}`, `Supplier ID: ${supplierId}`, ...(alternateNames.length ? [`Alternate Names: ${alternateNames.join(', ')}`] : []), 'Status: Active'].join('\n'),
  metadata: { supplierName: name, supplierId, alternateNames },
});

const CACHE = [
  supplier('wid-jordan', 'JORDAN P REYES', 'S-100001'),
  supplier('wid-jordan-llc', 'REYES EVENT PRODUCTIONS LLC', 'S-100002', ['Jordan Reyes Productions']),
  supplier('wid-avery', 'AVERY LINDQVIST', 'S-100003'),
  supplier('wid-avery-hotel', 'LINDQVIST HOTEL GROUP INC', 'S-100004'),
  supplier('wid-sam-1', 'SAM OKAFOR', 'S-100005'),
  supplier('wid-sam-2', 'SAMUEL OKAFOR', 'S-100006'),
  supplier('wid-casey', 'CASEY M BRANDT', 'S-100007'),
  supplier('wid-casey-2', 'CASEY BRANDT PHOTOGRAPHY LLC', 'S-100008'),
  supplier('wid-courtyard', 'COURTYARD BY MARRIOTT NEW YORK', 'S-100009'),
  supplier('wid-quinn', 'QUINN MARLOWE HARTWELL', 'S-100020'),
  supplier('wid-hartwell-events', 'HARTWELL EVENT PRODUCTIONS LLC', 'S-100021'),
  supplier('wid-abc', 'ABC RENTALS', 'S-100026'),
  supplier('wid-default', 'GENERAL VENDOR (DEFAULT)', 'S-100010'),
];

const includesAllWords = (doc: { content: string }, words: string[]) =>
  words.every((word) => doc.content.toLowerCase().includes(word.replace(/[^a-z0-9]/gi, '').toLowerCase()));

const packet = (payeeName: string | null, payeeSupplierId: string | null = null): ReimbursementPacket => ({
  kind: 'reimbursement',
  confidence: 0.95,
  payeeName,
  payeeSupplierId,
  formAmountToPay: '$1,000.00',
  formAmountLabel: 'Amount to Pay',
  emailAmount: null,
  emailAmountIsCap: null,
  formDate: '11/02/2026',
  eventDatesText: null,
  expenseKind: 'hotel',
  purpose: 'Sample Marathon Team',
  formCoding: null,
  formFileName: null,
  evidence: ['Amount to Pay $1,000.00'],
});

const db = { query: jest.fn().mockResolvedValue([]) };

beforeEach(() => {
  jest.clearAllMocks();
  findDocuments.mockImplementation((_db: unknown, _type: string, words: string[]) =>
    Promise.resolve(CACHE.filter((doc) => includesAllWords(doc, words))));
});

const decide = (payeeName: string | null, emailContext?: { plainTextBody?: string }, payeeSupplierId: string | null = null) =>
  decideReimbursement(db as never, packet(payeeName, payeeSupplierId), { defaultSupplierWid: 'wid-default', emailContext });

describe('reimbursement payee lookup on a supplier cache', () => {
  it.each([
    ['the same name', 'JORDAN P REYES', 'wid-jordan'],
    ['a name without the middle initial', 'Jordan Reyes', 'wid-jordan'],
    ['a name in another case', 'jordan p. reyes', 'wid-jordan'],
    ['a person who shares a surname with a hotel group', 'Avery Lindqvist', 'wid-avery'],
    ['a person whose name is inside a longer business name', 'Casey Brandt', 'wid-casey'],
    ['a short first name that is the start of a longer one', 'Sam Okafor', 'wid-sam-1'],
    ['the longer first name when both spellings are cached', 'Samuel Okafor', 'wid-sam-2'],
  ])('books %s to that supplier', async (_label, printed, workdayId) => {
    const decision = await decide(printed);
    expect(decision).toMatchObject({ outcome: 'apply', reimbursement: { payee: { workdayId, matchedBy: 'name' } } });
  });

  it.each([
    ['a person the cache does not have', 'Riley Whitcombe'],
    ['a first name only', 'Jordan'],
    ['a nickname the cache does not have', 'Sammy Okafor'],
    ['the default supplier', 'General Vendor'],
  ])('sends %s to manual entry', async (_label, printed) => {
    const decision = await decide(printed);
    expect(decision.outcome).toBe('manual_entry');
  });

  it('sends a name that two cached suppliers carry to manual entry instead of guessing', async () => {
    CACHE.push(supplier('wid-jordan-2', 'JORDAN REYES', 'S-100011'));
    try {
      expect((await decide('Jordan Reyes')).outcome).toBe('manual_entry');
    } finally {
      CACHE.pop();
    }
  });

  it('books the Supplier ID an AP note names, instead of stopping on an ambiguous name, tagged as conversation-sourced', async () => {
    CACHE.push(supplier('wid-jordan-2', 'JORDAN REYES', 'S-100011'));
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-jordan-2', metadata: { supplierId: 'S-100011', supplierName: 'JORDAN REYES' } }]);
    try {
      const decision = await decide('Jordan Reyes', { plainTextBody: 'AP note: this payee is Supplier ID S-100011, not the other Jordan Reyes record.' });
      expect(decision).toMatchObject({
        outcome: 'apply',
        reimbursement: { payee: { workdayId: 'wid-jordan-2', supplierId: 'S-100011', supplierName: 'JORDAN REYES', matchedBy: 'supplier_id_conversation' } },
      });
    } finally {
      CACHE.pop();
    }
  });

  it('still stops on an ambiguous name when the conversation names no Supplier ID', async () => {
    CACHE.push(supplier('wid-jordan-2', 'JORDAN REYES', 'S-100011'));
    try {
      const decision = await decide('Jordan Reyes', { plainTextBody: 'Please reimburse Jordan Reyes for the hotel.' });
      expect(decision.outcome).toBe('manual_entry');
    } finally {
      CACHE.pop();
    }
  });

  it('still books an unambiguous name match when the conversation happens to name an unrelated Supplier ID, and says so', async () => {
    // The hotel's own Supplier ID shows up in the thread (e.g. quoted from a folio), but the payee name alone
    // is unique in the cache, so the unrelated ID must not block the booking that would have happened anyway —
    // AP should still see that it was named and not used, so it does not look missed.
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-avery-hotel', metadata: { supplierId: 'S-100004', supplierName: 'LINDQVIST HOTEL GROUP INC' } }]);
    const decision = await decide('Avery Lindqvist', { plainTextBody: 'The hotel folio references Supplier ID S-100004 for billing.' });
    expect(decision).toMatchObject({
      outcome: 'apply',
      reimbursement: { payee: { workdayId: 'wid-avery', matchedBy: 'name', conversationIdMismatch: { supplierId: 'S-100004', supplierName: 'LINDQVIST HOTEL GROUP INC' } } },
    });
  });

  it('falls through to the ambiguous-name stop, not the mismatch wording, when the conversation names an unrelated ID, but still mentions the ID', async () => {
    CACHE.push(supplier('wid-jordan-2', 'JORDAN REYES', 'S-100011'));
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-avery-hotel', metadata: { supplierId: 'S-100004', supplierName: 'LINDQVIST HOTEL GROUP INC' } }]);
    try {
      const decision = await decide('Jordan Reyes', { plainTextBody: 'Use S-100004 for this payment.' });
      expect(decision).toMatchObject({
        outcome: 'manual_entry',
        manual: { reason: expect.stringMatching(/no single supplier in the cache matches.*S-100004.*LINDQVIST HOTEL GROUP INC.*not Jordan Reyes.*not used/) },
      });
    } finally {
      CACHE.pop();
    }
  });

  it('does not guess when the conversation names more than one Supplier ID', async () => {
    CACHE.push(supplier('wid-jordan-2', 'JORDAN REYES', 'S-100011'));
    try {
      const decision = await decide('Jordan Reyes', { plainTextBody: 'Use S-100011, or maybe S-100012 - please confirm which.' });
      expect(decision.outcome).toBe('manual_entry');
      expect(findDocuments).toHaveBeenCalled();
    } finally {
      CACHE.pop();
    }
  });

  it('sends a blank payee to manual entry', async () => {
    expect((await decide(null)).outcome).toBe('manual_entry');
    expect((await decide('  ')).outcome).toBe('manual_entry');
  });

  it('never returns the default supplier, even when its name is the payee name', async () => {
    const decision = await decide('General Vendor (Default)');
    expect(decision.outcome).toBe('manual_entry');
  });

  it('never returns the default supplier even when a conversation note names its Supplier ID', async () => {
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-default', metadata: { supplierId: 'S-100010', supplierName: 'GENERAL VENDOR (DEFAULT)' } }]);
    const decision = await decide('General Vendor (Default)', { plainTextBody: 'Use S-100010 for this one.' });
    expect(decision).toMatchObject({ outcome: 'manual_entry', manual: { reason: expect.stringContaining('default supplier') } });
  });
});

describe('reimbursement payee name with a credential or a middle name', () => {
  const quinnRow = { workday_id: 'wid-quinn', metadata: { supplierId: 'S-100020', supplierName: 'QUINN MARLOWE HARTWELL' } };

  it.each([
    ['a credential and no middle name', 'Quinn Hartwell, PGA'],
    ['a credential and a middle initial', 'Quinn M. Hartwell, PGA'],
    ['a credential with no comma', 'QUINN HARTWELL PGA'],
    ['the reversed order', 'Hartwell, Quinn'],
    ['the reversed order with a credential', 'Hartwell, Quinn M., PGA'],
  ])('books %s by name and says the spellings differ', async (_label, printed) => {
    const decision = await decide(printed);
    expect(decision).toMatchObject({
      outcome: 'apply',
      reimbursement: { payee: { workdayId: 'wid-quinn', supplierId: 'S-100020', matchedBy: 'name', nameDiffers: true } },
    });
    if (decision.outcome !== 'apply') throw new Error('expected apply');
    expect(reimbursementNote(decision.reimbursement)).toContain(`The name on the form (${printed}) differs from the Workday supplier name (QUINN MARLOWE HARTWELL)`);
    expect(reimbursementSlackLines(decision.reimbursement).join('\n')).toContain('only in parts that were ignored');
  });

  it('does not mention a difference when the strict rule already matched', async () => {
    const decision = await decide('Jordan Reyes');
    if (decision.outcome !== 'apply') throw new Error('expected apply');
    expect(decision.reimbursement.payee.nameDiffers).toBeUndefined();
    expect(reimbursementNote(decision.reimbursement)).not.toContain('only in parts that were ignored');
  });

  it.each([
    ['a different first name', 'Quincy Hartwell, PGA'],
    ['a different last name', 'Quinn Hartley, PGA'],
    ['a conflicting middle initial', 'Quinn R. Hartwell, PGA'],
    ['a credential that is not on the list', 'Quinn Hartwell, Director'],
    ['a business name that shares the first and last word', 'Hartwell Productions'],
  ])('sends %s to manual entry', async (_label, printed) => {
    expect((await decide(printed)).outcome).toBe('manual_entry');
  });

  it('stops as ambiguous when an exact name and a longer-middle-name supplier are both cached', async () => {
    CACHE.push(supplier('wid-quinn-exact', 'QUINN HARTWELL', 'S-100022'));
    try {
      expect((await decide('Quinn Hartwell, PGA')).outcome).toBe('manual_entry');
      expect((await decide('Quinn Hartwell')).outcome).toBe('manual_entry');
    } finally {
      CACHE.pop();
    }
  });

  it('stops as ambiguous when two suppliers carry different middle names', async () => {
    CACHE.push(supplier('wid-quinn-2', 'QUINN AVERY HARTWELL', 'S-100023'));
    try {
      expect((await decide('Quinn Hartwell, PGA')).outcome).toBe('manual_entry');
      expect((await decide('Quinn M. Hartwell, PGA')).outcome).toBe('apply');
    } finally {
      CACHE.pop();
    }
  });

  it('stops when the only matching supplier is the default supplier', async () => {
    const decision = await decideReimbursement(db as never, packet('Quinn Hartwell, PGA'), { defaultSupplierWid: 'wid-quinn' });
    expect(decision.outcome).toBe('manual_entry');
  });

  it('finds a supplier through an alternate name', async () => {
    CACHE.push(supplier('wid-alt', 'HARTWELL Q M', 'S-100025', ['Quinn Reed Hartwell']));
    CACHE.splice(CACHE.findIndex((doc) => doc.workday_id === 'wid-quinn'), 1);
    try {
      expect(await decide('Quinn Hartwell, PGA')).toMatchObject({ outcome: 'apply', reimbursement: { payee: { workdayId: 'wid-alt' } } });
    } finally {
      CACHE.pop();
      CACHE.unshift(supplier('wid-quinn', 'QUINN MARLOWE HARTWELL', 'S-100020'));
    }
  });

  it('books the Supplier ID an AP note names even though the form name has a credential and no middle name', async () => {
    db.query.mockResolvedValueOnce([quinnRow]);
    const decision = await decide('Quinn Hartwell, PGA', { plainTextBody: 'AP note: pay Supplier ID S-100020 for this reimbursement.' });
    expect(decision).toMatchObject({
      outcome: 'apply',
      reimbursement: { payee: { workdayId: 'wid-quinn', supplierId: 'S-100020', matchedBy: 'supplier_id_conversation', nameOnForm: 'Quinn Hartwell, PGA', nameDiffers: true } },
    });
  });

  it('books a Supplier ID printed on the form under the same name rule', async () => {
    db.query.mockResolvedValueOnce([quinnRow]);
    expect(await decide('Quinn Hartwell, PGA', undefined, 'S-100020')).toMatchObject({
      outcome: 'apply',
      reimbursement: { payee: { workdayId: 'wid-quinn', matchedBy: 'supplier_id', nameDiffers: true } },
    });
  });

  it('still refuses an AP-named Supplier ID whose first or last name differs', async () => {
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-avery', metadata: { supplierId: 'S-100003', supplierName: 'AVERY LINDQVIST' } }]);
    const decision = await decide('Quinn Hartwell, PGA', { plainTextBody: 'Use S-100003 for this one.' });
    expect(decision).toMatchObject({
      outcome: 'apply',
      reimbursement: { payee: { workdayId: 'wid-quinn', matchedBy: 'name', conversationIdMismatch: { supplierId: 'S-100003' } } },
    });
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-avery', metadata: { supplierId: 'S-100003', supplierName: 'AVERY LINDQVIST' } }]);
    expect((await decide('Quinn Hartwell, PGA', undefined, 'S-100003')).outcome).toBe('manual_entry');
  });

  it('refuses an AP-named Supplier ID that is the default supplier', async () => {
    db.query.mockResolvedValueOnce([{ workday_id: 'wid-default', metadata: { supplierId: 'S-100010', supplierName: 'QUINN HARTWELL' } }]);
    const decision = await decide('Quinn Hartwell, PGA', { plainTextBody: 'Use S-100010.' });
    expect(decision).toMatchObject({ outcome: 'manual_entry', manual: { reason: expect.stringContaining('default supplier') } });
  });

  it('books a business payee with dots in its name, as before', async () => {
    expect(await decide('A.B.C. Rentals')).toMatchObject({ outcome: 'apply', reimbursement: { payee: { workdayId: 'wid-abc', matchedBy: 'name' } } });
  });

  it('stops a name-only match when a generation suffix is on one side only, but books it when AP names the Supplier ID', async () => {
    CACHE.push(supplier('wid-sam-sr', 'DREW PARKER SR', 'S-100027'));
    try {
      expect((await decide('Drew Parker')).outcome).toBe('manual_entry');
      expect((await decide('Drew Parker Jr')).outcome).toBe('manual_entry');
      expect((await decide('Drew Parker, Sr')).outcome).toBe('apply');
      db.query.mockResolvedValueOnce([{ workday_id: 'wid-sam-sr', metadata: { supplierId: 'S-100027', supplierName: 'DREW PARKER SR' } }]);
      expect(await decide('Drew Parker', { plainTextBody: 'AP note: use S-100027.' })).toMatchObject({
        outcome: 'apply',
        reimbursement: { payee: { workdayId: 'wid-sam-sr', matchedBy: 'supplier_id_conversation' } },
      });
    } finally {
      CACHE.pop();
    }
  });

  it('does not find a supplier cached with accents from a name printed without them, and stops instead of guessing', async () => {
    // The cache query is a plain ILIKE on the printed words, so the accented spelling is never a candidate.
    CACHE.push(supplier('wid-renee', 'RENÉE HARTWELL', 'S-100028'));
    try {
      expect((await decide('Renee Hartwell')).outcome).toBe('manual_entry');
    } finally {
      CACHE.pop();
    }
  });
});
