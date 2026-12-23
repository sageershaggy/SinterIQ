import type { DB } from './database';
export function installCompanyImageSchema(db: DB) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('email_files') WHERE name='generated'").get())
    db.exec('ALTER TABLE email_files ADD COLUMN generated INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS company_images(
 id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL REFERENCES projects(id),
 lead_id INTEGER NOT NULL REFERENCES leads(id), file_id INTEGER NOT NULL REFERENCES email_files(id),
 brand_id INTEGER,template TEXT NOT NULL CHECK(template IN ('conversation','grid','timeline')),
 facts_json TEXT NOT NULL,facts_hash TEXT NOT NULL,lead_revision INTEGER NOT NULL,
 created_by TEXT NOT NULL, created_at TEXT NOT NULL,superseded_at TEXT);
 CREATE INDEX IF NOT EXISTS company_images_lead ON company_images(project_id,lead_id,id DESC);
 CREATE UNIQUE INDEX IF NOT EXISTS company_images_file ON company_images(file_id);`);
  // Which logo the image shows. Kept out of facts_json, so images made before logos stay valid.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('company_images') WHERE name='company_logo'").get())
    db.exec("ALTER TABLE company_images ADD COLUMN company_logo TEXT NOT NULL DEFAULT ''");
  db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES('image_template_map',?)").run(
    JSON.stringify({
      partner: 'grid',
      'lead engine': 'grid',
      delivery: 'timeline',
      capacity: 'timeline',
    }),
  );
}
