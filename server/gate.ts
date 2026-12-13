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

/**
 * Redacts contact_email and contact_phone while a company's stage is locked, while preserving
 * contact_name, contact_role and boolean presence flags so the UI can show "Email on file" /
 * "Phone on file" without leaking the hidden values.
 */
export function redactContact<T extends { contact_email: string; contact_phone: string }>(
  lead: T,
  stage: Stage,
): T & {
  contact_locked: boolean;
  has_contact_email: boolean;
  has_contact_phone: boolean;
} {
  const has_contact_email = Boolean(lead.contact_email?.trim());
  const has_contact_phone = Boolean(lead.contact_phone?.trim());
  if (!stageOpen(stage)) {
    return {
      ...lead,
      contact_email: '',
      contact_phone: '',
      contact_locked: true,
      has_contact_email,
      has_contact_phone,
    };
  }
  return {
    ...lead,
    contact_locked: false,
    has_contact_email,
    has_contact_phone,
  };
}
