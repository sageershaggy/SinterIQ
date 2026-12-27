import { addressProof } from './send-gate';
import { checkedRecipients } from './company-check';
import {
  isDecisionMaker,
  outreachRank,
  seniority,
  type OutreachRank,
} from '../shared/contact-rank';
import { emailDomain } from '../shared/contact-check';
import { parseContactFieldSources, type ContactSourceKind } from '../shared/research';
import type { Lead } from '../shared/types';
import { notForSales, sharedMailbox } from './contact-owner';
import type { DB } from './database';
import { addressOwner } from './email-blocks';
import { currentOrigin } from './field-history';
import { mailDomains, type MailDomainCheck } from './mail-domain';
import { assertCanContact, recipientKey } from './outreach';
import { HttpError } from './validation';
import { currentWebsiteEmails, mailableWebsiteEmails } from './website-emails';

const key = (email: string) => email.trim().toLowerCase();

const sourceLabels: Record<ContactSourceKind | 'unknown', string> = {
  website: 'Found on the company’s website',
  manual: 'Typed by a person, unconfirmed',
  extension: 'Saved with the Chrome extension, unconfirmed',
  import: 'From an imported list, unconfirmed',
  unknown: 'Source not recorded, unconfirmed',
};
type Source = keyof typeof sourceLabels;

export interface OutreachAddress {
  email: string;
  /** Null: the company's own record holds it, so there is no saved contact to select. */
  contact_id: number | null;
  /** Empty for a general mailbox or an address whose owner is unknown. */
  name: string;
  role: string;
  rank: OutreachRank;
  /** Still proven and included in the current company check. */
  confirmed: boolean;
  source_label: string;
}
export interface OutreachAddresses {
  /** Every saved address that may still be mailed, best first. */
  usable: OutreachAddress[];
  /** Where a new email goes unless someone chooses otherwise. Null: a person has to choose. */
  target: OutreachAddress | null;
  /** Why nobody was chosen, or '' when someone was. */
  reason: string;
}

/** Who supplied the address on the company's own record. */
function leadSource(db: DB, lead: Lead, field: 'contact_email' | 'company_email'): Source {
  const origin = currentOrigin(db, lead.project_id, lead.id, field, lead[field] ?? '');
  if (origin === 'website' || origin === 'research') return 'website';
  if (origin === 'person') return 'manual';
  if (origin === 'import') return 'import';
  // No history: how the company arrived is the best evidence there is.
  if (field === 'company_email') return 'unknown';
  switch (lead.created_via) {
    case 'manual':
    case 'inquiry':
    case 'campaign':
      return 'manual';
    case 'extension':
      return 'extension';
    case 'import':
      return 'import';
    default:
      return 'unknown';
  }
}

/**
 * The one ranking of a company's saved addresses (see outreachRank). New drafts, sequences, the
 * assistant and the suggestions after a bounce all read it, so they never disagree. An address
 * that bounced, opted out or reached its email limit is not in it, nor one at a `dead` domain.
 * A confirmed address from the current check can be chosen even if only the website lists it.
 */
export function outreachAddresses(
  db: DB,
  lead: Lead,
  dead: ReadonlySet<string> = new Set(),
): OutreachAddresses {
  const rows = db
    .prepare(
      `SELECT id,name,role,buying_role,role_category,email,source_kind,field_sources_json
      FROM lead_contacts WHERE project_id=? AND lead_id=? AND trim(email)<>'' ORDER BY id`,
    )
    .all(lead.project_id, lead.id) as Array<{
    id: number;
    name: string;
    role: string;
    buying_role: string | null;
    role_category: string;
    email: string;
    source_kind: ContactSourceKind;
    field_sources_json: string;
  }>;
  const rowsOnSite = currentWebsiteEmails(db, lead);
  const proof = addressProof(db, lead, rowsOnSite);
  const checked = checkedRecipients(db, lead);
  const site = mailableWebsiteEmails(db, lead, rowsOnSite);
  const onSite = new Set(site.map(({ email }) => key(email)));
  const build = (person: {
    email: string;
    contact_id: number | null;
    name: string;
    role: string;
    buying_role?: string | null;
    role_category?: string;
    source: Source;
    company?: boolean;
  }) => {
    const general = !!person.company || sharedMailbox(person.email);
    const evidence = checked.has(key(person.email)) ? proof(person.email) : null;
    const confirmed = !!evidence;
    return {
      email: person.email.trim(),
      contact_id: person.contact_id,
      name: general ? '' : person.name.trim(),
      role: general ? '' : person.role,
      rank: outreachRank({
        general,
        excluded: notForSales.test(person.email.trim()),
        named: !!person.name.trim(),
        confirmed,
        decisionMaker: isDecisionMaker(person),
      }),
      confirmed,
      source_label:
        evidence === 'person'
          ? 'Confirmed by a person'
          : evidence === 'website'
            ? sourceLabels.website
            : person.source === 'website'
              ? sourceLabels.unknown
              : sourceLabels[person.source],
    };
  };
  const people = rows.map((row) =>
    build({
      ...row,
      contact_id: row.id,
      source:
        parseContactFieldSources(row.field_sources_json, { email: row.email }, row.source_kind)
          .email ?? row.source_kind,
    }),
  );
  if (lead.contact_email?.trim()) {
    const owner = addressOwner(db, lead);
    const recorded = currentOrigin(
      db,
      lead.project_id,
      lead.id,
      'contact_email',
      lead.contact_email,
    );
    // Copied from an imported contact without a record of it: nobody typed it here.
    const copied =
      !recorded &&
      rows.some(
        (row, index) =>
          key(row.email) === key(lead.contact_email) &&
          parseContactFieldSources(row.field_sources_json, { email: row.email }, row.source_kind).email === 'import',
      );
    people.push(
      build({
        email: lead.contact_email,
        contact_id: null,
        name: owner.contact_name ?? '',
        role: owner.contact_role ?? '',
        source: copied ? 'import' : leadSource(db, lead, 'contact_email'),
      }),
    );
  }
  // An address that is a known person's is theirs, even where the company lists it as its own.
  if (
    lead.company_email?.trim() &&
    !people.some((person) => person.name && key(person.email) === key(lead.company_email!))
  )
    people.push(
      build({
        email: lead.company_email,
        contact_id: null,
        name: '',
        role: '',
        source: leadSource(db, lead, 'company_email'),
        company: true,
      }),
    );

  const main = key(lead.contact_email ?? '');
  const seen = new Set<string>();
  const canMail = ({ email }: { email: string }) => {
    if (dead.has(emailDomain(email))) return false;
    try {
      assertCanContact(db, recipientKey(email));
      return true;
    } catch (error) {
      if (error instanceof HttpError) return false;
      throw error;
    }
  };
  const saved = people
    .filter(canMail)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        // The company's main contact goes first among equals, then the most senior.
        Number(key(b.email) === main) - Number(key(a.email) === main) ||
        seniority({ role: a.role, buying_role: null }).rank -
          seniority({ role: b.role, buying_role: null }).rank ||
        Number(!a.contact_id) - Number(!b.contact_id),
    )
    .filter(({ email }) => !seen.has(key(email)) && !!seen.add(key(email)));
  const known = new Set(people.map(({ email }) => key(email)));
  const published = site
    .filter(({ email }) => !known.has(email) && canMail({ email }))
    .map(({ email }) =>
      build({ email, contact_id: null, name: '', role: '', source: 'website' }),
    );
  // The saved order stays as it is, except that nobody unconfirmed goes before the website's own.
  const first = saved.findIndex(({ rank, confirmed }) => rank >= 5 || !confirmed);
  const at = first < 0 ? saved.length : first;
  const rest = saved.slice(at);
  const website = rest.filter(({ email, rank }) => rank < 5 && onSite.has(key(email)));
  const usable = [
    ...saved.slice(0, at),
    ...[...website, ...published].sort((a, b) => a.rank - b.rank),
    ...rest.filter((item) => !website.includes(item)),
  ];
  const target = usable.find((item) => item.confirmed && item.rank < 5) ?? null;
  const reason = target
    ? ''
    : usable.length
      ? usable.some((item) => !notForSales.test(item.email))
        ? 'No recipient was chosen. The available sales addresses are unconfirmed. Confirm one in a new company check.'
        : 'No recipient was chosen. Add a sales address and confirm it in a new company check.'
      : people.length
        ? 'No recipient was chosen: the saved addresses bounced, opted out, reached the email limit or cannot receive email. Add another address.'
        : 'No email address is saved for this company. Add a contact, or type an address in To.';
  return { usable, target, reason };
}

/** For exports: the address IMT itself would write to and where it came from, or why there is none. */
export function bestEmailColumns(db: DB, lead: Lead, locked: boolean): [string, string] {
  if (locked) return ['', 'Shown once the company is Qualified'];
  const { target, usable } = outreachAddresses(db, lead);
  if (target) return [target.email, target.source_label];
  return ['', usable.length ? 'No confirmed address, choose one yourself' : 'No usable address'];
}

/**
 * The domains of a company's saved addresses that accept no mail, for work that can wait for DNS.
 * The company can change during the wait, so read it again before ranking without these.
 */
export async function deadDomains(
  db: DB,
  lead: Lead,
  mailDomain: MailDomainCheck,
): Promise<Set<string>> {
  const domains = await mailDomains(
    outreachAddresses(db, lead).usable.map((item) => emailDomain(item.email)),
    mailDomain,
  );
  return new Set([...domains].filter(([, status]) => status === 'none').map(([name]) => name));
}

/** The company as the chosen address receives it, so its merge fields never name anyone else. */
export function addressedToTarget(
  lead: Lead,
  target: Pick<OutreachAddress, 'email' | 'name' | 'role'>,
): Lead {
  return {
    ...lead,
    contact_name: target.name,
    contact_role: target.role,
    contact_email: target.email,
  };
}
/** The saved contact to record with a send. The main contact and the company have none. */
export const targetContactId = (lead: Lead, target: OutreachAddress) =>
  key(target.email) === key(lead.contact_email ?? '') ? null : target.contact_id;
