import type { DB } from './database';

export function addFundingColumn(
  db: DB,
  table: 'qualification_runs' | 'ai_usage_events' | 'dna_refresh_runs',
) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='funding'").get(table))
    db.exec(`ALTER TABLE ${table} ADD COLUMN funding TEXT NOT NULL DEFAULT 'workspace'
      CHECK(funding IN ('workspace','project','agy'))`);
}

export function installAiUsageSchema(db: DB) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('qualification_runs') as {
    name: string;
  }[];
  if (!columns.some(({ name }) => name === 'input_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN input_tokens INTEGER');
  if (!columns.some(({ name }) => name === 'output_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN output_tokens INTEGER');
  addFundingColumn(db, 'qualification_runs');
  // These hold every column the cost figures read. Without them each row's large result and evidence
  // texts are read too, which froze the app for a minute once there were 75,000 runs.
  db.exec(`CREATE INDEX IF NOT EXISTS runs_month_usage ON qualification_runs(
    substr(created_at,1,7), funding, project_id, model, input_tokens, output_tokens);
    CREATE INDEX IF NOT EXISTS runs_project_usage ON qualification_runs(
    project_id, created_at, input_tokens, output_tokens, funding, model);
    DROP INDEX IF EXISTS runs_project_created;
    DROP INDEX IF EXISTS runs_month_price;`);
}
