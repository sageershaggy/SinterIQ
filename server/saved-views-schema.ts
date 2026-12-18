import type { DB } from './database';
export function installSavedViewsSchema(db: DB) {
  db.exec(`
CREATE INDEX IF NOT EXISTS sequence_tasks_by_lead ON sequence_tasks(project_id,lead_id,status,done_at);
CREATE TABLE IF NOT EXISTS saved_views(
 id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 page TEXT NOT NULL CHECK(page IN ('companies','pipeline','sales')),
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
 filters_json TEXT NOT NULL, columns_json TEXT NOT NULL, sort TEXT NOT NULL,
 owner_id INTEGER NOT NULL REFERENCES accounts(id), shared INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(project_id,id));
CREATE INDEX IF NOT EXISTS saved_views_page ON saved_views(project_id,page);
CREATE TABLE IF NOT EXISTS saved_view_pins(
 project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 view_id INTEGER NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id),
 PRIMARY KEY(project_id,view_id,account_id),
 FOREIGN KEY(project_id,view_id) REFERENCES saved_views(project_id,id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS monday_preferences(
 account_id INTEGER PRIMARY KEY REFERENCES accounts(id),enabled INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS monday_deliveries(
 account_id INTEGER NOT NULL REFERENCES accounts(id), week TEXT NOT NULL, status TEXT NOT NULL,
 attempted_at TEXT NOT NULL, PRIMARY KEY(account_id,week));
`);
}
