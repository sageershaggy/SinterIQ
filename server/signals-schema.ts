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
      metadata_json TEXT NOT NULL DEFAULT '',
      workflow_status TEXT NOT NULL DEFAULT 'NEW'
        CHECK (workflow_status IN ('NEW','SHORTLISTED','PROPOSAL_SENT','INTERVIEWING','WON','DISMISSED')),
      assigned_to INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      proposal_draft TEXT NOT NULL DEFAULT '',
      UNIQUE(project_id, url)
    );
    CREATE INDEX IF NOT EXISTS signals_project_captured ON signals(project_id, captured_at DESC, id DESC);
  `);

  const columns = new Set(
    (db.prepare('PRAGMA table_info(signals)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!columns.has('metadata_json'))
    db.exec("ALTER TABLE signals ADD COLUMN metadata_json TEXT NOT NULL DEFAULT ''");
  if (!columns.has('workflow_status')) {
    db.exec(
      "ALTER TABLE signals ADD COLUMN workflow_status TEXT NOT NULL DEFAULT 'NEW' CHECK (workflow_status IN ('NEW','SHORTLISTED','PROPOSAL_SENT','INTERVIEWING','WON','DISMISSED'))",
    );
    db.exec("UPDATE signals SET workflow_status='DISMISSED' WHERE status='DISMISSED'");
  }
  if (!columns.has('assigned_to'))
    db.exec('ALTER TABLE signals ADD COLUMN assigned_to INTEGER REFERENCES accounts(id) ON DELETE SET NULL');
  if (!columns.has('proposal_draft'))
    db.exec("ALTER TABLE signals ADD COLUMN proposal_draft TEXT NOT NULL DEFAULT ''");
}
