import type { AuditReading } from '../shared/types';
import { normalizedName } from './company-check-schema';
import { now, type DB } from './database';
import { HttpError } from './validation';
import { verifyWebsiteSightings } from './website-publication';

export type Company = { project_id: number; id: number };

// The trigger also records edits by writers that leave revision and updated_at alone.
export function identityVersion(lead: { name: string; website: string; country: string; identity_changed_at?: string | null }) {
  return JSON.stringify([lead.name, lead.website, lead.country, lead.identity_changed_at]);
}

export const latestDna = `(SELECT r.id FROM dna_runs r WHERE r.project_id=l.project_id
  AND r.lead_id=l.id ORDER BY r.id DESC LIMIT 1)`;
const latest = `SELECT c.id FROM company_checks c WHERE c.project_id=l.project_id
  AND c.lead_id=l.id ORDER BY c.id DESC LIMIT 1`;

// A new human or reader decision resolves an earlier queue-only repair.
const queueRepair = `SELECT q.last_error FROM audit_queue q WHERE q.project_id=l.project_id
  AND q.lead_id=l.id AND q.state IN ('held','failed') AND q.last_error<>''
  AND q.prior_check_id IS (${latest})`;

// The same repair list on Companies and the daily hand-out. Undo withdraws the
// repair note but never grants an earlier check or authorizes a send.
export const repairSql = `(
  EXISTS (${queueRepair}) OR
  EXISTS (SELECT 1 FROM company_checks c WHERE c.project_id=l.project_id AND c.lead_id=l.id
    AND c.id=(${latest}) AND (c.result<>'checked' OR c.voided_at IS NOT NULL)
    AND c.void_reason IS NOT 'Data audit undone.')
  OR EXISTS (SELECT 1 FROM website_moves w WHERE w.project_id=l.project_id AND w.lead_id=l.id
    AND w.kept=0 AND w.previous=l.website)
)`;

// Only the server's fixed audit messages may be shown while contacts are locked.
// Older reader reasons and manual notes can contain addresses.
export function auditRepairNote(db: DB, lead: Company) {
  const note = db.prepare(`SELECT (${queueRepair}) FROM leads l WHERE l.project_id=? AND l.id=?`)
    .pluck().get(lead.project_id, lead.id) as string | null;
  if (note) return note;
  return db.prepare(`SELECT c.reason FROM leads l JOIN company_checks c
    ON c.project_id=l.project_id AND c.lead_id=l.id AND c.id=(${latest})
    JOIN audit_journal j ON j.project_id=l.project_id AND j.lead_id=l.id AND j.check_id=c.id
    WHERE l.project_id=? AND l.id=? AND c.result='unclear' AND c.method='reader'
    AND c.voided_at IS NULL AND j.undone_at IS NULL`).pluck().get(lead.project_id, lead.id) as string | undefined;
}

// Never present a previous pair as evidence for a newer decision or queue failure.
export function auditReadings(db: DB, lead: Company) {
  return db.prepare(`SELECT r.model,r.site_v,r.site_quote,r.country_v,r.country_quote,r.why
    FROM leads l JOIN company_checks c ON c.project_id=l.project_id AND c.lead_id=l.id AND c.id=(${latest})
    JOIN audit_readings r ON r.project_id=l.project_id AND r.lead_id=l.id AND r.check_id=c.id
    WHERE l.project_id=? AND l.id=? AND c.method='reader' AND c.voided_at IS NULL
      AND NOT EXISTS (${queueRepair}) ORDER BY r.rowid`).all(lead.project_id, lead.id) as AuditReading[];
}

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

// A redirect is trusted only for the exact page accepted for this company's saved host.
function acceptedRedirectSql(at: string) {
  return `s.project_id=l.project_id AND s.lead_id=l.id
    AND s.superseded_at IS NULL AND s.kind='website'
    AND l.website_key<>'' AND s.accepted_for_host=l.website_key
    AND (s.http_status IS NULL OR s.http_status BETWEEN 200 AND 299)
    AND julianday(s.fetched_at) BETWEEN julianday(${at})-30 AND julianday(${at},'+1 second')`;
}

export function acceptedRedirects(db: DB, lead: Company) {
  type Redirect = { url: string; id: number; fetched_at: string };
  let pages: Map<string, Redirect> | undefined;
  return (url: string) => {
    if (!pages) {
      const rows = db.prepare(`SELECT s.url,s.id,s.fetched_at FROM leads l JOIN dna_sources s
        ON ${acceptedRedirectSql("'now'")} WHERE l.project_id=? AND l.id=? ORDER BY s.fetched_at,s.id`)
        .all(lead.project_id, lead.id) as Redirect[];
      pages = new Map(rows.map(row => [row.url, row]));
    }
    return pages.get(url);
  };
}

function provenSql(email: string, at: string) {
  return `${savedAfterErasure(email)} AND (
    EXISTS (SELECT 1 FROM address_confirmations a
      WHERE a.project_id=l.project_id AND a.lead_id=l.id AND a.email=${email}
      AND julianday(a.confirmed_at) IS NOT NULL
      AND (l.identity_changed_at IS NULL OR julianday(a.confirmed_at)>=julianday(l.identity_changed_at))
      AND NOT EXISTS (SELECT 1 FROM lead_field_history h WHERE h.project_id=l.project_id AND h.lead_id=l.id
          AND h.field IN ('name','website','country') AND julianday(h.changed_at)>julianday(a.confirmed_at)
          AND (h.field<>'name' OR ${normalizedName('h.previous_value')}<>${normalizedName('h.new_value')})))
    OR EXISTS (SELECT 1 FROM lead_website_emails w
      WHERE w.project_id=l.project_id AND w.lead_id=l.id AND w.email=${email} AND w.not_seen_at IS NULL
      AND julianday(w.last_seen_at) BETWEEN julianday(${at})-30 AND julianday(${at},'+1 second')
      AND l.website_key<>'' AND (imt_website_key(w.source_url)=l.website_key
        OR EXISTS (SELECT s.id FROM dna_sources s WHERE ${acceptedRedirectSql(at)} AND s.url=w.source_url))))`;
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
  WHEN c.dna_page_ids_json IS NULL AND (c.dna_run_id IS NOT NULL OR c.method='reader')
    THEN 'Check the website evidence again.'
  WHEN julianday(c.checked_at) IS NULL OR julianday(c.checked_at) NOT BETWEEN julianday('now')-30 AND julianday('now','+1 second')
    THEN 'Check the company again after 30 days.'
  WHEN c.oldest_page_at IS NOT NULL AND (julianday(c.oldest_page_at) IS NULL
    OR julianday(c.oldest_page_at) NOT BETWEEN julianday('now')-30 AND julianday('now','+1 second'))
    THEN 'Check the website evidence again after 30 days.'
  WHEN NOT EXISTS (SELECT 1 FROM json_each(c.recipients_json) r WHERE ${provenSql('r.value', "'now'")})
    THEN 'Confirm this address in a new company check.'
  ELSE '' END`;
export const companyCheckedSql = `EXISTS (SELECT 1 FROM company_checks c WHERE c.id=(${latest})
  AND c.project_id=l.project_id AND c.lead_id=l.id AND (${reasonSql})='')`;

// The candidate set can include older checks. Only the latest row authorizes a match.
export const checkedCandidates = (project: '?' | '@id') =>
  `l.id IN (SELECT lead_id FROM company_checks WHERE project_id=${project} AND result='checked' AND voided_at IS NULL)`;

export type Evidence = {
  model?: string;
  field: 'website' | 'country' | 'address' | 'dna';
  url: string;
  quote: string;
  source_id?: number | null;
  date: string;
  other_name?: { name: string; why: string };
};

export function currentCheck(db: DB, lead: Company) {
  verifyWebsiteSightings(db, lead.project_id, lead.id);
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

/** A check may still stand after one of several addresses has expired. */
export function checkedRecipients(db: DB, lead: Company) {
  verifyWebsiteSightings(db, lead.project_id, lead.id);
  const rows = db.prepare(`SELECT recipient.value FROM leads l
    JOIN company_checks c ON c.id=(${latest}) AND c.project_id=l.project_id AND c.lead_id=l.id
    JOIN json_each(CASE WHEN (${reasonSql})='' THEN c.recipients_json ELSE '[]' END) recipient
    WHERE l.project_id=? AND l.id=? AND ${provenSql('recipient.value', "'now'")}`)
    .pluck().all(lead.project_id, lead.id) as string[];
  return new Set(rows);
}

export function provenAddress(
  db: DB,
  lead: Company & { website: string },
  email: string,
  stamp = now(),
) {
  verifyWebsiteSightings(db, lead.project_id, lead.id);
  return !!db.prepare(`SELECT 1 FROM leads l WHERE l.project_id=@p AND l.id=@id
    AND ${provenSql('@email', '@stamp')}`).get({ p: lead.project_id, id: lead.id, email, stamp });
}
