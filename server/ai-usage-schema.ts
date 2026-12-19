import type { DB } from './database';

export function installAiUsageSchema(db: DB) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('qualification_runs') as {
    name: string;
  }[];
  if (!columns.some(({ name }) => name === 'input_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN input_tokens INTEGER');
  if (!columns.some(({ name }) => name === 'output_tokens'))
    db.exec('ALTER TABLE qualification_runs ADD COLUMN output_tokens INTEGER');
  db.exec(
    'CREATE INDEX IF NOT EXISTS runs_project_created ON qualification_runs(project_id, created_at)',
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS runs_month_price ON qualification_runs(substr(created_at,1,7), model, input_tokens, output_tokens)',
  );
}
