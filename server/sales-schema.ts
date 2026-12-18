import type { DB } from './database';

/**
 * Installs Task 1.9's Sales leads schema (additive only):
 * - Extends `sales_handoffs` with `taken_at`, `later_on`, and `updated_at` (reusing 1.8's `owner_id`).
 * - Creates `sales_calls` with a partial unique index enforcing at most one `SCHEDULED` call per
 *   company. `call_log_id` is deliberately a plain INTEGER (no FK) because `widenCallLog` rebuilds
 *   `call_logs` via DROP + RENAME and `removeLeads` deletes `call_logs` before `leads`.
 * - Creates `deals` with one row per company (`UNIQUE(project_id, lead_id)`).
 */
export function installSalesSchema(db: DB) {
  const handoffCols = db
    .prepare("SELECT name FROM pragma_table_info('sales_handoffs')")
    .all() as Array<{ name: string }>;
  for (const [column, definition] of [
    ['taken_at', 'TEXT'],
    ['later_on', 'TEXT'],
    ['updated_at', 'TEXT'],
    ['expected_value', 'INTEGER'],
    ['expected_currency', 'TEXT'],
    ['expected_close_date', 'TEXT'],
    ['confidence', 'TEXT'],
    ['close_date_pushes', 'INTEGER NOT NULL DEFAULT 0'],
  ] as const) {
    if (!handoffCols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE sales_handoffs ADD COLUMN ${column} ${definition}`);
    }
  }

  const leadCols = db
    .prepare("SELECT name FROM pragma_table_info('leads')")
    .all() as Array<{ name: string }>;
  for (const [column, definition] of [
    ['next_step_text', "TEXT NOT NULL DEFAULT ''"],
    ['next_step_at', 'TEXT'],
  ] as const) {
    if (!leadCols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE leads ADD COLUMN ${column} ${definition}`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      scheduled_at TEXT NOT NULL,
      channel TEXT NOT NULL,
      caller_id INTEGER NOT NULL REFERENCES accounts(id),
      status TEXT NOT NULL DEFAULT 'SCHEDULED',
      result TEXT,
      call_log_id INTEGER,
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      closed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS sales_calls_lead ON sales_calls(project_id, lead_id, id DESC);
    CREATE INDEX IF NOT EXISTS sales_calls_caller ON sales_calls(caller_id, status, scheduled_at);
    CREATE UNIQUE INDEX IF NOT EXISTS sales_calls_one_open
      ON sales_calls(project_id, lead_id) WHERE status = 'SCHEDULED';

    CREATE TABLE IF NOT EXISTS deals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      outcome TEXT NOT NULL,
      plan TEXT NOT NULL DEFAULT '',
      setup_fee INTEGER,
      monthly_value INTEGER,
      minimum_term_months INTEGER,
      currency TEXT NOT NULL DEFAULT 'USD',
      lost_reason TEXT NOT NULL DEFAULT '',
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, lead_id)
    );
  `);

  const dealCols = db
    .prepare("SELECT name FROM pragma_table_info('deals')")
    .all() as Array<{ name: string }>;
  for (const [column, definition] of [
    ['reason_code', 'TEXT'],
    ['competitor_name', "TEXT NOT NULL DEFAULT ''"],
  ] as const) {
    if (!dealCols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE deals ADD COLUMN ${column} ${definition}`);
    }
  }
}
