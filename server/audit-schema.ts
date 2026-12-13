import type { DB } from './database';

/**
 * Installs the additive `lead_audits` schema for Phase 4 task 4.3.
 *
 * - Attaches `REFERENCES lead_videos(id)` on `video_id` when `lead_videos` (task 4.2) is already
 *   installed; falls back to plain `INTEGER` while 4.2 is not yet wired so `foreign_keys = ON`
 *   and `PRAGMA foreign_key_check` remain clean in standalone databases.
 * - Never adds a FOREIGN KEY to rebuilt tables (`call_logs`, `funnel_enrollments`, `signals`,
 *   `signal_queries`).
 * - Seeds no workspace settings rows (cap, time zone and stage toggle remain caller-supplied
 *   until D11 and audit settings are finalised).
 */
export function installAuditSchema(db: DB): void {
  const hasLeadVideos = Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'lead_videos'")
      .get(),
  );
  const videoIdColumn = hasLeadVideos
    ? 'video_id INTEGER REFERENCES lead_videos(id)'
    : 'video_id INTEGER';

  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_audits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      channel TEXT NOT NULL CHECK(channel IN ('VIDEO_EMAIL','MANUAL')),
      status TEXT NOT NULL CHECK(status IN ('RESERVED','SENT')),
      ${videoIdColumn},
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
  `);
}
