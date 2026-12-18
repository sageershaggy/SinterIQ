import type { DB } from './database';

/**
 * Durable "already sent" log for 4-working-hour inbound escalations (`inbound_escalations`).
 * Primary key `(project_id, lead_id)` guarantees Managers are notified at most once per overdue
 * inquiry across restarts and concurrent sweeps. Carries `project_id REFERENCES projects(id)` so
 * project deletion (`server/project-delete.ts`) cleans it up automatically. Idempotent.
 */
export function installInboundEscalationSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbound_escalations (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      came_to_us_at TEXT NOT NULL,
      escalated_at TEXT NOT NULL,
      working_minutes INTEGER NOT NULL,
      notified_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, lead_id)
    );
    CREATE INDEX IF NOT EXISTS inbound_escalations_project
      ON inbound_escalations(project_id, escalated_at DESC);
  `);
}
