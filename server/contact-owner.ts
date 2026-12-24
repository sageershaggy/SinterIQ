import { checkEmail, emailDomain, siteDomain } from '../shared/contact-check';
import { companyContactFields } from '../shared/company-contact';
import { extractContacts } from '../shared/contact-extract';
import { buildContactFieldSources, classifyRole } from '../shared/research';
import type { Evidence, Lead } from '../shared/types';
import { nameKey, now, type DB } from './database';
import { isSharedMailDomain } from './enrich';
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

export const generalMailbox = (email: string) =>
  /^(?:info|contact|contactus|hello|hi|enquir(?:y|ies)|inquir(?:y|ies)|sales|office|admin|mail|email|team|support|service|customerservice|customercare|reception|general|marketing|business|commercial|connect|welcome|ask|help|helpdesk|services|customerservices|clientservices?|care|contacto|contato|contatti|kontakt|geral|hola|ola|post|biuro|ventas|vendas|vertrieb|comercial|bonjour|accueil|commerciale|atencionalcliente|servicioalcliente|kundeservice|kundenservice)(?:[._-]?[a-z]{2,3})?\d*@/i.test(
    email.trim(),
  );
// Mailboxes that must not receive a sales email.
const notForSales =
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

/** Lists a person the website names, without an address, beside the company's other contacts. */
export function saveNamedPerson(
  db: DB,
  person: { projectId: number; leadId: number; name: string; role: string; url: string },
): boolean {
  const name = person.name.trim().slice(0, 120);
  const role = person.role.trim().slice(0, 120);
  if (!nameKey(name)) return false;
  if (db.prepare('SELECT contacts_erased_at FROM leads WHERE id=?').pluck().get(person.leadId))
    return false;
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
    own.map((page) => ({ url: page.url!, html: page.content })),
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
      const local = email.value.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      return (
        isSharedMailDomain(emailDomain(email.value)) && label.length > 3 && local.includes(label)
      );
    });
  return best ? { value: best.value.trim().toLowerCase(), page: best.page } : null;
}

/** An erased person's address must not stay behind as the company's. A general mailbox may. */
export function eraseCompanyEmail(
  db: DB,
  erased: { projectId: number; leadId: number; emails: string[]; actor: string },
) {
  const current = db
    .prepare('SELECT company_email FROM leads WHERE project_id=? AND id=?')
    .pluck()
    .get(erased.projectId, erased.leadId) as string | undefined;
  const value = current?.trim().toLowerCase();
  if (!value || generalMailbox(value)) return;
  if (!erased.emails.some((email) => email.trim().toLowerCase() === value)) return;
  db.prepare("UPDATE leads SET company_email='' WHERE project_id=? AND id=?").run(
    erased.projectId,
    erased.leadId,
  );
  recordFieldChanges(db, {
    projectId: erased.projectId,
    leadId: erased.leadId,
    before: { company_email: current! },
    after: { company_email: '' },
    origin: 'person',
    actor: erased.actor,
  });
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
  const found = siteCompanyEmail(pages, lead);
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
    sourceUrl: found.page,
  });
  return true;
}
