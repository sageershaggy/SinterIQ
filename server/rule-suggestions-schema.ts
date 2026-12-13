import type { DB } from './database';

/**
 * Schema for rule suggestions derived from company outcomes (Won vs Lost, Replied vs Not a fit).
 * Proposals only: never modifies projects.rubric_json or any qualification result.
 * Stores company ids and counts only — no company names and no contact data.
 * Enum columns (kind, basis, status) are validated by the API rather than CHECK constraints.
 */
export function installRuleSuggestionsSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rule_suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      kind TEXT NOT NULL,
      basis TEXT NOT NULL,
      feature_key TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      with_positive INTEGER NOT NULL,
      total_positive INTEGER NOT NULL,
      with_negative INTEGER NOT NULL,
      total_negative INTEGER NOT NULL,
      lead_ids_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      project_revision INTEGER NOT NULL,
      computed_at TEXT NOT NULL,
      decided_by TEXT,
      decided_at TEXT,
      approved_revision INTEGER,
      dismissed_total INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS rule_suggestions_one_pending
      ON rule_suggestions(project_id, basis, kind, feature_key) WHERE status = 'PENDING';
    CREATE INDEX IF NOT EXISTS rule_suggestions_project
      ON rule_suggestions(project_id, status);
    CREATE TABLE IF NOT EXISTS training_version_rules (
      project_id INTEGER NOT NULL REFERENCES projects(id),
      version INTEGER NOT NULL,
      suggestion_id INTEGER NOT NULL REFERENCES rule_suggestions(id),
      kind TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      PRIMARY KEY (project_id, version, suggestion_id)
    );
    CREATE INDEX IF NOT EXISTS training_version_rules_suggestion
      ON training_version_rules(project_id, suggestion_id);
  `);
}
