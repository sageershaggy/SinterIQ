import type { DB } from './database';

export function installProjectBrandingSchema(db: DB) {
  const columns = new Set(
    db.prepare("SELECT name FROM pragma_table_info('projects')").pluck().all(),
  );
  for (const [name, definition] of Object.entries({
    brand_colour: 'TEXT',
    logo: 'BLOB',
    logo_type: 'TEXT',
    logo_updated_at: "TEXT NOT NULL DEFAULT ''",
    show_stripe: 'INTEGER NOT NULL DEFAULT 1',
  })) {
    if (!columns.has(name)) db.exec(`ALTER TABLE projects ADD COLUMN ${name} ${definition}`);
  }
}
