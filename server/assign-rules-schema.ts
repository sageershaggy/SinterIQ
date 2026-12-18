import type { DB } from './database';

/**
 * Additive schema for project-scoped assignment rules (`assignment_rules`).
 * Idempotent. Carries `project_id REFERENCES projects(id)` so project deletion
 * (`server/project-delete.ts`) removes project rules automatically.
 */
export function installAssignRulesSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assignment_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      conditions_json TEXT NOT NULL DEFAULT '{}',
      target_type TEXT NOT NULL CHECK(target_type IN ('person','fewest_open','leave_unassigned')),
      target_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      target_account_ids_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assignment_rules_project
      ON assignment_rules(project_id, position, id);
  `);
}
