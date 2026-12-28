import type { DB } from './database';

// Project deletion discovers all four tables through project_id. Snapshot the
// selection so later edits and retirement never rewrite a queued run or history.
export function installBulkImportSchema(db: DB) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS bulk_imports(
   id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
   owner_id INTEGER NOT NULL REFERENCES accounts(id), revision INTEGER NOT NULL DEFAULT 1,
   config TEXT NOT NULL, last_date TEXT, next_at INTEGER, zone TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
 );
 CREATE INDEX IF NOT EXISTS bulk_schedule ON bulk_imports(next_at) WHERE deleted=0;
 CREATE TABLE IF NOT EXISTS bulk_import_runs(
   id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
   import_id INTEGER NOT NULL REFERENCES bulk_imports(id), owner_id INTEGER NOT NULL REFERENCES accounts(id),
   config TEXT NOT NULL, pairs TEXT NOT NULL, carry_ids TEXT NOT NULL DEFAULT '[]',
   status TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0, reason TEXT, timed_out INTEGER NOT NULL DEFAULT 0,
   scheduled_at INTEGER NOT NULL, started_at INTEGER, stop_at INTEGER, finished_at INTEGER,
   history_id INTEGER UNIQUE, final_json TEXT
 );
 CREATE UNIQUE INDEX IF NOT EXISTS bulk_one_running ON bulk_import_runs(project_id)
   WHERE finished_at IS NULL AND started_at IS NOT NULL;
 CREATE INDEX IF NOT EXISTS bulk_open ON bulk_import_runs(id) WHERE finished_at IS NULL;
 CREATE INDEX IF NOT EXISTS bulk_project_history ON bulk_import_runs(project_id,history_id);
 CREATE INDEX IF NOT EXISTS bulk_history ON bulk_import_runs(project_id,import_id,id);
 CREATE INDEX IF NOT EXISTS bulk_ledger_leads ON lead_library_ledger(project_id,job_id,lead_id);
 `);
  for (const [table, fields] of [
    ['qualification_job_items', ['bulk_partner INTEGER NOT NULL DEFAULT 0']],
    [
      'lead_library_jobs',
      ['bulk_run_id INTEGER', 'bulk_pair INTEGER', 'bulk_after INTEGER NOT NULL DEFAULT 0'],
    ],
    [
      'qualification_jobs',
      [
        'bulk_run_id INTEGER',
        'workers_json TEXT',
        "task TEXT NOT NULL DEFAULT 'qualification'",
        "worker_failures TEXT NOT NULL DEFAULT '{}'",
        "worker_retry TEXT NOT NULL DEFAULT '{}'",
      ],
    ],
  ] as const) {
    for (const field of fields)
      if (
        !db
          .prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?')
          .get(table, field.split(' ')[0])
      )
        db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + field);
    if (table !== 'qualification_job_items')
      db.exec(
        `CREATE INDEX IF NOT EXISTS ${table}_bulk ON ${table}(project_id,bulk_run_id) WHERE bulk_run_id IS NOT NULL`,
      );
  }
}

export function bulkBlock(db: DB, project: number, owner: number) {
  const row = db
    .prepare(
      `SELECT p.archived_at,
 EXISTS(SELECT 1 FROM accounts WHERE id=? AND role='admin' AND active=1 AND password_set=1 AND removed_at IS NULL) AS manager,
 EXISTS(SELECT 1 FROM lead_library_config WHERE id=1) AS connected FROM projects p WHERE p.id=?`,
    )
    .get(owner, project) as
    { archived_at: string | null; manager: number; connected: number } | undefined;
  if (!row || row.archived_at) return 'Project was archived or removed.';
  if (!row.manager) return 'The Manager who saved this import no longer has access.';
  if (!row.connected) return 'The Lead Library was disconnected.';
  return '';
}

// Workspace-wide. Queued runs haven't started and can wait behind an audit.
export function bulkRunning(db: DB) {
  return !!db
    .prepare(
      "SELECT 1 FROM bulk_import_runs WHERE finished_at IS NULL AND paused=0 AND status<>'queued' LIMIT 1",
    )
    .get();
}

export function auditRunning(db: DB) {
  return !!db.prepare('SELECT 1 FROM audit_control WHERE id=1 AND running=1').get();
}

export function bulkHeld(db: DB, project: number, run: number, at: number) {
  return !db
    .prepare(
      `SELECT 1 FROM bulk_import_runs WHERE project_id=? AND id=? AND paused=0
 AND finished_at IS NULL AND (stop_at IS NULL OR stop_at>?)
 AND NOT EXISTS (SELECT 1 FROM audit_control WHERE id=1 AND running=1)`,
    )
    .get(project, run, at);
}
