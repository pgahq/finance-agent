import {
  DOCUMENT_TYPES,
  closeDatabasePool,
  getDatabaseConfig,
  getDatabaseConnection,
  insertDocument,
  updateDocument,
  deleteDocument,
  searchDocuments,
  searchDocumentsByTypes,
  findSuppliersByNameWord,
  findDocumentsByReferenceId,
  findCompanyByName,
  bulkInsertDocuments,
  bulkUpdateDocuments,
  bulkDeleteDocuments,
  migrateDocumentsTypeCheck,
  getCostCenterRelatedLobsByCodes,
  getCostCenterWorkdayIdsByCodes,
  getOrgWorktagKindsByIds,
} from '../lib/database.js';

// Mock AWS SDK
const mockSecretsSend = jest.fn();
jest.mock('@aws-sdk/client-secrets-manager', () => ({
  SecretsManagerClient: jest.fn().mockImplementation(() => ({
    send: mockSecretsSend
  })),
  GetSecretValueCommand: jest.fn()
}));

const mockQuery = jest.fn();
const mockEnd = jest.fn();
const mockOn = jest.fn();
const mockRelease = jest.fn();
const mockConnect = jest.fn();
const mockPool = {
  query: mockQuery,
  end: mockEnd,
  on: mockOn,
  connect: mockConnect,
};

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => mockPool)
}));

describe('Database Library', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockEnd.mockResolvedValue(undefined);
    mockQuery.mockResolvedValue({ rows: [] });
    mockConnect.mockResolvedValue({ query: mockQuery, release: mockRelease });
    mockSecretsSend.mockResolvedValue({
      SecretString: JSON.stringify({
        username: 'testuser',
        password: 'testpass'
      })
    });
    await closeDatabasePool();
  });

  describe('getDatabaseConfig', () => {
    it('should return database configuration from environment', async () => {
      const env = {
        DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:test-secret',
        DATABASE_CLUSTER_ENDPOINT: 'test-cluster.cluster-xyz.us-east-1.rds.amazonaws.com',
        DATABASE_NAME: 'test_db'
      };

      const mockSecretsClient = require('@aws-sdk/client-secrets-manager').SecretsManagerClient;
      const mockSend = mockSecretsClient().send;
      mockSend.mockResolvedValue({
        SecretString: JSON.stringify({
          username: 'testuser',
          password: 'testpass'
        })
      });

      const config = await getDatabaseConfig(env);

      expect(config).toEqual({
        host: 'test-cluster.cluster-xyz.us-east-1.rds.amazonaws.com',
        port: 5432,
        database: 'test_db',
        user: 'postgres',
        password: '{"username":"testuser","password":"testpass"}'
      });
    });

    it('should handle missing environment variables', async () => {
      const env = {};

      await expect(getDatabaseConfig(env)).rejects.toThrow();
    });
  });

  describe('migrateDocumentsTypeCheck', () => {
    it('recreates the type check with only known document types', async () => {
      const query = jest.fn(async (_sql: string, _params?: unknown[]) => ({
        rows: [] as Array<{ type?: string }>
      }));

      await migrateDocumentsTypeCheck(query);

      expect(query).toHaveBeenCalledWith('BEGIN');
      expect(query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'));
      expect(query).toHaveBeenCalledWith('COMMIT');
      const addSql = query.mock.calls
        .map(([sql]) => sql as string)
        .find((sql) => sql.includes('ADD CONSTRAINT'));
      for (const type of DOCUMENT_TYPES) {
        expect(addSql).toContain(`'${type}'`);
      }
    });

    it('includes unexpected existing types so ADD CONSTRAINT does not fail', async () => {
      const query = jest.fn(async (sql: string) => ({
        rows: sql.includes('SELECT DISTINCT')
          ? [{ type: 'shipping_address' }, { type: 'address' }]
          : []
      }));

      await migrateDocumentsTypeCheck(query);

      const addSql = query.mock.calls
        .map(([sql]) => sql as string)
        .find((sql) => sql.includes('ADD CONSTRAINT'));
      expect(addSql).toContain("'shipping_address'");
      expect(addSql).toContain("'address'");
      expect(addSql).toContain("'supplier'");
    });

    it('rolls back when the constraint cannot be recreated', async () => {
      const query = jest.fn(async (sql: string) => {
        if (sql.includes('ADD CONSTRAINT')) throw new Error('migration failed');
        return { rows: [] };
      });

      await expect(migrateDocumentsTypeCheck(query)).rejects.toThrow('migration failed');
      expect(query).toHaveBeenCalledWith('ROLLBACK');
    });
  });

  describe('getDatabaseConnection', () => {
    it('should create database connection successfully', async () => {
      const env = {
        DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:test-secret',
        DATABASE_CLUSTER_ENDPOINT: 'test-cluster.cluster-xyz.us-east-1.rds.amazonaws.com',
        DATABASE_NAME: 'test_db'
      };

      mockSecretsSend.mockResolvedValue({
        SecretString: JSON.stringify({
          username: 'testuser',
          password: 'testpass'
        })
      });

      mockQuery.mockResolvedValue({ rows: [] });

      const connection = await getDatabaseConnection(env);

      expect(connection).toBeDefined();
      expect(connection.query).toBeDefined();
      // One connection for the schema, then one per lookup index (each repaired under its own lock).
      expect(mockConnect).toHaveBeenCalledTimes(4);
      expect(mockRelease).toHaveBeenCalledTimes(4);
      const initSql = mockQuery.mock.calls.map(([sql]) => String(sql));
      expect(initSql.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS conversation_supplier_invoices'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('ALTER TABLE conversation_supplier_invoices ADD COLUMN IF NOT EXISTS document_kind'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('ALTER TABLE conversation_supplier_invoices ADD COLUMN IF NOT EXISTS booked_supplier_wid'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS conversation_invoice_claims'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS invoice_cluster_plans'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS conversation_generated_invoice_numbers'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('UNIQUE (conversation_id, supplier_wid, document_hash)'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS amount_due'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS contested'))).toBe(true);
      expect(initSql.some((sql) => sql.includes('UNIQUE (conversation_id, supplier_invoice_number)'))).toBe(true);

      const position = (fragment: string) => initSql.findIndex((sql) => sql.includes(fragment));
      const scoringSchema = [
        'CREATE TABLE IF NOT EXISTS agent_invoice_snapshots',
        'idx_agent_invoice_snapshots_conversation',
        'CREATE TABLE IF NOT EXISTS agent_invoice_scores',
        'idx_agent_invoice_scores_entry_read_at',
        'CREATE TABLE IF NOT EXISTS cancel_labels',
        'CREATE TABLE IF NOT EXISTS agent_invoice_touch_daily',
        'CREATE TABLE IF NOT EXISTS agent_invoice_coverage_daily',
        'CREATE OR REPLACE VIEW agent_invoice_touches',
      ];
      for (const fragment of scoringSchema) expect(position(fragment)).toBeGreaterThan(position('invoice_cluster_plans'));
      expect(position('CREATE OR REPLACE VIEW agent_invoice_touches')).toBeGreaterThan(position('CREATE TABLE IF NOT EXISTS agent_invoice_scores'));
      const addJev = position('ADD COLUMN jev_shadow JSONB');
      expect(addJev).toBeGreaterThan(position('CREATE TABLE IF NOT EXISTS agent_invoice_scores'));
      expect(addJev).toBeLessThan(position('idx_agent_invoice_scores_entry_read_at'));
      const addJevSql = initSql[addJev];
      expect(addJevSql).toContain("column_name = 'jev_shadow'");
      expect(addJevSql).toContain('duplicate_column');
    });

    it('resets the pool when schema initialization fails', async () => {
      const env = {
        DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:test-secret',
        DATABASE_CLUSTER_ENDPOINT: 'test-cluster.cluster-xyz.us-east-1.rds.amazonaws.com',
        DATABASE_NAME: 'test_db'
      };

      mockSecretsSend.mockResolvedValue({ SecretString: 'plain-password' });
      mockQuery.mockImplementation(async (sql: string) => {
        if (String(sql).includes('ADD CONSTRAINT documents_type_check')) {
          throw new Error('check constraint "documents_type_check" of relation "documents" is violated by some row');
        }
        return { rows: [] };
      });

      await expect(getDatabaseConnection(env)).rejects.toThrow('documents_type_check');
      expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('ROLLBACK'))).toBe(true);
      expect(mockEnd).toHaveBeenCalled();

      mockQuery.mockResolvedValue({ rows: [] });
      const connection = await getDatabaseConnection(env);
      expect(connection).toBeDefined();
    });

    it('still serves the pool when the touch reporting view cannot be created', async () => {
      await closeDatabasePool();
      const env = {
        DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:test-secret',
        DATABASE_CLUSTER_ENDPOINT: 'test-cluster.cluster-xyz.us-east-1.rds.amazonaws.com',
        DATABASE_NAME: 'test_db'
      };
      mockSecretsSend.mockResolvedValue({ SecretString: 'plain-password' });
      mockEnd.mockClear();
      mockQuery.mockImplementation(async (sql: string) => {
        if (String(sql).includes('CREATE OR REPLACE VIEW agent_invoice_touches')) throw new Error('cannot drop columns from view');
        return { rows: [] };
      });

      await expect(getDatabaseConnection(env)).resolves.toBeDefined();
      expect(mockEnd).not.toHaveBeenCalled();
      expect(mockQuery.mock.calls.some(([sql]) => String(sql).includes('ROLLBACK'))).toBe(true);
    });
  });

  describe('insertDocument', () => {
    it('should insert document successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });

      await insertDocument(
        mockConnection,
        'doc-123',
        'supplier',
        'Test content',
        { name: 'Test Document' },
        [0.1, 0.2, 0.3]
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO documents'),
        ['doc-123', 'supplier', 'Test content', '{"name":"Test Document"}', [0.1, 0.2, 0.3]]
      );
    });

    it('should handle insert errors', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      mockQuery.mockRejectedValue(new Error('Insert failed'));

      await expect(insertDocument(
        mockConnection,
        'doc-123',
        'supplier',
        'Test content',
        { name: 'Test Document' },
        [0.1, 0.2, 0.3]
      )).rejects.toThrow('Insert failed');
    });
  });

  describe('updateDocument', () => {
    it('should update document successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });

      await updateDocument(
        mockConnection,
        'doc-123',
        'supplier',
        'Updated content',
        { name: 'Updated Document' },
        [0.1, 0.2, 0.3]
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE documents'),
        ['doc-123', 'supplier', 'Updated content', '{"name":"Updated Document"}', [0.1, 0.2, 0.3]]
      );
    });
  });

  describe('deleteDocument', () => {
    it('should delete document successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });

      await deleteDocument(mockConnection, 'doc-123', 'supplier');

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM documents'),
        ['doc-123', 'supplier']
      );
    });
  });

  describe('findSuppliersByNameWord', () => {
    it('queries primary and alternate name lines for the whole word only', async () => {
      const row = { workday_id: 'wid-masek', content: 'Company Name: MASEK GOLF CARS', metadata: {} };
      mockQuery.mockResolvedValue([row]);

      const rows = await findSuppliersByNameWord({ query: mockQuery } as never, 'Masek', 25);

      expect(rows).toEqual([row]);
      const [sql, params] = mockQuery.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain("type = 'supplier'");
      expect(sql).toContain('content ~* $1');
      expect(params).toEqual(['(^|\n)(Company Name|Alternate Names): [^\n]*\\mmasek\\M', 25]);
    });

    it('strips regex characters from the word and skips an empty one', async () => {
      mockQuery.mockResolvedValue([]);

      await findSuppliersByNameWord({ query: mockQuery } as never, 'ma.*sek');
      expect((mockQuery.mock.calls[0] as [string, string[]])[1][0]).toContain('\\mmasek\\M');

      mockQuery.mockClear();
      expect(await findSuppliersByNameWord({ query: mockQuery } as never, '.*')).toEqual([]);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('searchDocuments', () => {
    it('should search documents with vector similarity', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      const mockResults = [
        {
          workday_id: 'supplier-1',
          type: 'supplier',
          content: 'Test Supplier content',
          metadata: { name: 'Test Supplier' },
          similarity: 0.95
        }
      ];

      mockQuery.mockResolvedValue(mockResults);

      const result = await searchDocuments(
        mockConnection,
        [0.1, 0.2, 0.3],
        'test query',
        'supplier',
        10
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('SELECT'),
        ['supplier', 10, '%test query%', 'test query']
      );
      expect(result).toEqual(mockResults);
    });

    it('breaks equal scores by Workday ID so the order does not depend on the plan', async () => {
      mockQuery.mockResolvedValue([]);

      await searchDocuments({ query: mockQuery, close: jest.fn() }, [0.1, 0.2, 0.3], 'Net 30', 'payment_terms', 10);

      expect(mockQuery.mock.calls[0][0] as string).toContain('ORDER BY similarity DESC, workday_id ASC');
    });

    it('does not boost company substring LIKE to 1.0', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      mockQuery.mockResolvedValue([]);

      await searchDocuments(
        mockConnection,
        [0.1, 0.2, 0.3],
        'PGA of America',
        'company',
        10
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'companyName'"),
        ['company', 10, '%pga of america%', 'PGA of America']
      );
      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain("$1 <> 'company' AND LOWER(content) LIKE LOWER($3)");
      expect(sql).toContain("TRIM(LOWER(COALESCE(metadata->>'companyName', ''))) = LOWER(TRIM($4))");
      expect(sql).toContain("TRIM(LOWER(COALESCE(metadata->>'companyReferenceId', ''))) = LOWER(TRIM($4))");
    });

    it('boosts an exact Finance Agent alias to 1.0 without company LIKE', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      mockQuery.mockResolvedValue([]);

      await searchDocuments(
        mockConnection,
        [0.1, 0.2, 0.3],
        'PGA of America',
        'company',
        10
      );

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain("jsonb_array_elements_text(");
      expect(sql).toContain("metadata->'financeAgentAliases'");
      expect(sql).toContain("$1 <> 'company' AND LOWER(content) LIKE LOWER($3)");
      expect(sql).not.toContain("WHEN $1 = 'company' AND LOWER(content) LIKE");
    });

    it('should handle search errors', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };

      mockQuery.mockRejectedValue(new Error('Search failed'));

      await expect(searchDocuments(
        mockConnection,
        [0.1, 0.2, 0.3],
        'test query',
        'supplier',
        10
      )).rejects.toThrow('Search failed');
    });
  });

  describe('searchDocumentsByTypes', () => {
    it('ranks documents across types by metadata exactness then vector similarity', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      const mockResults = [
        {
          workday_id: 'company-wid-912',
          type: 'company',
          content: 'PGA Company',
          metadata: { companyReferenceId: '912' },
          similarity: 1
        }
      ];
      mockQuery.mockResolvedValue(mockResults);

      const result = await searchDocumentsByTypes(
        mockConnection,
        [0.1, 0.2, 0.3],
        '912',
        ['company', 'cost_center'],
        8
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('type = ANY($1)'),
        [['company', 'cost_center'], 8, '912']
      );
      expect(result).toEqual(mockResults);
    });
  });

  describe('findDocumentsByReferenceId', () => {
    it('exact-matches code, referenceId, and companyReferenceId across selected types', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      const mockResults = [
        {
          workday_id: 'company-wid-912',
          type: 'company',
          content: 'PGA Company',
          metadata: { companyReferenceId: '912', companyName: 'PGA Company' }
        }
      ];
      mockQuery.mockResolvedValue(mockResults);

      const result = await findDocumentsByReferenceId(
        mockConnection,
        '912',
        ['company', 'cost_center', 'fund', 'lob', 'spend_category']
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'companyReferenceId'"),
        [['company', 'cost_center', 'fund', 'lob', 'spend_category'], ['912']]
      );
      expect(result).toEqual(mockResults);
    });

    it('returns an empty array without querying when the code is blank', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };

      await expect(findDocumentsByReferenceId(mockConnection, '  ', ['company'])).resolves.toEqual([]);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe('findCompanyByName', () => {
    it('should return the cached company when the name matches', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      mockQuery.mockResolvedValue([{
        workday_id: 'pga-america-wid',
        metadata: { companyName: 'The Professional Golfers Association of America' }
      }]);

      const result = await findCompanyByName(
        mockConnection,
        'The Professional Golfers Association of America'
      );

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'companyName'"),
        ['company', ['the professional golfers association of america']]
      );
      expect(result).toEqual({
        workdayId: 'pga-america-wid',
        companyName: 'The Professional Golfers Association of America'
      });
    });

    it('prefers the first matching name in the provided list', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      mockQuery.mockResolvedValue([{
        workday_id: 'official-wid',
        metadata: { companyName: 'The Professional Golfers Association of America' }
      }]);

      const result = await findCompanyByName(mockConnection, [
        'The Professional Golfers Association of America',
        'PGA of America',
      ]);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('array_position($2::text[], LOWER(metadata->>\'companyName\'))'),
        ['company', [
          'the professional golfers association of america',
          'pga of america',
        ]]
      );
      expect(result).toEqual({
        workdayId: 'official-wid',
        companyName: 'The Professional Golfers Association of America'
      });
    });

    it('should return undefined when no company matches', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };
      mockQuery.mockResolvedValue([]);

      await expect(findCompanyByName(mockConnection, 'Missing Company')).resolves.toBeUndefined();
    });
  });

  describe('bulkInsertDocuments', () => {
    it('should bulk insert documents successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };
      const documents = [
        {
          workdayId: 'doc-1',
          type: 'supplier' as const,
          content: 'Content 1',
          metadata: { name: 'Doc 1' },
          embedding: [0.1, 0.2, 0.3]
        },
        {
          workdayId: 'doc-2',
          type: 'supplier' as const,
          content: 'Content 2',
          metadata: { name: 'Doc 2' },
          embedding: [0.4, 0.5, 0.6]
        }
      ];

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });

      const result = await bulkInsertDocuments(mockConnection, documents);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO documents'),
        expect.any(Array)
      );
      expect(result).toBeUndefined(); // bulkInsertDocuments doesn't return values
    });
  });

  describe('bulkUpdateDocuments', () => {
    it('should bulk update documents successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };
      const updates = [
        { 
          workdayId: 'doc-1', 
          type: 'supplier' as const,
          content: 'Updated 1',
          metadata: { name: 'Updated Doc 1' },
          embedding: [0.1, 0.2, 0.3]
        },
        { 
          workdayId: 'doc-2', 
          type: 'supplier' as const,
          content: 'Updated 2',
          metadata: { name: 'Updated Doc 2' },
          embedding: [0.4, 0.5, 0.6]
        }
      ];

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });

      const result = await bulkUpdateDocuments(mockConnection, updates);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE documents'),
        expect.any(Array)
      );
      expect(result).toBeUndefined(); // bulkUpdateDocuments doesn't return values
    });

    it('keeps the existing embedding when none is provided', async () => {
      const mockConnection = {
        query: mockQuery,
        close: jest.fn()
      };

      await bulkUpdateDocuments(mockConnection, [{
        workdayId: 'doc-1',
        type: 'cost_center',
        content: 'Cost Center Name: Building Services',
        metadata: { relatedLob: { allowedReferenceIds: ['LOB-Building_Services'] } },
      }]);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('SET content = $3, metadata = $4, updated_at = CURRENT_TIMESTAMP'),
        ['doc-1', 'cost_center', 'Cost Center Name: Building Services', expect.any(String)]
      );
      expect(mockQuery.mock.calls.some(([sql]: [string]) => typeof sql === 'string' && sql.includes('embedding'))).toBe(false);
    });
  });

  describe('bulkDeleteDocuments', () => {
    it('should bulk delete documents successfully', async () => {
      const mockConnection = { 
        query: mockQuery,
        close: jest.fn()
      };
      const workdayIds = ['doc-1', 'doc-2'];
      const type = 'supplier';

      mockQuery.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }] });

      const result = await bulkDeleteDocuments(mockConnection, workdayIds, type);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM documents'),
        [['doc-1', 'doc-2'], 'supplier']
      );
      expect(result).toBe(0); // bulkDeleteDocuments returns row count
    });
  });

  describe('getCostCenterRelatedLobsByCodes', () => {
    it('indexes related LOB metadata by cost center code and workday id', async () => {
      const relatedLob = {
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: ['LOB-Facilities'],
      };
      const mockConnection = {
        query: jest.fn().mockResolvedValue([
          { workday_id: 'cc-wid-1', metadata: { code: 'CC-Building Services-PBG', relatedLob } }
        ]),
        close: jest.fn()
      };

      const result = await getCostCenterRelatedLobsByCodes(
        mockConnection,
        ['CC-Building Services-PBG', 'CC-Building Services-PBG']
      );

      expect(mockConnection.query).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'code' = ANY($1::text[])"),
        [expect.arrayContaining(['CC-Building Services-PBG', 'CC-Building_Services-PBG'])]
      );
      expect(result.get('CC-Building Services-PBG')).toEqual({
        requiredOnTransaction: true,
        defaultReferenceId: 'LOB-Facilities',
        allowedReferenceIds: ['LOB-Facilities'],
        defaultIds: [{ type: 'Organization_Reference_ID', value: 'LOB-Facilities' }],
        allowedIds: [{ type: 'Organization_Reference_ID', value: 'LOB-Facilities' }],
      });
      expect(result.get('cc-wid-1')).toEqual(result.get('CC-Building Services-PBG'));
    });

    it('matches cost center codes with spaces or underscores', async () => {
      const relatedLob = {
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['Building Services'],
      };
      const mockConnection = {
        query: jest.fn().mockResolvedValue([
          { workday_id: 'cc-wid-1', metadata: { code: 'CC-Building_Services-PBG', relatedLob } }
        ]),
        close: jest.fn()
      };

      const result = await getCostCenterRelatedLobsByCodes(
        mockConnection,
        ['CC-Building Services-PBG']
      );

      expect(mockConnection.query).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'code' = ANY($1::text[])"),
        [expect.arrayContaining(['CC-Building Services-PBG', 'CC-Building_Services-PBG'])]
      );
      expect(result.get('CC-Building Services-PBG')).toEqual({
        requiredOnTransaction: true,
        defaultReferenceId: null,
        allowedReferenceIds: ['Building Services'],
        defaultIds: [],
        allowedIds: [{ type: 'Organization_Reference_ID', value: 'Building Services' }],
      });
      expect(result.get('CC-Building_Services-PBG')).toEqual(result.get('CC-Building Services-PBG'));
    });

    it('returns an empty map when no ids are provided', async () => {
      const mockConnection = {
        query: jest.fn(),
        close: jest.fn()
      };

      const result = await getCostCenterRelatedLobsByCodes(mockConnection, []);
      expect(result.size).toBe(0);
      expect(mockConnection.query).not.toHaveBeenCalled();
    });
  });

  describe('getCostCenterWorkdayIdsByCodes', () => {
    it('indexes cost center Workday ids by code and workday id', async () => {
      const mockConnection = {
        query: jest.fn().mockResolvedValue([
          { workday_id: 'cc-wid-1', metadata: { code: 'CC-Enterprise Technology' } }
        ]),
        close: jest.fn()
      };

      const result = await getCostCenterWorkdayIdsByCodes(
        mockConnection,
        ['CC-Enterprise Technology']
      );

      expect(mockConnection.query).toHaveBeenCalledWith(
        expect.stringContaining("metadata->>'code' = ANY($1::text[])"),
        [expect.arrayContaining(['CC-Enterprise Technology', 'CC-Enterprise_Technology'])]
      );
      expect(result.get('CC-Enterprise Technology')).toBe('cc-wid-1');
      expect(result.get('cc-wid-1')).toBe('cc-wid-1');
    });

    it('returns an empty map when no ids are provided', async () => {
      const mockConnection = {
        query: jest.fn(),
        close: jest.fn()
      };

      const result = await getCostCenterWorkdayIdsByCodes(mockConnection, []);
      expect(result.size).toBe(0);
      expect(mockConnection.query).not.toHaveBeenCalled();
    });
  });

  describe('getOrgWorktagKindsByIds', () => {
    it('maps cached LOB and event WIDs and LOB reference IDs to their kind', async () => {
      const mockConnection = {
        query: jest.fn().mockResolvedValue([
          { workday_id: 'lob-wid-1', type: 'lob', metadata: { referenceId: 'LOB-Communications' } },
          { workday_id: 'event-wid-1', type: 'event', metadata: { name: '2026 Womens PGA Championship' } },
        ]),
        close: jest.fn()
      };

      const result = await getOrgWorktagKindsByIds(mockConnection, ['lob-wid-1', 'event-wid-1', 'LOB-Communications']);

      expect(mockConnection.query).toHaveBeenCalledWith(
        expect.stringContaining("type IN ('lob', 'event')"),
        [
          ['lob-wid-1', 'event-wid-1', 'LOB-Communications'],
          ['lob-wid-1', 'event-wid-1', 'lob-communications'],
        ]
      );
      expect(result.get('lob-wid-1')).toBe('lob');
      expect(result.get('lob-communications')).toBe('lob');
      expect(result.get('event-wid-1')).toBe('event');
    });

    it('returns an empty map without querying when no ids are provided', async () => {
      const mockConnection = { query: jest.fn(), close: jest.fn() };
      const result = await getOrgWorktagKindsByIds(mockConnection, []);
      expect(result.size).toBe(0);
      expect(mockConnection.query).not.toHaveBeenCalled();
    });
  });
});
