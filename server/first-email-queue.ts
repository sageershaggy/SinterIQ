import { now, type DB } from './database';
import { isInHouse } from './funding';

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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE INDEX IF NOT EXISTS first_email_jobs_waiting ON first_email_jobs(state,next_at);`);
}

/** Runs in the transaction that marks the company Qualified. A customer's own AI key is never used unasked. */
export function queueFirstEmail(db: DB, projectId: number, leadId: number, accountId: number) {
  const project = db.prepare('SELECT ai_uid FROM projects WHERE id=?').get(projectId) as
    | { ai_uid: string }
    | undefined;
  if (!project || !isInHouse(project)) return;
  const at = now();
  db.prepare(
    `INSERT INTO first_email_jobs(project_id,lead_id,state,requested_by,next_at,created_at,updated_at)
     VALUES(?,?,'WAITING',?,?,?,?)
     ON CONFLICT(project_id,lead_id) DO UPDATE SET state='WAITING',requested_by=excluded.requested_by,
       calls=0,reason='',next_at=excluded.next_at,created_at=excluded.created_at,updated_at=excluded.updated_at
     WHERE first_email_jobs.state='NONE'`,
  ).run(projectId, leadId, accountId, at, at, at);
}
