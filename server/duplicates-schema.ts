import type { DB } from './database';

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
