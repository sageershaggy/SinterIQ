import type { DB } from './database';

const hasColumn = (db: DB, table: string, column: string) =>
  (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).some(
    (c) => c.name === column,
  );

/**
 * Additive schema for campaign website form endpoints (`website_forms`) and UTM tracking
 * columns on `leads`, `lead_intake`, and `campaign_submissions`. Idempotent.
 */
export function installWebsiteFormsSchema(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS website_forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      allowed_origins_json TEXT NOT NULL DEFAULT '[]',
      daily_cap INTEGER NOT NULL DEFAULT 200 CHECK(daily_cap BETWEEN 1 AND 2000),
      active INTEGER NOT NULL DEFAULT 1,
      token_hash TEXT NOT NULL UNIQUE,
      token_enc TEXT NOT NULL,
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS website_forms_project
      ON website_forms(project_id, campaign_id, id DESC);
  `);

  const utmCols = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;

  for (const table of ['leads', 'lead_intake', 'campaign_submissions'] as const) {
    for (const col of utmCols) {
      if (!hasColumn(db, table, col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
      }
    }
  }

  for (const [col, def] of [
    ['website', "TEXT NOT NULL DEFAULT ''"],
    ['form_kind', "TEXT NOT NULL DEFAULT 'HOSTED'"],
    ['website_form_id', 'INTEGER REFERENCES website_forms(id) ON DELETE SET NULL'],
  ] as const) {
    if (!hasColumn(db, 'campaign_submissions', col)) {
      db.exec(`ALTER TABLE campaign_submissions ADD COLUMN ${col} ${def}`);
    }
  }
}
