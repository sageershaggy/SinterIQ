import type { DB } from './database';

/**
 * Installs W1-D commercial deal-field columns and dedicated change history (`deal_field_history`),
 * kept separate from research provenance (`lead_field_history`).
 *
 * Wave 4 multi-deal plan:
 * - Today one company has at most one Sales hand-off, so open forecast fields
 *   (`expected_value`, `expected_currency`, `expected_close_date`, `confidence`, `close_date_pushes`)
 *   live on `sales_handoffs` and `sales_next_step` / `sales_next_step_at` live on `leads`.
 * - In Wave 4 (several deals per customer), forecast fields move onto per-deal rows (`deals` /
 *   `opportunities`) and `deal_field_history` adds an optional `deal_id` column, while all reads,
 *   writes and forecast math stay centralized in `server/deal-fields.ts`.
 */
export function installDealFieldsSchema(db: DB) {
  const handoffCols = db
    .prepare("SELECT name FROM pragma_table_info('sales_handoffs')")
    .all() as Array<{ name: string }>;
  for (const [column, definition] of [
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
    ['sales_next_step', "TEXT NOT NULL DEFAULT ''"],
    ['sales_next_step_at', 'TEXT'],
  ] as const) {
    if (!leadCols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE leads ADD COLUMN ${column} ${definition}`);
    }
  }

  // Migrate data from an earlier pass-1 database that had next_step_text / next_step_at.
  if (leadCols.some((c) => c.name === 'next_step_text')) {
    const hasOldAt = leadCols.some((c) => c.name === 'next_step_at');
    db.exec(
      hasOldAt
        ? `UPDATE leads
           SET sales_next_step = next_step_text,
               sales_next_step_at = COALESCE(sales_next_step_at, next_step_at)
           WHERE sales_next_step = '' AND next_step_text <> ''`
        : `UPDATE leads
           SET sales_next_step = next_step_text
           WHERE sales_next_step = '' AND next_step_text <> ''`,
    );
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS deal_field_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      field TEXT NOT NULL CHECK(field IN (
        'expected_value',
        'expected_currency',
        'expected_close_date',
        'confidence',
        'sales_next_step'
      )),
      previous_value TEXT NOT NULL DEFAULT '',
      new_value TEXT NOT NULL DEFAULT '',
      changed_by_id INTEGER REFERENCES accounts(id),
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS deal_field_history_lead
      ON deal_field_history(project_id, lead_id, id DESC);
  `);
}
