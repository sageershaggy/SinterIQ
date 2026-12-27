import { checkEmail, emailDomain, siteDomain } from '../shared/contact-check';
import { companyContactFields } from '../shared/company-contact';
import { extractContacts } from '../shared/contact-extract';
import { publishedHtml } from './published-html';
import { buildContactFieldSources, classifyRole } from '../shared/research';
import type { Evidence, Lead, Outreach } from '../shared/types';
import { nameKey, now, type DB } from './database';
import { isSharedMailDomain, safePage } from './enrich';
import { currentOrigin, recordFieldChanges } from './field-history';
import { leadSchema } from './validation';

/**
 * Keeps a contact's name, email and phone about one person.
 *
 * A qualification names a business contact from the website, but never their address. Writing that
 * name over an imported contact left one person's name on another person's email.
 */
const titles = /^(?:mr|mrs|ms|miss|dr|eng|engr|prof|sir)$/;
const words = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !titles.test(word));

/** "Dr. Jana Weber" is "Jana Weber". Sharing only a first name is not enough. */
export function samePerson(a: string, b: string) {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && short.every((word) => long.includes(word));
}

/** Whether an address is written like this person's name. */
export function emailFitsName(email: string, name: string) {
  const local = email
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  const parts = words(name);
  if (!local || !parts.length) return false;
  const first = parts[0],
    last = parts[parts.length - 1];
  return (
    [first, last, first + last, last + first, first[0] + last, first + last[0]].includes(local) ||
    (parts.length > 1 && local.includes(first) && local.includes(last))
  );
}

// "info", "info-uk" and "infouk". A short word needs the separator: "hiren" and "askar" are people.
const longGeneral =
  /^(?:info|contact|contactus|enquir(?:y|ies)|inquir(?:y|ies)|sales|office|support|service|services|customerservices?|customercare|clientservices?|reception|marketing|business|commercial|helpdesk|contacto|contato|contatti|kontakt|vertrieb|comercial|commerciale|atencionalcliente|servicioalcliente|kundeservice|kundenservice)(?:[._-]?[a-z]{2,3})?\d*@/i;
const shortGeneral =
  /^(?:hello|hi|admin|mail|email|team|general|connect|welcome|ask|help|care|geral|hola|post|biuro|ventas|vendas|bonjour|accueil)(?:[._-][a-z]{2,3})?\d*@/i;
export const generalMailbox = (email: string) =>
  longGeneral.test(email.trim()) || shortGeneral.test(email.trim());
// Mailboxes that must not receive a sales email.
export const notForSales =
  /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|unsubscribe|abuse|webmaster|privacy|gdpr|dpo|dataprotection|legal|compliance|hr|jobs?|careers?|cv|recruit\w*|hiring|talent|press|media|invoices?|accounts?|accounting|billing|finance|payments?|complaints?|security)(?:[._-][a-z]{2,3})?@/i;

/** The main contact's email or phone belongs to someone other than the person just named. */
export function keepsMainContact(
  lead: Pick<Lead, 'contact_name' | 'contact_email' | 'contact_phone'>,
  found: string,
) {
  if (!found || !(lead.contact_email?.trim() || lead.contact_phone?.trim())) return false;
  const name = lead.contact_name?.trim() ?? '';
  // "Jana" may be any Jana: her address must agree before she gets a surname.
  if (name && (words(name).length > 1 || !lead.contact_email?.trim()))
    return !samePerson(name, found);
  if (name && !samePerson(name, found)) return true;
  return !emailFitsName(lead.contact_email ?? '', found);
}

/** A check's outreach without the person it names, for a company whose contacts were erased. */
export function withoutContact(outreach: Outreach): Outreach {
  const name = outreach.contact_name.trim();
  const parts = [name, ...name.split(/\s+/).filter((part) => part.length > 2)]
    .filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const theirs = new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const clean = (text: string) => (parts.length ? text.replace(theirs, 'the team') : text);
  return {
    contact_name: '',
    contact_role: '',
    contact_source_ids: [],
    why_qualified: clean(outreach.why_qualified),
    call_script: clean(outreach.call_script),
  };
}

/** Someone erased people from this company, so nothing automatic may bring them back. */
export const contactsErased = (db: DB, projectId: number, leadId: number) =>
  !!db.prepare('SELECT contacts_erased_at FROM leads WHERE project_id=? AND id=?').pluck().get(projectId, leadId);

/** Lists a person the website names, without an address, beside the company's other contacts. */
export function saveNamedPerson(
  db: DB,
  person: { projectId: number; leadId: number; name: string; role: string; url: string },
): boolean {
  const name = person.name.trim().slice(0, 120);
  const role = person.role.trim().slice(0, 120);
  if (!nameKey(name)) return false;
  if (contactsErased(db, person.projectId, person.leadId)) return false;
  const known = db
    .prepare('SELECT name FROM lead_contacts WHERE project_id=? AND lead_id=?')
    .pluck()
    .all(person.projectId, person.leadId) as string[];
  if (known.some((other) => samePerson(other, name))) return false;
  return (
    db
      .prepare(
        `INSERT OR IGNORE INTO lead_contacts
        (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,field_sources_json,evidence,created_at,created_by)
      VALUES (?,?,?,?,?,?,'','','',?,'website',?,?,?,'IMT')`,
      )
      .run(
        person.projectId,
        person.leadId,
        name,
        nameKey(name),
        role,
        classifyRole(role),
        person.url,
        JSON.stringify(buildContactFieldSources({ name, role, source_url: person.url }, 'website')),
        'Named on the company website. No email address is published for this person.',
        now(),
      ).changes > 0
  );
}

/** The best address a company publishes for itself, from pages of its own website. */
export function siteCompanyEmail(
  pages: Pick<Evidence, 'kind' | 'url' | 'content'>[],
  lead: Pick<Lead, 'website' | 'country'>,
): { value: string; page: string } | null {
  const site = siteDomain(lead.website);
  if (!site) return null;
  const own = pages.filter((page) => {
    if (page.kind !== 'website' || !page.url) return false;
    const host = siteDomain(page.url);
    return host === site || host.endsWith('.' + site);
  });
  const found = extractContacts(
    own.map((page) => ({ url: page.url!, html: publishedHtml(page.content) })),
    lead,
  ).emails.filter(
    (email) =>
      !notForSales.test(email.value) &&
      leadSchema.shape.company_email.safeParse(email.value).success,
  );
  // A web designer's or a partner's address on the page is never taken for the company's, and nor is
  // one that may be a person's: erasing that person would leave it behind.
  const label = site.split('.')[0].replace(/[^a-z0-9]/g, '');
  const best =
    found.find(
      (email) => checkEmail(email.value, lead.website).ownDomain && generalMailbox(email.value),
    ) ??
    found.find((email) => {
      const local = email.value
        .split('@')[0]
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      return (
        isSharedMailDomain(emailDomain(email.value)) && label.length > 3 && local.includes(label)
      );
    });
  return best ? { value: best.value.trim().toLowerCase(), page: best.page } : null;
}

/**
 * An erased person's address must not stay behind as the company's. A general mailbox may.
 * Returns the address it cleared, so the caller also erases what was written to it.
 */
export function eraseCompanyEmail(
  db: DB,
  erased: {
    projectId: number;
    leadId: number;
    people: { name: string; email: string }[];
    actor: string;
  },
): string {
  const current = db
    .prepare('SELECT company_email FROM leads WHERE project_id=? AND id=?')
    .pluck()
    .get(erased.projectId, erased.leadId) as string | undefined;
  const value = current?.trim().toLowerCase();
  if (!value) return '';
  const theirs = erased.people.some(
    ({ name, email }) =>
      emailFitsName(value, name) ||
      (email.trim().toLowerCase() === value && !generalMailbox(value)),
  );
  if (!theirs) return '';
  // A new revision, so a form or a check opened before this cannot save the address again. A
  // verdict that was current stays current.
  db.prepare(
    `UPDATE leads SET company_email='',updated_at=?,revision=revision+1,
      qualified_revision=CASE WHEN qualified_revision=revision THEN revision+1 ELSE qualified_revision END
      WHERE project_id=? AND id=?`,
  ).run(now(), erased.projectId, erased.leadId);
  recordFieldChanges(db, {
    projectId: erased.projectId,
    leadId: erased.leadId,
    before: { company_email: current! },
    after: { company_email: '' },
    origin: 'person',
    actor: erased.actor,
  });
  return value;
}

/** A general mailbox from the "Website addresses" list, which also reads protected addresses. */
function listedCompanyEmail(db: DB, projectId: number, leadId: number, website: string) {
  return (
    db
      .prepare(
        `SELECT email AS value,source_url AS page FROM lead_website_emails
        WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL ORDER BY id`,
      )
      .all(projectId, leadId) as Array<{ value: string; page: string }>
  ).find(
    ({ value }) =>
      generalMailbox(value) &&
      !notForSales.test(value) &&
      checkEmail(value, website).ownDomain &&
      leadSchema.shape.company_email.safeParse(value).success,
  );
}

/** Fills an empty company email from the website. Never replaces, and never undoes a person's edit. */
export function saveSiteCompanyEmail(
  db: DB,
  projectId: number,
  leadId: number,
  pages: Pick<Evidence, 'kind' | 'url' | 'content'>[],
): boolean {
  const lead = db
    .prepare('SELECT * FROM leads WHERE project_id=? AND id=?')
    .get(projectId, leadId) as (Lead & { contacts_erased_at: string | null }) | undefined;
  if (!lead || lead.company_email?.trim() || lead.contacts_erased_at) return false;
  if (currentOrigin(db, projectId, leadId, companyContactFields[0], '') === 'person') return false;
  const found =
    siteCompanyEmail(pages, lead) ?? listedCompanyEmail(db, projectId, leadId, lead.website);
  if (!found) return false;
  // This address is already on the record as a person's.
  if (
    !generalMailbox(found.value) &&
    (found.value === lead.contact_email?.trim().toLowerCase() ||
      db
        .prepare(
          'SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? AND lower(trim(email))=?',
        )
        .get(projectId, leadId, found.value))
  )
    return false;
  // Like the name a qualification saves, this leaves the revision alone: the checked facts stand.
  const saved = db
    .prepare(
      "UPDATE leads SET company_email=? WHERE project_id=? AND id=? AND trim(company_email)=''",
    )
    .run(found.value, projectId, leadId);
  if (!saved.changes) return false;
  recordFieldChanges(db, {
    projectId,
    leadId,
    before: { company_email: '' },
    after: { company_email: found.value },
    origin: 'website',
    actor: 'IMT',
    sourceUrl: safePage(found.page),
  });
  return true;
}

/** Read by whoever is on duty, so an email there greets the team and never one person. */
export const sharedMailbox = (email: string) =>
  generalMailbox(email) || notForSales.test(email.trim());
