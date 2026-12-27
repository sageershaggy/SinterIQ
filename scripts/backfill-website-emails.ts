/**
 * Fills the "Website addresses" list from the pages IMT already keeps. No AI, no network, and
 * nothing else about a company changes.
 *
 *   node backfill-website-emails.mjs <innovista.db>                      counts, changes nothing
 *   node backfill-website-emails.mjs <innovista.db> --apply <undo.json>  saves the addresses
 *   node backfill-website-emails.mjs <innovista.db> --undo <undo.json>   removes the ones it saved
 *
 * Safe to run while IMT is working and to run again: one company at a time, with a short rest.
 */
import Database from 'better-sqlite3';
import { randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as rest } from 'node:timers/promises';
import { websiteKey, type DB } from '../server/database';
import { mailableWebsiteEmails, saveStoredWebsiteEmails } from '../server/website-emails';
import { outreachAddresses } from '../server/outreach-address';
import type { Lead } from '../shared/types';

const [file, mode, undoFile] = process.argv.slice(2);
const apply = mode === '--apply';
if (!file || (mode && (!['--apply', '--undo'].includes(mode) || !undoFile)))
  throw new Error('Usage: <innovista.db> [--apply|--undo <file>]');
const db: DB = new Database(file, { fileMustExist: true, readonly: !mode });
db.function('imt_website_key', { deterministic: true }, websiteKey);
db.pragma('busy_timeout = 5000');
if (mode) db.pragma('foreign_keys = ON');
// Counting fills a list of its own that ends with this process. The database is only read.
else
  db.exec(`CREATE TEMP TABLE lead_website_emails (id INTEGER PRIMARY KEY, project_id INTEGER,
    lead_id INTEGER, email TEXT, source_url TEXT, found_at TEXT, last_seen_at TEXT, not_seen_at TEXT,
    publication_pending INTEGER, UNIQUE(lead_id,email))`);

if (mode === '--undo') {
  // Every row of one run carries the same exact time, which no check of a website shares.
  const { found_at } = JSON.parse(readFileSync(undoFile, 'utf8')) as { found_at: string };
  const { changes } = db.prepare('DELETE FROM lead_website_emails WHERE found_at=?').run(found_at);
  console.log(JSON.stringify({ removed: changes }));
} else {
  // A run that stopped carries on under its own mark.
  const found_at: string =
    apply && existsSync(undoFile)
      ? JSON.parse(readFileSync(undoFile, 'utf8')).found_at
      : new Date().toISOString().replace('Z', String(randomInt(1e6, 1e7)) + 'Z');
  if (apply) writeFileSync(undoFile, JSON.stringify({ found_at }), { mode: 0o600 });
  const ids = db
    .prepare(
      `SELECT l.project_id,l.id FROM leads l WHERE l.archived_at IS NULL AND l.contacts_erased_at IS NULL
      AND EXISTS (SELECT 1 FROM dna_sources s WHERE s.project_id=l.project_id AND s.lead_id=l.id
        AND s.kind='website' AND s.superseded_at IS NULL) ORDER BY l.id`,
    )
    .all() as Array<{ project_id: number; id: number }>;
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?');
  const totals = {
    companies: 0,
    companies_with_addresses: 0,
    addresses: 0,
    companies_with_own_address: 0,
    now_have_someone_to_write_to: 0,
    recipient_changed: 0,
    failed: 0,
  };
  for (const { project_id, id } of ids) {
    totals.companies++;
    try {
      const before = outreachAddresses(db, lead.get(project_id, id) as Lead).target?.email ?? '';
      const added = saveStoredWebsiteEmails(db, project_id, id, found_at);
      const row = lead.get(project_id, id) as Lead;
      const after = outreachAddresses(db, row).target?.email ?? '';
      totals.addresses += added;
      totals.companies_with_addresses += Number(added > 0);
      totals.companies_with_own_address += Number(mailableWebsiteEmails(db, row).length > 0);
      totals.now_have_someone_to_write_to += Number(!before && !!after);
      totals.recipient_changed += Number(!!before && before !== after);
    } catch {
      totals.failed++;
    }
    // Leaves room for the team's own work.
    await rest(apply ? 25 : 1);
    if (totals.companies % 1000 === 0) console.error(JSON.stringify(totals));
  }
  console.log(JSON.stringify({ mode: apply ? 'saved' : 'counted only', ...totals }));
}
db.close();
