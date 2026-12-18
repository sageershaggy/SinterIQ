import { createHash } from 'node:crypto';
import type { DB } from './database';
import { HttpError } from './validation';

// Called inside the same IMMEDIATE transaction as the insert and audit.
export function submission(
  db: DB,
  project: number,
  lead: number,
  actor: number,
  operation: 'schedule' | 'opportunity' | 'booking',
  input: object & { request_id?: string },
  now = Date.now(),
) {
  if (!db.inTransaction) throw new Error('A submission requires a transaction.');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const key = input.request_id ? 'id:' + input.request_id : 'body:' + hash;
  const scope = [project, lead, actor, operation, key];
  // A legacy creation has no intent ID. Only coalesce rapid retries of a still-open
  // deal. Never expire explicit IDs, scheduled sends or booking replays.
  if (operation === 'opportunity' && !input.request_id) {
    db.prepare(
      `DELETE FROM submissions
      WHERE project_id=? AND lead_id=? AND account_id=? AND operation=? AND request_key=?
      AND NOT EXISTS (SELECT 1 FROM opportunities o
        WHERE o.project_id=submissions.project_id AND o.lead_id=submissions.lead_id
          AND o.id=submissions.result_id AND o.stage='OPEN' AND o.created_at BETWEEN ? AND ?)`,
    ).run(...scope, new Date(now - 60_000).toISOString(), new Date(now).toISOString());
  }
  const previous = db
    .prepare(
      `SELECT body_hash, result_id FROM submissions
     WHERE project_id=? AND lead_id=? AND account_id=? AND operation=? AND request_key=?`,
    )
    .get(...scope) as { body_hash: string; result_id: number } | undefined;
  if (previous && previous.body_hash !== hash)
    throw new HttpError(409, 'This request was already used for different details. Refresh first.');
  return {
    previous: previous?.result_id,
    record(id: number) {
      db.prepare(
        `INSERT INTO submissions(project_id,lead_id,account_id,operation,request_key,body_hash,result_id)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(...scope, hash, id);
    },
  };
}
