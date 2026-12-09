import {
  acquireConversationInvoiceClaim,
  findGeneratedInvoicesByBaseNumber,
  findGeneratedInvoicesForDocument,
  findGeneratedNumberHoldersAcrossConversations,
  findGeneratedHoldersOfDocuments,
  findLikelyDuplicatesOfGeneratedNumber,
  releaseGeneratedInvoiceNumber,
  generatedNumberAmountKey,
  getConversationSupplierInvoice,
  recordGeneratedInvoiceNumberInvoice,
  reserveGeneratedInvoiceNumber,
  releaseConversationInvoiceClaim,
  settleGeneratedInvoiceNumber,
  upsertConversationSupplierInvoice,
} from '../lib/conversation_invoices.js';
import type { DatabaseConnection } from '../lib/database.js';

function mockDb(rows: unknown[] = []) {
  const query = jest.fn<Promise<unknown[]>, [string, unknown[]?]>().mockResolvedValue(rows);
  const db: DatabaseConnection = { query, close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined) };
  return { db, query };
}

describe('getConversationSupplierInvoice', () => {
  it('returns the mapped row for a conversation and invoice number', async () => {
    const { db, query } = mockDb([{
      conversation_id: '123',
      supplier_invoice_number: 'INV-100',
      supplier_wid: 'supplier-wid',
      workday_invoice_wid: 'invoice-wid',
      workday_invoice_number: 'SUPIN-1',
      last_processed_received_at: '1704067200',
      booked_supplier_wid: 'booked-supplier-wid',
    }]);

    await expect(getConversationSupplierInvoice(db, '123', 'INV-100')).resolves.toEqual({
      conversationId: '123',
      supplierInvoiceNumber: 'INV-100',
      supplierWid: 'supplier-wid',
      workdayInvoiceWid: 'invoice-wid',
      workdayInvoiceNumber: 'SUPIN-1',
      lastProcessedReceivedAt: 1704067200,
      documentKind: 'invoice',
      bookedSupplierWid: 'booked-supplier-wid',
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('FROM conversation_supplier_invoices'), ['123', 'INV-100']);
  });

  it('returns undefined when nothing was recorded', async () => {
    const { db } = mockDb([]);
    await expect(getConversationSupplierInvoice(db, '123', 'INV-100')).resolves.toBeUndefined();
  });
});

describe('upsertConversationSupplierInvoice', () => {
  it('upserts on conversation and invoice number', async () => {
    const { db, query } = mockDb([]);
    await upsertConversationSupplierInvoice(db, {
      conversationId: '123',
      supplierInvoiceNumber: 'INV-100',
      supplierWid: 'supplier-wid',
      workdayInvoiceWid: 'invoice-wid',
      workdayInvoiceNumber: 'SUPIN-1',
      lastProcessedReceivedAt: 1704153600,
      bookedSupplierWid: 'booked-supplier-wid',
    });

    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (conversation_id, supplier_invoice_number)'),
      ['123', 'INV-100', 'supplier-wid', 'invoice-wid', 'SUPIN-1', 1704153600, 'invoice', 'booked-supplier-wid']
    );
    expect(query.mock.calls[0][0]).toContain(
      'last_processed_received_at = GREATEST(conversation_supplier_invoices.last_processed_received_at, EXCLUDED.last_processed_received_at)'
    );
  });
});

describe('conversation invoice claims', () => {
  it('acquires a free or expired claim and reports a live one as held', async () => {
    const acquired = mockDb([{ claim_token: 'token-1' }]);
    await expect(acquireConversationInvoiceClaim(acquired.db, '123', 'INV-100', 'token-1')).resolves.toBe(true);
    const [sql, params] = acquired.query.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (conversation_id, supplier_invoice_number)');
    expect(sql).toContain('WHERE conversation_invoice_claims.claimed_at < CURRENT_TIMESTAMP - make_interval(mins => $4)');
    expect(params).toEqual(['123', 'INV-100', 'token-1', 15]);

    const held = mockDb([]);
    await expect(acquireConversationInvoiceClaim(held.db, '123', 'INV-100', 'token-2')).resolves.toBe(false);
  });

  it('releases only the caller\'s own claim', async () => {
    const { db, query } = mockDb([]);
    await releaseConversationInvoiceClaim(db, '123', 'INV-100', 'token-1');
    expect(query).toHaveBeenCalledWith(expect.stringContaining('AND claim_token = $3'), ['123', 'INV-100', 'token-1']);
  });
});

interface FakeNumberRow {
  conversation_id: string;
  supplier_wid: string;
  assigned_number: string;
  base_number: string;
  document_hash: string;
  amount_due: string | null;
  contested: boolean;
  workday_invoice_wid: string | null;
}

/** An in-memory stand-in for conversation_generated_invoice_numbers that understands the statements the module sends. */
function generatedNumbersDb(onQuery?: (sql: string) => void) {
  const rows: FakeNumberRow[] = [];
  const query = jest.fn(async (sql: string, values: unknown[] = []) => {
    onQuery?.(sql);
    if (sql.includes('INSERT INTO conversation_generated_invoice_numbers')) {
      const [conversation, supplier, assigned, base, hash, amount] = values as [string, string, string, string, string, string | null];
      const clash = rows.some((row) => row.conversation_id === conversation && row.supplier_wid === supplier
        && (row.assigned_number === assigned || row.document_hash === hash));
      if (clash) return [];
      rows.push({ conversation_id: conversation, supplier_wid: supplier, assigned_number: assigned, base_number: base, document_hash: hash, amount_due: amount, contested: false, workday_invoice_wid: null });
      return [{ assigned_number: assigned }];
    }
    if (sql.includes('SET contested = TRUE')) {
      const [conversation, supplier, assigned] = values as string[];
      for (const row of rows) {
        if (row.conversation_id === conversation && row.supplier_wid === supplier && row.assigned_number === assigned) row.contested = true;
      }
      return [];
    }
    if (sql.includes('SET assigned_number = $5')) {
      const [conversation, supplier, hash, assigned, alternate] = values as string[];
      const row = rows.find((candidate) => candidate.conversation_id === conversation && candidate.supplier_wid === supplier
        && candidate.document_hash === hash && candidate.assigned_number === assigned && candidate.contested && !candidate.workday_invoice_wid);
      const taken = rows.some((candidate) => candidate.conversation_id === conversation && candidate.supplier_wid === supplier && candidate.assigned_number === alternate);
      const suffixed = rows.some((candidate) => candidate.conversation_id === conversation && candidate.supplier_wid === supplier
        && candidate.assigned_number.startsWith(`${assigned}-`));
      if (!row || taken || suffixed) return [];
      row.assigned_number = alternate;
      row.contested = false;
      return [{ assigned_number: alternate }];
    }
    if (sql.includes('base_number = $3')) {
      const [conversation, supplier, base, hash, amount] = values as string[];
      return rows.filter((row) => row.conversation_id === conversation && row.supplier_wid === supplier
        && row.base_number === base && row.document_hash !== hash && row.amount_due === amount)
        .map((row) => ({ assigned_number: row.assigned_number }));
    }
    if (sql.includes('document_hash <> $4')) {
      const [conversation, supplier, assigned, hash] = values as string[];
      return rows.filter((row) => row.conversation_id === conversation && row.supplier_wid === supplier
        && row.assigned_number === assigned && row.document_hash !== hash)
        .map((row) => ({ assigned_number: row.assigned_number, amount_due: row.amount_due }));
    }
    if (sql.includes('SELECT amount_due')) {
      const [conversation, supplier, assigned] = values as string[];
      return rows.filter((row) => row.conversation_id === conversation && row.supplier_wid === supplier && row.assigned_number === assigned)
        .map((row) => ({ amount_due: row.amount_due }));
    }
    if (sql.includes('document_hash = $3')) {
      const [conversation, supplier, hash] = values as string[];
      return rows.filter((row) => row.conversation_id === conversation && row.supplier_wid === supplier && row.document_hash === hash)
        .map((row) => ({ assigned_number: row.assigned_number, workday_invoice_wid: row.workday_invoice_wid }));
    }
    throw new Error(`Unexpected statement: ${sql}`);
  });
  const db: DatabaseConnection = { query: query as unknown as DatabaseConnection['query'], close: jest.fn<Promise<void>, []>().mockResolvedValue(undefined) };
  return { db, rows, query };
}

describe('reserveGeneratedInvoiceNumber', () => {
  const base = { conversationId: '123', supplierWid: 'supplier-wid' };
  const invoiceDateNumber = 'ABCD031726';
  const serviceDateNumber = 'ABCD031126';
  const candidates = [invoiceDateNumber, serviceDateNumber];
  const hash = (letter: string) => letter.repeat(64);

  it('records the event day, and keeps the first number tried as the base when the row is suffixed', async () => {
    const { db, query } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: ['MORG110626'], documentHash: hash('a'), eventLastDay: '2026-11-06' });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: ['MORG110626'], documentHash: hash('b'), amountDue: '250.00', eventLastDay: '2026-11-06' });
    const inserts = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO conversation_generated_invoice_numbers'));
    expect(inserts[0][0]).toContain('event_last_day');
    expect(inserts[0][1]).toEqual(['123', 'supplier-wid', 'MORG110626', 'MORG110626', hash('a'), null, '2026-11-06', null]);
    expect(inserts.at(-1)?.[1]).toEqual(['123', 'supplier-wid', 'MORG110626-2', 'MORG110626', hash('b'), '250.00', '2026-11-06', null]);
  });

  it('records the statement date a series number was reserved for', async () => {
    const { db, query } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: ['40417SEP26'], documentHash: hash('a'), statementDate: '2026-09-25' });
    const inserts = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO conversation_generated_invoice_numbers'));
    expect(inserts[0][0]).toContain('statement_date');
    expect(inserts[0][1]).toEqual(['123', 'supplier-wid', '40417SEP26', '40417SEP26', hash('a'), null, null, '2026-09-25']);
  });

  it('returns the number an earlier run gave the same document without inserting', async () => {
    const { db, query, rows } = generatedNumbersDb();
    rows.push({ ...base, conversation_id: '123', supplier_wid: 'supplier-wid', assigned_number: 'ABCD031126-2', base_number: invoiceDateNumber, document_hash: hash('a'), amount_due: null, contested: false, workday_invoice_wid: 'invoice-wid' });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a') })).resolves.toEqual({
      assignedNumber: 'ABCD031126-2',
      reused: true,
      workdayInvoiceWid: 'invoice-wid',
    });
    expect(query.mock.calls.some(([sql]) => sql.includes('INSERT'))).toBe(false);
  });

  it('names the clash on a reused number only while a sibling still holds the number it moved off', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a'), amountDue: '$1,350.00' });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('b') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('c') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('b') })).resolves.toEqual({
      assignedNumber: serviceDateNumber,
      reused: true,
      workdayInvoiceWid: null,
      clashedNumber: invoiceDateNumber,
      clashedAmountDue: '1350.00',
      suffixed: false,
    });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('c') })).resolves.toMatchObject({
      assignedNumber: `${serviceDateNumber}-2`,
      clashedNumber: serviceDateNumber,
      suffixed: true,
    });
  });

  it('names no clash on a reused number when no sibling holds the number it differs from', async () => {
    const { db, rows } = generatedNumbersDb();
    // A row written before invoice-date-first numbering: the service-date number, with no sibling holding the invoice-date number.
    rows.push({ conversation_id: '123', supplier_wid: 'supplier-wid', assigned_number: serviceDateNumber, base_number: serviceDateNumber, document_hash: hash('a'), amount_due: null, contested: false, workday_invoice_wid: null });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a') })).resolves.toEqual({
      assignedNumber: serviceDateNumber,
      reused: true,
      workdayInvoiceWid: null,
    });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: ['ZZZZ010126', 'ZZZZ010226'], documentHash: hash('a') })).resolves.toEqual({
      assignedNumber: serviceDateNumber,
      reused: true,
      workdayInvoiceWid: null,
    });
  });

  it('takes the invoice-date number when it is free', async () => {
    const { db, rows } = generatedNumbersDb();

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a'), amountDue: '$1,350.00' })).resolves.toEqual({
      assignedNumber: invoiceDateNumber,
      reused: false,
      workdayInvoiceWid: null,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assigned_number: invoiceDateNumber, base_number: invoiceDateNumber, amount_due: '1350.00', contested: false });
  });

  it('gives a sibling with the same invoice date its service-date number and marks the holder contested', async () => {
    const { db, rows } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a'), amountDue: '$1,350.00' });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031226'], documentHash: hash('b'), amountDue: '1350' })).resolves.toEqual({
      assignedNumber: 'ABCD031226',
      reused: false,
      workdayInvoiceWid: null,
      clashedNumber: invoiceDateNumber,
      clashedAmountDue: '1350.00',
      suffixed: false,
    });
    expect(rows.find((row) => row.assigned_number === invoiceDateNumber)?.contested).toBe(true);
  });

  it('walks to the suffixes of the last candidate once both numbers are taken', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('b') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('c'), amountDue: '10' })).resolves.toMatchObject({
      assignedNumber: `${serviceDateNumber}-2`,
      clashedNumber: serviceDateNumber,
    });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('d') })).resolves.toMatchObject({
      assignedNumber: `${serviceDateNumber}-3`,
    });
  });

  it('suffixes the only candidate when there is no service-date number', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('a') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('b') })).resolves.toMatchObject({
      assignedNumber: `${invoiceDateNumber}-2`,
      clashedNumber: invoiceDateNumber,
    });
  });

  it('suffixes when the service-date number is another invoice date number in the batch', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [serviceDateNumber], documentHash: hash('a') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, serviceDateNumber], documentHash: hash('b') })).resolves.toMatchObject({
      assignedNumber: invoiceDateNumber,
    });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, serviceDateNumber], documentHash: hash('c') })).resolves.toMatchObject({
      assignedNumber: `${serviceDateNumber}-2`,
    });
  });

  it('keeps the same number when the same document runs again, whatever candidates it now generates', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a') });
    const second = await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('b') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('b') })).resolves.toMatchObject({
      assignedNumber: second.assignedNumber,
      reused: true,
      workdayInvoiceWid: null,
    });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: ['ZZZZ010126'], documentHash: hash('a') })).resolves.toMatchObject({
      assignedNumber: invoiceDateNumber,
      reused: true,
    });
  });

  it('keeps conversations and suppliers separate', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates, documentHash: hash('a') });

    await expect(reserveGeneratedInvoiceNumber(db, { ...base, conversationId: '456', candidates, documentHash: hash('b') })).resolves.toMatchObject({ assignedNumber: invoiceDateNumber });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, supplierWid: 'other-supplier', candidates, documentHash: hash('c') })).resolves.toMatchObject({ assignedNumber: invoiceDateNumber });
  });

  it('returns the number a parallel run reserved for the same document', async () => {
    const { db, rows } = generatedNumbersDb();
    // The sibling run inserts this document's row between this run's lookup and its insert.
    let lookups = 0;
    const racing: DatabaseConnection = {
      close: db.close,
      query: (async (sql: string, values?: unknown[]) => {
        if (sql.includes('document_hash = $3') && ++lookups === 1) return [];
        if (sql.includes('INSERT INTO') && !rows.length) {
          rows.push({ conversation_id: '123', supplier_wid: 'supplier-wid', assigned_number: invoiceDateNumber, base_number: invoiceDateNumber, document_hash: hash('a'), amount_due: null, contested: false, workday_invoice_wid: null });
        }
        return db.query(sql, values);
      }) as DatabaseConnection['query'],
    };

    await expect(reserveGeneratedInvoiceNumber(racing, { ...base, candidates, documentHash: hash('a') })).resolves.toEqual({
      assignedNumber: invoiceDateNumber,
      reused: true,
      workdayInvoiceWid: null,
    });
  });

  it('gives up instead of looping forever when every suffix is taken', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('0') });
    for (let attempt = 2; attempt <= 50; attempt += 1) {
      await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: String(attempt).padStart(64, '0') });
    }
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('z') })).rejects.toThrow('suffixes are taken');
  });

  it('refuses an empty candidate list', async () => {
    const { db } = generatedNumbersDb();
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [], documentHash: hash('a') })).rejects.toThrow('no candidate number');
  });
});

describe('settleGeneratedInvoiceNumber', () => {
  const base = { conversationId: '123', supplierWid: 'supplier-wid' };
  const invoiceDateNumber = 'ABCD031726';
  const hash = (letter: string) => letter.repeat(64);
  const settle = (db: DatabaseConnection, documentHash: string, alternateNumber: string) =>
    settleGeneratedInvoiceNumber(db, { ...base, documentHash, assignedNumber: invoiceDateNumber, alternateNumber });

  it('keeps the invoice-date number when no sibling clashed with it', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });

    await expect(settle(db, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('moves the holder to its service-date number once a sibling clashed, freeing the invoice-date number', async () => {
    const { db, rows } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031226'], documentHash: hash('b') });

    await expect(settle(db, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: 'ABCD031126', moved: true, sameAmountSibling: false });
    expect(rows.map((row) => row.assigned_number).sort()).toEqual(['ABCD031126', 'ABCD031226']);
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('a') })).resolves.toMatchObject({ assignedNumber: 'ABCD031126', reused: true });
  });

  it('keeps the holder on its number while a suffix of that number exists', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });
    const noServiceDate = await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('b') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031226'], documentHash: hash('c') });
    expect(noServiceDate.assignedNumber).toBe(`${invoiceDateNumber}-2`);

    await expect(settleGeneratedInvoiceNumber(db, {
      ...base, documentHash: hash('a'), assignedNumber: invoiceDateNumber, alternateNumber: 'ABCD031126',
    })).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('reports whether a sibling that generated the same number has the same amount due', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a'), amountDue: '$1,350.00' });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031226'], documentHash: hash('b'), amountDue: '1350' });

    await expect(settleGeneratedInvoiceNumber(db, {
      ...base, documentHash: hash('a'), assignedNumber: invoiceDateNumber, alternateNumber: 'ABCD031126', amountDue: '$1,350.00',
    })).resolves.toEqual({ assignedNumber: 'ABCD031126', moved: true, sameAmountSibling: true });
  });

  it('does not move the holder when the clashing sibling has no service-date number and takes a suffix', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });
    await expect(reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber], documentHash: hash('b') })).resolves.toMatchObject({
      assignedNumber: `${invoiceDateNumber}-2`,
      suffixed: true,
    });

    await expect(settle(db, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('keeps the number when the service-date number is already taken (a copy of the same invoice)', async () => {
    const { db } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('b') });

    await expect(settle(db, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('never moves a number an invoice was already created under', async () => {
    const { db, rows } = generatedNumbersDb();
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031126'], documentHash: hash('a') });
    await reserveGeneratedInvoiceNumber(db, { ...base, candidates: [invoiceDateNumber, 'ABCD031226'], documentHash: hash('b') });
    rows[0].workday_invoice_wid = 'invoice-wid';

    await expect(settle(db, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('keeps the number when a sibling takes the alternate between the check and the update', async () => {
    const { db } = generatedNumbersDb();
    const racing: DatabaseConnection = {
      close: db.close,
      query: (async () => { throw Object.assign(new Error('duplicate key'), { code: '23505' }); }) as DatabaseConnection['query'],
    };

    await expect(settle(racing, hash('a'), 'ABCD031126')).resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
  });

  it('does nothing when the alternate is the number already held', async () => {
    const { db, query } = generatedNumbersDb();
    await expect(settleGeneratedInvoiceNumber(db, { ...base, documentHash: hash('a'), assignedNumber: invoiceDateNumber, alternateNumber: invoiceDateNumber }))
      .resolves.toEqual({ assignedNumber: invoiceDateNumber, moved: false });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('recordGeneratedInvoiceNumberInvoice', () => {
  it('stores the Workday invoice on the reserved number', async () => {
    const { db, query } = mockDb([]);
    await recordGeneratedInvoiceNumberInvoice(db, {
      conversationId: '123',
      supplierWid: 'supplier-wid',
      assignedNumber: 'ABCD031126-2',
      workdayInvoiceWid: 'invoice-wid',
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE conversation_generated_invoice_numbers'),
      ['123', 'supplier-wid', 'ABCD031126-2', 'invoice-wid']
    );
  });
});

describe('generated number amount and other-supplier lookups', () => {
  const params = { documentHash: 'h'.repeat(64) };

  it('normalizes printed amounts and ignores unreadable ones', () => {
    expect(generatedNumberAmountKey('$1,350.00')).toBe('1350.00');
    expect(generatedNumberAmountKey('1350')).toBe('1350.00');
    expect(generatedNumberAmountKey('see invoice')).toBeNull();
    expect(generatedNumberAmountKey(null)).toBeNull();
  });

  it('finds invoices an earlier run created from the document under another supplier', async () => {
    const { db, query } = mockDb([{ supplier_wid: 'default-supplier', assigned_number: 'ABCD031126', workday_invoice_wid: 'invoice-wid' }]);

    await expect(findGeneratedInvoicesForDocument(db, { conversationId: '123', supplierWid: 'supplier-wid', documentHash: params.documentHash }))
      .resolves.toEqual([{ supplierWid: 'default-supplier', assignedNumber: 'ABCD031126', workdayInvoiceWid: 'invoice-wid' }]);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('supplier_wid <> $3'), ['123', params.documentHash, 'supplier-wid']);
  });
});

describe('findLikelyDuplicatesOfGeneratedNumber', () => {
  const params = { conversationId: '123', supplierWid: 'wid-payee', candidates: ['MORG110626'], documentHash: 'hash-new', amountDue: '$1,000.00' };
  const row = (assigned_number: string, amount_due: string | null, workday_invoice_wid: string | null = 'wid-1') => ({ assigned_number, amount_due, workday_invoice_wid });
  const found = (held: ReturnType<typeof row>) => ({ assignedNumber: held.assigned_number, workdayInvoiceWid: held.workday_invoice_wid });

  it('reads only other documents of the same conversation and supplier', async () => {
    const { db, query } = mockDb([]);
    await findLikelyDuplicatesOfGeneratedNumber(db, params);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('document_hash <> $3'), ['123', 'wid-payee', 'hash-new']);
  });

  it.each([
    ['the same number and amount', row('MORG110626', '1000.00')],
    ['a suffixed number with the same amount', row('MORG110626-2', '1000.00')],
    ['the same amount under a different number, such as the signed resend of a blank form', row('MORG111026', '$1,000.00')],
    ['the same number and an amount that was not stored', row('MORG110626', null)],
    ['a suffix of the number and an amount that was not stored', row('MORG110626-3', null, null)],
  ])('finds %s', async (_name, held) => {
    const { db } = mockDb([held]);
    await expect(findLikelyDuplicatesOfGeneratedNumber(db, params)).resolves.toEqual([found(held)]);
  });

  it('finds the claim when this packet\'s amount cannot be read, because a resend cannot be ruled out', async () => {
    const { db } = mockDb([row('MORG110626', '1000.00')]);
    await expect(findLikelyDuplicatesOfGeneratedNumber(db, { ...params, amountDue: null })).resolves.toHaveLength(1);
  });

  it('returns every match, so a canceled invoice cannot hide a live one', async () => {
    const { db } = mockDb([row('MORG110626', '1000.00', 'wid-canceled'), row('MORG110626-2', '1000.00', 'wid-live')]);
    await expect(findLikelyDuplicatesOfGeneratedNumber(db, params)).resolves.toEqual([
      { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-canceled' },
      { assignedNumber: 'MORG110626-2', workdayInvoiceWid: 'wid-live' },
    ]);
  });

  it.each([
    ['a different known amount, which is another claim', [row('MORG110626', '250.00')]],
    ['a different number with an amount that cannot be compared', [row('MORG110726', null)]],
    ['a number that only starts the same way, with an amount that cannot be compared', [row('MORG110626X', null), row('MORG110626-A', null)]],
    ['nothing', []],
  ])('finds nothing for %s', async (_name, rows) => {
    const { db } = mockDb(rows);
    await expect(findLikelyDuplicatesOfGeneratedNumber(db, params)).resolves.toEqual([]);
  });

  it('checks every candidate number', async () => {
    const { db } = mockDb([row('MORG110326', null)]);
    await expect(findLikelyDuplicatesOfGeneratedNumber(db, { ...params, candidates: ['MORG110626', 'MORG110326'] })).resolves.toHaveLength(1);
  });
});

describe('findGeneratedNumberHoldersAcrossConversations', () => {
  const params = { conversationId: '123', supplierWid: 'wid-payee', numbers: ['MORG110626'], documentHash: 'hash-new', amountDue: '$1,000.00' };
  const row = (assigned_number: string, amount_due: string | null, workday_invoice_wid: string | null = 'wid-1') => ({ assigned_number, amount_due, workday_invoice_wid });

  it('reads any conversation, by supplier, and does not require a recorded Workday invoice', async () => {
    const { db, query } = mockDb([]);
    await findGeneratedNumberHoldersAcrossConversations(db, { ...params, eventLastDay: '2026-11-06' });
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('supplier_wid = $1');
    expect(sql).not.toContain('conversation_id = ');
    expect(sql).not.toContain('workday_invoice_wid IS NOT NULL');
    expect(query.mock.calls[0][1]).toEqual(['wid-payee', ['MORG110626'], 'hash-new', '2026-11-06', '123']);
  });

  it('matches on the base number, so a draft that took a suffix is found, and on the recorded event day, so a signed draft that came first is found', async () => {
    const { db, query } = mockDb([]);
    await findGeneratedNumberHoldersAcrossConversations(db, { ...params, eventLastDay: '2026-11-06' });
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('(event_last_day IS NULL AND base_number = ANY($2::text[])) OR event_last_day = $4');
  });

  it('uses the base number only for a row with no recorded event day, so a different claim whose signature date equals this event end is not held', async () => {
    const { db, query } = mockDb([]);
    await findGeneratedNumberHoldersAcrossConversations(db, { ...params, eventLastDay: '2026-11-06' });
    const sql = query.mock.calls[0][0];
    expect(sql).not.toMatch(/OR base_number/);
    expect(sql).not.toMatch(/\(base_number = ANY/);
  });

  it('matches the same bytes held by another conversation, whatever number AP notes gave them', async () => {
    const { db, query } = mockDb([]);
    await findGeneratedNumberHoldersAcrossConversations(db, { ...params, numbers: [] });
    expect(query.mock.calls[0][0]).toContain('document_hash = $3 AND conversation_id <> $5');
  });

  it('finds a draft with the same amount, or one whose amount was not stored', async () => {
    const { db } = mockDb([row('MORG110626', '1000.00'), row('MORG110626', null, 'wid-2')]);
    await expect(findGeneratedNumberHoldersAcrossConversations(db, params)).resolves.toEqual([
      { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-1', sameDocument: false },
      { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-2', sameDocument: false },
    ]);
  });

  it('holds the same bytes whatever amount a later read gave, and flags them', async () => {
    const { db } = mockDb([{ ...row('MORG110626', '1000.00'), same_document: true }, { ...row('MORG110626-2', '250.00', 'wid-2'), same_document: false }]);
    await expect(findGeneratedNumberHoldersAcrossConversations(db, { ...params, amountDue: '$1,100.00' })).resolves.toEqual([
      { assignedNumber: 'MORG110626', workdayInvoiceWid: 'wid-1', sameDocument: true },
    ]);
  });

  it('asks the database whether each row is the same document', async () => {
    const { db, query } = mockDb([]);
    await findGeneratedNumberHoldersAcrossConversations(db, params);
    expect(query.mock.calls[0][0]).toContain('(document_hash = $3) AS same_document');
  });

  it('returns a reservation with no Workday invoice recorded, so the caller can hold it as unconfirmed', async () => {
    const { db } = mockDb([row('MORG110626', '1000.00', null)]);
    await expect(findGeneratedNumberHoldersAcrossConversations(db, params)).resolves.toEqual([
      { assignedNumber: 'MORG110626', workdayInvoiceWid: null, sameDocument: false },
    ]);
  });

  it('skips a draft for a different known amount, which is another claim', async () => {
    const { db } = mockDb([row('MORG110626', '250.00')]);
    await expect(findGeneratedNumberHoldersAcrossConversations(db, params)).resolves.toEqual([]);
  });
});

describe('findGeneratedHoldersOfDocuments', () => {
  it('returns every reservation of the payee under the given hashes, recorded or not, whatever its amount', async () => {
    const query = jest.fn().mockResolvedValue([
      { assigned_number: 'MORG111026', workday_invoice_wid: 'wid-1', amount_due: '1000.00' },
      { assigned_number: 'MORG111026-2', workday_invoice_wid: null, amount_due: '250.00' },
    ]);
    await expect(findGeneratedHoldersOfDocuments({ query } as never, { conversationId: 'c1', supplierWid: 'wid-payee', documentHashes: ['old'] })).resolves.toEqual([
      { assignedNumber: 'MORG111026', workdayInvoiceWid: 'wid-1', sharedFirstAttachment: true },
      { assignedNumber: 'MORG111026-2', workdayInvoiceWid: null, sharedFirstAttachment: true },
    ]);
    expect(query.mock.calls[0][0]).toContain('supplier_wid = $2 AND document_hash = ANY($3::text[])');
    expect(query.mock.calls[0][1]).toEqual(['c1', 'wid-payee', ['old']]);
  });

  it('asks nothing when there are no hashes', async () => {
    const query = jest.fn();
    await expect(findGeneratedHoldersOfDocuments({ query } as never, { conversationId: 'c1', supplierWid: 'w', documentHashes: [] })).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('the cross-conversation lookup indexes', () => {
  const { GENERATED_INVOICE_NUMBERS_LOOKUP_INDEXES: indexes, ensureConcurrentIndex } = jest.requireActual('../lib/database.js');

  /** A database whose sessions share one advisory lock and one index, with a build that takes a moment. */
  const fakeDatabase = (indexState: 'valid' | 'invalid' | 'missing') => {
    const state = { index: indexState, locked: false, statements: [] as string[] };
    const connect = jest.fn(async () => ({
      query: jest.fn(async (sql: string) => {
        state.statements.push(sql);
        if (sql.includes('pg_try_advisory_lock')) {
          const granted = !state.locked;
          state.locked = true;
          return { rows: [{ locked: granted }] };
        }
        if (sql.includes('pg_advisory_unlock')) {
          state.locked = false;
          return { rows: [{ unlocked: true }] };
        }
        if (sql.includes('pg_index')) return { rows: state.index === 'invalid' ? [{ '?column?': 1 }] : [] };
        if (sql.startsWith('DROP INDEX')) {
          state.index = 'missing';
          return { rows: [] };
        }
        if (sql.startsWith('CREATE INDEX')) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          state.index = 'valid';
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    }));
    return { db: { connect } as never, state, connect };
  };
  const count = (statements: string[], prefix: string) => statements.filter((sql) => sql.startsWith(prefix)).length;

  it('cover the supplier plus each column the lookup filters on', () => {
    expect(indexes.map((index: { columns: string }) => index.columns)).toEqual([
      '(supplier_wid, base_number)', '(supplier_wid, event_last_day)', '(supplier_wid, document_hash)',
    ]);
  });

  it('are built concurrently, so invoice writes are not blocked', async () => {
    const { db, state } = fakeDatabase('missing');
    await ensureConcurrentIndex(db, indexes[0]);
    expect(state.statements.join('\n')).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_generated_invoice_numbers_supplier_base');
    expect(count(state.statements, 'DROP INDEX')).toBe(0);
    expect(state.index).toBe('valid');
  });

  it('drops a half-built index left by a failed concurrent build and builds it again', async () => {
    const { db, state } = fakeDatabase('invalid');
    await ensureConcurrentIndex(db, indexes[0]);
    const drop = state.statements.findIndex((sql) => sql.startsWith('DROP INDEX CONCURRENTLY IF EXISTS idx_generated_invoice_numbers_supplier_base'));
    expect(drop).toBeGreaterThan(-1);
    expect(drop).toBeLessThan(state.statements.findIndex((sql) => sql.startsWith('CREATE INDEX CONCURRENTLY')));
    expect(state.index).toBe('valid');
  });

  it('lets two starts repair the same invalid index without the second dropping what the first rebuilt', async () => {
    const { db, state } = fakeDatabase('invalid');
    await Promise.all([ensureConcurrentIndex(db, indexes[0]), ensureConcurrentIndex(db, indexes[0])]);
    expect(count(state.statements, 'DROP INDEX')).toBe(1);
    expect(count(state.statements, 'CREATE INDEX')).toBe(1);
    expect(state.index).toBe('valid');
    expect(state.locked).toBe(false);
  });

  it('leaves an index a start already repaired alone when a later start runs', async () => {
    const { db, state } = fakeDatabase('invalid');
    await ensureConcurrentIndex(db, indexes[0]);
    await ensureConcurrentIndex(db, indexes[0]);
    expect(count(state.statements, 'DROP INDEX')).toBe(1);
    expect(state.index).toBe('valid');
  });

  it('gives the lock and the connection back when a build fails, and never stops startup', async () => {
    const release = jest.fn();
    const statements: string[] = [];
    const db = {
      connect: jest.fn(async () => ({
        query: jest.fn(async (sql: string) => {
          statements.push(sql);
          if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
          if (sql.startsWith('CREATE INDEX')) throw new Error('canceled statement');
          return { rows: [] };
        }),
        release,
      })),
    };
    await expect(ensureConcurrentIndex(db as never, indexes[0])).resolves.toBeUndefined();
    expect(statements.some((sql) => sql.includes('pg_advisory_unlock'))).toBe(true);
    expect(release).toHaveBeenCalled();
  });

  it.each([
    ['the unlock errors', async () => { throw new Error('connection terminated'); }],
    ['the unlock reports the lock was not held', async () => ({ rows: [{ unlocked: false }] })],
    ['the unlock cannot be confirmed', async () => ({ rows: [] })],
  ])('closes the connection instead of pooling it when %s', async (_name, unlock) => {
    const release = jest.fn();
    const db = {
      connect: jest.fn(async () => ({
        query: jest.fn(async (sql: string) => {
          if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
          if (sql.includes('pg_advisory_unlock')) return unlock();
          return { rows: [] };
        }),
        release,
      })),
    };
    await expect(ensureConcurrentIndex(db as never, indexes[0])).resolves.toBeUndefined();
    expect(release).toHaveBeenCalledWith(true);
  });

  it('returns the connection to the pool as usual when the unlock succeeds', async () => {
    const release = jest.fn();
    const db = {
      connect: jest.fn(async () => ({
        query: jest.fn(async (sql: string) => (sql.includes('pg_try_advisory_lock') ? { rows: [{ locked: true }] } : { rows: [{ unlocked: true }] })),
        release,
      })),
    };
    await ensureConcurrentIndex(db as never, indexes[0]);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it('never stops startup when no connection can be had', async () => {
    await expect(ensureConcurrentIndex({ connect: jest.fn().mockRejectedValue(new Error('too many clients')) } as never, indexes[0])).resolves.toBeUndefined();
  });
});

describe('releaseGeneratedInvoiceNumber', () => {
  it('deletes only this document\'s reservation, and only while no invoice was created from it', async () => {
    const { db, query } = mockDb([]);
    await releaseGeneratedInvoiceNumber(db, { conversationId: '123', supplierWid: 'wid-payee', documentHash: 'hash-new', assignedNumber: 'MORG110626-2' });
    expect(query).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM conversation_generated_invoice_numbers'), ['123', 'wid-payee', 'hash-new', 'MORG110626-2']);
    expect(query.mock.calls[0][0]).toContain('workday_invoice_wid IS NULL');
  });
});

describe('findGeneratedInvoicesByBaseNumber', () => {
  it('asks for reservations of the base number by letters and digits, leaving out only the excluded document and supplier', async () => {
    const query = jest.fn().mockResolvedValue([{ supplier_wid: 'w', assigned_number: '40417SEP26-2', workday_invoice_wid: 'wid-1', statement_date: '2026-09-25' }]);
    const db = { query, close: jest.fn() } as unknown as DatabaseConnection;

    const found = await findGeneratedInvoicesByBaseNumber(db, { conversationId: '123', numbers: ['40417SEP26', '40417-sep26'], excludeReservation: { documentHash: 'h'.repeat(64), supplierWid: 'w' } });

    expect(found).toEqual([{ supplierWid: 'w', assignedNumber: '40417SEP26-2', workdayInvoiceWid: 'wid-1', statementDate: '2026-09-25' }]);
    expect(query.mock.calls[0][0]).toContain("regexp_replace(base_number, '[^A-Za-z0-9]', '', 'g')");
    expect(query.mock.calls[0][0]).not.toContain('workday_invoice_wid IS NOT NULL');
    expect(query.mock.calls[0][1]).toEqual(['123', ['40417SEP26'], 'h'.repeat(64), 'w']);
  });

  it('does not query when there is no number', async () => {
    const query = jest.fn();
    const db = { query, close: jest.fn() } as unknown as DatabaseConnection;

    await expect(findGeneratedInvoicesByBaseNumber(db, { conversationId: '123', numbers: [] })).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
