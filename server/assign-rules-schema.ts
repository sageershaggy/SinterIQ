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

    CREATE TABLE IF NOT EXISTS daily_shares (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id),
      enabled INTEGER NOT NULL DEFAULT 0,
      daily_limit INTEGER NOT NULL CHECK(daily_limit BETWEEN 1 AND 1000),
      account_ids_json TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT '',
      notified_empty INTEGER NOT NULL DEFAULT 0
    );
    -- Keep the original recipient and count even if ownership changes or the lead is removed.
    CREATE TABLE IF NOT EXISTS daily_share_assignments (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      day TEXT NOT NULL,
      lead_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      PRIMARY KEY(project_id, lead_id)
    );
    CREATE INDEX IF NOT EXISTS daily_share_totals
      ON daily_share_assignments(project_id, day, account_id);
  `);
  // No percentages is an even split; no filter hands out every ready company.
  for (const column of ['percentages_json', 'filter_json'])
    if (!db.prepare("SELECT 1 FROM pragma_table_info('daily_shares') WHERE name=?").get(column))
      db.exec(`ALTER TABLE daily_shares ADD COLUMN ${column} TEXT`);
}
