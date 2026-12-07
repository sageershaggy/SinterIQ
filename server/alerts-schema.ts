import type { DB } from './database';

/**
 * Per-project external alert webhooks (Slack / Discord / generic JSON).
 * Webhook URLs are stored encrypted at rest via server/secrets.ts.
 * Cascades cleanly on project deletion (ON DELETE CASCADE and discovered by project-delete.ts).
 */
export function installAlertsSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_alert_webhooks (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      webhook_url TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 0,
      on_reply INTEGER NOT NULL DEFAULT 1,
      on_hot_open INTEGER NOT NULL DEFAULT 1,
      on_high_upwork INTEGER NOT NULL DEFAULT 1,
      min_upwork_score INTEGER NOT NULL DEFAULT 75,
      last_sent_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `);
}
