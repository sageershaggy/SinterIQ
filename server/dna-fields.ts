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

/**
 * What the latest DNA check found, by merge field. A question with no answer is left out, and so is
 * one that was reworded since: the old answer may not answer the new question.
 */
export function dnaFieldValues(db: DB, projectId: number, leadId: number): Record<string, string> {
  const run = db
    .prepare(
      'SELECT id,questions_json FROM dna_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
    )
    .get(projectId, leadId) as { id: number; questions_json: string } | undefined;
  if (!run) return {};
  const asked = new Map<string, string>(
    (JSON.parse(run.questions_json) as { key: string; question: string }[]).map((q) => [
      dnaField(q.key),
      q.question,
    ]),
  );
  const labels = dnaFieldLabels(db, projectId);
  const rows = db
    .prepare('SELECT question_key,answer FROM dna_answers WHERE found=1 AND run_id=?')
    .all(run.id) as { question_key: string; answer: string }[];
  return Object.fromEntries(
    rows
      .map((row) => [dnaField(row.question_key), outwardText(row.answer).replace(/\s+/g, ' ')])
      .filter(([field]) => !labels[field] || !asked.has(field) || asked.get(field) === labels[field]),
  );
}
