import { now, type DB } from './database';

export function installAiUsageSchema(db: DB) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('qualification_runs') as {
    name: string;
  }[];
  if (!columns.some(({ name }) => name === 'input_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN input_tokens INTEGER');
  if (!columns.some(({ name }) => name === 'output_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN output_tokens INTEGER');
  db.exec(`
    CREATE INDEX IF NOT EXISTS runs_project_created ON qualification_runs(project_id, created_at);
    CREATE TABLE IF NOT EXISTS ai_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      feature TEXT NOT NULL,
      project_id INTEGER REFERENCES projects(id),
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      provider TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER,
      output_tokens INTEGER,
      units INTEGER NOT NULL DEFAULT 1,
      cost_micros INTEGER,
      cost_source TEXT NOT NULL DEFAULT 'none',
      actor TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_usage_project_month ON ai_usage_events(project_id, month, feature);
    CREATE INDEX IF NOT EXISTS ai_usage_lead ON ai_usage_events(project_id, lead_id);
  `);
}

export function recordAiUsage(
  db: DB,
  event: {
    feature: string;
    projectId: number | null;
    leadId?: number | null;
    provider: string;
    model: string;
    inputTokens: number | null;
    outputTokens: number | null;
    units?: number;
    actor?: string;
  },
) {
  const stamp = now();
  const month = stamp.slice(0, 7);
  db.prepare(
    `INSERT INTO ai_usage_events
      (month, feature, project_id, lead_id, provider, model, input_tokens, output_tokens, units, cost_micros, cost_source, actor, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', ?, ?)`,
  ).run(
    month,
    event.feature,
    event.projectId,
    event.leadId ?? null,
    event.provider,
    event.model,
    event.inputTokens,
    event.outputTokens,
    Math.max(1, Math.round(event.units ?? 1)),
    (event.actor || '').slice(0, 120),
    stamp,
  );
}
