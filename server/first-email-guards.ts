import type { DB } from './database';
import type { FirstEmailRules } from '../shared/first-email-guards';

export function firstEmailRules(db: DB, projectId: number): FirstEmailRules {
  const row = db.prepare(`SELECT first_email_max_words, subject_max_length, first_email_allow_links,
    first_email_plain_text FROM projects WHERE id=?`).get(projectId) as Record<string, number>;
  return {
    first_email_max_words: row.first_email_max_words,
    subject_max_length: row.subject_max_length,
    first_email_allow_links: Boolean(row.first_email_allow_links),
    first_email_plain_text: Boolean(row.first_email_plain_text),
  };
}

export {
  countImagesInNodes,
  countWords,
  defaultSubjectMaxLength,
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
