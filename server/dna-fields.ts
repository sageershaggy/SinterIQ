import { dnaField } from '../shared/merge-fields';
import type { Lead } from '../shared/types';
import type { DB } from './database';
import { answersForEmail } from './dna';
import { outwardText } from './outward-text';

/** The merge field of every DNA question this project asks, with the question as its label. */
export function dnaFieldLabels(db: DB, projectId: number): Record<string, string> {
  const rows = db
    .prepare(
      `SELECT key,question FROM dna_questions WHERE active=1 AND (project_id IS NULL OR project_id=?)
       ORDER BY position,id`,
    )
    .all(projectId) as { key: string; question: string }[];
  return Object.fromEntries(rows.map((row) => [dnaField(row.key), row.question]));
}

/**
 * What the latest DNA check found, by merge field. A question with no answer is left out, and so is
 * one that was reworded since: the old answer may not answer the new question. These words go out to
 * the company, so an answer that no longer stands on its own website is left out too.
 */
export function dnaFieldValues(db: DB, projectId: number, leadId: number): Record<string, string> {
  const lead = db.prepare('SELECT * FROM leads WHERE project_id=? AND id=?').get(projectId, leadId) as
    | Lead
    | undefined;
  const answers = lead ? answersForEmail(db, lead) : [];
  if (!answers.length) return {};
  const labels = dnaFieldLabels(db, projectId);
  return Object.fromEntries(
    answers.flatMap(({ question_key: key, question, answer }) => {
      const field = dnaField(key);
      // A run that did not note its question shows the key instead.
      if (labels[field] && question !== key && question !== labels[field]) return [];
      return [[field, outwardText(answer).replace(/\s+/g, ' ')]];
    }),
  );
}
