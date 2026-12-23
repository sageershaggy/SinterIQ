import type { Lead } from '../shared/types';
import type { DB } from './database';
import { HttpError } from './validation';
import { mergeContext } from './email-blocks';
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
function liveValues(db: DB, { id, project_id }: Pick<Lead, 'id' | 'project_id'>) {
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(project_id, id) as
    | Lead
    | undefined;
  if (!lead) throw new HttpError(404, 'Lead not found in this project.');
  const values = mergeContext(db, lead, '');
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

/** A picked person takes precedence even when two people share a mailbox. */
export function emailRecipient(
  db: DB,
  lead: Pick<Lead, 'id' | 'project_id' | 'contact_email' | 'contact_name' | 'contact_role'>,
  to: string,
  contactId?: number | null,
) {
  const address = to.trim().toLowerCase();
  if (contactId == null && address && address === lead.contact_email.trim().toLowerCase()) {
    return {
      saved: true,
      contact_id: null,
      contact_name: lead.contact_name,
      contact_role: lead.contact_role,
      contact_email: lead.contact_email,
      live: liveValues(db, lead),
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
  return {
    saved: matches.length > 0,
    contact_id: contact?.id ?? null,
    contact_name: contact?.name ?? '',
    contact_role: contact?.role ?? '',
    contact_email: to.trim(),
    live: liveValues(db, lead),
  };
}
