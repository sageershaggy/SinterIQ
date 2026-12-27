import { checkEmail, emailDomain, siteDomain } from '../shared/contact-check';
import { extractContacts } from '../shared/contact-extract';
import { publishedHtml } from './published-html';
import { maxActiveAddresses, plainHtml, verifyWebsiteSightings } from './website-publication';
import type { WebsiteEmail } from '../shared/research';
import type { Lead } from '../shared/types';
import zlib from 'node:zlib';
import { DNA_MAX_HTML_BYTES } from '../shared/dna';
import { emailFitsName, generalMailbox, notForSales, sharedMailbox } from './contact-owner';
import { now, type DB } from './database';
import type { CrawledPage } from './crawl';
import { eraseScheduledContact } from './send-later-schema';
import { acceptedRedirects } from './company-check';

/**
 * Every address a company publishes on its own website. A list of its own: finding one never
 * changes a contact, a company field, a draft or a sequence (see outreachAddresses for its use).
 */
export function installWebsiteEmailsSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_website_emails (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      source_url TEXT NOT NULL DEFAULT '',
      found_at TEXT NOT NULL,
      UNIQUE(lead_id, email)
    );
    CREATE INDEX IF NOT EXISTS lead_website_emails_lead ON lead_website_emails(project_id,lead_id);
    DROP INDEX IF EXISTS lead_website_emails_project;
  `);
  for (const column of ['last_seen_at', 'not_seen_at']) {
    if (
      !db.prepare("SELECT 1 FROM pragma_table_info('lead_website_emails') WHERE name=?").get(column)
    )
      db.exec('ALTER TABLE lead_website_emails ADD COLUMN ' + column + ' TEXT');
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('lead_website_emails') WHERE name='publication_pending'").get())
    db.exec('ALTER TABLE lead_website_emails ADD COLUMN publication_pending INTEGER');
}

/** Reusing a cached page is not a new observation of its addresses. */
export function saveCrawledWebsiteEmails(
  db: DB,
  projectId: number,
  leadId: number,
  pages: CrawledPage[],
) {
  const stored = new Set(pages[0]?.storedUrls);
  const observed = new Map<string, { html: string; fetched_at: string }>();
  if (stored.size) {
    // Stored crawl text has lost template boundaries and mailto links.
    for (const row of websitePages(db, projectId, leadId, true))
      if (!observed.has(row.url)) observed.set(row.url, row);
  }
  return saveWebsiteEmails(
    db,
    projectId,
    leadId,
    pages.flatMap(({ page }) => {
      const copy = stored.has(page.url) ? observed.get(page.url) : undefined;
      const html = stored.has(page.url) ? copy?.html :
        page.contentType === 'text/plain' ? plainHtml(page.content) : page.html;
      if (!html) return [];
      return [{ url: page.url, html, status: page.status, fetched_at: copy?.fetched_at }];
    }),
  );
}

/** Saves what these pages publish. Returns how many addresses are new. */
export function saveWebsiteEmails(
  db: DB,
  projectId: number,
  leadId: number,
  pages: Array<{ url: string; html: string; fetched_at?: string; status?: number }>,
  at = now(),
): number {
  const read = () =>
    db
      .prepare(
        `SELECT website,country FROM leads
        WHERE project_id=? AND id=? AND archived_at IS NULL AND contacts_erased_at IS NULL`,
      )
      .get(projectId, leadId) as Pick<Lead, 'website' | 'country'> | undefined;
  const lead = read();
  const site = siteDomain(lead?.website ?? '');
  if (!lead || !site) return 0;
  const redirect = acceptedRedirects(db, { project_id: projectId, id: leadId });
  const own = (url: string) => siteDomain(url) === site || !!redirect(url);
  // Keep the exact page (including its query) and original fetch date. The general
  // contact extractor returns only a pathname, which is not enough to identify a reread.
  const key = (url: string) => {
    try {
      if (siteDomain(url) !== site) return url;
      const page = new URL(url, lead.website);
      page.hash = '';
      page.hostname = new URL(lead.website).hostname;
      return page.href.slice(0, 2000);
    } catch {
      return '';
    }
  };
  const dates = new Map<string, string>();
  const seen = new Map<string, { source: string; when: string }>();
  for (const page of pages) {
    if (
      !own(page.url) ||
      !page.html.trim() ||
      (page.status != null && (page.status < 200 || page.status >= 300))
    )
      continue;
    const source = key(page.url);
    if (!source) continue;
    const when = page.fetched_at ?? at;
    const html = publishedHtml(page.html);
    const { emails } = extractContacts([{ url: page.url, html }], lead);
    if (!emails.length && !html.replace(/<[^<>]*>/g, '').trim()) continue;
    if ((dates.get(source) ?? '') < when) dates.set(source, when);
    for (const { value } of emails) {
      const email = value.toLowerCase();
      if ((seen.get(email)?.when ?? '') < when) seen.set(email, { source, when });
    }
  }
  if (!dates.size) return 0;
  const save = db.prepare(
    `INSERT OR IGNORE INTO lead_website_emails (project_id,lead_id,email,source_url,found_at,last_seen_at)
    VALUES (?,?,?,?,?,?)`,
  );
  const refresh = db.prepare(
    `UPDATE lead_website_emails SET source_url=?,last_seen_at=?,not_seen_at=NULL,publication_pending=NULL,
       found_at=coalesce(?,found_at) WHERE project_id=? AND lead_id=? AND email=?
       AND (last_seen_at IS NULL OR last_seen_at<=?) AND (not_seen_at IS NULL OR not_seen_at<=?)`,
  );
  return db
    .transaction(() => {
      // Someone may have erased the contacts, or changed the website, while the pages were read.
      if (read()?.website !== lead.website) return 0;
      const rows = db
        .prepare(
          'SELECT email,source_url,not_seen_at FROM lead_website_emails WHERE project_id=? AND lead_id=?',
        )
        .all(projectId, leadId) as { email: string; source_url: string; not_seen_at: string | null }[];
      const existing = new Map(rows.map((row) => [row.email, row]));
      const active = new Set(rows.filter(row => row.not_seen_at === null).map(row => row.email));
      const absent = db.prepare(`UPDATE lead_website_emails SET not_seen_at=?,publication_pending=NULL
      WHERE project_id=? AND lead_id=? AND email=? AND (last_seen_at IS NULL OR last_seen_at<=?)
      AND (not_seen_at IS NULL OR not_seen_at<?)`);
      for (const row of rows) {
        if (!row.source_url) continue;
        const when = dates.get(key(row.source_url));
        if (when && (seen.get(row.email)?.when ?? '') < when &&
          absent.run(when, projectId, leadId, row.email, when, when).changes)
          active.delete(row.email);
      }
      let added = 0;
      for (const [email, { source, when }] of seen) {
        if (when < dates.get(source)!) continue;
        if (!active.has(email) && active.size >= maxActiveAddresses) continue;
        const previous = existing.get(email);
        if (previous !== undefined) {
          if (refresh.run(
            source,
            when,
            own(previous.source_url) ? null : at,
            projectId,
            leadId,
            email,
            when,
            when,
          ).changes) active.add(email);
        } else if (save.run(projectId, leadId, email, source, at, when).changes) {
          added++;
          active.add(email);
        }
      }
      return added;
    })
    .immediate();
}

/** The pages IMT keeps of this company's website. */
export function websitePages(db: DB, projectId: number, leadId: number, originalOnly = false) {
  const pages = db
    .prepare(
      `SELECT url,html_gz,content_type,CASE WHEN content_type='text/plain' OR ?=0 THEN text END AS text,
        fetched_at FROM dna_sources
      WHERE project_id=? AND lead_id=? AND kind='website' AND superseded_at IS NULL
      AND (http_status IS NULL OR http_status BETWEEN 200 AND 299) ORDER BY fetched_at DESC,id DESC`,
    )
    .all(Number(originalOnly), projectId, leadId) as Array<{
    url: string;
    html_gz: Buffer | null;
    content_type: string | null;
    text: string;
    fetched_at: string;
  }>;
  return pages.flatMap(({ url, html_gz, content_type, text, fetched_at }) => {
    if (content_type === 'text/plain') return { url, html: plainHtml(text), fetched_at };
    try {
      if (html_gz)
        return {
          url,
          fetched_at,
          html: zlib.gunzipSync(html_gz, { maxOutputLength: DNA_MAX_HTML_BYTES }).toString('utf8'),
        };
    } catch {
      // Text may include hidden sections. Only the original HTML can prove an address.
    }
    return originalOnly ? [] : [{ url, html: text, fetched_at }];
  });
}

/** The same for the pages IMT keeps of this company. */
export const saveStoredWebsiteEmails = (db: DB, projectId: number, leadId: number, at = now()) =>
  saveWebsiteEmails(db, projectId, leadId, websitePages(db, projectId, leadId, true), at);

type Company = Pick<Lead, 'id' | 'project_id' | 'website'>;

/** In the order they were found. */
function extractedEmails(db: DB, lead: Company, asOf?: string) {
  verifyWebsiteSightings(db, lead.project_id, lead.id);
  return db
    .prepare(
      'SELECT email,source_url FROM lead_website_emails WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL AND (? IS NULL OR found_at<=?) ORDER BY id',
    )
    .all(lead.project_id, lead.id, asOf ?? null, asOf ?? null) as Array<{
    email: string;
    source_url: string;
  }>;
}

export function websiteEmails(db: DB, lead: Company): WebsiteEmail[] {
  return extractedEmails(db, lead).map((row) => ({
    ...row,
    // Compared with the website of today, which may not be the one it was found on.
    own_domain: !!checkEmail(row.email, lead.website).ownDomain,
    for_sales: !notForSales.test(row.email),
  }));
}

/** Extraction is the proof. Keep it even if the original HTML was discarded. */
export function currentWebsiteEmails(db: DB, lead: Company, asOf?: string) {
  const site = siteDomain(lead.website);
  if (!site) return [];
  const rows = extractedEmails(db, lead, asOf);
  const redirect = acceptedRedirects(db, lead);
  let previousSite: string | undefined;
  return rows.filter(({ source_url }) => {
    const source = siteDomain(source_url);
    if (!source) return false;
    if (site === source || redirect(source_url)) return true;
    // A person may have set the new address directly. kept=1 means they declined the move.
    if (previousSite === undefined) {
      const move = db
        .prepare(
          'SELECT previous,website FROM website_moves WHERE project_id=? AND lead_id=? AND kept=0',
        )
        .get(lead.project_id, lead.id) as { previous: string; website: string } | undefined;
      previousSite = move && siteDomain(move.website) === site ? siteDomain(move.previous) : '';
    }
    return previousSite === source;
  });
}

/** Whether this address, found on the company's own website of today, may get sales email. */
export const isMailableWebsiteEmail = (db: DB, lead: Company, address: string) =>
  mailableWebsiteEmails(db, lead).some(({ email }) => email === address.trim().toLowerCase());

/** Those IMT may write to by itself when nothing better is saved, general mailboxes first. */
export const mailableWebsiteEmails = (
  db: DB,
  lead: Company,
  rows = currentWebsiteEmails(db, lead),
) =>
  rows
    .filter(
      ({ email }) =>
        checkEmail(email, lead.website).ownDomain && !notForSales.test(email) && emailDomain(email),
    )
    .sort((a, b) => Number(generalMailbox(b.email)) - Number(generalMailbox(a.email)));

/**
 * Part of erasing contacts, after their own rows are gone. With `people`, general mailboxes and the
 * addresses of people still on file stay; every other address goes, because it may be theirs. A saved
 * address says whose it is, before any name does. Without, all go. Also stops what was still due to the addresses that go, and returns them for the
 * sequences. No later check adds any (see saveWebsiteEmails).
 */
export function eraseWebsiteEmails(
  db: DB,
  projectId: number,
  leadId: number,
  people?: Array<{ id: number; name: string; email: string }>,
): string[] {
  // A quote, reason or page URL can repeat an erased address. Keep only the event metadata.
  db.prepare(
    `UPDATE company_checks SET recipients_json='[]',evidence_json='[]',dna_page_ids_json='[]',reason='',
    voided_at=coalesce(voided_at,?),void_reason='Contacts were erased.'
    WHERE project_id=? AND lead_id=?`,
  ).run(now(), projectId, leadId);
  db.prepare('DELETE FROM address_confirmation_history WHERE project_id=? AND lead_id=?').run(
    projectId,
    leadId,
  );
  const found = db
    .prepare('SELECT email FROM lead_website_emails WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(projectId, leadId) as string[];
  const others = db
    .prepare(
      `SELECT name,lower(trim(email)) email FROM lead_contacts WHERE project_id=@projectId AND lead_id=@leadId
      UNION ALL SELECT contact_name,lower(trim(contact_email)) FROM leads WHERE project_id=@projectId AND id=@leadId
      UNION ALL SELECT '',lower(trim(company_email)) FROM leads WHERE project_id=@projectId AND id=@leadId`,
    )
    .all({ projectId, leadId }) as Array<{ name: string; email: string }>;
  const stillSaved = (email: string) => others.some((other) => other.email === email);
  const belongsToDeletedPerson = (email: string) =>
    people?.some(
      (one) =>
        one.email.trim().toLowerCase() === email ||
        (!sharedMailbox(email) && emailFitsName(email, one.name)),
    );
  const goes = (email: string) => {
    if (!people) return true;
    if (sharedMailbox(email) || stillSaved(email)) return false;
    return (
      belongsToDeletedPerson(email) || !others.some((other) => emailFitsName(email, other.name))
    );
  };
  // Typed addresses can have evidence without ever appearing in the website or contact lists.
  const evidence = people
    ? (db
        .prepare(
          `SELECT email FROM address_confirmations WHERE project_id=? AND lead_id=?
           UNION SELECT recipient FROM email_deliveries
           WHERE project_id=? AND lead_id=? AND resolution_note IS NOT NULL`,
        )
        .pluck()
        .all(projectId, leadId, projectId, leadId) as string[])
    : [];
  // Whatever this erasure removes takes its note along.
  const erased = found.filter(goes);
  const retained = JSON.stringify(
    evidence.filter(
      (email) => stillSaved(email) || (!erased.includes(email) && !belongsToDeletedPerson(email)),
    ),
  );
  db.prepare(
    `DELETE FROM address_confirmations WHERE project_id=? AND lead_id=?
    AND email NOT IN (SELECT value FROM json_each(?))`,
  ).run(projectId, leadId, retained);
  if (people)
    db.prepare("UPDATE address_confirmations SET note='Note removed after contact erasure.' WHERE project_id=? AND lead_id=?")
      .run(projectId, leadId);
  db.prepare(
    `UPDATE email_deliveries SET resolution_note=NULL WHERE project_id=? AND lead_id=?
    AND resolved_at IS NOT NULL AND recipient NOT IN (SELECT value FROM json_each(?))`,
  ).run(projectId, leadId, retained);
  const remove = db.prepare(
    'DELETE FROM lead_website_emails WHERE project_id=? AND lead_id=? AND email=?',
  );
  for (const email of erased) {
    eraseScheduledContact(db, projectId, leadId, email, people?.[0]?.id ?? null);
    remove.run(projectId, leadId, email);
  }
  return erased;
}
