import type { DB } from './database';

export function installExportSchema(db: DB) {
  db.exec(`CREATE TABLE IF NOT EXISTS workspace_exports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requested_by_id INTEGER NOT NULL REFERENCES accounts(id),
    requested_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('RUNNING','READY','FAILED','EXPIRED')),
    file_name TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, ready_at TEXT, expires_at TEXT, downloaded_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS single_workspace_export ON workspace_exports(status)
    WHERE status='RUNNING';`);
}
