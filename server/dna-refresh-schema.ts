import type { DB } from './database';
import { addFundingColumn } from './ai-usage-schema';

/**
 * Additive, idempotent schema for Task 3.5: Scheduled DNA refresh & "What changed".
 *
 * - Every table carries `project_id INTEGER NOT NULL REFERENCES projects(id)` so
 *   `server/project-delete.ts` removes every project row automatically.
 * - No foreign key points at rebuilt tables (`call_logs`, `funnel_enrollments`,
 *   `signals`, `signal_queries`).
 * - `company_page_snapshots` stores ONLY sentence hashes and a normalised content hash —
 *   never raw page text (a page can name people; contacts require a cited quote).
 * - Owner decision (13 Dec 2026): `dna_refresh_runs` records `requalify_suggested`
 *   (suggestion to the owner) and deliberately has no automatic requalification queue.
 */
export function installDnaRefreshSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_page_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      category TEXT NOT NULL,
      sentence_hashes TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      UNIQUE(project_id, lead_id, url)
    );
    CREATE INDEX IF NOT EXISTS company_page_snapshots_lead
      ON company_page_snapshots(project_id, lead_id);

    CREATE TABLE IF NOT EXISTS dna_refresh_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      trigger TEXT NOT NULL CHECK(trigger IN ('SCHEDULE','MANUAL')),
      band TEXT NOT NULL CHECK(band IN ('WEEKLY','MONTHLY','MANUAL')),
      status TEXT NOT NULL CHECK(status IN ('RUNNING','BASELINE','NO_CHANGE','CHANGED','SKIPPED','FAILED')),
      skip_reason TEXT NOT NULL DEFAULT '',
      pages_read INTEGER NOT NULL DEFAULT 0,
      pages_changed INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      material INTEGER NOT NULL DEFAULT 0,
      requalify_suggested INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      created_by TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS dna_refresh_one_running
      ON dna_refresh_runs(project_id, lead_id) WHERE status='RUNNING';
    CREATE INDEX IF NOT EXISTS dna_refresh_lead
      ON dna_refresh_runs(project_id, lead_id, id DESC);
    CREATE INDEX IF NOT EXISTS dna_refresh_started
      ON dna_refresh_runs(started_at);

    CREATE TABLE IF NOT EXISTS company_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      refresh_id INTEGER REFERENCES dna_refresh_runs(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK(kind IN ('PAGE','REDESIGN','SCORE')),
      text TEXT NOT NULL,
      quote TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      detected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS company_changes_lead
      ON company_changes(project_id, lead_id, id DESC);
    CREATE INDEX IF NOT EXISTS company_changes_recent
      ON company_changes(project_id, detected_at DESC);
  `);

  addFundingColumn(db, 'dna_refresh_runs');
  const runCols = db.prepare("SELECT name FROM pragma_table_info('dna_refresh_runs')").all() as Array<{
    name: string;
  }>;
  if (!runCols.some((c) => c.name === 'reserved_tokens')) {
    db.exec('ALTER TABLE dna_refresh_runs ADD COLUMN reserved_tokens INTEGER NOT NULL DEFAULT 0');
  }
}
