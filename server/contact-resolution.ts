import { checkEmail, checkPhone } from '../shared/contact-check';
import type { Lead } from '../shared/types';
import type { DB } from './database';

type Channels = Partial<
  Pick<Lead, 'contact_email' | 'contact_phone' | 'company_email' | 'company_phone'>
>;

/** Run in the transaction that saves the channels. The worker rechecks its READING task
 * before applying results, so cancelling it also discards a read already in flight. */
export function resolveContactSearch(db: DB, projectId: number, leadId: number, saved: Channels) {
  const email = [saved.contact_email, saved.company_email].some(
    (value) => value?.trim() && checkEmail(value).ok,
  );
  const phone = [saved.contact_phone, saved.company_phone].some(
    (value) => value?.trim() && checkPhone(value).ok,
  );
  if (!email && !phone) return;
  const cleared = db
    .prepare(
      `UPDATE leads SET contact_status='' WHERE project_id=? AND id=?
       AND contact_status IN ('FINDING','NEEDS_AI')`,
    )
    .run(projectId, leadId);
  if (cleared.changes)
    db.prepare(
      `DELETE FROM contact_find_tasks WHERE project_id=? AND lead_id=? AND status IN ('QUEUED','READING')`,
    ).run(projectId, leadId);
}
