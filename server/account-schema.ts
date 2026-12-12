import { now, type DB } from './database';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/** Per-person accounts, one-time link tokens, sign-up domains and the system mailbox. Idempotent. */
export function installAccountSchema(db: DB) {
  for (const [table, column, definition] of [
    ['accounts', 'email', 'TEXT'],
    ['accounts', 'removed_at', 'TEXT'],
    ['accounts', 'last_seen_at', 'TEXT'],
    ['accounts', 'password_set', 'INTEGER NOT NULL DEFAULT 1'],
    ['leads', 'created_by', 'INTEGER REFERENCES accounts(id)'],
    ['leads', 'created_via', 'TEXT'],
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
    for (const domain of ['innovista.com', 'zengineering.in']) insert.run(domain, 'system', now());
    db.prepare("INSERT INTO meta (key,value) VALUES ('signup_domains_v1', '1')").run();
  }
}
