import { Worker } from 'node:worker_threads';
import type { Lead } from '../shared/types';
import { notForSales } from './contact-owner';
import type { DB } from './database';
import { assertAddress } from './email';
import { addressProof, assertCanContact } from './send-gate';
import { HttpError } from './validation';
import { currentWebsiteEmails } from './website-emails';

// Before any upgrade writes, retire the first version's connection-specific triggers.
// If startup is interrupted the empty index remains conservative until the first fill.
export function removeLegacyAddressTriggers(db: DB) {
  const legacy = db
    .prepare(
      `SELECT name FROM sqlite_schema WHERE type='trigger'
    AND name GLOB 'confirmed_*' AND (sql LIKE '%imt_site(%' OR sql LIKE '%imt_sales_email(%')`,
    )
    .pluck()
    .all() as string[];
  if (!legacy.length) return;
  db.transaction(() => {
    for (const name of legacy) db.exec(`DROP TRIGGER "${name.replaceAll('"', '""')}"`);
    db.exec(`
      DELETE FROM confirmed_address_leads;
      DELETE FROM meta WHERE key='confirmed_addresses_v1';
      DROP INDEX IF EXISTS leads_active_updated;
      DROP INDEX IF EXISTS leads_summary_groups;
      DROP INDEX IF EXISTS leads_open_owner;
    `);
  }).immediate();
}

function installQueue(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS confirmed_address_leads (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE INDEX IF NOT EXISTS confirmed_address_lead ON confirmed_address_leads(lead_id);
    CREATE TABLE IF NOT EXISTS confirmed_address_queue (
      project_id INTEGER NOT NULL,
      lead_id INTEGER NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS website_email_recipient ON lead_website_emails(lower(trim(email)),project_id,lead_id);
    CREATE INDEX IF NOT EXISTS confirmation_recipient ON address_confirmations(email,project_id,lead_id);
  `);
  const company = (row: string) => `SELECT ${row}.project_id project_id,${row}.lead_id lead_id`;
  const recipient = (email: string) => `
    SELECT project_id,lead_id FROM lead_website_emails WHERE lower(trim(email))=${email}
    UNION SELECT project_id,lead_id FROM address_confirmations WHERE email=${email}`;
  // Only built-in SQLite here. Even a rolled-back app invalidates proof immediately.
  // Check the parent during cascades and deduplicate even inside an outer UPSERT.
  const invalidate = (ids: string) => `
    DELETE FROM confirmed_address_leads WHERE rowid IN (
      SELECT f.rowid FROM (${ids}) a CROSS JOIN confirmed_address_leads f
      WHERE f.project_id=a.project_id AND f.lead_id=a.lead_id);
    INSERT INTO confirmed_address_queue(project_id,lead_id)
    SELECT a.project_id,a.lead_id FROM (${ids}) a CROSS JOIN leads l
    WHERE l.id=a.lead_id AND l.project_id=a.project_id ON CONFLICT(lead_id) DO NOTHING;`;
  const watch = (table: string, columns: string, affected: (row: string) => string) => {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_insert AFTER INSERT ON ${table}
        BEGIN ${invalidate(affected('NEW'))} END;
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_delete AFTER DELETE ON ${table}
        BEGIN ${invalidate(affected('OLD'))} END;
      CREATE TRIGGER IF NOT EXISTS confirmed_${table}_update AFTER UPDATE OF ${columns} ON ${table}
        BEGIN ${invalidate(affected('OLD') + ' UNION ' + affected('NEW'))} END;
    `);
  };
  watch('lead_website_emails', 'project_id,lead_id,email,source_url', company);
  watch('address_confirmations', 'project_id,lead_id,email', company);
  watch('website_moves', 'project_id,lead_id,previous,website,kept', company);
  watch('email_suppressions', 'recipient', (row) => recipient(row + '.recipient'));
  watch('email_bounces', 'recipient', (row) => recipient(row + '.recipient'));
  // Linking or unlinking a legacy message also affects remainingSends for
  // its original recipient, even if the delivery address has been corrected.
  watch(
    'email_deliveries',
    'recipient,status,message_id,reply_to_message_id,project_id,lead_id',
    (row) => {
      const linked = `(SELECT lower(trim(to_email)) FROM email_messages WHERE project_id=${row}.project_id
      AND lead_id=${row}.lead_id AND id=${row}.message_id AND status='SENT')`;
      return recipient(row + '.recipient') + ' UNION ' + recipient(linked);
    },
  );
  watch('email_messages', 'to_email,status', (row) => recipient(`lower(trim(${row}.to_email))`));
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS confirmed_site_change AFTER UPDATE OF website ON leads
      WHEN OLD.website IS NOT NEW.website
      BEGIN ${invalidate('SELECT NEW.project_id project_id,NEW.id lead_id')} END;
  `);

  // Only companies with a possible proof need a first check. Commit the marker
  // with the IDs so a restart resumes the remaining queue, including rollback writes.
  if (!db.prepare("SELECT 1 FROM meta WHERE key='confirmed_addresses_v2'").get()) {
    db.exec(`
      INSERT OR IGNORE INTO confirmed_address_queue(project_id,lead_id)
        SELECT l.project_id,l.id FROM (
          SELECT project_id,lead_id FROM lead_website_emails
          UNION ALL SELECT project_id,lead_id FROM address_confirmations
        ) a CROSS JOIN leads l WHERE l.project_id=a.project_id AND l.id=a.lead_id;
      INSERT INTO meta(key,value) VALUES ('confirmed_addresses_v2','queued');
    `);
  }
}

type Company = Pick<Lead, 'project_id' | 'id' | 'website' | 'country'>;

export function addressBatch(db: DB) {
  // These helpers issue the same few reads for every company. Reuse their
  // statements locally so a large fill doesn't allocate thousands per second.
  const statements = new Map<string, ReturnType<DB['prepare']>>();
  const reader: DB = Object.create(db, {
    prepare: {
      value(sql: string) {
        let statement = statements.get(sql);
        if (!statement) {
          statement = db.prepare(sql);
          statements.set(sql, statement);
        }
        return statement;
      },
    },
  });
  const pending = db.prepare(`SELECT l.project_id,l.id,l.website,l.country
    FROM confirmed_address_queue q CROSS JOIN leads l
    WHERE l.id=q.lead_id AND l.project_id=q.project_id ORDER BY q.rowid LIMIT 128`);
  const manual = db
    .prepare('SELECT email FROM address_confirmations WHERE project_id=? AND lead_id=?')
    .pluck();
  const bounced = db.prepare('SELECT 1 FROM email_bounces WHERE recipient=?');
  const add = db.prepare(
    'INSERT OR IGNORE INTO confirmed_address_leads(project_id,lead_id) VALUES (?,?)',
  );
  const done = db.prepare('DELETE FROM confirmed_address_queue WHERE project_id=? AND lead_id=?');

  function usable(lead: Company) {
    const site = currentWebsiteEmails(reader, lead);
    const proof = addressProof(reader, lead, site);
    const candidates = manual.all(lead.project_id, lead.id) as string[];
    for (const row of site) candidates.push(row.email);
    return candidates.some((raw) => {
      const email = raw.trim().toLowerCase();
      // The reverse lookup in the triggers uses SQLite lower(trim(email)).
      if (!/^[ -~]+$/.test(raw)) return false;
      if (!proof(email) || notForSales.test(email) || bounced.get(email)) return false;
      try {
        assertAddress(email, 'Recipient');
        assertCanContact(reader, email);
        return true;
      } catch (error) {
        if (error instanceof HttpError) return false;
        throw error;
      }
    });
  }

  return db.transaction(() => {
    const until = performance.now() + 4;
    const rows = pending.all() as Company[];
    // Take the write lock only after checking proof. A concurrent change
    // causes SQLITE_BUSY_SNAPSHOT and a fresh read on the next pass.
    const checked = [];
    for (const lead of rows) {
      checked.push({ lead, confirmed: usable(lead) });
      if (performance.now() >= until) break;
    }
    for (const { lead, confirmed } of checked) {
      if (confirmed) add.run(lead.project_id, lead.id);
      done.run(lead.project_id, lead.id);
    }
    return rows.length > 0;
  });
}

export function installConfirmedAddresses(db: DB) {
  db.transaction(installQueue).immediate(db);
  const queued = db.prepare('SELECT 1 FROM confirmed_address_queue LIMIT 1');
  // A WAL checkpoint at COMMIT can take much longer than the checks themselves.
  // Keep it off the request thread. Only wake one worker, and only for real work.
  let worker: Worker | undefined;
  let running = false;
  let retryAt = 0;
  function tick() {
    if (!db.open) {
      worker?.postMessage('stop');
      return;
    }
    if (!running && Date.now() >= retryAt && queued.get()) {
      if (!worker) {
        worker = new Worker(new URL('./confirmed-address-worker.mjs', import.meta.url), {
          workerData: db.name,
          execArgv: [],
        });
        worker.on('message', () => {
          running = false;
        });
        // Wait before starting it again: a lasting fault must not start a process every tick.
        worker.on('error', (error) => {
          retryAt = Date.now() + 60_000;
          console.error('Confirmed address worker failed. Next try in a minute.', error.message);
        });
        worker.on('exit', () => {
          worker = undefined;
          running = false;
        });
        worker.unref();
      }
      running = true;
      worker.postMessage('drain');
    }
    setTimeout(tick, 100).unref();
  }
  setImmediate(tick).unref();
}
