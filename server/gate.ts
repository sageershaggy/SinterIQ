import type { DB } from './database';
import { currentStage } from './stages';
import { potentialPartnerSql } from './potential-partners';
import { HttpError } from './validation';
import type { Stage } from '../shared/stages';
import { stageOpen } from './contact-privacy';

export const GATE_MESSAGE = 'Check and qualify this company first.';
export const NOT_A_FIT_GATE_MESSAGE = 'This company was marked not a fit.';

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
  assertNotPartner(db, projectId, leadId);
}

/** A re-check may leave a company at an advanced stage. */
export function assertNotPartner(db: DB, projectId: number, leadId: number): void {
  if (db.prepare(`SELECT 1 FROM leads l WHERE l.project_id=? AND l.id=? AND ${potentialPartnerSql}`)
      .get(projectId, leadId)) {
    throw new HttpError(409, 'This company is a potential partner.');
  }
}

export {
  contactCitationSql,
  isPrivateContactField,
  privateContactFields,
  redactContact,
  stageOpen,
} from './contact-privacy';
