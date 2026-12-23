import type { DB } from './database';
import { installVideoRulesSchema } from './video-rules';

export function installVideoSchema(db: DB) {
  installVideoRulesSchema(db);
  db.exec(`
 CREATE TABLE IF NOT EXISTS lead_videos (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 project_id INTEGER NOT NULL REFERENCES projects(id),
 lead_id INTEGER NOT NULL REFERENCES leads(id),
 brand_id INTEGER,
 script_json TEXT NOT NULL DEFAULT '[]',
 script_facts_hash TEXT NOT NULL DEFAULT '',
 script_source TEXT NOT NULL DEFAULT 'TEMPLATE' CHECK(script_source IN ('AI','TEMPLATE','PERSON')),
 video_url TEXT NOT NULL DEFAULT '', video_host TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'SCRIPT' CHECK(status IN ('SCRIPT','READY','SENT')),
 created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 sent_message_id INTEGER REFERENCES email_messages(id), sent_at TEXT, superseded_at TEXT,
 delivery_key TEXT
 );
 CREATE UNIQUE INDEX IF NOT EXISTS one_current_video ON lead_videos(project_id,lead_id) WHERE superseded_at IS NULL;
 CREATE INDEX IF NOT EXISTS lead_videos_sent ON lead_videos(project_id,sent_at);
 `);
  const columns = db.prepare("SELECT name FROM pragma_table_info('lead_videos')").pluck().all();
  if (!columns.includes('rules_id'))
    db.exec('ALTER TABLE lead_videos ADD COLUMN rules_id INTEGER REFERENCES video_rules(id)');
  if (!columns.includes('rules_version'))
    db.exec('ALTER TABLE lead_videos ADD COLUMN rules_version INTEGER');
  const seed = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)');
  seed.run(
    'video_hosts',
    JSON.stringify([
      'loom.com',
      'youtube.com',
      'youtu.be',
      'vimeo.com',
      'wistia.com',
      'drive.google.com',
    ]),
  );
  seed.run('video_min_score', '80');
}
