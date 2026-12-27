import { buildContactFieldSources, classifyRole } from '../shared/research';
import { checkEmail } from '../shared/contact-check';
import { extractContacts, type ExtractResult, type FoundPerson } from '../shared/contact-extract';
import { publishedHtml } from './published-html';
import type { Lead } from '../shared/types';
import { loadFreshStoredPages } from './crawl';
import { audit, nameKey, now, type DB } from './database';

/** The address published for this person: on the same page, on the company's own domain, in their name. */
export function personEmail(data: ExtractResult, person: FoundPerson, website: string) {
  const words = person.name.toLowerCase().split(' ');
  const first = words[0],
    last = words[words.length - 1];
  const names = [first + last, last + first, first[0] + last, first + last[0]];
  if (data.people.length === 1) names.push(first, last);
  return data.emails.find(
    (e) =>
      e.page === person.page &&
      checkEmail(e.value, website).ownDomain &&
      names.includes(e.value.split('@')[0].toLowerCase().replace(/[._-]/g, '')),
  );
}

/** Saves the people a company names on its own website with their own address. Nothing is guessed. */
export function saveSitePeople(db: DB, projectId: number, leadId: number, nowMs = Date.now()): number {
  const lead = db
    .prepare('SELECT * FROM leads WHERE project_id=? AND id=? AND archived_at IS NULL')
    .get(projectId, leadId) as Lead | undefined;
  if (!lead?.website) return 0;
  // Someone erased contacts here. A check must not bring them back.
  if (
    db.prepare('SELECT contacts_erased_at FROM leads WHERE id=?').pluck().get(leadId)
  )
    return 0;
  const pages = loadFreshStoredPages(
    lead.website,
    { db, projectId, leadId, nowMs, contactOnly: true },
    20,
  );
  const read = pages.map(({ page }) => ({ url: page.url, html: publishedHtml(page.html ?? page.content) }));
  const data = extractContacts(read, lead);
  // An address on several pages is kept once above. Page by page it is found beside its owner too.
  const each = read.map((page) => extractContacts([page], lead));
  data.emails = each.flatMap((page) => page.emails);
  const people = each.flatMap((page) => page.people);
  return db.transaction(() => {
    const known = new Set(
      (
        db
          .prepare('SELECT lower(trim(email)) FROM lead_contacts WHERE project_id=? AND lead_id=?')
          .pluck()
          .all(projectId, leadId) as string[]
      ).filter(Boolean),
    );
    // The main contact is already on the company, and is erased there.
    known.add((lead.contact_email ?? '').trim().toLowerCase());
    let added = 0;
    for (const person of people) {
      const email = personEmail(data, person, lead.website)?.value.trim().toLowerCase();
      if (!email || known.has(email)) continue;
      const source_url = new URL(person.page, lead.website).href;
      const saved = db
        .prepare(
          `INSERT OR IGNORE INTO lead_contacts
            (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
          VALUES (?,?,?,?,?,?,?,'','',?,'website',?,?,?,'IMT')`,
        )
        .run(
          projectId,
          leadId,
          person.name,
          nameKey(person.name),
          person.title,
          classifyRole(person.title),
          email,
          source_url,
          JSON.stringify(
            buildContactFieldSources(
              { name: person.name, role: person.title, email, source_url },
              'website',
            ),
          ),
          'Name, title and email are published on this page.',
          now(),
        );
      if (!saved.changes) continue;
      known.add(email);
      added++;
    }
    if (added)
      audit(db, projectId, 'IMT', 'lead.contacts_found', JSON.stringify({ lead_id: leadId, added }));
    return added;
  })();
}
