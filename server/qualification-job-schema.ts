import type { DB } from './database';

/**
 * Additive tables for project qualification jobs (server/qualification-jobs.ts). Nothing here
 * rewrites an existing table.
 *
 * qualification_jobs: one row per job. The partial unique index is what makes "one running job per
 * project" hold even if two starts race. training_version and training_revision pin the training
 * the job was started on, so the runner can tell when it changed underneath. stop_requested_by is
 * set by Stop and honoured once the lead in progress is finished; last_error says why a job ended
 * early. The counters are kept with each item so the progress read is one row.
 *
 * qualification_job_items: the leads the job will qualify, fixed when it starts, each with its own
 * outcome. An item goes with its lead when the lead is deleted, and both tables carry project_id,
 * so deleting a project (server/project-delete.ts) finds and removes them from the schema itself.
 */
export function installQualificationJobSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS qualification_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL, selection_hash TEXT NOT NULL,
      requested_at INTEGER NOT NULL, expires_at INTEGER, code_hash BLOB,
      attempts INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS qualification_codes_user ON qualification_codes(account_id, requested_at);
    -- Keep delivery limits independent of project deletion. Backfill existing requests on upgrade.
    CREATE TABLE IF NOT EXISTS qualification_code_requests (
      request_id INTEGER PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      requested_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS qualification_code_requests_user
      ON qualification_code_requests(account_id, requested_at);
    INSERT OR IGNORE INTO qualification_code_requests(request_id,account_id,requested_at)
      SELECT id,account_id,requested_at FROM qualification_codes;
    CREATE TABLE IF NOT EXISTS qualification_starts (
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      started_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS qualification_starts_time ON qualification_starts(started_at);
    CREATE TABLE IF NOT EXISTS qualification_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      status TEXT NOT NULL CHECK(status IN ('RUNNING','STOPPED','DONE')),
      scope TEXT NOT NULL CHECK(scope IN ('stale','raw','stale_and_raw','all','ids')),
      training_version INTEGER NOT NULL, training_revision INTEGER NOT NULL,
      total INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
      failure_streak INTEGER NOT NULL DEFAULT 0, current_lead_id INTEGER,
      stop_requested_by TEXT, last_error TEXT NOT NULL DEFAULT '',
      created_by_id INTEGER NOT NULL REFERENCES accounts(id), created_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS qualification_jobs_running
      ON qualification_jobs(project_id) WHERE status='RUNNING';
    CREATE INDEX IF NOT EXISTS qualification_jobs_project ON qualification_jobs(project_id, id DESC);
    CREATE TABLE IF NOT EXISTS qualification_job_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES qualification_jobs(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('PENDING','DONE','FAILED','SKIPPED')),
      decision TEXT, error TEXT NOT NULL DEFAULT '', updated_at TEXT,
      UNIQUE(job_id, lead_id)
    );
    CREATE INDEX IF NOT EXISTS qualification_job_items_next
      ON qualification_job_items(job_id, status, id);
    CREATE INDEX IF NOT EXISTS qualification_job_items_lead ON qualification_job_items(lead_id);
  `);
  /*
   * attempts: how many times this lead has been started and not finished. A qualification that
   * runs past its deadline is abandoned so the slot is freed, which is a fact about that minute
   * rather than a verdict on the lead; such a lead is put back in the queue and tried once more
   * instead of being written off. The column counts those goes, so a lead that keeps timing out
   * is recorded as failed rather than retried for ever.
   */
  const has = (table: string, column: string) =>
    (
      db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>
    ).some((info) => info.name === column);
  if (!has('qualification_jobs', 'provider_reset_at'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN provider_reset_at INTEGER');
  if (!has('qualification_jobs', 'route_fingerprint'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN route_fingerprint TEXT');
  if (!has('qualification_jobs', 'pricing'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN pricing TEXT');
  if (!has('qualification_jobs', 'parent_trace_id'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN parent_trace_id TEXT');
  // Codex used to take over from agy outside bulk imports. Nothing writes these two columns now,
  // and a job that still has them set goes on with agy.
  if (!has('qualification_jobs', 'codex_since'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN codex_since TEXT');
  if (!has('qualification_jobs', 'codex_unavailable'))
    db.exec('ALTER TABLE qualification_jobs ADD COLUMN codex_unavailable INTEGER NOT NULL DEFAULT 0');
  if (!has('qualification_job_items', 'attempts'))
    db.exec('ALTER TABLE qualification_job_items ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
  // Keep claimed items PENDING so an older runner can still resume the queue.
  if (!has('qualification_job_items', 'claim_id'))
    db.exec('ALTER TABLE qualification_job_items ADD COLUMN claim_id TEXT');
  if (!has('qualification_job_items', 'worker'))
    db.exec('ALTER TABLE qualification_job_items ADD COLUMN worker TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS qualification_bridge_worker
    ON qualification_job_items(worker) WHERE worker IN ('agy','codex');
    -- A bridge with several slots names its workers agy, agy:2, agy:3. Each name holds one company
    -- across all jobs. The index above stays, so an earlier version can still open the database.
    CREATE UNIQUE INDEX IF NOT EXISTS qualification_bridge_lane
      ON qualification_job_items(worker) WHERE worker NOT IN ('serial','claude');
    CREATE INDEX IF NOT EXISTS qualification_items_unclaimed
      ON qualification_job_items(project_id,job_id,attempts,id) WHERE status='PENDING' AND claim_id IS NULL;
    CREATE INDEX IF NOT EXISTS qualification_items_claimed
      ON qualification_job_items(project_id,job_id,id) WHERE claim_id IS NOT NULL`);
}
