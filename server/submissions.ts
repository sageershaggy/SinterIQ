import { createHash } from 'node:crypto';
import type { DB } from './database';
import { HttpError } from './validation';

// Called inside the same IMMEDIATE transaction as the insert and audit. Older
// clients lacking a request ID can only express one intent per identical payload.
export function submission(
  db: DB,
  project: number,
  lead: number,
  actor: number,
  operation: 'schedule' | 'opportunity',
  input: object & { request_id?: string },
) {
  if (!db.inTransaction) throw new Error('A submission requires a transaction.');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const key = input.request_id ? 'id:' + input.request_id : 'body:' + hash;
  const scope = [project, lead, actor, operation, key];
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
