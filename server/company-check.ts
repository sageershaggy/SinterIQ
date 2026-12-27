import { z } from 'zod';
import { profileSiteInfo } from '../shared/dna';
import { publicUrl } from '../shared/public-url';
import { normalizedName } from './company-check-schema';
import { audit, now, websiteKey, type DB } from './database';
import { assertAddress } from './email';
import { pageNamesCompany } from './enrich';
import { provesCompanyLocation } from './country-proof.mjs';
import { HttpError } from './validation';

type Company = { project_id: number; id: number };

// The trigger also records edits by writers that leave revision and updated_at alone.
export function identityVersion(lead: { name: string; website: string; country: string; identity_changed_at?: string | null }) {
  return JSON.stringify([lead.name, lead.website, lead.country, lead.identity_changed_at]);
}

const latestDna = `(SELECT r.id FROM dna_runs r WHERE r.project_id=l.project_id
  AND r.lead_id=l.id ORDER BY r.id DESC LIMIT 1)`;
const latest = `SELECT c.id FROM company_checks c WHERE c.project_id=l.project_id
  AND c.lead_id=l.id ORDER BY c.id DESC LIMIT 1`;

// After erasure an old form, confirmation or website row cannot supply an unsaved address.
export const savedAfterErasure = (email: string) => `(l.contacts_erased_at IS NULL
  OR ${email} IN (lower(trim(l.contact_email)),lower(trim(l.company_email)))
  OR EXISTS (SELECT 1 FROM lead_contacts k WHERE k.project_id=l.project_id AND k.lead_id=l.id
    AND lower(trim(k.email))=${email}))`;

export function assertConfirmable(db: DB, p: number, id: number, email: string) {
  if (!db.prepare(`SELECT 1 FROM leads l WHERE l.project_id=@p AND l.id=@id
    AND ${savedAfterErasure('@email')}`).get({ p, id, email }))
    throw new HttpError(409, 'Use a current saved company address after erasing contacts.');
}

function provenSql(email: string, at: string) {
  return `${savedAfterErasure(email)} AND (
    EXISTS (SELECT 1 FROM address_confirmations a
      WHERE a.project_id=l.project_id AND a.lead_id=l.id AND a.email=${email}
      AND julianday(a.confirmed_at) IS NOT NULL
      AND CASE WHEN l.identity_changed_at IS NOT NULL THEN julianday(a.confirmed_at)>=julianday(l.identity_changed_at)
        ELSE NOT EXISTS (SELECT 1 FROM lead_field_history h WHERE h.project_id=l.project_id AND h.lead_id=l.id
          AND h.field IN ('name','website','country') AND julianday(h.changed_at)>julianday(a.confirmed_at)
          AND (h.field<>'name' OR ${normalizedName('h.previous_value')}<>${normalizedName('h.new_value')})) END)
    OR EXISTS (SELECT 1 FROM lead_website_emails w
      WHERE w.project_id=l.project_id AND w.lead_id=l.id AND w.email=${email} AND w.not_seen_at IS NULL
      AND julianday(w.last_seen_at) BETWEEN julianday(${at})-30 AND julianday(${at},'+1 second')
      AND l.website_key<>'' AND imt_website_key(w.source_url)=l.website_key))`;
}

// This one predicate supplies both the first reason shown on detail and the list facet.
// Never search back past a failed, inconclusive, expired or revoked reading.
// SQLite's Windows clock can trail Date.now() by a tick. Only the future bound has slack.
const reasonSql = `CASE
  WHEN c.id IS NULL THEN 'No company check yet.'
  WHEN c.voided_at IS NOT NULL THEN coalesce(nullif(c.void_reason,''),'The check was cancelled.')
  WHEN c.result<>'checked' THEN coalesce(nullif(c.reason,''),'The last check was inconclusive.')
  WHEN c.website_key<>l.website_key OR c.country<>l.country
    OR ${normalizedName('c.name')}<>${normalizedName('l.name')} THEN 'Company details changed.'
  WHEN c.dna_run_id IS NOT ${latestDna} THEN 'Review the latest DNA.'
  WHEN julianday(c.checked_at) IS NULL OR julianday(c.checked_at) NOT BETWEEN julianday('now')-30 AND julianday('now','+1 second')
    THEN 'Check the company again after 30 days.'
  WHEN NOT EXISTS (SELECT 1 FROM json_each(c.recipients_json) r WHERE ${provenSql('r.value', "'now'")})
    THEN 'Confirm this address in a new company check.'
  ELSE '' END`;
export const companyCheckedSql = `EXISTS (SELECT 1 FROM company_checks c WHERE c.id=(${latest})
  AND c.project_id=l.project_id AND c.lead_id=l.id AND (${reasonSql})='')`;

// The candidate set can include older checks. Only the latest row authorizes a match.
export const checkedCandidates = (project: '?' | '@id') =>
  `l.id IN (SELECT lead_id FROM company_checks WHERE project_id=${project} AND result='checked' AND voided_at IS NULL)`;

const item = z
  .object({
    field: z.enum(['website', 'country', 'address', 'dna']),
    url: z.string().trim().min(1).max(2000),
    quote: z.string().trim().min(1).max(1200),
    source_id: z.number().int().positive().nullable().optional(),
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
type Evidence = z.infer<typeof item> & { date: string };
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

export function currentCheck(db: DB, lead: Company) {
  const row = db
    .prepare(
      `SELECT ${reasonSql} reason,${latestDna} dna_run_id,c.checked_at,c.method,
    c.recipients_json,c.evidence_json,a.name checked_by FROM leads l
    LEFT JOIN company_checks c ON c.id=(${latest}) AND c.project_id=l.project_id AND c.lead_id=l.id
    LEFT JOIN accounts a ON a.id=c.checked_by WHERE l.project_id=? AND l.id=?`,
    )
    .get(lead.project_id, lead.id) as
    | {
        reason: string;
        dna_run_id: number | null;
        checked_at: string | null;
        method: string | null;
        recipients_json: string | null;
        evidence_json: string | null;
        checked_by: string | null;
      }
    | undefined;
  if (!row) throw new HttpError(404, 'Company not found.');
  const { recipients_json, evidence_json, ...state } = row;
  return {
    ...state,
    checked: !row.reason,
    recipients: JSON.parse(recipients_json ?? '[]') as string[],
    evidence: JSON.parse(evidence_json ?? '[]') as Evidence[],
  };
}

export function requireCompanyCheck(db: DB, project_id: number, id: number) {
  const state = currentCheck(db, { project_id, id });
  if (!state.checked) throw new HttpError(409, 'Company check required. ' + state.reason);
}

function ownPage(lead: Identity, url: string) {
  if (
    !publicUrl(url) ||
    !publicUrl(lead.website) ||
    profileSiteInfo(url) ||
    !lead.website_key ||
    websiteKey(url) !== lead.website_key ||
    websiteKey(lead.website) !== lead.website_key
  )
    throw new HttpError(409, "Use a page on the company's own website.");
}

function fresh(at: string, stamp: string) {
  const age = Date.parse(stamp) - Date.parse(at);
  return age >= 0 && age <= 30 * 86400000;
}

export function provenAddress(
  db: DB,
  lead: Company & { website: string },
  email: string,
  stamp = now(),
) {
  return !!db.prepare(`SELECT 1 FROM leads l WHERE l.project_id=@p AND l.id=@id
    AND ${provenSql('@email', '@stamp')}`).get({ p: lead.project_id, id: lead.id, email, stamp });
}

function validateProof(db: DB, lead: Identity, input: z.output<typeof schema>, stamp: string) {
  const { project_id: p, id } = lead;
  if (!lead.name.trim() || !lead.country.trim() || !lead.website.trim())
    throw new HttpError(409, 'Save a company name, website and country first.');
  const source = db.prepare(`SELECT url,text,fetched_at FROM dna_sources
    WHERE project_id=? AND lead_id=? AND id=? AND kind='website' AND superseded_at IS NULL
    AND (http_status IS NULL OR http_status BETWEEN 200 AND 299)`);
  function verify(sourceId: number | null | undefined, quote: string, url?: string) {
    const page = source.get(p, id, sourceId ?? null) as
      { url: string; text: string; fetched_at: string } | undefined;
    if (
      !page ||
      (url && url !== page.url) ||
      !fresh(page.fetched_at, stamp) ||
      !quote?.trim() ||
      !page.text.replace(/\s+/g, ' ').includes(quote.trim().replace(/\s+/g, ' '))
    )
      throw new HttpError(409, 'Use a quote from a current website page read in the last 30 days.');
    ownPage(lead, page.url);
    return page.fetched_at;
  }
  if (lead.dna_run_id !== (input.dna_run_id ?? null) || (lead.dna_run_id && !input.dna_confirmed))
    throw new HttpError(409, 'Confirm the latest DNA first.');
  if (lead.dna_run_id) {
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
      for (const cite of citations) verify(cite.source_id, cite.quote);
    }
  }
  const evidence = input.evidence.map((e) => {
    ownPage(lead, e.url);
    const date = input.method === 'reader' ? verify(e.source_id, e.quote, e.url) : stamp;
    return { ...e, date, source_id: input.method === 'reader' ? e.source_id : null };
  });
  if (
    !evidence.some(
      (e) =>
        e.field === 'website' &&
        (input.method === 'person' || pageNamesCompany(lead.name, e.quote)),
    )
  )
    throw new HttpError(409, 'Quote the page that identifies the company.');
  if (
    !evidence.some(
      (e) =>
        e.field === 'country' &&
        (input.method === 'person' || provesCompanyLocation('country', lead.country, e.quote)),
    )
  )
    throw new HttpError(409, 'Quote the page that shows the country.');
  const addresses = [
    ...new Set(input.recipients.map((email) => assertAddress(email, 'Recipient').toLowerCase())),
  ];
  if (!addresses.length || addresses.some((email) => !provenAddress(db, lead, email, stamp)))
    throw new HttpError(
      409,
      'Confirm each address or use one seen on the website in the last 30 days.',
    );
  return { evidence, addresses };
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
      const { evidence, addresses } =
        input.result === 'checked'
          ? validateProof(db, lead, input, stamp)
          : { evidence: input.evidence.map((e) => ({ ...e, date: stamp })), addresses: [] };
      db.prepare(
        `INSERT INTO company_checks(project_id,lead_id,result,name,website_key,country,dna_run_id,
      recipients_json,evidence_json,reason,method,checked_by,checked_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
