import type { BounceNotice, NextAddress } from '../shared/email';
import { seniority } from '../shared/contact-rank';
import { checkEmail, emailDomain } from '../shared/contact-check';
import { parseContactFieldSources, type ContactSourceKind } from '../shared/research';
import type { Lead } from '../shared/types';
import type { DB } from './database';
import { currentOrigin } from './field-history';
import { mailDomains, type MailDomainCheck } from './mail-domain';
import { assertCanContact } from './outreach';
import { HttpError } from './validation';

const key = (email: string) => email.trim().toLowerCase();

const sourceLabels: Record<ContactSourceKind | 'unknown', string> = {
  website: 'Found on the company’s website',
  manual: 'Typed by a person',
  extension: 'Saved with the Chrome extension',
  import: 'From an imported list',
  unknown: 'Source not recorded',
};

/** Who supplied the address on the company's own record. */
function leadSource(
  db: DB,
  lead: Lead,
  field: 'contact_email' | 'company_email',
): keyof typeof sourceLabels {
  const origin = currentOrigin(db, lead.project_id, lead.id, field, lead[field] ?? '');
  if (origin === 'website' || origin === 'research') return 'website';
  if (origin === 'person') return 'manual';
  if (origin === 'import') return 'import';
  // No history is kept for a main contact that nobody researched, so the way the company arrived
  // is the best evidence. A list may have been corrected by hand since, so it is not named.
  if (field === 'company_email') return 'unknown';
  if (lead.created_via === 'manual') return 'manual';
  if (lead.created_via === 'extension') return 'extension';
  return 'unknown';
}

/**
 * What the composer needs after a bounce: which of this company's addresses bounced, and the
 * other saved ones that can still be mailed, best first. It only suggests. Nothing here sends,
 * enrolls or changes a contact, and an address that is not saved on the company is never named.
 */
export async function nextAddresses(
  db: DB,
  lead: Lead,
  draftTo: string,
  mailDomain: MailDomainCheck,
): Promise<{ bounces: BounceNotice[]; next_addresses: NextAddress[] }> {
  const rows = db
    .prepare(
      `SELECT id,name,role,buying_role,email,source_kind,field_sources_json FROM lead_contacts
      WHERE project_id=? AND lead_id=? AND trim(email)<>'' ORDER BY id`,
    )
    .all(lead.project_id, lead.id) as Array<{
    id: number;
    name: string;
    role: string;
    buying_role: string | null;
    email: string;
    source_kind: ContactSourceKind;
    field_sources_json: string;
  }>;
  const saved = [
    ...rows.map((row) => {
      const source =
        parseContactFieldSources(row.field_sources_json, { email: row.email }, row.source_kind)
          .email ?? row.source_kind;
      return {
        email: row.email.trim(),
        contact_id: row.id as number | null,
        name: row.name,
        source: source as keyof typeof sourceLabels,
        rank: seniority({ role: row.role, buying_role: row.buying_role as never }).rank,
      };
    }),
    {
      email: lead.contact_email?.trim() ?? '',
      contact_id: null,
      name: lead.contact_name || 'Main contact',
      source: leadSource(db, lead, 'contact_email'),
      rank: seniority({ role: lead.contact_role ?? '', buying_role: null }).rank,
    },
    {
      email: lead.company_email?.trim() ?? '',
      contact_id: null,
      name: 'Company address',
      source: leadSource(db, lead, 'company_email'),
      rank: 9,
    },
  ].filter((item) => item.email);

  const latest = db.prepare(
    'SELECT recipient,source,created_at FROM email_bounces WHERE recipient=? ORDER BY id DESC LIMIT 1',
  );
  const bounces = [...new Set([...saved.map((item) => item.email), draftTo].map(key))]
    .map((address) => address && (latest.get(address) as BounceNotice | undefined))
    .filter((row): row is BounceNotice => !!row);
  if (!bounces.length) return { bounces, next_addresses: [] };

  const usable = saved.filter((item) => {
    if (!checkEmail(item.email).ok || bounces.some((row) => row.recipient === key(item.email)))
      return false;
    try {
      assertCanContact(db, key(item.email));
      return true;
    } catch (error) {
      if (error instanceof HttpError) return false;
      throw error;
    }
  });
  const domains = await mailDomains(
    usable.map((item) => emailDomain(item.email)),
    mailDomain,
  );
  const listed = (item: (typeof saved)[number]) =>
    Number(item.source === 'import' || item.source === 'unknown');
  const seen = new Set<string>();
  const next_addresses = usable
    .filter((item) => domains.get(emailDomain(item.email)) !== 'none')
    .sort((a, b) => listed(a) - listed(b) || a.rank - b.rank)
    .filter(({ email }) => !seen.has(key(email)) && !!seen.add(key(email)))
    .map(({ email, contact_id, name, source }) => ({
      email,
      contact_id,
      name,
      source_label: sourceLabels[source],
    }));
  return { bounces, next_addresses };
}
