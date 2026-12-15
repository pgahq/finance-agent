import {
  extractSupplierNoteHints,
  formatSupplierNoteHintContext,
  hasSupplierNoteHints,
  resolveSupplierIdFromText,
  resolveSupplierIdHints,
} from '../lib/supplier_note_hints.js';
import { payeeNamesMatch } from '../lib/person_name.js';

describe('supplier_note_hints', () => {
  describe('extractSupplierNoteHints', () => {
    it('extracts Workday supplier IDs', () => {
      expect(extractSupplierNoteHints('Please use supplier S-001234 for this invoice')).toEqual({
        supplierIds: ['S-001234'],
        supplierNames: [],
      });
    });

    it('strips Outlook and custom tags around a supplier name', () => {
      expect(extractSupplierNoteHints('<p>Supplier: Arrow Exterminators<o:p></o:p><v:shape id="x"></v:shape></p><x-sig>Thanks</x-sig>').supplierNames)
        .toEqual(['Arrow Exterminators']);
    });

    it('keeps a supplier name written in angle brackets', () => {
      expect(extractSupplierNoteHints('Supplier: <Arrow Exterminators>').supplierNames).toEqual(['Arrow Exterminators']);
    });

    it('uppercases a lowercase-only ID', () => {
      expect(extractSupplierNoteHints('use s-000999')).toEqual({
        supplierIds: ['S-000999'],
        supplierNames: [],
      });
    });

    it('dedupes repeated IDs', () => {
      expect(extractSupplierNoteHints('S-0032 and s-0032').supplierIds).toEqual(['S-0032']);
    });

    it('ignores S- tokens that are not numeric supplier IDs', () => {
      expect(extractSupplierNoteHints('We are an S-Corp; see the S-Class invoice; ref S-123 and S-1234567')).toEqual({
        supplierIds: [],
        supplierNames: [],
      });
    });

    it('extracts labeled supplier and vendor names', () => {
      expect(extractSupplierNoteHints('Supplier: Acme Corporation\nVendor - Globex Inc.')).toEqual({
        supplierIds: [],
        supplierNames: ['Acme Corporation', 'Globex Inc'],
      });
    });

    it('strips an embedded ID from the labeled name', () => {
      expect(extractSupplierNoteHints('Supplier: Acme Corp (S-0032)')).toEqual({
        supplierIds: ['S-0032'],
        supplierNames: ['Acme Corp'],
      });
    });

    it('ignores hyphenated words and bare names without a supplier label', () => {
      expect(extractSupplierNoteHints('Vendor-managed inventory report attached\nAcme Corp sent this over')).toEqual({
        supplierIds: [],
        supplierNames: [],
      });
    });

    it('does not treat a labeled supplier ID as a name', () => {
      expect(extractSupplierNoteHints('Supplier: S-001234')).toEqual({
        supplierIds: ['S-001234'],
        supplierNames: [],
      });
    });

    it('reads labeled names from HTML note bodies', () => {
      expect(extractSupplierNoteHints('<p>Please fix this one.</p><p>Supplier: O&#39;Brien &amp; Sons</p>')).toEqual({
        supplierIds: [],
        supplierNames: ["O'Brien & Sons"],
      });
    });

    it('skips empty inputs', () => {
      expect(extractSupplierNoteHints(undefined, null, '', 'S-009999').supplierIds).toEqual(['S-009999']);
    });
  });

  describe('resolveSupplierIdHints', () => {
    it('exact-matches cached supplier IDs and skips the query without IDs', async () => {
      const db = {
        query: jest.fn().mockResolvedValue([
          { workday_id: 'wid-acme', metadata: { supplierId: 'S-001234', supplierName: 'Acme Corp' } },
        ]),
        close: jest.fn(),
      };

      await expect(resolveSupplierIdHints(db, ['S-001234', 'S-000404'])).resolves.toEqual([
        { supplierId: 'S-001234', workdayId: 'wid-acme', supplierName: 'Acme Corp' },
      ]);
      expect(db.query).toHaveBeenCalledWith(
        expect.stringContaining("UPPER(metadata->>'supplierId') = ANY($1::text[])"),
        [['S-001234', 'S-000404']]
      );

      db.query.mockClear();
      await expect(resolveSupplierIdHints(db, [])).resolves.toEqual([]);
      expect(db.query).not.toHaveBeenCalled();
    });
  });

  describe('resolveSupplierIdFromText', () => {
    const queryReturning = (rows: Array<{ workday_id: string; metadata: { supplierId: string; supplierName: string } }>) =>
      ({ query: jest.fn().mockResolvedValue(rows), close: jest.fn() });

    it('returns none without a Supplier ID in the text', async () => {
      const db = queryReturning([]);
      await expect(resolveSupplierIdFromText(db, 'Please reimburse Jordan Reyes for travel.', 'Jordan Reyes'))
        .resolves.toEqual({ outcome: 'none' });
      expect(db.query).not.toHaveBeenCalled();
    });

    it('returns none for null or undefined text', async () => {
      const db = queryReturning([]);
      await expect(resolveSupplierIdFromText(db, undefined, 'Jordan Reyes')).resolves.toEqual({ outcome: 'none' });
      await expect(resolveSupplierIdFromText(db, null, 'Jordan Reyes')).resolves.toEqual({ outcome: 'none' });
    });

    it('is ambiguous when the text names more than one distinct Supplier ID, and never picks one', async () => {
      const db = queryReturning([]);
      const result = await resolveSupplierIdFromText(db, 'Use S-100011, not S-100012.', 'Jordan Reyes');
      expect(result).toEqual({ outcome: 'ambiguous', supplierIds: ['S-100011', 'S-100012'] });
      expect(db.query).not.toHaveBeenCalled();
    });

    it('resolves a single Supplier ID whose cached name matches the expected name', async () => {
      const db = queryReturning([{ workday_id: 'wid-jordan-2', metadata: { supplierId: 'S-100011', supplierName: 'JORDAN REYES' } }]);
      const result = await resolveSupplierIdFromText(db, 'AP note: use S-100011 for this payee.', 'Jordan Reyes');
      expect(result).toEqual({ outcome: 'resolved', supplierId: 'S-100011', workdayId: 'wid-jordan-2', supplierName: 'JORDAN REYES' });
    });

    it('is a name mismatch when the resolved supplier has a different name', async () => {
      const db = queryReturning([{ workday_id: 'wid-hotel', metadata: { supplierId: 'S-100011', supplierName: 'HARBOR VIEW HOTEL LLC' } }]);
      const result = await resolveSupplierIdFromText(db, 'Use S-100011.', 'Jordan Reyes');
      expect(result).toEqual({ outcome: 'name_mismatch', supplierId: 'S-100011', workdayId: 'wid-hotel', supplierName: 'HARBOR VIEW HOTEL LLC' });
    });

    it('uses the caller\'s name rule when one is given', async () => {
      const row = { workday_id: 'wid-quinn', metadata: { supplierId: 'S-100020', supplierName: 'QUINN MARLOWE HARTWELL' } };
      await expect(resolveSupplierIdFromText(queryReturning([row]), 'Use S-100020.', 'Quinn Hartwell, PGA'))
        .resolves.toMatchObject({ outcome: 'name_mismatch' });
      await expect(resolveSupplierIdFromText(queryReturning([row]), 'Use S-100020.', 'Quinn Hartwell, PGA', { namesMatch: payeeNamesMatch }))
        .resolves.toEqual({ outcome: 'resolved', supplierId: 'S-100020', workdayId: 'wid-quinn', supplierName: 'QUINN MARLOWE HARTWELL' });
    });

    it('is not_cached when the Supplier ID named in the text is not in the supplier cache', async () => {
      const db = queryReturning([]);
      const result = await resolveSupplierIdFromText(db, 'Use S-100011.', 'Jordan Reyes');
      expect(result).toEqual({ outcome: 'not_cached', supplierId: 'S-100011' });
    });

    it('excludes a resolved supplier that is on the exclusion list, even with a matching name', async () => {
      const db = queryReturning([{ workday_id: 'wid-default', metadata: { supplierId: 'S-100011', supplierName: 'Jordan Reyes' } }]);
      const result = await resolveSupplierIdFromText(db, 'Use S-100011.', 'Jordan Reyes', { excludeWorkdayIds: ['wid-default'] });
      expect(result).toEqual({ outcome: 'excluded', supplierId: 'S-100011', workdayId: 'wid-default', supplierName: 'Jordan Reyes' });
    });
  });

  describe('formatSupplierNoteHintContext', () => {
    const acme = { supplierId: 'S-001234', workdayId: 'wid-acme', supplierName: 'Acme Corp' };

    it('returns an empty string without hints', () => {
      expect(formatSupplierNoteHintContext({ supplierIds: [], supplierNames: [] }, [])).toBe('');
    });

    it('presents a single exact ID match from a conversation part as authoritative', () => {
      const text = formatSupplierNoteHintContext({ supplierIds: ['S-001234'], supplierNames: [] }, [acme], ['s-001234']);
      expect(text).toContain('S-001234 (Acme Corp), workdayId wid-acme');
      expect(text).toContain('exact cached Supplier ID match');
    });

    it('treats an exact ID match seen only in the inbound email as a candidate, not an override', () => {
      const text = formatSupplierNoteHintContext(
        { supplierIds: ['S-001234'], supplierNames: ['Globex'] },
        [acme]
      );
      expect(text).toContain('S-001234 (Acme Corp), workdayId wid-acme');
      expect(text).toContain('findSuppliers candidate only');
      expect(text).toContain('do not override the invoice document');
      expect(text).not.toContain('exact cached Supplier ID match');
      expect(text).toContain('"Globex"');
    });

    it('reports conflicting exact matches as ambiguous instead of overriding', () => {
      const text = formatSupplierNoteHintContext(
        { supplierIds: ['S-001234', 'S-000999'], supplierNames: [] },
        [acme, { supplierId: 'S-000999', workdayId: 'wid-globex', supplierName: 'Globex' }]
      );
      expect(text).toContain('more than one Workday supplier');
      expect(text).toContain('ambiguous');
      expect(text).not.toContain('exact cached Supplier ID match');
    });

    it('does not treat one exact match as authoritative when another hinted ID is unresolved', () => {
      const text = formatSupplierNoteHintContext(
        { supplierIds: ['S-001234', 'S-000404'], supplierNames: ['Globex'] },
        [acme],
        ['S-001234', 'S-000404']
      );
      expect(text).not.toContain('exact cached Supplier ID match');
      expect(text).toContain('incomplete');
      expect(text).toContain('S-000404, which is not in the supplier cache');
      expect(text).toContain('"Globex"');
    });

    it('does not treat an ID missing from the cache as a match', () => {
      const text = formatSupplierNoteHintContext({ supplierIds: ['S-000404'], supplierNames: [] }, []);
      expect(text).toContain('not in the supplier cache');
      expect(text).not.toContain('exact cached Supplier ID match');
    });

    it('asks for an exact findSuppliers match when the cache lookup failed', () => {
      const text = formatSupplierNoteHintContext({ supplierIds: ['S-001234'], supplierNames: [] }, undefined);
      expect(text).toContain('could not be verified');
      expect(text).toContain('matches exactly');
    });

    it('lets a single exact ID match take precedence over name hints', () => {
      const text = formatSupplierNoteHintContext(
        { supplierIds: ['S-001234'], supplierNames: ['Globex'] },
        [acme],
        ['S-001234']
      );
      expect(text).toContain('exact cached Supplier ID match');
      expect(text).not.toContain('Globex');
    });

    it('turns a hinted name into the first findSuppliers query', () => {
      const text = formatSupplierNoteHintContext({ supplierIds: [], supplierNames: ['Acme Corp'] }, []);
      expect(text).toContain('"Acme Corp"');
      expect(text).toContain('findSuppliers');
    });

    it('hasSupplierNoteHints reflects extracted hints', () => {
      expect(hasSupplierNoteHints({ supplierIds: [], supplierNames: [] })).toBe(false);
      expect(hasSupplierNoteHints({ supplierIds: ['S-0001'], supplierNames: [] })).toBe(true);
      expect(hasSupplierNoteHints({ supplierIds: [], supplierNames: ['Acme'] })).toBe(true);
    });
  });
});
