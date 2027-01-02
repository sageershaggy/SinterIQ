import { z } from 'zod';
import { profileSiteInfo } from '../shared/dna';
import { publicUrl } from '../shared/public-url';
import type { Lead } from '../shared/types';
import { acceptedRedirects, assertConfirmable, currentCheck, latestDna, provenAddress, type Company } from './company-check';
import { readerProvesField } from './reader-proof';
import { audit, now, websiteKey, type DB } from './database';
import { quoteFinder } from './dna-proof';
import { assertAddress } from './email';
import { HttpError } from './validation';

const item = z
  .object({
    field: z.enum(['website', 'country', 'address', 'dna']),
    model: z.string().max(128).optional(),
    url: z.string().trim().min(1).max(2000),
    quote: z.string().trim().min(1).max(1200),
    source_id: z.number().int().positive().nullable().optional(),
    other_name: z.object({
      name: z.string().trim().min(2).max(300),
      why: z.string().trim().min(1).max(500),
    }).strict().optional(),
    date: z.string().optional(),
  })
  .strict();
const recipients = z.array(z.string().trim().max(254)).max(200);
const schema = z
  .object({
    project_id: z.number().int().positive(),
    lead_id: z.number().int().positive(),
    method: z.enum(['reader', 'person']),
    result: z.enum(['checked', 'failed', 'unclear']),
    checked_by: z.number().int().positive().nullable().optional(),
    reason: z.string().trim().max(500).default(''),
    dna_run_id: z.number().int().positive().nullable().optional(),
    dna_confirmed: z.boolean().optional(),
    recipients: recipients.default([]),
    evidence: z.array(item).max(100).default([]),
  })
  .strict();
export type CompanyCheckInput = z.input<typeof schema>;
type Identity = Company & {
  name: string;
  country: string;
  website: string;
  website_key: string;
  revision: number;
  dna_run_id: number | null;
  archived_at: string | null;
  contacts_erased_at: string | null;
};

function identity(db: DB, p: number, id: number) {
  const lead = db
    .prepare(
      `SELECT l.project_id,l.id,l.name,l.country,l.website,l.website_key,l.revision,
    l.contacts_erased_at,coalesce(l.archived_at,p.archived_at) archived_at,${latestDna} dna_run_id FROM leads l JOIN projects p ON p.id=l.project_id WHERE l.project_id=? AND l.id=?`,
    )
    .get(p, id) as Identity | undefined;
  if (!lead) throw new HttpError(404, 'Company not found.');
  if (lead.archived_at) throw new HttpError(409, 'Restore the company first.');
  return lead;
}

function ownPage(lead: Identity, url: string, redirect: ReturnType<typeof acceptedRedirects>) {
  if (
    !publicUrl(url) ||
    !publicUrl(lead.website) ||
    profileSiteInfo(url) ||
    !lead.website_key ||
    websiteKey(lead.website) !== lead.website_key
  )
    throw new HttpError(409, "Use a page on the company's own website.");
  if (websiteKey(url) === lead.website_key) return null;
  const page = redirect(url);
  if (!page) throw new HttpError(409, "Use a page on the company's own website.");
  return page;
}

function fresh(at: string, stamp: string) {
  const age = Date.parse(stamp) - Date.parse(at);
  return age >= 0 && age <= 30 * 86400000;
}

function validateProof(db: DB, lead: Identity, input: z.output<typeof schema>, stamp: string) {
  const { project_id: p, id } = lead;
  if (!lead.name.trim() || !lead.country.trim() || !lead.website.trim())
    throw new HttpError(409, 'Save a company name, website and country first.');
  const record = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(p, id) as Lead;
  const redirect = acceptedRedirects(db, lead);
  let find: ReturnType<typeof quoteFinder> | undefined;
  let oldestPage: string | null = null;
  const dnaPages = new Set<number>();
  function includePage(at: string) {
    if (!oldestPage || Date.parse(at) < Date.parse(oldestPage)) oldestPage = at;
  }
  function verify(sourceId: number | null | undefined, quote: string, url?: string, dna = false) {
    find ??= quoteFinder(db, record);
    const page = find(quote ?? '', sourceId ?? undefined);
    const current = !!page && fresh(page.fetched_at, stamp);
    // The DNA's own quotes fail when the page was read again and no longer shows those words.
    // Only a new DNA run can fix that, so say so instead of asking the person for a quote.
    if (dna && !current)
      throw new HttpError(
        409,
        'The latest DNA quotes words that are not on a page of the website read in the last 30 days. Run the DNA again, then record the check.',
      );
    if (!page || !current)
      throw new HttpError(
        409,
        'That quote is not on a page of the company’s website read in the last 30 days. Copy it word for word from a current page. A web address or an email address is not a quote.',
      );
    if (url && url !== page.url)
      throw new HttpError(409, 'That quote is on ' + page.url + '. Use that page.');
    ownPage(lead, page.url, redirect);
    includePage(page.fetched_at);
    return page;
  }
  if (lead.dna_run_id !== (input.dna_run_id ?? null) || (lead.dna_run_id && !input.dna_confirmed))
    throw new HttpError(409, 'Confirm the latest DNA first.');
  if (lead.dna_run_id) {
    const kind = db.prepare('SELECT kind FROM dna_sources WHERE project_id=? AND lead_id=? AND id=?').pluck();
    const answers = db
      .prepare(
        `SELECT a.evidence_json FROM dna_runs r JOIN dna_answers a ON a.run_id=r.id
      WHERE r.project_id=? AND r.lead_id=? AND r.id=? AND a.found=1`,
      )
      .pluck()
      .all(p, id, lead.dna_run_id) as string[];
    for (const raw of answers) {
      const citations = JSON.parse(raw) as { source_id: number; quote: string }[];
      if (!Array.isArray(citations) || !citations.length)
        throw new HttpError(409, 'Check the DNA sources again.');
      // A list or note may stand beside a website page, but never prove an answer alone.
      const site = citations.filter((cite) => (kind.get(p, id, cite.source_id) ?? 'website') === 'website');
      if (!site.length) throw new HttpError(409, 'Check the DNA sources again.');
      for (const cite of site) dnaPages.add(verify(cite.source_id, cite.quote, undefined, true).id);
    }
  }
  let identified = false;
  let located = false;
  const evidence = input.evidence.map((e) => {
    if (input.method === 'person') {
      const page = ownPage(lead, e.url, redirect);
      if (page) includePage(page.fetched_at);
      if (e.field === 'website') identified = true;
      if (e.field === 'country') located = true;
      return { ...e, date: page?.fetched_at ?? stamp, source_id: page?.id ?? null };
    }
    const page = verify(e.source_id, e.quote, e.url);
    if (e.field === 'country' && !located)
      located = readerProvesField(lead, e.field, e.quote, page.text);
    if (e.field === 'website' && !identified)
      identified = readerProvesField(lead, e.field, e.quote, page.text, e.other_name?.name);
    return { ...e, date: page.fetched_at, source_id: page.id };
  });
  if (!identified) throw new HttpError(409, 'Quote the page that identifies the company.');
  if (!located) throw new HttpError(409, 'Quote the page that shows the country.');
  const addresses = [
    ...new Set(input.recipients.map((email) => assertAddress(email, 'Recipient').toLowerCase())),
  ];
  if (!addresses.length || addresses.some((email) => !provenAddress(db, lead, email, stamp)))
    throw new HttpError(
      409,
      'Confirm each address or use one seen on the website in the last 30 days.',
    );
  return { evidence, addresses, oldestPage, dnaPages: [...dnaPages] };
}

export function recordCompanyCheck(db: DB, raw: CompanyCheckInput) {
  const input = schema.parse(raw);
  return db
    .transaction(() => {
      const { project_id: p, lead_id: id } = input;
      const lead = identity(db, p, id);
      const stamp = now();
      if (input.method === 'person' && !input.checked_by)
        throw new HttpError(400, 'Name the person who checked this company.');
      const { evidence, addresses, oldestPage, dnaPages } =
        input.result === 'checked'
          ? validateProof(db, lead, input, stamp)
          : { evidence: input.evidence.map((e) => ({ ...e, date: stamp })), addresses: [], oldestPage: null, dnaPages: [] };
      db.prepare(
        `INSERT INTO company_checks(project_id,lead_id,result,name,website_key,country,dna_run_id,
      recipients_json,evidence_json,reason,method,checked_by,checked_at,oldest_page_at,dna_page_ids_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        p,
        id,
        input.result,
        lead.name,
        lead.website_key,
        lead.country,
        lead.dna_run_id,
        JSON.stringify(addresses),
        JSON.stringify(evidence),
        input.reason,
        input.method,
        input.checked_by ?? null,
        stamp,
        oldestPage,
        JSON.stringify(dnaPages),
      );
      return currentCheck(db, lead);
    })
    .immediate();
}

const manual = z
  .object({
    revision: z.number().int(),
    name: z.string(),
    website: z.string(),
    country: z.string(),
    dna_run_id: z.number().int().positive().nullable(),
    dna_confirmed: z.boolean().optional(),
    evidence: z.array(item.pick({ field: true, url: true, quote: true })).length(2),
    recipients: recipients.min(1),
    note: z.string().trim().min(1).max(1000),
  })
  .strict();

export function checkByPerson(
  db: DB,
  company: Company,
  user: { id: number; name: string; role: string },
  body: unknown,
) {
  if (user.role !== 'admin' && user.role !== 'researcher')
    throw new HttpError(403, 'Only Managers and BDAs can check a company.');
  const input = manual.parse(body);
  const { project_id: p, id } = company;
  return db
    .transaction(() => {
      const lead = identity(db, p, id);
      if (
        input.revision !== lead.revision ||
        input.name !== lead.name ||
        input.website !== lead.website ||
        input.country !== lead.country ||
        input.dna_run_id !== lead.dna_run_id
      )
        throw new HttpError(409, 'The company changed. Refresh and check again.');
      const confirm = db.prepare(`INSERT OR REPLACE INTO address_confirmations
      (project_id,lead_id,email,confirmed_at,confirmed_by,note)
      VALUES(?,?,?,max(?,strftime('%Y-%m-%dT%H:%M:%fZ','now')),?,?)`);
      for (const value of input.recipients) {
        const email = assertAddress(value, 'Recipient').toLowerCase();
        if (provenAddress(db, lead, email)) continue;
        assertConfirmable(db, p, id, email);
        confirm.run(p, id, email, now(), user.id, input.note);
      }
      const state = recordCompanyCheck(db, {
        project_id: p,
        lead_id: id,
        checked_by: user.id,
        result: 'checked',
        method: 'person',
        evidence: input.evidence,
        recipients: input.recipients,
        dna_run_id: input.dna_run_id,
        dna_confirmed: input.dna_confirmed,
      });
      db.prepare(
        'UPDATE leads SET country_checked_at=?,country_checked_by=? WHERE project_id=? AND id=?',
      ).run(state.checked_at, user.id, p, id);
      audit(db, p, user.name, 'company.checked', 'Company #' + id, user.id);
      return state;
    })
    .immediate();
}
