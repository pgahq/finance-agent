import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { debug } from '@pga/logger';
import { ensureCoverageReporting, ensureTouchReporting } from './touch_reporting.js';
import { Pool, PoolClient } from 'pg';
import { parseRelatedLob, type RelatedLob } from './related_worktags.js';

// Database configuration interface
export interface DatabaseConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export const DOCUMENT_TYPES = [
  'supplier',
  'invoice',
  'company',
  'cost_center',
  'payment_terms',
  'event',
  'lob',
  'fund',
  'spend_category',
  'employee',
] as const;

export type DocumentType = (typeof DOCUMENT_TYPES)[number];

// Document interface
export interface Document {
  id: string;
  workday_id: string;
  type: DocumentType;
  content: string;
  metadata: Record<string, any>;
  embedding: number[];
  created_at: Date;
}

// Database connection interface
export interface DatabaseConnection {
  query: (sql: string, params?: any[]) => Promise<any[]>;
  close: () => Promise<void>;
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function documentsTypeCheckSql(types: readonly string[]): string {
  return `CHECK (type IN (${types.map(sqlStringLiteral).join(', ')}))`;
}

// Database schema creation
export const CREATE_DOCUMENTS_TABLE = `
  CREATE TABLE IF NOT EXISTS documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workday_id VARCHAR(255) NOT NULL,
    type VARCHAR(20) NOT NULL ${documentsTypeCheckSql(DOCUMENT_TYPES)},
    content TEXT NOT NULL,
    metadata JSONB,
    embedding VECTOR(1536),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`;

// Create indexes for performance
export const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_documents_type ON documents(type);`,
  `CREATE INDEX IF NOT EXISTS idx_documents_workday_id ON documents(workday_id);`,
  `CREATE INDEX IF NOT EXISTS idx_documents_embedding ON documents USING ivfflat (embedding vector_cosine_ops);`
];

export const CREATE_CONVERSATION_SUPPLIER_INVOICES_TABLE = `
  CREATE TABLE IF NOT EXISTS conversation_supplier_invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id VARCHAR(255) NOT NULL,
    supplier_invoice_number VARCHAR(255) NOT NULL,
    supplier_wid VARCHAR(255),
    workday_invoice_wid VARCHAR(255) NOT NULL,
    workday_invoice_number VARCHAR(255),
    last_processed_received_at BIGINT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (conversation_id, supplier_invoice_number)
  );
`;

// A credit memo is booked as a Supplier Invoice Adjustment, which resend and duplicate checks must read differently
// from a supplier invoice.
export const ADD_CONVERSATION_SUPPLIER_INVOICES_DOCUMENT_KIND = `
  ALTER TABLE conversation_supplier_invoices ADD COLUMN IF NOT EXISTS document_kind VARCHAR(32) NOT NULL DEFAULT 'invoice';
`;

// The supplier Workday books the document on, which a matched PO can set to a different one than supplier_wid. Empty
// string is the default supplier; NULL is an older row whose booked supplier was never recorded.
export const ADD_CONVERSATION_SUPPLIER_INVOICES_BOOKED_SUPPLIER = `
  ALTER TABLE conversation_supplier_invoices ADD COLUMN IF NOT EXISTS booked_supplier_wid VARCHAR(64);
`;

// Supplier invoice numbers the agent made up for invoices that print none, one row per source document in a
// conversation. The assigned number is stable across re-triggers (same document hash, same number) and a sibling
// invoice that generates the same number takes the supplier-plus-service-date number, then -2, -3 ... suffixes.
export const CREATE_CONVERSATION_GENERATED_INVOICE_NUMBERS_TABLE = `
  CREATE TABLE IF NOT EXISTS conversation_generated_invoice_numbers (
    conversation_id VARCHAR(255) NOT NULL,
    supplier_wid VARCHAR(255) NOT NULL,
    assigned_number VARCHAR(255) NOT NULL,
    base_number VARCHAR(255) NOT NULL,
    document_hash CHAR(64) NOT NULL,
    amount_due VARCHAR(32),
    contested BOOLEAN NOT NULL DEFAULT FALSE,
    workday_invoice_wid VARCHAR(255),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (conversation_id, supplier_wid, assigned_number),
    UNIQUE (conversation_id, supplier_wid, document_hash)
  );
`;

export const ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_AMOUNT_DUE = `
  ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS amount_due VARCHAR(32);
`;

// The last day of the event a reimbursement claims, so the same claim can be found across conversations whichever date
// (event end or signature) gave each copy its number.
export const ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_EVENT_LAST_DAY = `
  ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS event_last_day VARCHAR(10);
`;

// The date of the statement a generated number was reserved for, so a later copy of that statement is told apart from a
// different statement of the same account in the same month.
export const ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_STATEMENT_DATE = `
  ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS statement_date VARCHAR(10);
`;

// The cross-conversation duplicate lookup filters by supplier and then by base number, event day or document hash; the
// table's own keys all start with the conversation, so these keep that lookup off a full scan as the table grows.
// They are built CONCURRENTLY so invoice writes are never blocked (see ensureConcurrentIndex).
export const GENERATED_INVOICE_NUMBERS_LOOKUP_INDEXES = [
  { name: 'idx_generated_invoice_numbers_supplier_base', columns: '(supplier_wid, base_number)' },
  { name: 'idx_generated_invoice_numbers_supplier_event_day', columns: '(supplier_wid, event_last_day)' },
  { name: 'idx_generated_invoice_numbers_supplier_document', columns: '(supplier_wid, document_hash)' },
];

// Held on one connection while an index is checked, dropped and built, so two cold starts never repair the same index
// at once (one dropping an index the other just rebuilt).
const INDEX_REPAIR_LOCK_KEY = 7297001;

/**
 * Builds an index without blocking writes. A concurrent build that fails leaves an invalid index that
 * `IF NOT EXISTS` would then skip forever, so an invalid one is dropped and rebuilt. The validity check, the drop and
 * the build run on one connection under a session advisory lock; a start that finds the lock taken skips the index,
 * because another start is already repairing it. The index only speeds up a lookup, so a failure here is logged and
 * never stops startup.
 */
export async function ensureConcurrentIndex(
  db: { connect: () => Promise<PoolClient> },
  index: { name: string; columns: string },
  table = 'conversation_generated_invoice_numbers'
): Promise<void> {
  let client: PoolClient | undefined;
  // A session that may still hold the lock is closed instead of returned to the pool, which would keep the lock.
  let discardClient = false;
  try {
    client = await db.connect();
    const lock = await client.query('SELECT pg_try_advisory_lock($1) AS locked', [INDEX_REPAIR_LOCK_KEY]);
    if (!lock.rows[0]?.locked) {
      debug('Another start is building indexes; skipping', { index: index.name });
      return;
    }
    try {
      const invalid = await client.query(
        `SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1 AND NOT i.indisvalid`,
        [index.name]
      );
      if (invalid.rows.length) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
      await client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${index.name} ON ${table} ${index.columns}`);
    } finally {
      try {
        const unlock = await client.query('SELECT pg_advisory_unlock($1) AS unlocked', [INDEX_REPAIR_LOCK_KEY]);
        if (unlock.rows[0]?.unlocked !== true) discardClient = true;
      } catch (error) {
        discardClient = true;
        debug('Could not release the index lock; closing its connection', { error });
      }
    }
  } catch (error) {
    debug('Could not build index; the lookup will scan until a later start builds it', { index: index.name, error });
  } finally {
    client?.release(discardClient || undefined);
  }
}

export const ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_CONTESTED = `
  ALTER TABLE conversation_generated_invoice_numbers ADD COLUMN IF NOT EXISTS contested BOOLEAN NOT NULL DEFAULT FALSE;
`;

// Short-lived claim taken before any Workday create or update for a conversation invoice, so two
// racing triggers cannot both write. A claim older than the processor timeout can be taken over.
export const CREATE_CONVERSATION_INVOICE_CLAIMS_TABLE = `
  CREATE TABLE IF NOT EXISTS conversation_invoice_claims (
    conversation_id VARCHAR(255) NOT NULL,
    supplier_invoice_number VARCHAR(255) NOT NULL,
    claim_token VARCHAR(64) NOT NULL,
    claimed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (conversation_id, supplier_invoice_number)
  );
`;

// One row per invoice cluster of a grouped create-invoice request, so each cluster is processed once
// and a cluster that was never dispatched or failed stays visible.
export const CREATE_INVOICE_CLUSTER_PLANS_TABLE = `
  CREATE TABLE IF NOT EXISTS invoice_cluster_plans (
    plan_id UUID NOT NULL,
    cluster_index INTEGER NOT NULL,
    conversation_id VARCHAR(255),
    file_names JSONB NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    workday_invoice_wid VARCHAR(255),
    claimed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (plan_id, cluster_index)
  );
`;

// One row per finance-agent write to a supplier invoice, read back from Workday after the write.
// The scorer diffs what AP later saved against the latest row.
export const CREATE_AGENT_INVOICE_SNAPSHOTS_TABLE = `
  CREATE TABLE IF NOT EXISTS agent_invoice_snapshots (
    workday_invoice_wid VARCHAR(255) NOT NULL,
    write_seq INTEGER NOT NULL,
    source VARCHAR(32) NOT NULL,
    workday_invoice_number VARCHAR(255),
    fields JSONB NOT NULL,
    conversation_id VARCHAR(255),
    s3_keys JSONB,
    attachment_kinds JSONB,
    release_sha VARCHAR(64),
    clustering_mode VARCHAR(16),
    pre_write_diff JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (workday_invoice_wid, write_seq)
  );
`;

export const CREATE_AGENT_INVOICE_SNAPSHOTS_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_snapshots_conversation ON agent_invoice_snapshots(conversation_id);`,
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_snapshots_created_at ON agent_invoice_snapshots(created_at);`,
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_snapshots_source_wid ON agent_invoice_snapshots(source, workday_invoice_wid, created_at);`,
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_snapshots_suppliers_invoice_number ON agent_invoice_snapshots((fields->>'suppliersInvoiceNumber'));`,
];

// One row per agent-written invoice: the entry read when AP submits it and the final read at a terminal state.
export const CREATE_AGENT_INVOICE_SCORES_TABLE = `
  CREATE TABLE IF NOT EXISTS agent_invoice_scores (
    workday_invoice_wid VARCHAR(255) PRIMARY KEY,
    workday_invoice_number VARCHAR(255),
    origin VARCHAR(32),
    conversation_id VARCHAR(255),
    entry_status VARCHAR(64),
    entry_read_at TIMESTAMP,
    entry_fields JSONB,
    entry_diff JSONB,
    final_status VARCHAR(64),
    final_read_at TIMESTAMP,
    late_diff JSONB,
    outcome VARCHAR(32),
    cancel_reason TEXT,
    cancel_attribution VARCHAR(16),
    cancel_basis VARCHAR(64),
    cancel_evidence JSONB,
    hold_reason TEXT,
    release_sha VARCHAR(64),
    clustering_mode VARCHAR(16),
    terminal BOOLEAN NOT NULL DEFAULT false,
    jev_shadow JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`;

/**
 * Adds `jev_shadow` to a table created before it existed. Nullable and additive, so an older deploy (whose upsert never
 * names the column) keeps working and a revert needs no repair. The check runs first so a table that has the column
 * takes no lock at cold start; if two cold starts both pass it, the second `ALTER` waits and skips on `duplicate_column`.
 */
export const ADD_AGENT_INVOICE_SCORES_JEV_SHADOW = `
  DO $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'agent_invoice_scores'
         AND column_name = 'jev_shadow'
    ) THEN
      ALTER TABLE agent_invoice_scores ADD COLUMN jev_shadow JSONB;
    END IF;
  EXCEPTION WHEN duplicate_column THEN
    NULL;
  END
  $$;
`;

// The digests and touch rollup select scores by when they were read.
export const CREATE_AGENT_INVOICE_SCORES_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_scores_entry_read_at ON agent_invoice_scores(entry_read_at);`,
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_scores_final_read_at ON agent_invoice_scores(final_read_at);`,
  `CREATE INDEX IF NOT EXISTS idx_agent_invoice_scores_latest_read ON agent_invoice_scores((GREATEST(entry_read_at, final_read_at, updated_at)));`,
];

// AP's own call on an unattributed cancel; overrides the scorer's rules for that invoice.
export const CREATE_CANCEL_LABELS_TABLE = `
  CREATE TABLE IF NOT EXISTS cancel_labels (
    workday_invoice_wid VARCHAR(255) PRIMARY KEY,
    attribution VARCHAR(16) NOT NULL CHECK (attribution IN ('agent', 'business')),
    note TEXT,
    labeled_by VARCHAR(255),
    labeled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`;

export async function migrateDocumentsTypeCheck(
  query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<{ type?: string }> }>
): Promise<void> {
  await query('BEGIN');
  try {
    await query(`SELECT pg_advisory_xact_lock(hashtext('finance-agent:documents_type_check'))`);
    const extrasResult = await query(
      `SELECT DISTINCT type FROM documents WHERE type <> ALL($1::text[])`,
      [[...DOCUMENT_TYPES]]
    );
    const extras = extrasResult.rows
      .map((row) => row.type)
      .filter((type): type is string => typeof type === 'string' && type.length > 0);

    if (extras.length > 0) {
      debug(
        'documents.type values outside DocumentType allowlist (included in CHECK to avoid startup failure):',
        extras
      );
    }

    const checkTypes = [...new Set<string>([...DOCUMENT_TYPES, ...extras])];
    await query(`ALTER TABLE documents DROP CONSTRAINT IF EXISTS documents_type_check`);
    await query(
      `ALTER TABLE documents ADD CONSTRAINT documents_type_check ${documentsTypeCheckSql(checkTypes)}`
    );
    await query('COMMIT');
  } catch (error) {
    await query('ROLLBACK');
    throw error;
  }
}

// Enable pgvector extension
export const ENABLE_PGVECTOR = `CREATE EXTENSION IF NOT EXISTS vector;`;

// Get database configuration from environment and Secrets Manager
export async function getDatabaseConfig(env: NodeJS.ProcessEnv): Promise<DatabaseConfig> {
  const secretArn = env.DATABASE_SECRET_ARN;
  const clusterEndpoint = env.DATABASE_CLUSTER_ENDPOINT;
  const databaseName = env.DATABASE_NAME || 'finance_agent';

  if (!secretArn || !clusterEndpoint) {
    throw new Error('Database configuration not found in environment variables');
  }

  debug('Retrieving database credentials from Secrets Manager');

  try {
    const secretsClient = new SecretsManagerClient({});
    const command = new GetSecretValueCommand({ SecretId: secretArn });
    const response = await secretsClient.send(command);

    if (!response.SecretString) {
      throw new Error('No secret value found in Secrets Manager');
    }

    // CloudFormation GenerateSecretString creates a plain password string
    const password = response.SecretString;

    return {
      host: clusterEndpoint,
      port: 5432,
      database: databaseName,
      user: 'postgres',
      password: password
    };
  } catch (error) {
    debug('Error retrieving database credentials:', error);
    throw new Error(`Failed to retrieve database credentials: ${error}`);
  }
}

// Global connection pool
let pool: Pool | null = null;

// Initialize database connection
export async function getDatabaseConnection(env: NodeJS.ProcessEnv): Promise<DatabaseConnection> {
  if (!pool) {
    debug('Creating new database connection pool');

    const config = await getDatabaseConfig(env);

    pool = new Pool({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.user,
      password: config.password,
      max: 10, // Maximum number of connections in the pool
      idleTimeoutMillis: 30000, // Close idle connections after 30 seconds
      connectionTimeoutMillis: 2000, // Return error after 2 seconds if connection could not be established
    });

    debug('Database connection established');
    debug('Initializing database schema...');

    try {
      // Enable pgvector extension
      await pool.query(ENABLE_PGVECTOR);

      // Create documents table
      await pool.query(CREATE_DOCUMENTS_TABLE);

      // Create indexes
      for (const indexSql of CREATE_INDEXES) {
        await pool.query(indexSql);
      }

      // Conversation invoice registry (create-invoice resend dedupe); its UNIQUE key is the lookup index
      await pool.query(CREATE_CONVERSATION_SUPPLIER_INVOICES_TABLE);
      await pool.query(ADD_CONVERSATION_SUPPLIER_INVOICES_DOCUMENT_KIND);
      await pool.query(ADD_CONVERSATION_SUPPLIER_INVOICES_BOOKED_SUPPLIER);
      await pool.query(CREATE_CONVERSATION_INVOICE_CLAIMS_TABLE);
      await pool.query(CREATE_CONVERSATION_GENERATED_INVOICE_NUMBERS_TABLE);
      await pool.query(ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_AMOUNT_DUE);
      await pool.query(ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_CONTESTED);
      await pool.query(ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_EVENT_LAST_DAY);
      await pool.query(ADD_CONVERSATION_GENERATED_INVOICE_NUMBERS_STATEMENT_DATE);
      for (const index of GENERATED_INVOICE_NUMBERS_LOOKUP_INDEXES) {
        await ensureConcurrentIndex(pool, index);
      }
      await pool.query(CREATE_INVOICE_CLUSTER_PLANS_TABLE);

      // Agent invoice scoring: snapshots of each agent write, per-invoice scores, and AP cancel labels
      await pool.query(CREATE_AGENT_INVOICE_SNAPSHOTS_TABLE);
      for (const indexSql of CREATE_AGENT_INVOICE_SNAPSHOTS_INDEXES) {
        await pool.query(indexSql);
      }
      await pool.query(CREATE_AGENT_INVOICE_SCORES_TABLE);
      await pool.query(ADD_AGENT_INVOICE_SCORES_JEV_SHADOW);
      for (const indexSql of CREATE_AGENT_INVOICE_SCORES_INDEXES) {
        await pool.query(indexSql);
      }
      await pool.query(CREATE_CANCEL_LABELS_TABLE);

      const migrationClient = await pool.connect();
      try {
        await migrateDocumentsTypeCheck((sql, params) => migrationClient.query(sql, params));
        // After agent_invoice_scores exists: touch reporting view and daily rollup table. Reporting must never
        // block invoice processing, so a failure here is logged and the pool is still served.
        try {
          await ensureTouchReporting((sql, params) => migrationClient.query(sql, params));
        } catch (reportingError) {
          debug('Could not create touch reporting objects; continuing without them', reportingError);
        }
        try {
          await ensureCoverageReporting((sql, params) => migrationClient.query(sql, params));
        } catch (reportingError) {
          debug('Could not create the agent coverage table; continuing without it', reportingError);
        }
      } finally {
        migrationClient.release();
      }
    } catch (error) {
      debug('Error initializing database schema:', error);
      try {
        await pool.end();
      } catch (closeError) {
        debug('Error closing pool after schema init failure:', closeError);
      }
      pool = null;
      throw error;
    }

    // Handle pool errors
    pool.on('error', (err: Error) => {
      debug('Database pool error:', err);
    });
  }

  return {
    query: async (sql: string, params?: any[]) => {
      debug('Executing database query:', sql.substring(0, 100) + '...');

      try {
        const result = await pool!.query(sql, params);
        debug(`Query executed successfully, returned ${result.rows.length} rows`);
        return result.rows;
      } catch (error) {
        debug('Database query error:', error);
        throw error;
      }
    },
    close: async () => {
      await closeDatabasePool();
    }
  };
}

export async function closeDatabasePool(): Promise<void> {
  if (!pool) return;
  debug('Closing database connection pool');
  await pool.end();
  pool = null;
}

// Document CRUD operations
export async function insertDocument(
  db: DatabaseConnection,
  workdayId: string,
  type: DocumentType,
  content: string,
  metadata: Record<string, any>,
  embedding: number[]
): Promise<void> {
  try {
    await db.query(`
      INSERT INTO documents (workday_id, type, content, metadata, embedding)
      VALUES ($1, $2, $3, $4, $5)
    `, [workdayId, type, content, JSON.stringify(metadata), embedding]);

    debug(`Document inserted: ${type} - ${workdayId}`);
  } catch (error) {
    debug(`Error inserting document ${type} - ${workdayId}:`, error);
    throw error;
  }
}

export async function updateDocument(
  db: DatabaseConnection,
  workdayId: string,
  type: DocumentType,
  content: string,
  metadata: Record<string, any>,
  embedding: number[]
): Promise<void> {
  try {
    await db.query(`
      UPDATE documents 
      SET content = $3, metadata = $4, embedding = $5, updated_at = CURRENT_TIMESTAMP
      WHERE workday_id = $1 AND type = $2
    `, [workdayId, type, content, JSON.stringify(metadata), embedding]);

    debug(`Document updated: ${type} - ${workdayId}`);
  } catch (error) {
    debug(`Error updating document ${type} - ${workdayId}:`, error);
    throw error;
  }
}

export async function deleteDocument(
  db: DatabaseConnection,
  workdayId: string,
  type: DocumentType
): Promise<void> {
  try {
    await db.query(`
      DELETE FROM documents 
      WHERE workday_id = $1 AND type = $2
    `, [workdayId, type]);

    debug(`Document deleted: ${type} - ${workdayId}`);
  } catch (error) {
    debug(`Error deleting document ${type} - ${workdayId}:`, error);
    throw error;
  }
}

export async function deleteAllDocumentsByType(
  db: DatabaseConnection,
  type: DocumentType
): Promise<number> {
  try {
    const result = await db.query(`
      DELETE FROM documents
      WHERE type = $1
      RETURNING workday_id
    `, [type]);

    const deletedCount = result.length || 0;
    debug(`Deleted ${deletedCount} documents of type: ${type}`);
    return deletedCount;
  } catch (error) {
    debug(`Error deleting all documents of type ${type}:`, error);
    throw error;
  }
}

type ReferenceDocument = {
  workday_id: string;
  type: DocumentType;
  content: string;
  metadata: Record<string, any>;
};

function metadataReferenceKeys(metadata: Record<string, unknown> | undefined): string[] {
  if (!metadata) return [];
  return ['code', 'referenceId', 'companyReferenceId']
    .map((key) => metadata[key])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim().toLowerCase());
}

export async function findDocumentsByReferenceIds(
  db: DatabaseConnection,
  referenceIds: string[],
  types: readonly DocumentType[]
): Promise<Map<string, ReferenceDocument[]>> {
  const uniqueCodes = [...new Set(referenceIds.map((code) => code.trim()).filter(Boolean))];
  const grouped = new Map<string, ReferenceDocument[]>(uniqueCodes.map((code) => [code, []]));
  if (uniqueCodes.length === 0 || types.length === 0) return grouped;

  try {
    const results = await db.query(`
      SELECT workday_id, type, content, metadata
      FROM documents
      WHERE type = ANY($1)
        AND (
          LOWER(COALESCE(metadata->>'code', '')) = ANY($2)
          OR LOWER(COALESCE(metadata->>'referenceId', '')) = ANY($2)
          OR LOWER(COALESCE(metadata->>'companyReferenceId', '')) = ANY($2)
        )
    `, [types, uniqueCodes.map((code) => code.toLowerCase())]) as ReferenceDocument[];

    for (const document of results) {
      const keys = metadataReferenceKeys(document.metadata);
      for (const code of uniqueCodes) {
        if (keys.includes(code.toLowerCase())) {
          grouped.get(code)!.push(document);
        }
      }
    }

    debug(`Found ${results.length} documents matching ${uniqueCodes.length} reference ID(s)`);
    return grouped;
  } catch (error) {
    debug('Error finding documents by reference IDs:', error);
    throw error;
  }
}

export async function findDocumentsByReferenceId(
  db: DatabaseConnection,
  referenceId: string,
  types: readonly DocumentType[]
): Promise<ReferenceDocument[]> {
  const grouped = await findDocumentsByReferenceIds(db, [referenceId], types);
  return grouped.get(referenceId.trim()) ?? [];
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value == null) return {};
  return value as Record<string, unknown>;
}

function costCenterCodeAliases(id: string): string[] {
  const aliases = new Set([id]);
  aliases.add(id.replace(/_/g, ' '));
  aliases.add(id.replace(/ /g, '_'));
  return [...aliases];
}

function indexCostCenterKeys<T>(byId: Map<string, T>, workdayId: string | undefined, code: string | undefined, value: T): void {
  if (workdayId) byId.set(workdayId, value);
  if (code) {
    for (const alias of costCenterCodeAliases(code)) {
      byId.set(alias, value);
    }
  }
}

export async function getCostCenterRelatedLobsByCodes(
  db: DatabaseConnection,
  costCenterIds: string[]
): Promise<Map<string, RelatedLob>> {
  const byId = new Map<string, RelatedLob>();
  const ids = [...new Set(costCenterIds.filter(Boolean))];
  if (ids.length === 0) return byId;
  const lookupIds = [...new Set(ids.flatMap(costCenterCodeAliases))];

  try {
    const results: unknown = await db.query(`
      SELECT workday_id, metadata
      FROM documents
      WHERE type = 'cost_center'
        AND (
          metadata->>'code' = ANY($1::text[])
          OR workday_id = ANY($1::text[])
        )
    `, [lookupIds]);

    for (const row of Array.isArray(results) ? results : []) {
      const record = asRecord(row);
      const metadata = asRecord(record.metadata);
      const relatedLob = parseRelatedLob(metadata.relatedLob);
      if (!relatedLob) continue;
      indexCostCenterKeys(
        byId,
        typeof record.workday_id === 'string' ? record.workday_id : undefined,
        typeof metadata.code === 'string' ? metadata.code : undefined,
        relatedLob
      );
    }

    debug(`Found related LOB metadata for ${byId.size} cost center key(s)`);
    return byId;
  } catch (error) {
    debug('Error getting cost center related LOBs:', error);
    throw error;
  }
}

export async function getCostCenterWorkdayIdsByCodes(
  db: DatabaseConnection,
  costCenterIds: string[]
): Promise<Map<string, string>> {
  const byId = new Map<string, string>();
  const ids = [...new Set(costCenterIds.filter(Boolean))];
  if (ids.length === 0) return byId;
  const lookupIds = [...new Set(ids.flatMap(costCenterCodeAliases))];

  try {
    const results: unknown = await db.query(`
      SELECT workday_id, metadata
      FROM documents
      WHERE type = 'cost_center'
        AND (
          metadata->>'code' = ANY($1::text[])
          OR workday_id = ANY($1::text[])
        )
    `, [lookupIds]);

    for (const row of Array.isArray(results) ? results : []) {
      const record = asRecord(row);
      const metadata = asRecord(record.metadata);
      if (typeof record.workday_id !== 'string' || !record.workday_id) continue;
      indexCostCenterKeys(
        byId,
        record.workday_id,
        typeof metadata.code === 'string' ? metadata.code : undefined,
        record.workday_id
      );
    }

    debug(`Found Workday ids for ${byId.size} cost center key(s)`);
    return byId;
  } catch (error) {
    debug('Error getting cost center Workday ids:', error);
    throw error;
  }
}

/** Map worktag WIDs and LOB reference IDs (lowercased) to their cached organization kind. */
export async function getOrgWorktagKindsByIds(
  db: DatabaseConnection,
  ids: string[]
): Promise<Map<string, 'lob' | 'event'>> {
  const byId = new Map<string, 'lob' | 'event'>();
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (unique.length === 0) return byId;

  try {
    const results: unknown = await db.query(`
      SELECT workday_id, type, metadata
      FROM documents
      WHERE type IN ('lob', 'event')
        AND (
          workday_id = ANY($1::text[])
          OR LOWER(COALESCE(metadata->>'referenceId', '')) = ANY($2::text[])
        )
    `, [unique, unique.map((id) => id.toLowerCase())]);

    for (const row of Array.isArray(results) ? results : []) {
      const record = asRecord(row);
      const kind = record.type === 'lob' || record.type === 'event' ? record.type : undefined;
      if (!kind) continue;
      if (typeof record.workday_id === 'string' && record.workday_id) byId.set(record.workday_id, kind);
      const referenceId = asRecord(record.metadata).referenceId;
      if (typeof referenceId === 'string' && referenceId.trim()) byId.set(referenceId.trim().toLowerCase(), kind);
    }

    debug(`Found cached organization kinds for ${byId.size} worktag key(s)`);
    return byId;
  } catch (error) {
    debug('Error getting cached organization worktag kinds:', error);
    throw error;
  }
}

export async function getDocumentsByType(
  db: DatabaseConnection,
  type: DocumentType
): Promise<Array<{ workday_id: string; content?: string | null; metadata: any; created_at: Date }>> {
  try {
    const results = await db.query(`
      SELECT workday_id, content, metadata, created_at
      FROM documents 
      WHERE type = $1
    `, [type]);

    debug(`Found ${results.length} existing ${type} documents`);
    return results;
  } catch (error) {
    debug(`Error getting ${type} documents:`, error);
    throw error;
  }
}

export async function getDocumentsByWorkdayIds(
  db: DatabaseConnection,
  type: DocumentType,
  workdayIds: string[]
): Promise<Array<{ workday_id: string; content?: string | null; metadata: unknown }>> {
  const unique = [...new Set(workdayIds.map((id) => id.trim()).filter(Boolean))];
  if (unique.length === 0) return [];

  const results: unknown = await db.query(`
    SELECT workday_id, content, metadata
    FROM documents
    WHERE type = $1 AND workday_id = ANY($2::text[])
  `, [type, unique]);

  const rows = (Array.isArray(results) ? results : []) as Array<{ workday_id: string; content?: string | null; metadata: unknown }>;
  debug(`Found ${rows.length} cached ${type} document(s) for ${unique.length} Workday ID(s)`);
  return rows;
}

/** Cached documents of a type whose content contains every given lowercase word (a candidate pre-filter, not a match). */
export async function findDocumentsContainingWords(
  db: DatabaseConnection,
  type: DocumentType,
  words: string[],
  limit: number = 200
): Promise<Array<{ workday_id: string; content?: string | null; metadata: unknown }>> {
  const patterns = [...new Set(words.map((word) => word.replace(/[^a-z0-9]/gi, '').toLowerCase()).filter(Boolean))]
    .map((word) => `%${word}%`);
  if (patterns.length === 0) return [];

  const results: unknown = await db.query(`
    SELECT workday_id, content, metadata
    FROM documents
    WHERE type = $1 AND content ILIKE ALL($2::text[])
    ORDER BY workday_id
    LIMIT $3
  `, [type, patterns, limit]);

  const rows = (Array.isArray(results) ? results : []) as Array<{ workday_id: string; content?: string | null; metadata: unknown }>;
  debug(`Found ${rows.length} cached ${type} document(s) containing ${patterns.length} word(s)`);
  return rows;
}

/**
 * Cached suppliers whose primary or alternate name contains the word as a whole word. Addresses, emails, and
 * phones never count, so a street or city that shares the word does not make a supplier a candidate.
 */
export async function findSuppliersByNameWord(
  db: DatabaseConnection,
  word: string,
  limit: number = 25
): Promise<Array<{ workday_id: string; content?: string | null; metadata: unknown }>> {
  const clean = word.replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (!clean) return [];

  const results: unknown = await db.query(`
    SELECT workday_id, content, metadata
    FROM documents
    WHERE type = 'supplier' AND content ~* $1
    ORDER BY workday_id
    LIMIT $2
  `, [`(^|\n)(Company Name|Alternate Names): [^\n]*\\m${clean}\\M`, limit]);

  const rows = (Array.isArray(results) ? results : []) as Array<{ workday_id: string; content?: string | null; metadata: unknown }>;
  debug(`Found ${rows.length} cached supplier document(s) with "${clean}" as a whole name word`);
  return rows;
}

// Bulk operations for better performance
export async function bulkInsertDocuments(
  db: DatabaseConnection,
  documents: Array<{
    workdayId: string;
    type: DocumentType;
    content: string;
    metadata: Record<string, any>;
    embedding: number[];
  }>
): Promise<void> {
  if (documents.length === 0) return;

  try {
    // Build VALUES clause for bulk insert with raw vector formatting
    const values = documents.map((doc, index) => {
      const baseIndex = index * 4;
      const vectorString = `[${doc.embedding.join(',')}]`;
      return `($${baseIndex + 1}, $${baseIndex + 2}, $${baseIndex + 3}, $${baseIndex + 4}, '${vectorString}'::vector)`;
    }).join(', ');

    const params = documents.flatMap(doc => [
      doc.workdayId,
      doc.type,
      doc.content,
      JSON.stringify(doc.metadata)
    ]);

    await db.query(`
      INSERT INTO documents (workday_id, type, content, metadata, embedding)
      VALUES ${values}
    `, params);

    debug(`Bulk inserted ${documents.length} documents`);
  } catch (error) {
    debug(`Error bulk inserting documents:`, error);
    throw error;
  }
}

export async function bulkUpdateDocuments(
  db: DatabaseConnection,
  documents: Array<{
    workdayId: string;
    type: DocumentType;
    content: string;
    metadata: Record<string, any>;
    embedding?: number[];
  }>
): Promise<void> {
  if (documents.length === 0) return;

  try {
    // Use a transaction for bulk updates
    await db.query('BEGIN');

    for (const doc of documents) {
      if (Array.isArray(doc.embedding)) {
        const vectorString = `[${doc.embedding.join(',')}]`;
        await db.query(`
          UPDATE documents 
          SET content = $3, metadata = $4, embedding = '${vectorString}'::vector, updated_at = CURRENT_TIMESTAMP
          WHERE workday_id = $1 AND type = $2
        `, [doc.workdayId, doc.type, doc.content, JSON.stringify(doc.metadata)]);
      } else {
        await db.query(`
          UPDATE documents 
          SET content = $3, metadata = $4, updated_at = CURRENT_TIMESTAMP
          WHERE workday_id = $1 AND type = $2
        `, [doc.workdayId, doc.type, doc.content, JSON.stringify(doc.metadata)]);
      }
    }

    await db.query('COMMIT');
    debug(`Bulk updated ${documents.length} documents`);
  } catch (error) {
    await db.query('ROLLBACK');
    debug(`Error bulk updating documents:`, error);
    throw error;
  }
}

export async function bulkDeleteDocuments(
  db: DatabaseConnection,
  workdayIds: string[],
  type: DocumentType
): Promise<number> {
  if (workdayIds.length === 0) return 0;

  try {
    const result = await db.query(`
      DELETE FROM documents
      WHERE workday_id = ANY($1) AND type = $2
      RETURNING workday_id
    `, [workdayIds, type]);

    const deletedCount = result.length || 0;
    debug(`Bulk deleted ${deletedCount} documents of type: ${type}`);
    return deletedCount;
  } catch (error) {
    debug(`Error bulk deleting documents:`, error);
    throw error;
  }
}

export async function searchSimilarDocuments(
  db: DatabaseConnection,
  queryEmbedding: number[],
  documentType: DocumentType,
  limit: number = 5
): Promise<any[]> {
  try {
    // Format the embedding as a PostgreSQL vector literal
    const vectorString = `[${queryEmbedding.join(',')}]`;

    const results = await db.query(`
      SELECT 
        id,
        workday_id,
        type,
        content,
        metadata,
        1 - (embedding <=> '${vectorString}'::vector) as similarity
      FROM documents 
      WHERE type = $1
      ORDER BY embedding <=> '${vectorString}'::vector
      LIMIT $2
    `, [documentType, limit]);

    debug(`Found ${results.length} similar ${documentType} documents`);
    return results;
  } catch (error) {
    debug(`Error searching for similar ${documentType} documents:`, error);
    throw error;
  }
}

// Hybrid search that combines semantic similarity with exact text matching
export async function searchDocuments(
  db: DatabaseConnection,
  queryEmbedding: number[],
  queryText: string,
  documentType: DocumentType,
  limit: number = 5
): Promise<any[]> {
  try {
    // Format the embedding as a PostgreSQL vector literal
    const vectorString = `[${queryEmbedding.join(',')}]`;

    // Search combining semantic similarity with text matching.
    // Companies do not get a substring LIKE 1.0 — section legal names contain
    // short billed phrases such as "PGA of America" and that boost crowds out
    // the national company. Boost only exact companyName / Company_Reference_ID
    // / Finance Agent alias.
    const results = await db.query(`
      SELECT 
        id,
        workday_id,
        type,
        content,
        metadata,
        CASE
          WHEN $1 = 'company' AND (
            TRIM(LOWER(COALESCE(metadata->>'companyName', ''))) = LOWER(TRIM($4))
            OR TRIM(LOWER(COALESCE(metadata->>'companyReferenceId', ''))) = LOWER(TRIM($4))
            OR EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(
                CASE
                  WHEN jsonb_typeof(metadata->'financeAgentAliases') = 'array'
                    THEN metadata->'financeAgentAliases'
                  ELSE '[]'::jsonb
                END
              ) AS alias
              WHERE TRIM(LOWER(alias)) = LOWER(TRIM($4))
            )
          ) THEN 1.0
          WHEN $1 <> 'company' AND LOWER(content) LIKE LOWER($3) THEN 1.0
          ELSE 1 - (embedding <=> '${vectorString}'::vector)
        END as similarity
      FROM documents 
      WHERE type = $1
      ORDER BY similarity DESC, workday_id ASC
      LIMIT $2
    `, [
      documentType,
      limit,
      `%${queryText.toLowerCase()}%`,
      queryText
    ]);

    debug(`Found ${results.length} hybrid search results for ${documentType}`);
    return results;
  } catch (error) {
    debug(`Error in hybrid search for ${documentType} documents:`, error);
    throw error;
  }
}

export async function searchDocumentsByTypes(
  db: DatabaseConnection,
  queryEmbedding: number[],
  queryText: string,
  documentTypes: readonly DocumentType[],
  limit: number = 8
): Promise<Array<ReferenceDocument & { similarity: number }>> {
  if (documentTypes.length === 0) return [];

  try {
    const vectorString = `[${queryEmbedding.join(',')}]`;
    const results = await db.query(`
      SELECT
        workday_id,
        type,
        content,
        metadata,
        CASE
          WHEN LOWER(COALESCE(metadata->>'code', '')) = LOWER($3)
            OR LOWER(COALESCE(metadata->>'referenceId', '')) = LOWER($3)
            OR LOWER(COALESCE(metadata->>'companyReferenceId', '')) = LOWER($3)
          THEN 1.0
          ELSE 1 - (embedding <=> '${vectorString}'::vector)
        END as similarity
      FROM documents
      WHERE type = ANY($1)
      ORDER BY similarity DESC, workday_id ASC
      LIMIT $2
    `, [documentTypes, limit, queryText.trim()]) as Array<ReferenceDocument & { similarity: number }>;

    debug(`Found ${results.length} ranked matches across ${documentTypes.length} types for "${queryText}"`);
    return results;
  } catch (error) {
    debug(`Error searching documents across types for "${queryText}":`, error);
    throw error;
  }
}

export async function findCompanyByName(
  db: DatabaseConnection,
  companyName: string | readonly string[]
): Promise<{ workdayId: string; companyName: string } | undefined> {
  const names = (Array.isArray(companyName) ? [...companyName] : [companyName])
    .map(name => name.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0) return undefined;

  const rows = await db.query(
    `SELECT workday_id, metadata
     FROM documents
     WHERE type = $1
       AND LOWER(metadata->>'companyName') = ANY($2::text[])
     ORDER BY array_position($2::text[], LOWER(metadata->>'companyName')), workday_id
     LIMIT 1`,
    ['company', names]
  ) as Array<{ workday_id: string; metadata?: { companyName?: string } }>;
  const row = rows[0];
  if (!row?.workday_id) return undefined;
  return {
    workdayId: row.workday_id,
    companyName: row.metadata?.companyName ?? names[0],
  };
}
