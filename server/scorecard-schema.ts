import type { DB } from './database';

/**
 * Installs additive, idempotent indexes for the weekly scorecard and the per-project,
 * per-month, per-currency revenue target table (`project_revenue_targets`).
 */
export function installScorecardSchema(db: DB) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS email_messages_sent_at
      ON email_messages(project_id, created_at) WHERE status='SENT';
    CREATE INDEX IF NOT EXISTS incoming_received
      ON incoming_messages(project_id, received_at) WHERE lead_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS status_events_to
      ON lead_status_events(project_id, to_status, created_at);
    CREATE INDEX IF NOT EXISTS email_bounces_project_at
      ON email_bounces(project_id, created_at);
    CREATE INDEX IF NOT EXISTS sales_calls_created ON sales_calls(project_id, created_at);
    CREATE INDEX IF NOT EXISTS sales_calls_closed ON sales_calls(project_id, closed_at) WHERE status='DONE';
    CREATE INDEX IF NOT EXISTS handoffs_given ON sales_handoffs(project_id, given_at);
    CREATE INDEX IF NOT EXISTS handoffs_expected_close
      ON sales_handoffs(project_id, expected_close_date) WHERE expected_value IS NOT NULL;
    CREATE TABLE IF NOT EXISTS project_revenue_targets (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      month TEXT NOT NULL CHECK(length(month) = 7),
      currency TEXT NOT NULL,
      monthly_target INTEGER NOT NULL CHECK(monthly_target >= 0),
      updated_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, month, currency)
    );
  `);

  // Upgrade pass-1 project_revenue_targets table that lacked the `month` column.
  const targetCols = db
    .prepare("SELECT name FROM pragma_table_info('project_revenue_targets')")
    .all() as Array<{ name: string }>;
  if (!targetCols.some((c) => c.name === 'month')) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE project_revenue_targets_v2 (
          project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          month TEXT NOT NULL CHECK(length(month) = 7),
          currency TEXT NOT NULL,
          monthly_target INTEGER NOT NULL CHECK(monthly_target >= 0),
          updated_by TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project_id, month, currency)
        );
        INSERT INTO project_revenue_targets_v2 (project_id, month, currency, monthly_target, updated_by, updated_at)
        SELECT project_id,
               CASE WHEN length(updated_at) >= 7 THEN substr(updated_at, 1, 7) ELSE strftime('%Y-%m', 'now') END,
               currency,
               monthly_target,
               updated_by,
               updated_at
        FROM project_revenue_targets;
        DROP TABLE project_revenue_targets;
        ALTER TABLE project_revenue_targets_v2 RENAME TO project_revenue_targets;
      `);
    })();
  }
}
