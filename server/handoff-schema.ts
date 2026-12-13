import type Database from 'better-sqlite3';
import type { DB } from './database';

export const LEGACY_HANDOFF_REASON = 'Given to Sales before IMT v2';
export const LEGACY_HANDOFF_NOTE = 'Given before IMT v2';

/**
 * Installs the `sales_handoffs` table (one hand-off per company).
 * Installed at boot before 1.2's stage migration so INTERESTED/CONVERTED leads can receive their
 * `BEFORE_V2` hand-off record in the same migration transaction.
 *
 * `call_log_id` is deliberately a plain INTEGER with no foreign key because `widenCallLog`
 * rebuilds `call_logs` via DROP + RENAME with foreign keys ON, and `removeLeads` deletes
 * `call_logs` before `leads`. Every read joins `call_logs` on (id, project_id, lead_id).
 */
export function installHandoffSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_handoffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 1 AND 4000),
      source TEXT NOT NULL CHECK(source IN ('REPLY','CALL','NOTE','BEFORE_V2')),
      incoming_message_id INTEGER REFERENCES incoming_messages(id) ON DELETE SET NULL,
      call_log_id INTEGER,
      requested_owner_id INTEGER REFERENCES accounts(id),
      owner_id INTEGER REFERENCES accounts(id),
      given_by_id INTEGER REFERENCES accounts(id),
      given_by TEXT NOT NULL,
      given_at TEXT NOT NULL,
      CHECK(source='REPLY' OR incoming_message_id IS NULL),
      CHECK(source='CALL' OR call_log_id IS NULL)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_handoff_per_lead ON sales_handoffs(project_id, lead_id);
    CREATE INDEX IF NOT EXISTS handoffs_waiting ON sales_handoffs(project_id, owner_id);
  `);
}

/**
 * Migration step for plan §3.6: every company moved to Replied by 1.2's migration with reason
 * 'Given to Sales before IMT v2' that does not yet have a hand-off gets a BEFORE_V2 record with
 * note 'Given before IMT v2', given_at equal to that migration event's time, and no Sales owner.
 * Idempotent: running a second time inserts 0 rows.
 */
export function adoptLegacyHandoffs(db: DB): number {
  const result = db
    .prepare(
      `INSERT INTO sales_handoffs (project_id, lead_id, note, source, requested_owner_id, owner_id, given_by_id, given_by, given_at)
       SELECT e.project_id, e.lead_id, ?, 'BEFORE_V2', NULL, NULL, NULL, 'IMT', e.created_at
       FROM lead_status_events e
       WHERE e.cause='migration' AND e.reason=?
         AND NOT EXISTS (SELECT 1 FROM sales_handoffs h WHERE h.project_id=e.project_id AND h.lead_id=e.lead_id)
       GROUP BY e.project_id, e.lead_id`,
    )
    .run(LEGACY_HANDOFF_NOTE, LEGACY_HANDOFF_REASON);
  return result.changes;
}

/**
 * Read-only counter for the stage migration dry-run CLI: counts how many BEFORE_V2 hand-offs
 * `adoptLegacyHandoffs` will insert once the planned stage rows (or already-written migration rows)
 * are present. Works on a read-only SQLite connection before `sales_handoffs` or `cause`/`reason`
 * exist.
 */
export function planLegacyHandoffs(
  db: Database.Database,
  planned?: readonly { projectId: number; leadId: number; from: string; to: string; reason: string }[],
): number {
  const existing = new Set<string>();
  const hasHandoffs = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sales_handoffs'").get(),
  );
  if (hasHandoffs) {
    const rows = db
      .prepare('SELECT project_id, lead_id FROM sales_handoffs')
      .all() as Array<{ project_id: number; lead_id: number }>;
    for (const row of rows) existing.add(`${row.project_id}:${row.lead_id}`);
  }

  const toAdd = new Set<string>();
  if (planned) {
    for (const row of planned) {
      if (row.to === row.from || row.reason !== LEGACY_HANDOFF_REASON) continue;
      const key = `${row.projectId}:${row.leadId}`;
      if (!existing.has(key)) toAdd.add(key);
    }
  }

  const hasEvents = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lead_status_events'").get(),
  );
  if (hasEvents) {
    const cols = (
      db.prepare("SELECT name FROM pragma_table_info('lead_status_events')").all() as Array<{
        name: string;
      }>
    ).map((c) => c.name);
    if (cols.includes('cause') && cols.includes('reason')) {
      const rows = db
        .prepare(
          `SELECT DISTINCT project_id, lead_id FROM lead_status_events
           WHERE cause='migration' AND reason=?`,
        )
        .all(LEGACY_HANDOFF_REASON) as Array<{ project_id: number; lead_id: number }>;
      for (const row of rows) {
        const key = `${row.project_id}:${row.lead_id}`;
        if (!existing.has(key)) toAdd.add(key);
      }
    }
  }

  return toAdd.size;
}
