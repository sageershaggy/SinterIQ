import type { DB } from './database';

export function installSendGateSchema(db: DB) {
  const additions = {
    projects: ["market_countries TEXT NOT NULL DEFAULT '[]'"],
    leads: [
      'country_checked_at TEXT',
      'country_checked_by INTEGER',
      'market_score_exception INTEGER NOT NULL DEFAULT 0',
    ],
    email_deliveries: [
      'reply_to_message_id INTEGER',
      'resolved_at TEXT',
      'resolved_by INTEGER',
      'resolution_note TEXT',
      'message_hash TEXT',
      'draft_hash TEXT',
      'address_confirmed INTEGER',
    ],
    scheduled_emails: ['delivery_approval TEXT', 'short_signature INTEGER'],
    funnel_enrollments: [
      'delivery_approval TEXT',
      'approved_step INTEGER',
      'approved_by INTEGER',
      'approved_at TEXT',
    ],
  };
  for (const [table, definitions] of Object.entries(additions)) {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table);
    for (const definition of definitions)
      if (!columns.includes(definition.split(' ')[0]))
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + definition);
  }
  db.exec(`
    DROP TRIGGER IF EXISTS clear_country_check;
    CREATE TRIGGER IF NOT EXISTS clear_market_exception AFTER UPDATE OF name,website,country ON leads
      WHEN NEW.name IS NOT OLD.name OR NEW.website IS NOT OLD.website OR NEW.country IS NOT OLD.country
      BEGIN
        UPDATE leads SET market_score_exception=0 WHERE project_id=NEW.project_id AND id=NEW.id;
      END;
    CREATE TRIGGER IF NOT EXISTS clear_site_country_check AFTER UPDATE OF country,website ON leads
      WHEN NEW.country IS NOT OLD.country OR NEW.website IS NOT OLD.website
      BEGIN
        UPDATE leads SET country_checked_by=NULL,country_checked_at=NULL
        WHERE project_id=NEW.project_id AND id=NEW.id;
      END;
    CREATE TABLE IF NOT EXISTS address_confirmations (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      email TEXT NOT NULL,confirmed_at TEXT NOT NULL,confirmed_by INTEGER NOT NULL,
      note TEXT NOT NULL CHECK(length(trim(note))>0),
      PRIMARY KEY(project_id,lead_id,email)
    );
    CREATE INDEX IF NOT EXISTS address_confirmations_lead ON address_confirmations(lead_id);
    CREATE INDEX IF NOT EXISTS deliveries_uncertain ON email_deliveries(project_id,lead_id) WHERE status='UNKNOWN';
    CREATE INDEX IF NOT EXISTS deliveries_content ON email_deliveries(recipient,message_hash)
      WHERE reply_to_message_id IS NULL AND status IN ('SENDING','SENT','UNKNOWN');
    CREATE INDEX IF NOT EXISTS deliveries_recent ON email_deliveries(recipient,started_at DESC)
      WHERE reply_to_message_id IS NULL AND status IN ('SENDING','SENT','UNKNOWN');
    CREATE INDEX IF NOT EXISTS deliveries_answer ON email_deliveries(project_id,reply_to_message_id)
      WHERE reply_to_message_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS sent_by_time ON email_messages(created_at,id) WHERE status='SENT';
    CREATE INDEX IF NOT EXISTS delivery_faults ON email_deliveries(status,started_at)
      WHERE status IN ('FAILED','UNKNOWN');
    CREATE INDEX IF NOT EXISTS newly_qualified ON lead_status_events(created_at,project_id,lead_id)
      WHERE to_status='QUALIFIED' AND cause='person';
    CREATE TABLE IF NOT EXISTS sending_checks (
      id INTEGER PRIMARY KEY, checked_at INTEGER NOT NULL, notified_day TEXT NOT NULL,
      placeholders INTEGER NOT NULL, failed INTEGER NOT NULL, uncertain INTEGER NOT NULL,
      open INTEGER NOT NULL, unconfirmed INTEGER NOT NULL, below_score INTEGER NOT NULL,
      threshold INTEGER NOT NULL, last_placeholder INTEGER NOT NULL, last_fault INTEGER NOT NULL,
      last_unconfirmed INTEGER NOT NULL
    );
  `);
}
