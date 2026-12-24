import type { DB } from './database';
import { emailRecipient } from './email-recipient';
import { z } from 'zod';
import { contactLimit } from '../shared/contact-rank';
import { HttpError, requiredText } from './validation';
import { nextContactSlot, nextWorkingSlot } from '../shared/send-later';

export const recipients = z
  .array(z.object({ id: z.number().int().positive(), email: requiredText(200) }).strict())
  .min(1)
  .refine((people) => people.length <= 3, contactLimit);

export function messageRecipients(
  db: DB,
  lead: Parameters<typeof emailRecipient>[1],
  message: Pick<
    import('../shared/email').EmailDraftDocument,
    'to' | 'contacts' | 'contact_id' | 'reply_to_message_id'
  >,
) {
  if (!message.contacts) return [emailRecipient(db, lead, message.to, message.contact_id)];
  if (message.contact_id || message.reply_to_message_id)
    throw new HttpError(400, 'Choose a single recipient for a reply or a list for a new message.');
  const addresses = message.contacts.map((c) => c.email.trim().toLowerCase());
  if (
    addresses[0] !== message.to.trim().toLowerCase() ||
    new Set(addresses).size !== addresses.length
  )
    throw new HttpError(400, 'Choose distinct recipients and keep the first address in To.');
  try {
    return message.contacts.map(({ id, email }) => emailRecipient(db, lead, email, id));
  } catch (error) {
    if (error instanceof HttpError && error.status === 400)
      throw new HttpError(409, 'A selected contact changed. Choose the recipients again.');
    throw error;
  }
}

// Recheck the delivery ledger when a queue wakes late or a mailbox resumes.
export function contactDeliverySlot(
  db: DB,
  projectId: number,
  leadId: number,
  recipient: string,
  time: number,
  zone: string,
  mode: 'scheduled' | 'individual',
) {
  // A lone manual send or sequence should ignore superseded and erased addresses.
  // Scheduled groups keep their full spacing even if a previous contact disappears.
  const { last } = db
    .prepare(
      `SELECT max(d.started_at) AS last FROM email_deliveries d
       WHERE d.project_id=? AND d.lead_id=? AND d.recipient<>?
         AND d.status IN ('SENT','SENDING','UNKNOWN')
         AND (? OR EXISTS (
           SELECT 1 FROM lead_contacts c WHERE c.project_id=d.project_id AND c.lead_id=d.lead_id
             AND lower(trim(c.email))=d.recipient
         ) OR EXISTS (
           SELECT 1 FROM leads l WHERE l.project_id=d.project_id AND l.id=d.lead_id
             AND d.recipient IN (lower(trim(l.contact_email)),lower(trim(l.company_email)))
         ))`,
    )
    .get(projectId, leadId, recipient, Number(mode === 'scheduled')) as { last: number | null };
  // An individual manual send can still go immediately when there is no other
  // recipient to space it from. A scheduled group always observes opening hours.
  if (last !== null) {
    const earliest = nextContactSlot(last, zone);
    if (time < earliest) return earliest;
  }
  return mode === 'scheduled' ? nextWorkingSlot(time, zone) : time;
}
