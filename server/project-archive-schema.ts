import type { DB } from './database';

export function installProjectArchiveSchema(db: DB) {
  const columns = db.prepare("SELECT name FROM pragma_table_info('projects')").all() as Array<{
    name: string;
  }>;
  if (!columns.some((c) => c.name === 'archived_at')) {
    db.exec('ALTER TABLE projects ADD COLUMN archived_at TEXT');
  }
  if (!columns.some((c) => c.name === 'archived_by')) {
    db.exec("ALTER TABLE projects ADD COLUMN archived_by TEXT NOT NULL DEFAULT ''");
  }
}
