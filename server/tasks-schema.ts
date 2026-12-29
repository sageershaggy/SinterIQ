import type { DB } from './database';

/**
 * Installs the `tasks` table for per-person and per-company follow-up tasks (W1-D).
 * Additive only: cascades on project or lead deletion.
 */
export function installTasksSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER REFERENCES leads(id) ON DELETE CASCADE,
      owner_id INTEGER NOT NULL REFERENCES accounts(id),
      title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
      due_at TEXT,
      done_at TEXT,
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tasks_owner_due
      ON tasks(project_id, owner_id, done_at, due_at);
    CREATE INDEX IF NOT EXISTS tasks_lead
      ON tasks(project_id, lead_id, done_at, due_at);
  `);
  // Titles are editable and may also be used for unrelated, manually entered tasks.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='email_activity'").get())
    db.exec(
      "ALTER TABLE tasks ADD COLUMN email_activity TEXT CHECK(email_activity IN ('click','open'))",
    );
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS tasks_open_email_activity
    ON tasks(project_id,lead_id,email_activity)
    WHERE done_at IS NULL AND email_activity IS NOT NULL`);
}
