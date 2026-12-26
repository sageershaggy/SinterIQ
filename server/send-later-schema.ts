import { hash, type DB } from './database';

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

  for (const [table, column, definition] of [
    ['scheduled_emails', 'original_scheduled_for', 'INTEGER'],
    ['scheduled_emails', 'contact_id', 'INTEGER'],
    ['scheduled_emails', 'approval_hash', 'TEXT'],
    ['scheduled_emails', 'assistant_sender_hash', 'TEXT'],
    ['scheduled_emails', 'revision', 'INTEGER NOT NULL DEFAULT 1'],
    ['scheduled_emails', 'recipient_zone', "TEXT NOT NULL DEFAULT ''"],
    ['email_messages', 'recipient_zone', "TEXT NOT NULL DEFAULT ''"],
    ['email_drafts', 'voice_flags_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['email_drafts', 'approval_hash', 'TEXT'],
  ] as const) {
    if (!hasColumn(db, table, column))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  db.exec(`CREATE TABLE IF NOT EXISTS email_ai_origins (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL REFERENCES accounts(id),
    body_hash TEXT NOT NULL,
    source TEXT NOT NULL,
    flags_json TEXT NOT NULL,
    generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    pending INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(project_id,lead_id,account_id,body_hash)
  )`);

  for (const [column, definition] of [
    ['ai_unapproved', 'INTEGER NOT NULL DEFAULT 0'],
    ['ai_approved_at', 'TEXT'],
  ] as const) {
    if (!hasColumn(db, 'email_drafts', column)) {
      db.exec(`ALTER TABLE email_drafts ADD COLUMN ${column} ${definition}`);
    }
  }
  // An approval recorded by an older client is not evidence of a server review.
  db.exec(`UPDATE email_drafts SET ai_unapproved=1,ai_approved_at=NULL
    WHERE ai_approved_at IS NOT NULL AND approval_hash IS NULL`);
}

// Retain delivery history and suppression, but remove scheduled copies of erased data.
// The address decides only for mail that names no contact, or one that no longer exists (an
// earlier company merge): colleagues can share a mailbox.
export function eraseScheduledContact(
  db: DB,
  projectId: number,
  leadId: number,
  email: string,
  contactId: number | null = null,
) {
  // Send cards store company IDs, not addresses. Erase the shared copy even
  // if the address has changed or was already cleared.
  const address = email.trim().toLowerCase() || null;
  // Erasing one saved person leaves a card alone when it went to someone else still on file.
  const others =
    contactId === null
      ? []
      : (
          db
            .prepare(
              `SELECT contact_email FROM leads WHERE project_id=@projectId AND id=@leadId
               UNION SELECT company_email FROM leads WHERE project_id=@projectId AND id=@leadId
               UNION SELECT email FROM lead_contacts WHERE project_id=@projectId AND lead_id=@leadId AND id<>@contactId`,
            )
            .pluck()
            .all({ projectId, leadId, contactId }) as string[]
        ).filter((other) => other.trim() && other.trim().toLowerCase() !== address);
  db.prepare(
    `UPDATE assistant_actions SET status='cancelled',
       settled_at=COALESCE(settled_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
       plan_json=json_set(plan_json,'$.request.subject','','$.request.body','')
     WHERE project_id=? AND kind='email_send' AND EXISTS (
       SELECT 1 FROM json_each(assistant_actions.plan_json,'$.rows') AS recipient
       WHERE json_extract(recipient.value,'$.id')=?
         AND COALESCE(json_extract(recipient.value,'$.mail.recipientHash'),'')
           NOT IN (SELECT value FROM json_each(?))
     )`,
  ).run(projectId, leadId, JSON.stringify(others.map((other) => hash(other))));
  if (!address && contactId === null) return;
  db.prepare(
    `UPDATE scheduled_emails SET to_email='',contact_id=NULL,subject='',preview_text='',body='',html='',
  attachment_ids_json='[]',blocked_reason='',delivery_approval=NULL,approval_hash=NULL,revision=revision+1,
  status=CASE WHEN status='SCHEDULED' THEN 'CANCELLED' ELSE status END
  WHERE project_id=? AND lead_id=? AND (contact_id=? OR (NOT EXISTS (SELECT 1 FROM lead_contacts c WHERE c.project_id=scheduled_emails.project_id
    AND c.lead_id=scheduled_emails.lead_id AND c.id=scheduled_emails.contact_id)
    AND lower(trim(to_email))=?))`,
  ).run(projectId, leadId, contactId, address);
  db.prepare(
    `DELETE FROM email_drafts WHERE project_id=? AND lead_id=? AND EXISTS (
      SELECT 1 FROM (
        SELECT json_extract(document_json,'$.contact_id') AS id, json_extract(document_json,'$.to') AS email
          WHERE json_extract(document_json,'$.contacts') IS NULL
        UNION ALL
        SELECT json_extract(value,'$.id'), json_extract(value,'$.email')
          FROM json_each(document_json,'$.contacts')
      ) AS person
      WHERE person.id=? OR (lower(trim(person.email))=? AND NOT EXISTS (
        SELECT 1 FROM lead_contacts c WHERE c.project_id=email_drafts.project_id
          AND c.lead_id=email_drafts.lead_id AND c.id=person.id
      ))
    )`,
  ).run(projectId, leadId, contactId, address);
}
