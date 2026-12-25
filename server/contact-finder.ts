import { checkEmail, emailDomain } from '../shared/contact-check';
import { extractContacts, type FoundValue } from '../shared/contact-extract';
import type { Lead } from '../shared/types';
import { contactsErased } from './contact-owner';
import { readSite, loadFreshStoredPages, type CrawledPage } from './crawl';
import { audit, type DB } from './database';
import { createGuardedCompanyFetch, type GuardedCompanyFetchOptions } from './dna-sources';
import { isSharedMailDomain, notACompanySite } from './enrich';
import { currentOrigin, recordFieldChanges } from './field-history';
import { fetchWebsite, publicRequest } from './network';
import { personEmail } from './site-people';
import { saveWebsiteEmails } from './website-emails';
import { HttpError, leadSchema } from './validation';

const hour = 3_600_000;
const cooldown = 30 * 24 * hour;
const parallelSites = 4;
const unreachable = 'Site not reachable';
const refused = 'The site does not allow automated reading';
const failed = 'The contact search failed twice';

export function contactHourlyLimit(db: DB) {
  return Number(
    db.prepare("SELECT value FROM settings WHERE key='contact_sites_per_hour'").pluck().get() ??
      200,
  );
}

interface Task {
  id: number;
  project_id: number;
  lead_id: number;
  website: string;
  website_key: string;
  country: string;
  attempts: number;
  cached: number | null;
}
type Field =
  | 'company_email'
  | 'company_phone'
  | 'company_linkedin'
  | 'contact_name'
  | 'contact_role'
  | 'contact_email';
type Findings = Partial<Record<Field, Pick<FoundValue, 'value' | 'page'>>>;
type Result = { found: Findings; pages: number; reason: string };
type Transport = Pick<GuardedCompanyFetchOptions, 'fetchWebsite' | 'fetchText' | 'robotsRequest'>;

const miss = (reason: string, pages = 0): Result => ({ found: {}, pages, reason });

function extract(task: Task, pages: CrawledPage[]): Result {
  if (!pages.length) return miss(unreachable);
  if (notACompanySite.test(pages[0].page.content.slice(0, 4000)))
    return miss('The website is parked or under construction', pages.length);
  const data = extractContacts(
    pages.map(({ page }) => ({
      url: page.url,
      html: page.html ?? page.content,
    })),
    task,
  );
  const found: Findings = {};
  function add(field: Field, candidate?: { value: string; page: string }) {
    if (!candidate) return;
    const value = leadSchema.shape[field].safeParse(candidate.value).data;
    // History is visible while locked. Never retain query strings, addresses or phone-like paths.
    const page =
      /^\/(?!\/)[a-z0-9_./-]{0,180}$/i.test(candidate.page) &&
      candidate.page.replace(/\D/g, '').length < 7
        ? candidate.page
        : '';
    if (value) found[field] = { value, page };
  }
  add(
    'company_email',
    data.emails.find(
      (e) =>
        (checkEmail(e.value, task.website).ownDomain || isSharedMailDomain(emailDomain(e.value))) &&
        leadSchema.shape.company_email.safeParse(e.value).success,
    ),
  );
  add('company_phone', data.phones[0]);
  if (!found.company_email && !found.company_phone)
    return miss(
      `No email or phone on ${pages.length} page${pages.length === 1 ? '' : 's'}`,
      pages.length,
    );
  add(
    'company_linkedin',
    data.linkedin.find((item) => item.value.includes('/company/')),
  );
  const person = data.people[0];
  if (person) {
    add('contact_name', { value: person.name, page: person.page });
    add('contact_role', { value: person.title, page: person.page });
    // The extractor returns addresses separately. Require an actual matching address on
    // the person's page. An info mailbox must never become a person's direct address.
    add('contact_email', personEmail(data, person, task.website));
  }
  return { found, pages: pages.length, reason: '' };
}

async function read(
  task: Task,
  transport: Transport,
  onPages: (pages: CrawledPage[]) => void,
): Promise<Result> {
  if (!task.website_key) return miss(unreachable);
  let robotsOffline = false;
  const request =
    transport.robotsRequest ??
    (!transport.fetchWebsite || transport.fetchWebsite === fetchWebsite
      ? publicRequest
      : undefined);
  const guarded = await createGuardedCompanyFetch(new URL(task.website).origin + '/', {
    ...transport,
    includeHtml: true,
    allowShortPage: true,
    deadline: Date.now() + 45_000,
    robotsRequest:
      request &&
      (async (url, options) => {
        try {
          const response = await request(url, options);
          if (response.status >= 500) robotsOffline = true;
          return response;
        } catch (error) {
          robotsOffline = true;
          throw error;
        }
      }),
  });
  if (!guarded.isAllowed(guarded.startUrl.href)) return miss(robotsOffline ? unreachable : refused);
  const reading = await readSite(guarded.startUrl.href, (url) => guarded.fetchPage(url), {
    limit: 5,
    contactOnly: true,
    isAllowed: guarded.isAllowed,
  });
  onPages(reading.pages);
  return extract(task, reading.pages);
}

function writeFields(db: DB, task: Task, lead: Lead, found: Findings, at: string) {
  const changes: Partial<Record<Field, string>> = {};
  const manual = (field: Field) =>
    currentOrigin(db, task.project_id, task.lead_id, field, lead[field]) === 'person';
  const named = lead.contact_name.trim() || manual('contact_name');
  for (const field of [
    'company_email',
    'company_phone',
    'company_linkedin',
    'contact_name',
    'contact_role',
    'contact_email',
  ] as const) {
    const item = found[field];
    if (!item || lead[field].trim() || (named && field.startsWith('contact_')) || manual(field))
      continue;
    changes[field] = item.value;
    recordFieldChanges(db, {
      projectId: task.project_id,
      leadId: task.lead_id,
      before: lead,
      after: { [field]: item.value },
      origin: 'website',
      actor: 'IMT',
      sourceUrl: item.page,
    });
  }
  const fields = Object.keys(changes);
  if (fields.length)
    db.prepare(
      `UPDATE leads SET ${fields.map((field) => field + '=?').join(',')},
    revision=revision+1,reviewed=0,updated_at=? WHERE project_id=? AND id=?`,
    ).run(...Object.values(changes), at, task.project_id, task.lead_id);
  return fields.length;
}

export function createContactFinder(db: DB, clock: () => number, transport: Transport = {}) {
  // A domain reservation and a claim are one write. The only cross-project data reused
  // is the public pattern result, never any field from another project's lead.
  let inFlight = 0;
  const claim = db.transaction(() => {
    const now = clock();
    if (!db.prepare("SELECT 1 FROM contact_find_tasks WHERE status='QUEUED' LIMIT 1").get())
      return [];
    // Deleted or cancelled tasks can still have an outstanding network request.
    const active = Number(
      db.prepare("SELECT count(*) FROM contact_find_tasks WHERE status='READING'").pluck().get(),
    );
    const slots = parallelSites - Math.max(inFlight, active);
    if (slots <= 0) return [];
    db.prepare('DELETE FROM contact_find_sites WHERE started_at<=?').run(now - cooldown);
    let remaining =
      contactHourlyLimit(db) -
      Number(
        db
          .prepare('SELECT count(*) FROM contact_find_sites WHERE started_at>?')
          .pluck()
          .get(now - hour),
      );
    const next =
      db.prepare(`SELECT t.id,t.project_id,t.lead_id,t.attempts,l.website,l.website_key,l.country,
        s.started_at cached
      FROM contact_find_tasks t
      JOIN leads l ON l.project_id=t.project_id AND l.id=t.lead_id
      JOIN projects p ON p.id=t.project_id
      LEFT JOIN contact_find_sites s ON s.domain=l.website_key
      LEFT JOIN contact_find_tasks prev ON prev.project_id=s.source_project AND prev.lead_id=s.source_lead AND prev.id=s.task_id
      WHERE t.status='QUEUED' AND (t.attempts=0 OR t.updated_at<=?)
        AND l.contact_status='FINDING' AND l.archived_at IS NULL AND p.archived_at IS NULL
        AND (? > 0 OR s.domain IS NOT NULL)
        AND (prev.id IS NULL OR prev.id=t.id OR prev.status NOT IN ('READING','QUEUED'))
      ORDER BY t.id LIMIT 1`);
    const tasks: Task[] = [];
    for (let i = 0; i < slots; i++) {
      const task = next.get(new Date(now - 60_000).toISOString(), remaining) as Task | undefined;
      if (!task) break;
      if (task.cached === null) {
        db.prepare(
          'INSERT INTO contact_find_sites(domain,started_at,source_project,source_lead,task_id) VALUES(?,?,?,?,?)',
        ).run(task.website_key, now, task.project_id, task.lead_id, task.id);
        remaining--;
      }
      db.prepare(
        "UPDATE contact_find_tasks SET status='READING',attempts=attempts+1,updated_at=? WHERE project_id=? AND lead_id=? AND id=?",
      ).run(new Date(now).toISOString(), task.project_id, task.lead_id, task.id);
      tasks.push(task);
    }
    return tasks;
  });

  async function result(task: Task): Promise<Result> {
    if (task.cached !== null) {
      const source = db
        .prepare(
          `SELECT t.id,t.pages_read,t.reason,t.found_json FROM contact_find_sites s
        JOIN contact_find_tasks t ON t.project_id=s.source_project AND t.lead_id=s.source_lead AND t.id=s.task_id
        WHERE s.domain=?`,
        )
        .get(task.website_key) as
        { id: number; pages_read: number; reason: string; found_json: string } | undefined;
      if (!source) return miss('Previous website reading is no longer available');
      if (source.id !== task.id || source.reason || source.pages_read)
        return {
          found: JSON.parse(source.found_json),
          pages: source.pages_read,
          reason: source.reason,
        };
    }
    const stored = loadFreshStoredPages(
      task.website,
      {
        db,
        projectId: task.project_id,
        leadId: task.lead_id,
        maxAgeDays: 30,
        nowMs: clock(),
        contactOnly: true,
      },
      5,
    );
    const keep = (pages: CrawledPage[]) => {
      try {
        saveWebsiteEmails(
          db,
          task.project_id,
          task.lead_id,
          pages.map(({ page }) => ({ url: page.url, html: page.html ?? page.content })),
        );
      } catch {
        // More addresses are an extra. The contact search matters more.
      }
    };
    if (stored[0]?.category === 'home') {
      keep(stored);
      return extract(task, stored);
    }
    try {
      return await read(task, transport, keep);
    } catch (error) {
      if (error instanceof HttpError) return miss(unreachable);
      throw error;
    }
  }

  const finish = db.transaction((task: Task, result?: Result) => {
    const ids = [task.project_id, task.lead_id, task.id];
    const lead = db
      .prepare(
        `SELECT l.*, p.archived_at project_archived FROM leads l
      JOIN projects p ON p.id=l.project_id JOIN contact_find_tasks t ON t.project_id=l.project_id AND t.lead_id=l.id
      WHERE l.project_id=? AND l.id=? AND t.id=? AND t.status='READING' AND l.contact_status='FINDING'`,
      )
      .get(...ids) as (Lead & { project_archived: string | null }) | undefined;
    if (!lead) return;
    const at = new Date(clock()).toISOString();
    if (lead.archived_at || lead.project_archived || (!result && task.attempts === 0)) {
      db.prepare(
        `UPDATE contact_find_tasks SET status='QUEUED',attempts=?,updated_at=?
        WHERE project_id=? AND lead_id=? AND id=?`,
      ).run(task.attempts + 1, at, ...ids);
      return;
    }
    const status = !result ? 'FAILED' : result.reason ? 'NEEDS_AI' : 'FOUND';
    const { found, pages, reason } = result ?? miss(failed);
    db.prepare(
      `UPDATE contact_find_tasks SET status=?,reason=?,pages_read=?,found_json=?,updated_at=?
      WHERE project_id=? AND lead_id=? AND id=?`,
    ).run(status, reason, pages, JSON.stringify(found), at, ...ids);
    const fields = writeFields(db, task, lead, found, at);
    db.prepare('UPDATE leads SET contact_status=? WHERE project_id=? AND id=?').run(
      status === 'FOUND' ? '' : 'NEEDS_AI',
      task.project_id,
      task.lead_id,
    );
    audit(
      db,
      task.project_id,
      'IMT',
      'contact.find',
      JSON.stringify({ lead_id: task.lead_id, pages, fields }),
    );
  });

  async function tick() {
    if (!db.open) return;
    const tasks = claim.immediate();
    inFlight += tasks.length;
    await Promise.all(
      tasks.map(async (task) => {
        try {
          const reading = await result(task);
          if (!db.open) return;
          // Erased people do not come back, nor an address that may be theirs. The rest is the company's.
          if (contactsErased(db, task.lead_id))
            for (const field of ['company_email', 'contact_name', 'contact_role', 'contact_email'] as const)
              delete reading.found[field];
          // A write-back failure can retry the saved reading without hitting the site again.
          db.prepare(
            `UPDATE contact_find_tasks SET reason=?,pages_read=?,found_json=?
          WHERE project_id=? AND lead_id=? AND id=? AND status='READING'`,
          ).run(
            reading.reason,
            reading.pages,
            JSON.stringify(reading.found),
            task.project_id,
            task.lead_id,
            task.id,
          );
          finish.immediate(task, reading);
        } catch {
          if (db.open) finish.immediate(task);
        } finally {
          inFlight--;
        }
      }),
    );
  }
  function resume() {
    db.exec(
      "UPDATE contact_find_tasks SET status='QUEUED',attempts=max(0,attempts-1) WHERE status='READING'",
    );
    const timer = setInterval(() => {
      if (!db.open) return clearInterval(timer);
      void tick().catch(() => undefined);
    }, 2000);
    timer.unref();
  }
  return { resume, tick };
}
