import { dnaField } from '../shared/merge-fields';
import type { DB } from './database';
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

/** What the latest DNA check found, by merge field. A question with no answer is left out. */
export function dnaFieldValues(db: DB, projectId: number, leadId: number): Record<string, string> {
  const rows = db
    .prepare(
      `SELECT question_key,answer FROM dna_answers WHERE found=1 AND run_id=(
         SELECT id FROM dna_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1)`,
    )
    .all(projectId, leadId) as { question_key: string; answer: string }[];
  return Object.fromEntries(
    rows.map((row) => [dnaField(row.question_key), outwardText(row.answer).replace(/\s+/g, ' ')]),
  );
}
