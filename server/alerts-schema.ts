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
      on_handoff_waiting INTEGER NOT NULL DEFAULT 0,
      on_deal_won INTEGER NOT NULL DEFAULT 0,
      on_deal_lost INTEGER NOT NULL DEFAULT 0,
      on_mailbox_paused INTEGER NOT NULL DEFAULT 0,
      on_call_starting INTEGER NOT NULL DEFAULT 0,
      on_callback_due INTEGER NOT NULL DEFAULT 0,
      bell_handoff_waiting INTEGER NOT NULL DEFAULT 1,
      bell_deal_won INTEGER NOT NULL DEFAULT 1,
      bell_deal_lost INTEGER NOT NULL DEFAULT 1,
      bell_mailbox_paused INTEGER NOT NULL DEFAULT 1,
      bell_call_starting INTEGER NOT NULL DEFAULT 1,
      bell_callback_due INTEGER NOT NULL DEFAULT 1,
      last_sent_at TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS alert_deliveries (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      object_key TEXT NOT NULL,
      recipient_key TEXT NOT NULL,
      bell_status TEXT NOT NULL DEFAULT 'SKIPPED' CHECK(bell_status IN ('PENDING','SENT','SKIPPED')),
      bell_sent_at TEXT,
      webhook_status TEXT NOT NULL DEFAULT 'SKIPPED' CHECK(webhook_status IN ('PENDING','SENT','FAILED','SKIPPED')),
      webhook_sent_at TEXT,
      webhook_attempts INTEGER NOT NULL DEFAULT 0,
      webhook_last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (event, object_key, recipient_key)
    );
    CREATE INDEX IF NOT EXISTS alert_deliveries_project ON alert_deliveries(project_id);
  `);
  const cols = db
    .prepare("SELECT name FROM pragma_table_info('project_alert_webhooks')")
    .all() as Array<{ name: string }>;
  for (const [column, definition] of [
    ['on_handoff_waiting', 'INTEGER NOT NULL DEFAULT 0'],
    ['on_deal_won', 'INTEGER NOT NULL DEFAULT 0'],
    ['on_deal_lost', 'INTEGER NOT NULL DEFAULT 0'],
    ['on_mailbox_paused', 'INTEGER NOT NULL DEFAULT 0'],
    ['on_call_starting', 'INTEGER NOT NULL DEFAULT 0'],
    ['on_callback_due', 'INTEGER NOT NULL DEFAULT 0'],
    ['bell_handoff_waiting', 'INTEGER NOT NULL DEFAULT 1'],
    ['bell_deal_won', 'INTEGER NOT NULL DEFAULT 1'],
    ['bell_deal_lost', 'INTEGER NOT NULL DEFAULT 1'],
    ['bell_mailbox_paused', 'INTEGER NOT NULL DEFAULT 1'],
    ['bell_call_starting', 'INTEGER NOT NULL DEFAULT 1'],
    ['bell_callback_due', 'INTEGER NOT NULL DEFAULT 1'],
  ] as const) {
    if (!cols.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE project_alert_webhooks ADD COLUMN ${column} ${definition}`);
    }
  }
}
