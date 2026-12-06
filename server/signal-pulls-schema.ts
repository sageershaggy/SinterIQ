import type { DB } from './database';

export function installSignalPullsSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS signal_queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('hn','greenhouse','lever','ashby','web')),
      query TEXT NOT NULL,
      board_token TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
      last_run_at TEXT,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS signal_queries_by_project ON signal_queries(project_id, source, id);
    CREATE TABLE IF NOT EXISTS signal_pull_windows (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      last_run_at TEXT NOT NULL,
      PRIMARY KEY (project_id, source)
    );
  `);
}
