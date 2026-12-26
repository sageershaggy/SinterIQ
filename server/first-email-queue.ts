import { now, type DB } from './database';
import { isInHouse } from './funding';

/** In a company's whole life, however often it is marked Qualified. */
export const maxFirstEmailCalls = 2;
export const ownKeyReason = 'This project uses its own AI key, so ask for a draft yourself.';

/** One row per company: the first email IMT writes once a person marks it Qualified. */
export function installFirstEmailSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS first_email_jobs (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('WAITING','WRITING','READY','NONE')),
      requested_by INTEGER NOT NULL,
      account_id INTEGER,
      calls INTEGER NOT NULL DEFAULT 0,
      next_at TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      question_key TEXT NOT NULL DEFAULT '',
      source_id INTEGER,
      quote_hash TEXT NOT NULL DEFAULT '',
      text_hash TEXT NOT NULL DEFAULT '',
      -- 1 while the AI holds a request, so a restart never sends it again.
      asking INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE INDEX IF NOT EXISTS first_email_jobs_waiting ON first_email_jobs(state,next_at);`);
}

/** Runs in the transaction that marks the company Qualified. */
export function queueFirstEmail(db: DB, projectId: number, leadId: number, accountId: number) {
  const project = db.prepare('SELECT ai_uid FROM projects WHERE id=?').get(projectId) as
    | { ai_uid: string }
    | undefined;
  if (!project) return;
  const own = isInHouse(project);
  const at = now();
  db.prepare(
    `INSERT INTO first_email_jobs(project_id,lead_id,state,reason,requested_by,next_at,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(project_id,lead_id) DO UPDATE SET state=excluded.state,requested_by=excluded.requested_by,
       asking=0,reason=excluded.reason,next_at=excluded.next_at,created_at=excluded.created_at,updated_at=excluded.updated_at
     WHERE first_email_jobs.state='NONE' AND first_email_jobs.calls<${maxFirstEmailCalls}`,
  ).run(projectId, leadId, own ? 'WAITING' : 'NONE', own ? '' : ownKeyReason, accountId, at, at, at);
}
