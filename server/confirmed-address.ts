import { siteDomain } from '../shared/contact-check';
import { notForSales } from './contact-owner';
import type { DB } from './database';
import { assertAddress } from './email';
import { HttpError } from './validation';

// Register before migrations: an existing trigger can run during an upgrade.
// SQLite functions must not run nested statements on the same connection.
export function registerAddressChecks(db: DB) {
  db.function('imt_site', { deterministic: true }, siteDomain);
  db.function('imt_sales_email', { deterministic: true }, (email: string) => {
    if (email !== email.trim().toLowerCase() || notForSales.test(email)) return 0;
    try {
      assertAddress(email, 'Recipient');
      return 1;
    } catch (error) {
      if (error instanceof HttpError) return 0;
      throw error;
    }
  });
}

// Mirror addressProof/currentWebsiteEmails, including a pending site move. The
// recipient checks are workspace-wide, as in assertCanContact/remainingSends.
const hasAddress = `EXISTS (
  SELECT 1 FROM (
    SELECT email FROM address_confirmations WHERE project_id=l.project_id AND lead_id=l.id
    UNION ALL
    SELECT lower(trim(w.email)) email FROM lead_website_emails w
    WHERE w.project_id=l.project_id AND w.lead_id=l.id AND imt_site(l.website)<>''
      AND imt_site(w.source_url)<>''
      AND (imt_site(w.source_url)=imt_site(l.website) OR EXISTS (
        SELECT 1 FROM website_moves mv WHERE mv.project_id=l.project_id AND mv.lead_id=l.id
          AND mv.kept=0 AND imt_site(mv.website)=imt_site(l.website)
          AND imt_site(mv.previous)=imt_site(w.source_url)))
  ) proof
  WHERE imt_sales_email(proof.email)
    AND NOT EXISTS (SELECT 1 FROM email_suppressions WHERE recipient=proof.email)
    AND NOT EXISTS (SELECT 1 FROM email_bounces WHERE recipient=proof.email)
    AND (SELECT count(*) FROM email_deliveries WHERE recipient=proof.email
         AND reply_to_message_id IS NULL AND status IN ('SENDING','SENT','UNKNOWN')) +
        (SELECT count(*) FROM email_messages m WHERE lower(trim(m.to_email))=proof.email
         AND m.status='SENT' AND NOT EXISTS (SELECT 1 FROM email_deliveries d
           WHERE d.message_id=m.id AND d.recipient=proof.email)) < 3
)`;

// Keep only company IDs. The filter never grants permission to send.
export function installConfirmedAddresses(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS confirmed_address_leads (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE INDEX IF NOT EXISTS confirmed_address_lead ON confirmed_address_leads(lead_id);
    CREATE INDEX IF NOT EXISTS website_email_recipient ON lead_website_emails(lower(trim(email)),project_id,lead_id);
    CREATE INDEX IF NOT EXISTS confirmation_recipient ON address_confirmations(email,project_id,lead_id);
  `);
  const company = (row: string) => `SELECT ${row}.project_id project_id,${row}.lead_id lead_id`;
  const recipient = (email: string) => `
    SELECT project_id,lead_id FROM lead_website_emails WHERE lower(trim(email))=${email}
    UNION SELECT project_id,lead_id FROM address_confirmations WHERE email=${email}`;
  // Drive the join from the changed IDs even for an address with no matches.
  const refresh = (ids: string) => `
    DELETE FROM confirmed_address_leads WHERE (project_id,lead_id) IN (${ids});
    INSERT INTO confirmed_address_leads(project_id,lead_id)
    SELECT l.project_id,l.id FROM (${ids}) a CROSS JOIN leads l
    WHERE l.id=a.lead_id AND l.project_id=a.project_id AND ${hasAddress};`;
  const watch = (table: string, columns: string, affected: (row: string) => string) => {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_insert AFTER INSERT ON ${table}
        BEGIN ${refresh(affected('NEW'))} END;
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_delete AFTER DELETE ON ${table}
        BEGIN ${refresh(affected('OLD'))} END;
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_update AFTER UPDATE OF ${columns} ON ${table}
        BEGIN ${refresh(affected('OLD') + ' UNION ' + affected('NEW'))} END;
    `);
  };
  watch('lead_website_emails', 'project_id,lead_id,email,source_url', company);
  watch('address_confirmations', 'project_id,lead_id,email', company);
  watch('website_moves', 'project_id,lead_id,previous,website,kept', company);
  watch('email_suppressions', 'recipient', (row) => recipient(row + '.recipient'));
  watch('email_bounces', 'recipient', (row) => recipient(row + '.recipient'));
  watch('email_deliveries', 'recipient,status,message_id,reply_to_message_id', (row) =>
    recipient(row + '.recipient'),
  );
  watch('email_messages', 'to_email,status', (row) => recipient(`lower(trim(${row}.to_email))`));
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS confirmed_site_change AFTER UPDATE OF website ON leads
      WHEN OLD.website IS NOT NEW.website
      BEGIN ${refresh('SELECT NEW.project_id project_id,NEW.id lead_id')} END;
  `);
  startBackfill(db);
}

// Existing companies start out absent. New writes maintain the index immediately.
// Commit the cursor with each small batch and let requests run between batches.
function startBackfill(db: DB) {
  const key = 'confirmed_addresses_v1';
  const cursor = db.prepare('SELECT value FROM meta WHERE key=?').pluck();
  if (cursor.get(key) === 'done') return;
  const next = db
    .prepare('SELECT max(id) FROM (SELECT id FROM leads WHERE id>? ORDER BY id LIMIT 100)')
    .pluck();
  const fill = db.prepare(`INSERT OR IGNORE INTO confirmed_address_leads(project_id,lead_id)
    SELECT l.project_id,l.id FROM leads l WHERE l.id>? AND l.id<=? AND ${hasAddress}`);
  const save = db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)');
  const batch = db.transaction(() => {
    const from = cursor.get(key) ?? 0;
    if (from === 'done') return false;
    const end = next.get(from);
    if (end !== null) fill.run(from, end);
    save.run(key, end ?? 'done');
    return end !== null;
  });
  function tick() {
    if (!db.open) return;
    try {
      if (batch.immediate()) setTimeout(tick, 10).unref();
    } catch (error) {
      if ((error as { code?: string }).code === 'SQLITE_BUSY') setTimeout(tick, 1000).unref();
      else console.error('Confirmed address indexing stopped. It will resume on restart.');
    }
  }
  setTimeout(tick, 10).unref();
}
