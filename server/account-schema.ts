import { initialDomains } from './limits';
import path from 'node:path';
import { roles } from '../shared/roles';
import { now, type DB } from './database';
import { snapshotDatabase } from './snapshot';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/**
 * Widens `accounts.role` CHECK to allow all current roles ('admin','researcher','sales').
 * `accounts` is a parent table referenced by many tables (including ON DELETE SET NULL), so the
 * rebuild runs with `foreign_keys = OFF` outside the transaction, snapshots the database first,
 * and checks row count and `PRAGMA foreign_key_check` before committing. No-op once already wide.
 */
export function widenAccountRoles(db: DB, dataDir?: string) {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='accounts'")
    .get() as { sql: string } | undefined;
  if (!table) return;
  const check = /CHECK\s*\(\s*role\s+IN\s*\([^)]*\)\s*\)/i;
  const current = check.exec(table.sql)?.[0];
  if (!current) throw new Error('The accounts table has no role CHECK; not widening it.');
  if (roles.every((r) => current.includes("'" + r + "'"))) return;
  const widened = table.sql
    .replace(
      /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?accounts["'`\]]?/i,
      'CREATE TABLE accounts_widened',
    )
    .replace(check, `CHECK(role IN (${roles.map((r) => "'" + r + "'").join(',')}))`);
  if (!widened.startsWith('CREATE TABLE accounts_widened'))
    throw new Error('The accounts schema has an unexpected shape; not widening it.');
  const indexes = (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='accounts' AND sql IS NOT NULL",
      )
      .all() as Array<{ sql: string }>
  ).map((r) => r.sql);
  const backupDir = dataDir || (db.name && db.name !== ':memory:' ? path.dirname(db.name) : '');
  if (!backupDir) throw new Error('Cannot take a safety snapshot without a data directory.');
  snapshotDatabase(db, backupDir, 'before-roles-widen');
  const fkWasOn = Boolean(db.pragma('foreign_keys', { simple: true }));
  if (fkWasOn) db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      const before = (db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n;
      db.exec('DROP TABLE IF EXISTS accounts_widened');
      db.exec(widened);
      db.exec('INSERT INTO accounts_widened SELECT * FROM accounts');
      db.exec('DROP TABLE accounts');
      db.exec('ALTER TABLE accounts_widened RENAME TO accounts');
      for (const sql of indexes) db.exec(sql);
      const after = (db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n;
      if (after !== before) throw new Error('Account count changed while widening roles.');
      if ((db.pragma('foreign_key_check') as unknown[]).length)
        throw new Error('Foreign keys broken while widening roles.');
    })();
  } finally {
    if (fkWasOn) db.pragma('foreign_keys = ON');
  }
}

/** Per-person accounts, one-time link tokens, sign-up domains and the system mailbox. Idempotent. */
export function installAccountSchema(db: DB, dataDir?: string) {
  for (const [table, column, definition] of [
    ['accounts', 'email', 'TEXT'],
    ['accounts', 'removed_at', 'TEXT'],
    ['accounts', 'last_seen_at', 'TEXT'],
    ['accounts', 'password_set', 'INTEGER NOT NULL DEFAULT 1'],
    ['leads', 'created_by', 'INTEGER REFERENCES accounts(id)'],
    ['leads', 'created_via', 'TEXT'],
    ['sessions', 'view_as_account_id', 'INTEGER REFERENCES accounts(id)'],
    ['sessions', 'view_as_started_at', 'TEXT'],
  ] as const)
    if (!hasColumn(db, table, column))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS accounts_email ON accounts(email) WHERE email IS NOT NULL;
    CREATE TABLE IF NOT EXISTS account_tokens (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
      purpose TEXT NOT NULL CHECK(purpose IN ('invite','reset')),
      expires_at INTEGER NOT NULL, used_at INTEGER, created_at TEXT NOT NULL,
      delivered INTEGER
    );
    CREATE TABLE IF NOT EXISTS signup_domains (
      domain TEXT PRIMARY KEY, added_by TEXT NOT NULL, added_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS system_email (
      id INTEGER PRIMARY KEY CHECK(id=1), smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
      smtp_username TEXT, smtp_password TEXT, from_email TEXT, from_name TEXT,
      last_error TEXT, updated_at TEXT
    );
  `);
  if (!hasColumn(db, 'account_tokens', 'delivered'))
    db.exec('ALTER TABLE account_tokens ADD COLUMN delivered INTEGER');
  if (!db.prepare("SELECT 1 FROM meta WHERE key='signup_domains_v1'").get()) {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO signup_domains (domain, added_by, added_at) VALUES (?,?,?)',
    );
    for (const domain of initialDomains(process.env.INNOVISTA_SIGNUP_DOMAINS)) insert.run(domain, 'system', now());
    db.prepare("INSERT INTO meta (key,value) VALUES ('signup_domains_v1', '1')").run();
  }
  widenAccountRoles(db, dataDir);
}
