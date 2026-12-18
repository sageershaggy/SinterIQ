import type { DB } from './database';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/**
 * Installs W3-A Send Later (`scheduled_emails`) and AI draft approval flags on `email_drafts`.
 * Additive and idempotent.
 */
export function installSendLaterSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      to_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      preview_text TEXT NOT NULL DEFAULT '',
      html TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      attachment_ids_json TEXT NOT NULL DEFAULT '[]',
      funnel_id INTEGER,
      followups_json TEXT NOT NULL DEFAULT '[]',
      template_id INTEGER,
      template_revision INTEGER,
      reply_to_message_id INTEGER,
      lead_revision INTEGER NOT NULL,
      brand_id INTEGER REFERENCES brands(id),
      scheduled_for INTEGER NOT NULL,
      recipient_tz_label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'SCHEDULED'
        CHECK(status IN ('SCHEDULED','SENDING','SENT','CANCELLED','BLOCKED')),
      blocked_reason TEXT NOT NULL DEFAULT '',
      sent_message_id INTEGER,
      ai_origin INTEGER NOT NULL DEFAULT 0,
      ai_approved_at TEXT,
      ai_approved_by_id INTEGER REFERENCES accounts(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scheduled_emails_due
      ON scheduled_emails(status, scheduled_for, id);
    CREATE INDEX IF NOT EXISTS scheduled_emails_project
      ON scheduled_emails(project_id, status, scheduled_for);
    CREATE INDEX IF NOT EXISTS scheduled_emails_lead
      ON scheduled_emails(project_id, lead_id, status);
  `);

  for (const [column, definition] of [
    ['ai_unapproved', 'INTEGER NOT NULL DEFAULT 0'],
    ['ai_approved_at', 'TEXT'],
  ] as const) {
    if (!hasColumn(db, 'email_drafts', column)) {
      db.exec(`ALTER TABLE email_drafts ADD COLUMN ${column} ${definition}`);
    }
  }
}
