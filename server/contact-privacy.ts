import type { DB } from './database';
import { companyContactFields, type CompanyContact } from '../shared/company-contact';
import { lockedStages, type Stage } from '../shared/stages';

/*
 * Contact privacy helpers with no server imports, so any module can use them without
 * loading stages.ts (importing gate.ts from low-level modules created an import cycle).
 * gate.ts re-exports them.
 */

/** True when the company may be contacted: its stage is not New, Assigned or Not a fit. */
export function stageOpen(stage: Stage): boolean {
  return !lockedStages.includes(stage);
}

export const privateContactFields = [
  'contact_email',
  'contact_phone',
  ...companyContactFields,
] as const;
// Research citations may contain the value again in their quote or URL. Keep them out of
// company evidence, including citations for the named contact.
export const contactCitationSql = `(field LIKE 'contact_%' OR field IN ('${companyContactFields.join("','")}'))`;

export function isPrivateContactField(field: string) {
  return privateContactFields.some((key) => key === field);
}

/** Managers and BDAs see contact details before a company is qualified, Sales do not. While a Manager views as someone else, they see what that person sees. */
export const seesHiddenContacts = (req: { user: { role: string }; viewAs?: { role: string } | null }) =>
  ['admin', 'researcher'].includes((req.viewAs ?? req.user).role);

/** A company as this viewer may see it. Sending and calling still wait until it is qualified. */
export function leadForViewer<T extends { contact_locked?: boolean }>(
  db: DB,
  req: Parameters<typeof seesHiddenContacts>[0],
  lead: T & { id: number; project_id: number },
): T {
  if (!lead.contact_locked || !seesHiddenContacts(req)) return lead;
  const row = db.prepare(`SELECT ${privateContactFields.join(',')} FROM leads WHERE project_id=? AND id=?`).get(lead.project_id, lead.id) as object;
  return { ...lead, ...row, contact_locked: false };
}

/** Keep presence flags for the UI, even when the stage hides both sets of contact details. */
export function redactContact<
  T extends { contact_email: string; contact_phone: string } & Partial<CompanyContact>,
>(lead: T, stage: Stage, viewer?: Parameters<typeof seesHiddenContacts>[0]) {
  const locked = !stageOpen(stage);
  // Campaign and assignment lists may show the person's channels while the stage still locks actions.
  const showPerson = viewer && seesHiddenContacts(viewer);
  const visible = { ...lead };
  const flags = {} as Record<`has_${(typeof privateContactFields)[number]}`, boolean>;
  for (const field of privateContactFields) {
    flags[`has_${field}`] = Boolean(lead[field]?.trim());
    if (showPerson && (field === 'contact_email' || field === 'contact_phone')) continue;
    if (locked && field in visible) visible[field] = '';
  }
  return { ...visible, ...flags, contact_locked: locked };
}
