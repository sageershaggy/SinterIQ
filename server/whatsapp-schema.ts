import type { DB } from './database';

/**
 * Installs WhatsApp opt-in consent log (append-only), click-to-chat open log, and workspace-wide
 * phone suppression tables, plus the default-off `whatsapp_enabled` setting.
 *
 * `whatsapp_consents.evidence_call_id` is intentionally a plain INTEGER with no FOREIGN KEY
 * because `call_logs` is rebuilt by drop+rename; routes verify project and lead ownership.
 */
export function installWhatsAppSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_consents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      contact_id INTEGER REFERENCES lead_contacts(id) ON DELETE SET NULL,
      phone TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('OPT_IN','OPT_OUT')),
      source TEXT NOT NULL CHECK(source IN
        ('THEY_MESSAGED_FIRST','EMAIL_REPLY','CALL','WEB_FORM','MEETING','OTHER')),
      wording TEXT NOT NULL,
      evidence_message_id INTEGER REFERENCES incoming_messages(id) ON DELETE SET NULL,
      evidence_call_id INTEGER,
      occurred_at TEXT NOT NULL,
      recorded_by_id INTEGER NOT NULL REFERENCES accounts(id),
      recorded_by TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS whatsapp_consents_lead
      ON whatsapp_consents(project_id, lead_id, phone, id DESC);

    CREATE TABLE IF NOT EXISTS whatsapp_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      consent_id INTEGER NOT NULL REFERENCES whatsapp_consents(id),
      phone TEXT NOT NULL,
      message TEXT NOT NULL,
      opened_by_id INTEGER NOT NULL REFERENCES accounts(id),
      opened_by TEXT NOT NULL,
      opened_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS whatsapp_chats_lead
      ON whatsapp_chats(project_id, lead_id, id DESC);

    CREATE TABLE IF NOT EXISTS whatsapp_suppressions (
      phone TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    INSERT OR IGNORE INTO settings (key, value) VALUES ('whatsapp_enabled', '0');
  `);
}
