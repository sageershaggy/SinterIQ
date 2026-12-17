import type { DB } from './database';
export {
  countImagesInNodes,
  countWords,
  findPlaceholders,
  firstEmailMaxWords,
  firstEmailProblems,
  placeholderProblems,
  unfilledPlaceholders,
  unfilledPlaceholdersInNodes,
  type FirstEmailCheckInput,
  type FirstEmailProblem,
  type FirstEmailProblemCode,
} from '../shared/first-email-guards';

export const priorEmailLeadsSql = `SELECT lead_id FROM email_deliveries
  WHERE project_id=? AND lead_id IS NOT NULL AND status IN ('SENDING','SENT','UNKNOWN')`;

/**
 * True when this company has had no earlier SENT, SENDING or UNKNOWN delivery in this
 * project. FAILED and BLOCKED attempts do not count as a first email having been sent.
 */
export function isFirstEmail(db: DB, projectId: number, leadId: number): boolean {
  const row = db.prepare(`${priorEmailLeadsSql} AND lead_id=? LIMIT 1`).get(projectId, leadId);
  return !row;
}
