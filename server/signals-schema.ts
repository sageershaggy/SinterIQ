import type { DB } from './database';
import { signalSources } from '../shared/signals';

export function installSignalsSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS signals (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('${signalSources.join("','")}')),
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      posted_at TEXT,
      captured_at TEXT NOT NULL,
      text TEXT NOT NULL CHECK (length(text) <= 20000),
      company_name TEXT NOT NULL,
      company_website TEXT NOT NULL,
      matched_category TEXT,
      quote TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','ACCEPTED','DISMISSED')),
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL,
      UNIQUE(project_id, url)
    );
    CREATE INDEX IF NOT EXISTS signals_project_captured ON signals(project_id, captured_at DESC, id DESC);
  `);
}
