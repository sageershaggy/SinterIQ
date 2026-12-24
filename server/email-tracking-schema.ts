import type { DB } from './database';

/**
 * Opens and link clicks for every outgoing email. Additive only.
 *
 * - projects.track_email_opens and track_email_clicks are the Manager's switches, on by default.
 *   A sequence keeps its own choice for opens (funnels.track_opens).
 * - funnel_message_opens now holds the open record of any message, not only sequence messages.
 *   enrollment_id is 0 for a message outside a sequence. message_id names the email it belongs
 *   to, and is filled once for the sequence messages recorded before the column existed.
 * - funnel_enrollments.first_message_id names the hand-sent email that started a sequence from the
 *   composer, so reports can count it as step one. No foreign key, like mailbox_id: the table is
 *   rebuilt by other migrations. NULL for every other enrollment.
 * - funnel_enrollments.as_default is 1 when IMT chose the person for the company, so a better
 *   contact saved later does not start the same sequence again.
 * - email_links holds one row per rewritten link: the hash of its random token and the address
 *   the author wrote. A click can therefore only lead to an address stored when it was sent.
 * - email_link_clicks holds when a link was followed and whether it looked automatic. Nothing
 *   about the reader is stored: no IP address, no user agent.
 *
 * Every row goes with its email, and so with its company and project.
 */
export function installEmailTrackingSchema(db: DB) {
  const has = (table: string, column: string) =>
    Boolean(db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column));
  for (const column of ['track_email_opens', 'track_email_clicks'])
    if (!has('projects', column))
      db.exec(`ALTER TABLE projects ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 1`);
  if (!has('funnel_enrollments', 'first_message_id'))
    db.exec('ALTER TABLE funnel_enrollments ADD COLUMN first_message_id INTEGER');
  if (!has('funnel_enrollments', 'as_default'))
    db.exec('ALTER TABLE funnel_enrollments ADD COLUMN as_default INTEGER NOT NULL DEFAULT 0');
  if (!has('funnel_message_opens', 'last_opened_at'))
    db.exec('ALTER TABLE funnel_message_opens ADD COLUMN last_opened_at TEXT');
  if (!has('funnel_message_opens', 'message_id'))
    db.transaction(() => {
      db.exec(
        'ALTER TABLE funnel_message_opens ADD COLUMN message_id INTEGER REFERENCES email_messages(id) ON DELETE CASCADE',
      );
      db.exec(
        `UPDATE funnel_message_opens AS o SET message_id=(
          SELECT d.message_id FROM email_deliveries d JOIN email_messages m ON m.id=d.message_id
          WHERE d.delivery_key='funnel:'||o.enrollment_id||':'||o.step
            AND d.project_id=o.project_id AND m.project_id=o.project_id)`,
      );
    })();
  db.exec(`
    CREATE INDEX IF NOT EXISTS funnel_message_opens_message ON funnel_message_opens(message_id);
    CREATE INDEX IF NOT EXISTS funnel_message_opens_lead ON funnel_message_opens(lead_id,project_id);
    CREATE TABLE IF NOT EXISTS email_links (
      id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      created_ms INTEGER NOT NULL,
      -- When the mail server accepted the message. NULL while sending, or if never confirmed.
      accepted_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS email_links_message ON email_links(message_id);
    CREATE INDEX IF NOT EXISTS email_links_lead ON email_links(lead_id,project_id);
    CREATE INDEX IF NOT EXISTS email_links_project ON email_links(project_id);
    CREATE TABLE IF NOT EXISTS email_link_clicks (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
      link_id INTEGER NOT NULL REFERENCES email_links(id) ON DELETE CASCADE,
      clicked_ms INTEGER NOT NULL,
      automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1))
    );
    CREATE INDEX IF NOT EXISTS email_link_clicks_message ON email_link_clicks(message_id,clicked_ms);
    CREATE INDEX IF NOT EXISTS email_link_clicks_link ON email_link_clicks(link_id);
    CREATE INDEX IF NOT EXISTS email_link_clicks_lead ON email_link_clicks(lead_id,project_id);
    CREATE INDEX IF NOT EXISTS email_link_clicks_project ON email_link_clicks(project_id);
  `);
}
