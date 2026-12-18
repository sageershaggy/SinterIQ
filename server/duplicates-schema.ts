import type { DB } from './database';
import { snapshotDatabase } from './snapshot';

// A completed merge consumes the dropped ID permanently. On existing databases
// preserve all installed lead columns, indexes, triggers and child references.
export function preventLeadIdReuse(db: DB, dataDir: string) {
  const schema = () =>
    db
      .prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='leads'")
      .pluck()
      .get() as string;
  if (/\bAUTOINCREMENT\b/i.test(schema())) return;
  snapshotDatabase(db, dataDir, 'before-lead-ids');
  const foreignKeys = db.pragma('foreign_keys', { simple: true });
  const legacyAlter = db.pragma('legacy_alter_table', { simple: true });
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.transaction(() => {
      const sql = schema();
      if (/\bAUTOINCREMENT\b/i.test(sql)) return;
      const primaryKey = /\bid\s+INTEGER\s+PRIMARY\s+KEY\b/i;
      if (!primaryKey.test(sql)) throw new Error('Unexpected leads primary key.');
      const objects = db
        .prepare(
          "SELECT sql FROM sqlite_schema WHERE tbl_name='leads' AND type IN ('index','trigger') AND sql IS NOT NULL",
        )
        .pluck()
        .all() as string[];
      const issues = () =>
        (db.pragma('foreign_key_check') as unknown[]).map((row) => JSON.stringify(row));
      const before = new Set(issues());
      const count = () => db.prepare('SELECT count(*) FROM leads').pluck().get();
      const originalCount = count();
      db.exec('ALTER TABLE leads RENAME TO leads_before_autoincrement');
      db.exec(sql.replace(primaryKey, '$& AUTOINCREMENT'));
      db.exec('INSERT INTO leads SELECT * FROM leads_before_autoincrement');
      db.exec('DROP TABLE leads_before_autoincrement');
      for (const definition of objects) db.exec(definition);
      if (count() !== originalCount || issues().some((issue) => !before.has(issue)))
        throw new Error('Lead ID migration failed foreign key validation.');
    }).immediate();
  } finally {
    db.pragma('legacy_alter_table = ' + (legacyAlter ? 'ON' : 'OFF'));
    db.pragma('foreign_keys = ' + (foreignKeys ? 'ON' : 'OFF'));
  }
}

/**
 * Additive schema for duplicate review decisions (`duplicate_decisions`).
 * Canonical pair ordering (`lead_a_id < lead_b_id`) prevents duplicate rows for (A, B) vs (B, A).
 * Both `project_id` and `lead_*_id` carry foreign keys so project deletion and lead deletion
 * clean up automatically.
 */
export function installDuplicatesSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS duplicate_decisions (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_a_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      lead_b_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      decision TEXT NOT NULL CHECK(decision IN ('DIFFERENT','LATER')),
      decided_by_id INTEGER REFERENCES accounts(id),
      decided_by TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      PRIMARY KEY (project_id, lead_a_id, lead_b_id),
      CHECK (lead_a_id < lead_b_id)
    );
    CREATE INDEX IF NOT EXISTS duplicate_decisions_project
      ON duplicate_decisions(project_id, decision);
  `);
}
