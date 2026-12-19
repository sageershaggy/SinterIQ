import type { DB } from './database';

export function installLeadLibrarySchema(db: DB) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS leads_active_website ON leads(website_key,project_id)
      WHERE archived_at IS NULL;
    CREATE TABLE IF NOT EXISTS contact_find_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'QUEUED'
        CHECK(status IN ('QUEUED','READING','FOUND','NOT_FOUND','NEEDS_AI','FAILED')),
      reason TEXT NOT NULL DEFAULT '', pages_read INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0, found_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS contact_find_active ON contact_find_tasks(project_id,lead_id)
      WHERE status IN ('QUEUED','READING');
    CREATE INDEX IF NOT EXISTS contact_find_queue ON contact_find_tasks(status,id);
    CREATE UNIQUE INDEX IF NOT EXISTS contact_find_source_key ON contact_find_tasks(project_id,lead_id,id);
    -- Retain the throttle after deletion, never a second copy of the contact values.
    CREATE TABLE IF NOT EXISTS contact_find_sites (
      domain TEXT PRIMARY KEY, started_at INTEGER NOT NULL,
      source_project INTEGER, source_lead INTEGER, task_id INTEGER,
      FOREIGN KEY(source_project,source_lead,task_id)
        REFERENCES contact_find_tasks(project_id,lead_id,id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS contact_find_started ON contact_find_sites(started_at);
    CREATE INDEX IF NOT EXISTS contact_find_source ON contact_find_sites(task_id);
    -- Enqueue in the Add transaction so a failed chunk leaves no work behind.
    CREATE TRIGGER IF NOT EXISTS contact_find_added AFTER INSERT ON leads
      WHEN NEW.contact_status='FINDING' BEGIN
      INSERT INTO contact_find_tasks(project_id,lead_id) VALUES(NEW.project_id,NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS contact_find_requested AFTER UPDATE OF contact_status ON leads
      WHEN NEW.contact_status='FINDING' AND OLD.contact_status<>'FINDING' BEGIN
      INSERT INTO contact_find_tasks(project_id,lead_id) VALUES(NEW.project_id,NEW.id);
    END;
    -- Changing domains invalidates an in-flight result and its cache reference.
    CREATE TRIGGER IF NOT EXISTS contact_find_cancelled AFTER UPDATE OF contact_status,website_key ON leads
      WHEN OLD.contact_status='FINDING' AND
        (NEW.contact_status<>'FINDING' OR OLD.website_key<>NEW.website_key) BEGIN
      DELETE FROM contact_find_tasks WHERE project_id=NEW.project_id AND lead_id=NEW.id
        AND status IN ('QUEUED','READING');
      INSERT INTO contact_find_tasks(project_id,lead_id)
        SELECT NEW.project_id,NEW.id WHERE NEW.contact_status='FINDING';
    END;
    INSERT INTO contact_find_tasks(project_id,lead_id)
      SELECT project_id,id FROM leads l WHERE contact_status='FINDING'
      AND NOT EXISTS (SELECT 1 FROM contact_find_tasks t WHERE t.project_id=l.project_id
        AND t.lead_id=l.id AND t.status IN ('QUEUED','READING'));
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
