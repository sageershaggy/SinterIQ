import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installAssistantSchema } from '../server/assistant/schema';
import { openDatabase, type DB } from '../server/database';
import { omittedTables } from '../server/export-projections';
import { assertExportCoverage, exportedTables } from '../server/workspace-export';

const at = '2026-12-17T12:00:00.000Z';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-schema-'));
  let { db } = openDatabase(dir);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare(
    `INSERT INTO accounts(id,username,name,password_hash,role,created_at)
    VALUES(1,'owner','Owner','','admin',?)`,
  ).run(at);
  const project = db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)');
  project.run(1, 'First', at, at);
  project.run(2, 'Second', at, at);
  return {
    db,
    reopen() {
      db.close();
      db = openDatabase(dir).db;
      return db;
    },
  };
}

function thread(db: DB, project: number) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
    VALUES(?,?,1,'admin','My day',?,?)`,
  ).run(id, project, at, at);
  return id;
}

function message(db: DB, project: number, id: string, author = 'person') {
  db.prepare(
    `INSERT INTO assistant_messages
    (project_id,thread_id,author,content,skill,config_key,tools_json,links_json,created_at)
    VALUES(?,?,?,'My day','start-my-day','config','[]','[]',?)`,
  ).run(project, id, author, at);
}

test('opening a pre-assistant database twice adds storage and preserves the conversation', (t) => {
  const { db, reopen } = fixture(t);
  db.exec(`DROP TABLE IF EXISTS assistant_messages;
    DROP TABLE IF EXISTS assistant_threads;
    DROP TABLE IF EXISTS assistant_budget;`);
  const upgraded = reopen();
  const id = thread(upgraded, 1);
  message(upgraded, 1, id);
  const again = reopen();
  assert.deepEqual(
    again
      .prepare(
        `SELECT t.title,m.content FROM assistant_threads t JOIN assistant_messages m
      ON m.project_id=t.project_id AND m.thread_id=t.id
      WHERE t.project_id=1 AND t.account_id=1 AND t.id=?`,
      )
      .get(id),
    { title: 'My day', content: 'My day' },
  );
});

test('a message needs a thread in its own project and a known author', (t) => {
  const { db } = fixture(t);
  const id = thread(db, 1);
  assert.throws(() => message(db, 2, id), /FOREIGN KEY/);
  assert.throws(() => message(db, 1, id, 'system'), /CHECK/);
  message(db, 1, id, 'assistant');
});

test('deleting a project removes only its conversations and keeps the workspace budget', (t) => {
  const { db } = fixture(t);
  for (const project of [1, 2]) message(db, project, thread(db, project));
  db.prepare(
    `INSERT INTO assistant_budget(id,month,reserved,created_at) VALUES(?,'2026-12',30,?)`,
  ).run(randomUUID(), at);
  db.prepare('DELETE FROM projects WHERE id=?').run(1);
  const threads = db
    .prepare('SELECT COUNT(*) FROM assistant_threads WHERE project_id=? AND account_id=1')
    .pluck();
  const messages = db.prepare('SELECT COUNT(*) FROM assistant_messages WHERE project_id=?').pluck();
  assert.equal(threads.get(1), 0);
  assert.equal(messages.get(1), 0);
  assert.equal(threads.get(2), 1);
  assert.equal(messages.get(2), 1);
  assert.equal(db.prepare('SELECT reserved FROM assistant_budget').pluck().get(), 30);
});

test('workspace exports cover the schema but omit private conversations and counters', (t) => {
  const { db } = fixture(t);
  assertExportCoverage(db);
  for (const name of ['assistant_threads', 'assistant_messages', 'assistant_budget']) {
    assert.ok(omittedTables[name]);
    assert.equal(Object.hasOwn(exportedTables, name), false);
  }
});

test('the assignment-only upgrade preserves cards, children, indexes and triggers twice', (t) => {
  const { db, reopen } = fixture(t);
  const sql = db
    .prepare("SELECT sql FROM sqlite_master WHERE name='assistant_actions'")
    .pluck()
    .get() as string;
  db.exec('DROP TABLE assistant_actions');
  db.exec(
    sql
      .replace(/kind IN \([^)]+\)/, "kind IN ('sales','bda')")
      .replace(/status IN \([^)]+\)/, "status IN ('waiting','done','cancelled')"),
  );
  const id = thread(db, 1);
  message(db, 1, id, 'assistant');
  db.prepare(
    "INSERT INTO assistant_actions(id,project_id,thread_id,message_id,account_id,kind,plan_json,status,expires_at,created_at) VALUES('existing',1,?,1,1,'bda','{}','waiting',123,?)",
  ).run(id, at);
  db.exec(`
    CREATE TABLE action_children (
      action_id TEXT PRIMARY KEY REFERENCES assistant_actions(id) ON DELETE CASCADE,
      changes INTEGER NOT NULL
    );
    INSERT INTO action_children VALUES('existing',0);
    CREATE INDEX custom_action_kind ON assistant_actions(project_id,kind);
    CREATE TRIGGER custom_action_update AFTER UPDATE ON assistant_actions BEGIN
      UPDATE action_children SET changes=changes+1 WHERE action_id=NEW.id;
    END;
  `);
  const objects = (db: DB) =>
    db
      .prepare(
        `SELECT name,sql FROM sqlite_master WHERE tbl_name='assistant_actions'
      AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name`,
      )
      .all();
  const originalObjects = objects(db);
  const upgraded = reopen();
  assert.deepEqual(objects(upgraded), originalObjects);
  assert.deepEqual(upgraded.prepare('SELECT * FROM action_children').all(), [
    { action_id: 'existing', changes: 0 },
  ]);
  assert.equal(
    upgraded
      .prepare("SELECT kind FROM assistant_actions WHERE project_id=1 AND id='existing'")
      .pluck()
      .get(),
    'bda',
  );
  const update = upgraded.prepare(
    "UPDATE assistant_actions SET kind=?, status=? WHERE project_id=1 AND id='existing'",
  );
  update.run('handoff', 'waiting');
  update.run('training', 'waiting');
  update.run('find_companies', 'failed');
  update.run('fill_details', 'processing');
  const again = reopen();
  assert.deepEqual(objects(again), originalObjects);
  assert.deepEqual(again.prepare('SELECT * FROM action_children').all(), [
    { action_id: 'existing', changes: 4 },
  ]);
  assert.deepEqual(
    again
      .prepare("SELECT kind,status FROM assistant_actions WHERE project_id=1 AND id='existing'")
      .get(),
    { kind: 'fill_details', status: 'processing' },
  );
  assert.deepEqual(again.pragma('foreign_key_check'), []);
  again.exec("DELETE FROM assistant_actions WHERE project_id=1 AND id='existing'");
  assert.deepEqual(again.prepare('SELECT * FROM action_children').all(), []);
});

test('a new foreign key violation rolls back the action rebuild and restores SQLite settings', (t) => {
  const { db } = fixture(t);
  // Simulate a legacy table that did not enforce the thread reference.
  db.exec(`
    CREATE TABLE old_actions AS SELECT * FROM assistant_actions;
    DROP TABLE assistant_actions;
    ALTER TABLE old_actions RENAME TO assistant_actions;
    INSERT INTO assistant_actions VALUES('orphan',1,'missing',1,1,'bda','{}','waiting',123,'then',NULL);
  `);
  const schema = () =>
    db.prepare("SELECT sql FROM sqlite_master WHERE name='assistant_actions'").pluck().get();
  const original = schema();
  assert.throws(() => installAssistantSchema(db), /foreign key validation/);
  assert.equal(schema(), original);
  assert.deepEqual(db.prepare('SELECT id FROM assistant_actions WHERE project_id=1').all(), [
    { id: 'orphan' },
  ]);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
  assert.equal(db.pragma('legacy_alter_table', { simple: true }), 0);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});
