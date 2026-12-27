import type { BounceNotice, NextAddress } from '../shared/email';
import type { Lead } from '../shared/types';
import { notForSales } from './contact-owner';
import type { DB } from './database';
import type { OutreachAddress } from './outreach-address';

const key = (email: string) => email.trim().toLowerCase();

/**
 * What the composer needs after a bounce: which of this company's addresses bounced, and the
 * other saved ones that can still be mailed, best first. It only suggests. Nothing here sends,
 * enrolls or changes a contact, and an address that is not saved on the company, or is not for
 * sales email (hr@, noreply@), is never named.
 */
export function nextAddresses(
  db: DB,
  lead: Lead,
  draftTo: string,
  usable: OutreachAddress[],
): { bounces: BounceNotice[]; next_addresses: NextAddress[] } {
  const contacts = db
    .prepare('SELECT email FROM lead_contacts WHERE project_id=? AND lead_id=? ORDER BY id')
    .pluck()
    .all(lead.project_id, lead.id) as string[];
  const saved = [...contacts, lead.contact_email ?? '', lead.company_email ?? '', draftTo];
  const latest = db.prepare(
    'SELECT recipient,source,created_at FROM email_bounces WHERE recipient=? ORDER BY id DESC LIMIT 1',
  );
  const bounces = [...new Set(saved.map(key))]
    .map((address) => address && (latest.get(address) as BounceNotice | undefined))
    .filter((row): row is BounceNotice => !!row);
  if (!bounces.length) return { bounces, next_addresses: [] };

  const next_addresses = usable
    .filter(
      (item) =>
        item.confirmed && !notForSales.test(item.email) &&
        !bounces.some((row) => row.recipient === key(item.email)),
    )
    .map(({ email, contact_id, name, source_label }) => ({
      email,
      contact_id,
      name: name || 'Company address',
      source_label,
    }));
  return { bounces, next_addresses };
}
