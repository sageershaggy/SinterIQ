import type { DB } from './database';
import { signalSources } from '../shared/signals';

export function installSignalsSchema(db: DB) {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='signals'")
    .get() as { sql: string } | undefined;

  const sourceList = signalSources.join("','");

  if (!existing) {
    db.exec(`
      CREATE TABLE signals (
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('${sourceList}')),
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
        company_edited INTEGER NOT NULL DEFAULT 0 CHECK (company_edited IN (0,1)),
        UNIQUE(project_id, url)
      );
      CREATE INDEX IF NOT EXISTS signals_project_captured ON signals(project_id, captured_at DESC, id DESC);
    `);
    return;
  }

  const columns = new Set(
    (db.prepare('PRAGMA table_info(signals)').all() as Array<{ name: string }>).map((c) => c.name),
  );

  if (!existing.sql.includes("'rss'")) {
    const metaExpr = columns.has('metadata_json') ? 'metadata_json' : "''";
    const workflowExpr = columns.has('workflow_status')
      ? 'workflow_status'
      : "CASE WHEN status='DISMISSED' THEN 'DISMISSED' ELSE 'NEW' END";
    const assignedExpr = columns.has('assigned_to') ? 'assigned_to' : 'NULL';
    const draftExpr = columns.has('proposal_draft') ? 'proposal_draft' : "''";
    const editedExpr = columns.has('company_edited') ? 'company_edited' : '0';
    const fkWasOn = Boolean(db.pragma('foreign_keys', { simple: true }));
    if (fkWasOn) db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE signals_new (
            id INTEGER PRIMARY KEY,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            source TEXT NOT NULL CHECK (source IN ('${sourceList}')),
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
            company_edited INTEGER NOT NULL DEFAULT 0 CHECK (company_edited IN (0,1)),
            UNIQUE(project_id, url)
          );
          INSERT INTO signals_new
            (id,project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,matched_category,quote,status,lead_id,created_by,metadata_json,workflow_status,assigned_to,proposal_draft,company_edited)
          SELECT
            id,project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,matched_category,quote,status,lead_id,created_by,${metaExpr},${workflowExpr},${assignedExpr},${draftExpr},${editedExpr}
          FROM signals;
          DROP TABLE signals;
          ALTER TABLE signals_new RENAME TO signals;
          CREATE INDEX IF NOT EXISTS signals_project_captured ON signals(project_id, captured_at DESC, id DESC);
        `);
      })();
    } finally {
      if (fkWasOn) db.pragma('foreign_keys = ON');
    }
    return;
  }

  if (!columns.has('metadata_json'))
    db.exec("ALTER TABLE signals ADD COLUMN metadata_json TEXT NOT NULL DEFAULT ''");
  if (!columns.has('workflow_status')) {
    db.exec(
      "ALTER TABLE signals ADD COLUMN workflow_status TEXT NOT NULL DEFAULT 'NEW' CHECK (workflow_status IN ('NEW','SHORTLISTED','PROPOSAL_SENT','INTERVIEWING','WON','DISMISSED'))",
    );
    db.exec("UPDATE signals SET workflow_status='DISMISSED' WHERE status='DISMISSED'");
  }
  if (!columns.has('assigned_to'))
    db.exec(
      'ALTER TABLE signals ADD COLUMN assigned_to INTEGER REFERENCES accounts(id) ON DELETE SET NULL',
    );
  if (!columns.has('proposal_draft'))
    db.exec("ALTER TABLE signals ADD COLUMN proposal_draft TEXT NOT NULL DEFAULT ''");
  if (!columns.has('company_edited'))
    db.exec(
      'ALTER TABLE signals ADD COLUMN company_edited INTEGER NOT NULL DEFAULT 0 CHECK (company_edited IN (0,1))',
    );
  db.exec(
    'CREATE INDEX IF NOT EXISTS signals_project_captured ON signals(project_id, captured_at DESC, id DESC);',
  );
  // Before lead deletion reset them, a deleted lead left its signal accepted with no lead.
  db.exec("UPDATE signals SET status='NEW' WHERE status='ACCEPTED' AND lead_id IS NULL");
}
