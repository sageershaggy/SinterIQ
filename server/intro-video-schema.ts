import type { DB } from './database';

export function installIntroVideoSchema(db: DB) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS video_sender (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      facts_json TEXT NOT NULL DEFAULT '[]', reply TEXT NOT NULL DEFAULT '',
      person TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', also TEXT NOT NULL DEFAULT '',
      meeting_uae TEXT NOT NULL DEFAULT '', meeting_other TEXT NOT NULL DEFAULT '', logo_png BLOB,
      say TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS flow_kits (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'DRAFT' CHECK(state IN ('DRAFT','ASSEMBLING','READY','FAILED')),
      script_json TEXT NOT NULL, uploads_json TEXT NOT NULL DEFAULT '{}',
      file TEXT, share_hash TEXT UNIQUE, error TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(project_id,lead_id)
    );
    CREATE TABLE IF NOT EXISTS intro_videos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      brand_id INTEGER NOT NULL REFERENCES brands(id),
      display_name TEXT NOT NULL DEFAULT '', sender_hash TEXT NOT NULL DEFAULT '',
      approved_role TEXT, approved_brand TEXT,
      service TEXT NOT NULL COLLATE NOCASE,
      state TEXT NOT NULL CHECK(state IN ('WRITING','SCRIPT','QUEUED','PLANNING','RENDERING','READY','FAILED')),
      error TEXT NOT NULL DEFAULT '', angle TEXT NOT NULL DEFAULT '',
      script_json TEXT NOT NULL DEFAULT '[]', facts_json TEXT NOT NULL,
      script_source TEXT NOT NULL DEFAULT 'AI' CHECK(script_source IN ('AI','PERSON')),
      rules_id INTEGER REFERENCES video_rules(id), rules_version INTEGER,
      script_approved_by INTEGER, script_approved_at TEXT,
      board_json TEXT, problems_json TEXT NOT NULL DEFAULT '[]',
      file TEXT, seconds REAL, bytes INTEGER,
      share_hash TEXT UNIQUE, share_on INTEGER NOT NULL DEFAULT 0, share_encrypted TEXT,
      revision INTEGER NOT NULL DEFAULT 1, created_by INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(project_id,lead_id,service)
    );
    CREATE INDEX IF NOT EXISTS intro_video_queue ON intro_videos(state,updated_at,id);
  `);
}
