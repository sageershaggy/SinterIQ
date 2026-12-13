import type { DB } from './database';

/**
 * Installs additive, idempotent indexes for the weekly scorecard.
 * Adds no tables or columns and never touches `call_logs`, `funnel_enrollments`,
 * `signals` or `signal_queries`.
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
  `);
}
