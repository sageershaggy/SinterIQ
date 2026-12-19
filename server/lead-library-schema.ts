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
  `);
}
