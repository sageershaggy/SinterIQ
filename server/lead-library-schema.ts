import type { DB } from './database';

export function installLeadLibrarySchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lead_library_config (
      id INTEGER PRIMARY KEY CHECK(id=1),
      drive_folder_id TEXT NOT NULL, service_account_email TEXT NOT NULL,
      key_secret TEXT NOT NULL, connected_at TEXT NOT NULL, connected_by TEXT NOT NULL,
      last_refresh_at TEXT, last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS lead_library_files (
      id INTEGER PRIMARY KEY, drive_file_id TEXT NOT NULL UNIQUE,
      service TEXT NOT NULL, file_name TEXT NOT NULL, country TEXT NOT NULL,
      has_contact INTEGER NOT NULL, part INTEGER, rows INTEGER NOT NULL,
      bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, counts_json TEXT NOT NULL,
      drive_modified_at TEXT NOT NULL, UNIQUE(service, file_name)
    );
    CREATE TABLE IF NOT EXISTS lead_library_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
      started_by INTEGER NOT NULL REFERENCES accounts(id),
      status TEXT NOT NULL CHECK(status IN ('FINDING','READY','ADDING','DONE','FAILED','CANCELLED','EXPIRED')),
      filters_json TEXT NOT NULL, target INTEGER NOT NULL, include_overlaps INTEGER NOT NULL,
      offsets_json TEXT NOT NULL DEFAULT '[]', files_read INTEGER NOT NULL DEFAULT 0,
      scanned INTEGER NOT NULL DEFAULT 0, matched INTEGER NOT NULL DEFAULT 0,
      already_in_project INTEGER NOT NULL DEFAULT 0, deleted_before INTEGER NOT NULL DEFAULT 0,
      in_other_projects INTEGER NOT NULL DEFAULT 0, blocked_contacts INTEGER NOT NULL DEFAULT 0,
      added INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
      ambiguous INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
      fresh INTEGER NOT NULL DEFAULT 0, overlaps INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      ready_at TEXT, finished_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS lead_library_active_project ON lead_library_jobs(project_id)
      WHERE status IN ('FINDING','READY','ADDING');
    CREATE UNIQUE INDEX IF NOT EXISTS lead_library_active_person ON lead_library_jobs(started_by)
      WHERE status IN ('FINDING','READY','ADDING');
    CREATE TABLE IF NOT EXISTS lead_library_candidates (
      job_id INTEGER NOT NULL REFERENCES lead_library_jobs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, company_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('fresh','overlap')),
      overlap_project_ids TEXT NOT NULL, row_json TEXT NOT NULL,
      drive_file_id TEXT NOT NULL, byte_offset INTEGER NOT NULL, rows_read INTEGER NOT NULL,
      PRIMARY KEY(job_id,seq), UNIQUE(job_id,company_id)
    );
    CREATE TRIGGER IF NOT EXISTS lead_library_clear_candidates AFTER UPDATE OF status ON lead_library_jobs
      WHEN NEW.status IN ('DONE','FAILED','CANCELLED','EXPIRED')
      BEGIN DELETE FROM lead_library_candidates WHERE job_id=NEW.id; END;
    CREATE TABLE IF NOT EXISTS lead_library_ledger (
      project_id INTEGER NOT NULL REFERENCES projects(id), company_id TEXT NOT NULL,
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      job_id INTEGER NOT NULL REFERENCES lead_library_jobs(id), added_at TEXT NOT NULL,
      PRIMARY KEY(project_id,company_id)
    );
    CREATE INDEX IF NOT EXISTS lead_library_company ON lead_library_ledger(company_id);
    CREATE INDEX IF NOT EXISTS lead_library_lead ON lead_library_ledger(lead_id);
    CREATE TABLE IF NOT EXISTS lead_library_usage (
      account_id INTEGER NOT NULL REFERENCES accounts(id), day TEXT NOT NULL,
      companies_added INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account_id,day)
    );
    CREATE TABLE IF NOT EXISTS lead_library_cursors (
      project_id INTEGER NOT NULL REFERENCES projects(id), service TEXT NOT NULL,
      drive_file_id TEXT NOT NULL, filter_sig TEXT NOT NULL, byte_offset INTEGER NOT NULL,
      rows_read INTEGER NOT NULL, drive_modified_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(project_id,service,drive_file_id,filter_sig)
    );
  `);
}
