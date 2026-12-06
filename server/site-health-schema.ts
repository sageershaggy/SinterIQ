import type { DB } from './database';

export function installSiteHealthSchema(db: DB) {
  const column = db
    .prepare("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'weak_site_opportunity'")
    .get();
  if (!column)
    db.exec('ALTER TABLE projects ADD COLUMN weak_site_opportunity INTEGER NOT NULL DEFAULT 0');
}
