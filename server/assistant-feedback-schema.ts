import type { DB } from './database';

export function installAssistantFeedbackSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistant_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES assistant_messages(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      skill TEXT NOT NULL,
      rating TEXT NOT NULL CHECK(rating IN ('up','down')),
      reason TEXT CHECK(
        (rating = 'up' AND reason IS NULL) OR
        (rating = 'down' AND reason IN ('Wrong facts','Not useful','Too long','Unsafe or private','Other'))
      ),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS assistant_feedback_time
      ON assistant_feedback(updated_at);
    CREATE INDEX IF NOT EXISTS assistant_feedback_skill
      ON assistant_feedback(skill, updated_at);

    -- Internal assistant latency and failure counters. Never stores message text or user identity.
    CREATE TABLE IF NOT EXISTS assistant_turn_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      skill TEXT NOT NULL,
      duration_ms INTEGER NOT NULL CHECK(duration_ms >= 0),
      ok INTEGER NOT NULL CHECK(ok IN (0, 1)),
      error_kind TEXT CHECK(error_kind IS NULL OR error_kind IN ('timeout','provider_error')),
      trace_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assistant_turn_metrics_time
      ON assistant_turn_metrics(created_at);
    CREATE INDEX IF NOT EXISTS assistant_turn_metrics_skill
      ON assistant_turn_metrics(skill, created_at);
    CREATE INDEX IF NOT EXISTS assistant_turn_metrics_trace
      ON assistant_turn_metrics(trace_id) WHERE trace_id IS NOT NULL;

    -- Workspace-wide evaluation runs written by scripts/assistant-eval.ts.
    CREATE TABLE IF NOT EXISTS assistant_eval_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      test_version INTEGER NOT NULL CHECK(test_version > 0),
      passed INTEGER NOT NULL CHECK(passed >= 0),
      total INTEGER NOT NULL CHECK(total > 0 AND passed <= total),
      pass_threshold INTEGER NOT NULL CHECK(pass_threshold >= 0 AND pass_threshold <= total),
      ok INTEGER NOT NULL CHECK(ok IN (0, 1)),
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      config_key TEXT,
      ran_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS assistant_eval_runs_ran_at
      ON assistant_eval_runs(ran_at DESC, id DESC);
  `);
}
