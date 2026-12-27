import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { Lead } from '../shared/types';
import { notForSales } from './contact-owner';
import type { DB } from './database';
import { assertAddress } from './email';
import { addressProof, assertCanContact } from './send-gate';
import { HttpError } from './validation';
import { currentWebsiteEmails, mailableWebsiteEmails } from './website-emails';
import { publicationReader, publishedAddresses } from './website-publication';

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
  if (db.prepare(`SELECT 1 FROM sqlite_schema WHERE type='trigger'
    AND name='confirmed_lead_website_emails_update' AND sql NOT LIKE '%not_seen_at%'`).get())
    db.exec('DROP TRIGGER confirmed_lead_website_emails_update');
  watch('lead_website_emails', 'project_id,lead_id,email,source_url,not_seen_at', company);
  watch('address_confirmations', 'project_id,lead_id,email', company);
  watch('lead_contacts', 'project_id,lead_id,email', company);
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
    CREATE TRIGGER IF NOT EXISTS confirmed_saved_change AFTER UPDATE OF contact_email,company_email,contacts_erased_at ON leads
      WHEN OLD.contact_email IS NOT NEW.contact_email OR OLD.company_email IS NOT NEW.company_email
        OR OLD.contacts_erased_at IS NOT NEW.contacts_erased_at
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
      INSERT OR REPLACE INTO meta(key,value) VALUES ('confirmed_saved_candidates_v1','done');
    `);
  }
}

// Older fills counted a confirmation as a saved contact. Recheck those companies
// in idle batches, resuming by rowid without scanning the table during startup.
function recheckConfirmations(db: DB) {
  const key = 'confirmed_saved_candidates_v1';
  const cursor = db.prepare('SELECT value FROM meta WHERE key=?').pluck().get(key);
  if (cursor === 'done') return false;
  const rows = db.prepare(`SELECT rowid,project_id,lead_id FROM address_confirmations
    WHERE rowid>? ORDER BY rowid LIMIT 128`).all(Number(cursor ?? 0)) as {
    rowid: number; project_id: number; lead_id: number;
  }[];
  const queue = db.prepare(`INSERT OR IGNORE INTO confirmed_address_queue(project_id,lead_id)
    SELECT project_id,id FROM leads WHERE project_id=? AND id=?`);
  for (const row of rows) queue.run(row.project_id, row.lead_id);
  const more = rows.length === 128;
  db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)')
    .run(key, more ? String(rows[rows.length - 1].rowid) : 'done');
  return more;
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
  const saved = db
    .prepare(
      `SELECT lower(trim(email)) FROM lead_contacts WHERE project_id=@project_id AND lead_id=@id
      UNION SELECT lower(trim(contact_email)) FROM leads WHERE project_id=@project_id AND id=@id
      UNION SELECT lower(trim(company_email)) FROM leads WHERE project_id=@project_id AND id=@id`,
    )
    .pluck();
  const bounced = db.prepare('SELECT 1 FROM email_bounces WHERE recipient=?');
  const add = db.prepare(
    'INSERT OR IGNORE INTO confirmed_address_leads(project_id,lead_id) VALUES (?,?)',
  );
  const remove = db.prepare('DELETE FROM confirmed_address_leads WHERE project_id=? AND lead_id=?');
  const done = db.prepare('DELETE FROM confirmed_address_queue WHERE project_id=? AND lead_id=?');

  function usable(lead: Company) {
    const site = currentWebsiteEmails(reader, lead);
    const proof = addressProof(reader, lead, site);
    // As in the composer, confirmation proves an address but does not add a recipient.
    const candidates = saved.all(lead) as string[];
    for (const row of mailableWebsiteEmails(reader, lead, site)) candidates.push(row.email);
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

  const publication = publicationReader(db);
  const index = db.transaction((lead: Company) => {
    if (usable(lead)) add.run(lead.project_id, lead.id);
    else remove.run(lead.project_id, lead.id);
    done.run(lead.project_id, lead.id);
  });
  function next() {
    const until = performance.now() + 4;
    const rows = pending.all() as Company[];
    for (const lead of rows) {
      const job = publication(lead.project_id, lead.id);
      if (job) return job;
      index.immediate(lead);
      if (performance.now() >= until) break;
    }
    return rows.length > 0;
  }

  // Offline callers can drain synchronously. The running app sends the same
  // bounded unit of work to a worker without holding a transaction open.
  function drainOne() {
    const job = next();
    if (typeof job === 'boolean') return job;
    job.finish(job.page ? publishedAddresses(job.page)! : new Set());
    return true;
  }
  return Object.assign(drainOne, { immediate: drainOne, next });
}

export function installConfirmedAddresses(db: DB) {
  db.transaction(installQueue).immediate(db);
  const queued = db.prepare('SELECT 1 FROM confirmed_address_queue LIMIT 1');
  const refill = db.transaction(recheckConfirmations);
  let recheck = true;
  let batch: ReturnType<typeof addressBatch> | undefined;
  let worker: Worker | undefined;
  // Only change the timeout for synchronous database operations. Other app
  // requests run with their normal settings while the worker parses a page.
  function withoutWait<T>(work: () => T) {
    const timeout = db.pragma('busy_timeout', { simple: true });
    db.pragma('busy_timeout = 0');
    try {
      return work();
    } finally {
      db.pragma(`busy_timeout = ${timeout}`);
    }
  }
  async function tick() {
    if (worker && (!db.open || !queued.get())) {
      void worker.terminate();
      worker = undefined;
    }
    if (!db.open) return;
    let wait = 250;
    try {
      if (queued.get() || recheck) {
        const job = withoutWait(() => {
          batch ??= addressBatch(db);
          if (recheck && !queued.get()) recheck = refill.immediate(db);
          return batch.next();
        });
        if (typeof job !== 'boolean') {
          let emails = new Set<string>();
          if (job.page) {
            worker ??= new Worker(new URL('./publication-worker.mjs', import.meta.url), { execArgv: [] });
            worker.postMessage(job.page);
            const result = once(worker, 'message');
            worker.unref();
            [emails] = await result;
          }
          if (db.open) withoutWait(() => job.finish(emails));
        }
        wait = typeof job === 'boolean' ? 50 : 5;
      }
    } catch (error) {
      void worker?.terminate();
      worker = undefined;
      wait = (error as { code?: string }).code?.startsWith('SQLITE_BUSY') ? 1000 : 60_000;
      if (wait === 60_000)
        console.error('Confirmed address check failed. Next try in a minute.', (error as Error).message);
    }
    setTimeout(tick, wait).unref();
  }
  setImmediate(tick).unref();
}
