import { companyContactFields, type CompanyContact } from '../shared/company-contact';
import type { DB } from './database';
import { currentStage } from './stages';
import { HttpError } from './validation';
import { lockedStages, type Stage } from '../shared/stages';

export const GATE_MESSAGE = 'Check and qualify this company first.';
export const NOT_A_FIT_GATE_MESSAGE = 'This company was marked not a fit.';

/** True when the company may be contacted: its stage is not New, Assigned or Not a fit. */
export function stageOpen(stage: Stage): boolean {
  return !lockedStages.includes(stage);
}

/** Plain refusal message for a locked stage. */
export function gateMessage(stage: Stage): string {
  return stage === 'NOT_A_FIT' ? NOT_A_FIT_GATE_MESSAGE : GATE_MESSAGE;
}

/** Throws 409 GATE_MESSAGE (or NOT_A_FIT message) when the lead's current stage is locked. Use inside transactions. */
export function assertStageOpen(db: DB, projectId: number, leadId: number): void {
  const stage = currentStage(db, projectId, leadId);
  if (!stageOpen(stage)) {
    throw new HttpError(409, gateMessage(stage));
  }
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
