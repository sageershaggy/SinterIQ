import type { DB } from './database';
import type { Lead } from '../shared/types';
import { z } from 'zod';
import { contactLimit } from '../shared/contact-rank';
import { HttpError, requiredText } from './validation';
import { nextContactSlot, nextWorkingSlot, recipientZone } from '../shared/send-later';

export const recipients = z
  .array(z.object({ id: z.number().int().positive(), email: requiredText(200) }).strict())
  .min(1)
  .max(3, contactLimit);

export function validateRecipients(
  db: DB,
  projectId: number,
  leadId: number,
  message: Pick<
    import('../shared/email').EmailDraftDocument,
    'to' | 'contacts' | 'reply_to_message_id'
  >,
) {
  if (!message.contacts) return;
  if (message.reply_to_message_id)
    throw new HttpError(400, 'Replies can only go to the original sender.');
  const addresses = message.contacts.map((c) => c.email.trim().toLowerCase());
  if (
    addresses[0] !== message.to.trim().toLowerCase() ||
    new Set(addresses).size !== addresses.length
  )
    throw new HttpError(400, 'Choose distinct recipients and keep the first address in To.');
  const saved = db.prepare(
    'SELECT 1 FROM lead_contacts WHERE project_id=? AND lead_id=? AND id=? AND lower(trim(email))=?',
  );
  for (const [index, person] of message.contacts.entries()) {
    if (!saved.get(projectId, leadId, person.id, addresses[index]))
      throw new HttpError(409, 'A selected contact changed. Choose the recipients again.');
  }
}

export function forRecipient(db: DB, lead: Lead, email: string, contactId?: number | null): Lead {
  const address = email.trim().toLowerCase();
  if (!contactId && (!address || lead.contact_email.trim().toLowerCase() === address)) return lead;
  const person = db
    .prepare(
      'SELECT name,role,email,phone FROM lead_contacts WHERE project_id=? AND lead_id=? AND lower(trim(email))=? AND (? IS NULL OR id=?) ORDER BY id LIMIT 1',
    )
    .get(lead.project_id, lead.id, address, contactId ?? null, contactId ?? null) as
    Pick<import('../shared/research').LeadContact, 'name' | 'role' | 'email' | 'phone'> | undefined;
  if (!person) {
    if (contactId)
      throw new HttpError(409, 'A selected contact changed. Choose the recipients again.');
    return lead;
  }
  return {
    ...lead,
    contact_name: person.name,
    contact_role: person.role,
    contact_email: person.email,
    contact_phone: person.phone,
  };
}

// Recheck the delivery ledger when a queue wakes late or a mailbox resumes.
export function contactDeliverySlot(
  db: DB,
  projectId: number,
  leadId: number,
  recipient: string,
  time: number,
  country: string,
) {
  const { last } = db
    .prepare(
      `SELECT max(started_at) AS last FROM email_deliveries
    WHERE project_id=? AND lead_id=? AND recipient<>? AND status IN ('SENT','SENDING','UNKNOWN')`,
    )
    .get(projectId, leadId, recipient) as { last: number | null };
  const zone = recipientZone(country);
  return nextWorkingSlot(last === null ? time : Math.max(time, nextContactSlot(last, zone)), zone);
}
