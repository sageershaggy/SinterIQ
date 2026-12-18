import path from 'node:path';
import type { DB } from './database';
import { snapshotDatabase } from './snapshot';
import { callOutcomes } from '../shared/calls';

/**
 * Calling and the CRM layer. Additive: nothing here rewrites research, qualification or
 * an existing call entry.
 *
 * - call_logs keeps every entry it has; its outcome CHECK is widened to shared/calls.ts and it
 *   gains a next-action date.
 * - lead_status_events is the append-only history of each company's stage. The current stage is
 *   the newest row (New when there is none), so the history and the value can never disagree.
 *   `created_by_id` is nullable so automatic ('system') and one-time ('migration') moves do not
 *   masquerade as a person.
 * - lead_comments holds the team's comments on a lead.
 *
 * Both tables cascade from leads, so deleting a lead deletes its stage history and its comments
 * with it. Their enum columns are validated by the API rather than a CHECK, so a new stage never
 * needs a table rebuild.
 */
export function installCrmSchema(db: DB) {
  widenCallLog(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_status_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      from_status TEXT NOT NULL, to_status TEXT NOT NULL,
      created_by_id INTEGER REFERENCES accounts(id),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      cause TEXT NOT NULL DEFAULT 'person',
      reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS lead_status_events_lead
      ON lead_status_events(project_id, lead_id, id DESC);
    CREATE INDEX IF NOT EXISTS lead_status_events_to
      ON lead_status_events(project_id, to_status, created_at);
    CREATE TABLE IF NOT EXISTS lead_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES accounts(id),
      author TEXT NOT NULL, body TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS lead_comments_lead ON lead_comments(project_id, lead_id, id DESC);
  `);
}

/**
 * Rebuilds pre-IMT-v2 `lead_status_events` (where `created_by_id` was NOT NULL) so automatic
 * system moves and migration rows can store `created_by_id = NULL`, `cause`, and `reason`.
 * `lead_status_events` is a leaf child table (nothing references it), so rebuilding with
 * foreign keys ON is safe; we still take a verified snapshot first. No-op once rebuilt.
 */
export function installStageSchema(db: DB, dataDir?: string) {
  const columns = db
    .prepare('SELECT name, "notnull" FROM pragma_table_info(\'lead_status_events\')')
    .all() as Array<{ name: string; notnull: number }>;
  if (!columns.length) return;
  const createdById = columns.find((col) => col.name === 'created_by_id');
  if (createdById && createdById.notnull === 1) {
    const backupDir = dataDir || (db.name && db.name !== ':memory:' ? path.dirname(db.name) : '');
    if (!backupDir) throw new Error('Cannot take a safety snapshot without a data directory.');
    snapshotDatabase(db, backupDir, 'before-stage-schema');
    // Triggers on other tables (for example the opportunity sync) name this table in their
    // bodies. Modern ALTER TABLE RENAME re-checks every trigger and fails while the old table
    // is gone, so use the documented legacy rename for this rebuild only.
    db.pragma('legacy_alter_table = ON');
    try {
      db.transaction(() => {
        const before = (
          db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }
        ).n;
        db.exec(`
        DROP TABLE IF EXISTS lead_status_events_new;
        CREATE TABLE lead_status_events_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL REFERENCES projects(id),
          lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
          from_status TEXT NOT NULL, to_status TEXT NOT NULL,
          created_by_id INTEGER REFERENCES accounts(id),
          created_by TEXT NOT NULL, created_at TEXT NOT NULL,
          cause TEXT NOT NULL DEFAULT 'person',
          reason TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO lead_status_events_new
          (id, project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at)
          SELECT id, project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at
          FROM lead_status_events;
        -- References the old table during RENAME. Reinstalled by installOpportunitiesSchema.
        DROP TRIGGER IF EXISTS opportunity_on_deal_insert;
        DROP TABLE lead_status_events;
        ALTER TABLE lead_status_events_new RENAME TO lead_status_events;
        CREATE INDEX IF NOT EXISTS lead_status_events_lead
          ON lead_status_events(project_id, lead_id, id DESC);
        CREATE INDEX IF NOT EXISTS lead_status_events_to
          ON lead_status_events(project_id, to_status, created_at);
      `);
        const after = (
          db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }
        ).n;
        if (after !== before) {
          throw new Error('Stage history row count changed during lead_status_events rebuild.');
        }
        if ((db.pragma('foreign_key_check(lead_status_events)') as unknown[]).length) {
          throw new Error('Foreign keys broken while rebuilding lead_status_events.');
        }
      })();
    } finally {
      db.pragma('legacy_alter_table = OFF');
    }
    return;
  }
  if (!columns.some((col) => col.name === 'cause')) {
    db.exec("ALTER TABLE lead_status_events ADD COLUMN cause TEXT NOT NULL DEFAULT 'person'");
  }
  if (!columns.some((col) => col.name === 'reason')) {
    db.exec("ALTER TABLE lead_status_events ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
  }
}

/**
 * SQLite cannot alter a CHECK constraint, so a call log whose outcome list is missing a value
 * from shared/calls.ts is rebuilt in one transaction: the stored CREATE statement is copied with
 * only the outcome list replaced, so any column added since (by anyone) survives, every row is
 * copied across with its id, and the table's indexes are recreated. It runs once: afterwards the
 * stored statement already lists every outcome.
 */
function widenCallLog(db: DB) {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='call_logs'")
    .get() as { sql: string } | undefined;
  if (!table) return;
  const check = /CHECK\s*\(\s*outcome\s+IN\s*\([^)]*\)\s*\)/i;
  const current = check.exec(table.sql)?.[0];
  if (current && !callOutcomes.every((value) => current.includes("'" + value + "'"))) {
    const widened = table.sql
      .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["'`[]?call_logs["'`\]]?/i, () => {
        return 'CREATE TABLE call_logs_widened';
      })
      .replace(check, () => {
        return 'CHECK(outcome IN (' + callOutcomes.map((v) => "'" + v + "'").join(',') + '))';
      });
    if (!widened.startsWith('CREATE TABLE call_logs_widened'))
      throw new Error('The call log schema has an unexpected shape; not widening it.');
    const indexes = (
      db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='call_logs' AND sql IS NOT NULL",
        )
        .all() as Array<{ sql: string }>
    ).map((row) => row.sql);
    db.transaction(() => {
      db.exec('DROP TABLE IF EXISTS call_logs_widened');
      db.exec(widened);
      db.exec('INSERT INTO call_logs_widened SELECT * FROM call_logs');
      db.exec('DROP TABLE call_logs');
      db.exec('ALTER TABLE call_logs_widened RENAME TO call_logs');
      for (const sql of indexes) db.exec(sql);
    })();
  }
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('call_logs') as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'next_action_at'))
    db.exec('ALTER TABLE call_logs ADD COLUMN next_action_at TEXT');
  // Plain INTEGER (no FK) because call_logs is rebuilt by DROP+RENAME in widenCallLog.
  if (!columns.some((column) => column.name === 'created_by_id'))
    db.exec('ALTER TABLE call_logs ADD COLUMN created_by_id INTEGER');
}
