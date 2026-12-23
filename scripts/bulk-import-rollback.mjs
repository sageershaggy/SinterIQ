import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function rollback(db, dir) {
  // In WAL mode BEGIN EXCLUSIVE alone still permits other connections.
  // Request exclusive locking before the first read of the database.
  db.pragma('locking_mode = EXCLUSIVE');
  return db
    .transaction(() => {
      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table'
      AND name IN ('bulk_imports','bulk_import_runs')`,
        )
        .all();
      if (!tables.length) return { imports: 0, runs: 0, checks: 0, library: 0 };
      const at = new Date().toISOString();
      const checks = db
        .prepare(
          `UPDATE qualification_jobs SET status='STOPPED',
      current_lead_id=NULL,last_error='Bulk import rollback.',finished_at=?,updated_at=?
      WHERE bulk_run_id IS NOT NULL AND status='RUNNING'`,
        )
        .run(at, at).changes;
      db.exec(`UPDATE qualification_job_items AS i SET claim_id=NULL,worker=NULL
      WHERE claim_id IS NOT NULL AND EXISTS (SELECT 1 FROM qualification_jobs j
        WHERE j.project_id=i.project_id AND j.id=i.job_id AND j.bulk_run_id IS NOT NULL)`);
      const library = db
        .prepare(
          `UPDATE lead_library_jobs SET status='CANCELLED',
      last_error='Bulk import rollback.',finished_at=?,updated_at=?
      WHERE bulk_run_id IS NOT NULL AND status IN ('FINDING','READY','ADDING')`,
        )
        .run(at, at).changes;
      const bulk_imports = db.prepare('SELECT * FROM bulk_imports').all();
      const bulk_import_runs = db.prepare('SELECT * FROM bulk_import_runs').all();
      writeFileSync(
        join(dir, 'bulk-import-rollback-' + Date.now() + '.json'),
        JSON.stringify({ bulk_imports, bulk_import_runs }),
        { flag: 'wx', mode: 0o600, flush: true },
      );
      db.exec(`DELETE FROM meta WHERE key GLOB 'bulk-request:*';
      DROP TABLE bulk_import_runs;
      DROP TABLE bulk_imports;`);
      return { imports: bulk_imports.length, runs: bulk_import_runs.length, checks, library };
    })
    .exclusive();
}

let db;
try {
  if (process.argv.length !== 3 || !process.argv[2]) throw new Error();
  const dir = process.argv[2];
  db = new Database(join(dir, 'innovista.db'), { fileMustExist: true, timeout: 0 });
  console.log(JSON.stringify(rollback(db, dir)));
} catch {
  console.error('Rollback refused. Stop IMT and check the data folder before retrying.');
  process.exitCode = 1;
} finally {
  db?.close();
}
