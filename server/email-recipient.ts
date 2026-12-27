import type { Lead } from '../shared/types';
import type { DB } from './database';
import { HttpError } from './validation';
import { addressOwner, mergeContext } from './email-blocks';
import { sharedMailbox } from './contact-owner';
import { isDnaField } from '../shared/merge-fields';

type Contact = { id: number; name: string; role: string };

export function pickedContact(db: DB, projectId: number, leadId: number, id: number, to: string) {
  const contact = db
    .prepare(
      `SELECT id,name,role FROM lead_contacts
     WHERE project_id=? AND lead_id=? AND id=? AND trim(email)<>'' AND lower(trim(email))=?`,
    )
    .get(projectId, leadId, id, to.trim().toLowerCase()) as Contact | undefined;
  if (!contact) throw new HttpError(400, 'The selected contact no longer matches this recipient.');
  return contact;
}

/** Merge values that can change while the company's own revision stays the same. */
function liveValues(values: ReturnType<typeof mergeContext>) {
  const dna = Object.entries(values).filter(([field]) => isDnaField(field));
  return {
    ...Object.fromEntries(dna),
    signal_title: values.signal_title,
    signal_source: values.signal_source,
    signal_date: values.signal_date,
    signal_quote: values.signal_quote,
    why_qualified: values.why_qualified,
    best_service: values.best_service,
    service_reason: values.service_reason,
    opportunity: values.opportunity,
    meeting_line: values.meeting_line,
    site_health_issue: values.site_health_issue,
    booking_link: values.booking_link,
  };
}

/**
 * Who an address belongs to, so the message names nobody else. A picked person takes precedence
 * even when two people share a mailbox. A general mailbox has no name: mergeContext greets the team.
 */
function resolveRecipient(
  db: DB,
  lead: Pick<Lead, 'id' | 'project_id' | 'contact_email' | 'contact_name' | 'contact_role'>,
  to: string,
  contactId?: number | null,
) {
  const address = to.trim().toLowerCase();
  const general = sharedMailbox(address);
  if (contactId == null && address && address === lead.contact_email.trim().toLowerCase()) {
    return {
      saved: true,
      contact_id: null,
      ...(general ? { contact_name: '', contact_role: '' } : addressOwner(db, lead)),
      contact_email: lead.contact_email,
    };
  }
  const matches =
    contactId != null
      ? [pickedContact(db, lead.project_id, lead.id, contactId, to)]
      : address
        ? (db
            .prepare(
              `SELECT id,name,role FROM lead_contacts
           WHERE project_id=? AND lead_id=? AND lower(trim(email))=? LIMIT 2`,
            )
            .all(lead.project_id, lead.id, address) as Contact[])
        : [];
  // Never guess a name for an unknown or ambiguous typed address.
  const contact = matches.length === 1 ? matches[0] : undefined;
  const companyAddress =
    !!address &&
    !!db
      .prepare('SELECT 1 FROM leads WHERE project_id=? AND id=? AND lower(trim(company_email))=?')
      .get(lead.project_id, lead.id, address);
  const published =
    !!address &&
    !!db
      .prepare('SELECT 1 FROM lead_website_emails WHERE project_id=? AND lead_id=? AND email=? AND not_seen_at IS NULL')
      .get(lead.project_id, lead.id, address);
  return {
    saved: matches.length > 0 || companyAddress || published,
    contact_id: contact?.id ?? null,
    contact_name: general ? '' : (contact?.name ?? ''),
    contact_role: general ? '' : (contact?.role ?? ''),
    contact_email: to.trim(),
  };
}

export function emailRecipient(db: DB, lead: Parameters<typeof resolveRecipient>[1], to: string, contactId?: number | null) {
  const recipient = resolveRecipient(db, lead, to, contactId);
  const current = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(lead.project_id, lead.id) as
    | Lead
    | undefined;
  if (!current) throw new HttpError(404, 'Lead not found in this project.');
  return { ...recipient, live: liveValues(mergeContext(db, current, '', recipient)) };
}

export function scheduledRecipient(
  db: DB,
  lead: Lead,
  row: { to_email: string; contact_id: number | null },
) {
  const person = resolveRecipient(db, lead, row.to_email, row.contact_id);
  const context = mergeContext(db, lead, '', person);
  return { recipient: { ...person, live: liveValues(context) }, context };
}
