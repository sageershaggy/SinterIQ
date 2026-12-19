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

/** Keep presence flags for the UI, even when the stage hides both sets of contact details. */
export function redactContact<
  T extends { contact_email: string; contact_phone: string } & Partial<CompanyContact>,
>(lead: T, stage: Stage) {
  const locked = !stageOpen(stage);
  const visible = { ...lead };
  const flags = {} as Record<`has_${(typeof privateContactFields)[number]}`, boolean>;
  for (const field of privateContactFields) {
    flags[`has_${field}`] = Boolean(lead[field]?.trim());
    if (locked && field in visible) visible[field] = '';
  }
  return { ...visible, ...flags, contact_locked: locked };
}
