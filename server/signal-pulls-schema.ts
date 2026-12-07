import type { DB } from './database';

export function installSignalPullsSchema(db: DB) {
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='signal_queries'")
    .get() as { sql: string } | undefined;

  if (!existing) {
    db.exec(`
      CREATE TABLE signal_queries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source TEXT NOT NULL CHECK (source IN ('hn','greenhouse','lever','ashby','rss','web','upwork')),
        query TEXT NOT NULL,
        board_token TEXT NOT NULL,
        feed_url TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
        interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440),
        filters_json TEXT NOT NULL DEFAULT '{}',
        last_run_at TEXT,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS signal_queries_by_project ON signal_queries(project_id, source, id);
    `);
  } else {
    const cols = new Set(
      (db.prepare('PRAGMA table_info(signal_queries)').all() as Array<{ name: string }>).map(
        (c) => c.name,
      ),
    );
    if (!existing.sql.includes("'upwork'") || !existing.sql.includes("'rss'")) {
      const feedExpr = cols.has('feed_url') ? 'feed_url' : "''";
      const intervalExpr = cols.has('interval_minutes') ? 'interval_minutes' : '1440';
      const filtersExpr = cols.has('filters_json') ? 'filters_json' : "'{}'";
      db.transaction(() => {
        db.exec(`
          CREATE TABLE signal_queries_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            source TEXT NOT NULL CHECK (source IN ('hn','greenhouse','lever','ashby','rss','web','upwork')),
            query TEXT NOT NULL,
            board_token TEXT NOT NULL,
            feed_url TEXT NOT NULL DEFAULT '',
            enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
            interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440),
            filters_json TEXT NOT NULL DEFAULT '{}',
            last_run_at TEXT,
            last_error TEXT
          );
          INSERT INTO signal_queries_new
            (id,project_id,source,query,board_token,feed_url,enabled,interval_minutes,filters_json,last_run_at,last_error)
          SELECT id,project_id,source,query,board_token,${feedExpr},enabled,${intervalExpr},${filtersExpr},last_run_at,last_error
          FROM signal_queries;
          DROP TABLE signal_queries;
          ALTER TABLE signal_queries_new RENAME TO signal_queries;
          CREATE INDEX IF NOT EXISTS signal_queries_by_project ON signal_queries(project_id, source, id);
        `);
      })();
    } else {
      if (!cols.has('feed_url'))
        db.exec("ALTER TABLE signal_queries ADD COLUMN feed_url TEXT NOT NULL DEFAULT ''");
      if (!cols.has('interval_minutes'))
        db.exec(
          'ALTER TABLE signal_queries ADD COLUMN interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440)',
        );
      if (!cols.has('filters_json'))
        db.exec("ALTER TABLE signal_queries ADD COLUMN filters_json TEXT NOT NULL DEFAULT '{}'");
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS signal_pull_windows (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      last_run_at TEXT NOT NULL,
      PRIMARY KEY (project_id, source)
    );
  `);
}
