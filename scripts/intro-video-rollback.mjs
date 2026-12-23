import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function rollback(db, dir) {
  // WAL permits readers during an exclusive transaction unless locking mode is exclusive.
  db.pragma('locking_mode = EXCLUSIVE');
  return db
    .transaction(() => {
      const tables = ['intro_videos', 'video_sender', 'video_rules'].filter((name) =>
        db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
      );
      if (!tables.length) return { tables: 0, retired: 0 };
      const snapshot = Object.fromEntries(
        tables.map((name) => [name, db.prepare('SELECT * FROM ' + name).all()]),
      );
      snapshot.reply_rules = db
        .prepare(
          'SELECT project_id,lead_id,id,rules_id,rules_version FROM lead_videos WHERE rules_version IS NOT NULL',
        )
        .all();
      writeFileSync(
        join(dir, 'intro-video-rollback-' + Date.now() + '.json'),
        JSON.stringify(snapshot),
        { flag: 'wx', mode: 0o600, flush: true },
      );
      const retired = db
        .prepare(
          "UPDATE lead_videos SET superseded_at=? WHERE video_url GLOB 'intro:*' AND superseded_at IS NULL",
        )
        .run(new Date().toISOString()).changes;
      db.exec(
        'ALTER TABLE lead_videos DROP COLUMN rules_id; ALTER TABLE lead_videos DROP COLUMN rules_version;',
      );
      for (const table of tables) db.exec('DROP TABLE ' + table);
      if (db.pragma('foreign_key_check').length) throw new Error();
      return { tables: tables.length, retired };
    })
    .exclusive();
}

let db;
try {
  if (process.argv.length !== 3 || !process.argv[2]) throw new Error();
  const dir = process.argv[2];
  db = new Database(join(dir, 'innovista.db'), { fileMustExist: true, timeout: 0 });
  console.log(JSON.stringify(rollback(db, dir)));
} catch {
  console.error('Rollback refused. Stop IMT and check the data folder before retrying.');
  process.exitCode = 1;
} finally {
  db?.close();
}
