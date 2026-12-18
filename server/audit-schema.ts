import type { DB } from './database';

export function installAuditSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      channel TEXT NOT NULL CHECK(channel IN ('VIDEO_EMAIL','MANUAL')),
      status TEXT NOT NULL CHECK(status IN ('RESERVED','SENT')),
      video_id INTEGER REFERENCES lead_videos(id),
      message_id INTEGER REFERENCES email_messages(id),
      note TEXT NOT NULL DEFAULT '',
      sent_by_id INTEGER NOT NULL REFERENCES accounts(id),
      sent_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      week_start TEXT NOT NULL,
      voided_at TEXT,
      voided_by TEXT,
      CHECK((status = 'RESERVED' AND sent_at IS NULL) OR (status = 'SENT' AND sent_at IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_live_audit_per_lead
      ON lead_audits(project_id, lead_id) WHERE voided_at IS NULL;
    CREATE INDEX IF NOT EXISTS lead_audits_week
      ON lead_audits(week_start) WHERE voided_at IS NULL;
    CREATE INDEX IF NOT EXISTS lead_audits_sent_at
      ON lead_audits(project_id, sent_at) WHERE status = 'SENT' AND voided_at IS NULL;
    CREATE INDEX IF NOT EXISTS audit_events_created_at
      ON audit_events(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS audit_events_project
      ON audit_events(project_id, id DESC);
    CREATE INDEX IF NOT EXISTS audit_events_action
      ON audit_events(action, id DESC);
    CREATE INDEX IF NOT EXISTS audit_events_actor
      ON audit_events(actor, id DESC);
    CREATE TABLE IF NOT EXISTS auth_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event TEXT NOT NULL CHECK(event IN ('sign_in','sign_in_failed')),
      account_id INTEGER REFERENCES accounts(id),
      username_typed TEXT NOT NULL DEFAULT '',
      ip_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_events_created_at
      ON auth_events(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS auth_events_account
      ON auth_events(account_id, created_at DESC, id DESC);
  `);
  const auditCols = db
    .prepare("SELECT name FROM pragma_table_info('audit_events')")
    .all() as Array<{ name: string }>;
  if (!auditCols.some((c) => c.name === 'account_id')) {
    db.exec('ALTER TABLE audit_events ADD COLUMN account_id INTEGER REFERENCES accounts(id)');
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS audit_events_account ON audit_events(account_id, created_at DESC, id DESC)',
  );
}
