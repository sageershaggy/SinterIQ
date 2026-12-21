import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import { AccessChanged } from '../server/assistant/access';
import { executionGuard, toolsEnabled } from '../server/assistant/guard';
import { reserveToolRun } from '../server/assistant/limits';
import { installAssistantSchema } from '../server/assistant/schema';
import { openDatabase } from '../server/database';
import { HttpError } from '../server/validation';

const manager = { sessionHash: 'm', accountId: 1, projectId: 1, role: 'admin' } as const;
const member = { sessionHash: 'b', accountId: 2, projectId: 1, role: 'researcher' } as const;

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tool-guard-'));
  const { db } = openDatabase(dir);
  const original = process.env.ASSISTANT_TOOLS;
  delete process.env.ASSISTANT_TOOLS;
  t.after(() => {
    if (original === undefined) delete process.env.ASSISTANT_TOOLS;
    else process.env.ASSISTANT_TOOLS = original;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    INSERT INTO accounts(id,username,name,password_hash,role,created_at) VALUES
      (1,'manager','Manager','unused','admin',datetime('now')),
      (2,'member','Member','unused','researcher',datetime('now'));
    INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES
      ('m',1,'unused',${Date.now() + 60000}), ('b',2,'unused',${Date.now() + 60000});
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'One',datetime('now'),datetime('now')), (2,'Two',datetime('now'),datetime('now'));
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
      VALUES(1,2,'Manager',datetime('now'));
    INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members;
  `);
  return db;
}

function denied(check: () => unknown, code: string) {
  assert.throws(
    check,
    (e) =>
      e instanceof HttpError && e.status === 403 && 'code' in e && e.code === code && !!e.message,
  );
}

test('open guards recheck workspace, project and personal switches, including Managers', (t) => {
  const db = fixture(t);
  const check = executionGuard(db, manager, { planAccountId: 1 });
  assert.equal(check().project.id, 1);
  process.env.ASSISTANT_TOOLS = 'off';
  denied(check, 'workspace_off');
  assert.deepEqual(toolsEnabled(db, 2, 2), { ok: false, code: 'workspace_off' });
  delete process.env.ASSISTANT_TOOLS;
  db.exec('INSERT INTO assistant_tool_settings(project_id,off) VALUES(1,1)');
  denied(check, 'project_off');
  assert.deepEqual(toolsEnabled(db, 2, 1), { ok: true });
  db.exec('UPDATE assistant_tool_settings SET off=0; INSERT INTO assistant_blocked VALUES(1,1)');
  denied(check, 'person_blocked');
  assert.deepEqual(toolsEnabled(db, 2, 1), { ok: true });
  assert.equal(executionGuard(db, member)().user.id, 2);
  db.exec('DELETE FROM assistant_blocked');
  assert.equal(check().user.id, 1);
  denied(executionGuard(db, manager, { planAccountId: 2 }), 'plan_owner_mismatch');
});

test('live access is checked before tool permissions at every checkpoint', (t) => {
  const db = fixture(t);
  const check = executionGuard(db, member);
  for (const change of [
    'DELETE FROM sessions',
    'UPDATE sessions SET expires_at=0',
    'UPDATE sessions SET view_as_account_id=1',
    'UPDATE accounts SET active=0 WHERE id=2',
    "UPDATE accounts SET role='sales' WHERE id=2",
    'DELETE FROM project_members',
    'DELETE FROM assistant_members',
    "UPDATE projects SET archived_at=datetime('now') WHERE id=1",
  ]) {
    assert.equal(check().user.id, 2);
    db.exec('SAVEPOINT checkpoint');
    db.exec('INSERT INTO assistant_blocked VALUES(1,2)');
    denied(check, 'person_blocked');
    db.exec(change);
    assert.throws(check, AccessChanged, change);
    db.exec('ROLLBACK TO checkpoint; RELEASE checkpoint');
  }
});

test('conditional reservations share a cap across connections and reset at local midnight', (t) => {
  const db = fixture(t);
  const other = new Database(db.name);
  try {
    const run = {
      projectId: 1,
      accountId: 1,
      tz: 'Asia/Kolkata',
      now: Date.parse('2026-12-20T18:29:59Z'),
    };
    assert.deepEqual(reserveToolRun(db, run), { ok: true, used: 1, limit: 300 });
    db.exec('INSERT INTO assistant_tool_settings(project_id,daily_limit) VALUES(1,50)');
    for (let used = 2; used <= 50; used++)
      assert.deepEqual(reserveToolRun(used % 2 ? db : other, run), { ok: true, used, limit: 50 });
    for (const conn of [db, other])
      assert.deepEqual(reserveToolRun(conn, run), { ok: false, code: 'daily_limit', limit: 50 });
    assert.deepEqual(db.prepare('SELECT day,runs FROM assistant_tool_usage').get(), {
      day: '2026-12-20',
      runs: 50,
    });
    assert.deepEqual(reserveToolRun(db, { ...run, accountId: 2 }), {
      ok: true,
      used: 1,
      limit: 50,
    });
    assert.deepEqual(reserveToolRun(db, { ...run, projectId: 2 }), {
      ok: true,
      used: 1,
      limit: 300,
    });
    assert.deepEqual(reserveToolRun(db, { ...run, now: run.now + 1000 }), {
      ok: true,
      used: 1,
      limit: 50,
    });
    db.exec('UPDATE assistant_tool_settings SET daily_limit=51');
    assert.deepEqual(reserveToolRun(db, run), { ok: true, used: 51, limit: 51 });
  } finally {
    other.close();
  }
});

test('the previous action table upgrades twice without losing cards or constraints', (t) => {
  const db = fixture(t);
  const old = db
    .prepare("SELECT sql FROM sqlite_master WHERE name='assistant_actions'")
    .pluck()
    .get() as string;
  db.exec('DROP TABLE assistant_actions');
  db.exec(old.replace(/,'task'[^)]+/, '').replace(",'undone'", ''));
  db.exec(`
    INSERT INTO assistant_threads VALUES('thread',1,1,'admin','Title','then','then');
    INSERT INTO assistant_messages(project_id,thread_id,author,content,skill,config_key,created_at)
      VALUES(1,'thread','assistant','Answer','skill','key','then');
    INSERT INTO assistant_actions VALUES('card',1,'thread',1,1,'training','{"v":1}','done',123,'then','now');
  `);
  const card = () =>
    db.prepare("SELECT * FROM assistant_actions WHERE project_id=1 AND id='card'").get();
  const before = card();
  const change = (kind: string) =>
    db
      .prepare(
        "UPDATE assistant_actions SET kind=?,status='undone' WHERE project_id=1 AND id='card'",
      )
      .run(kind);
  assert.throws(() => change('task'), /CHECK/);
  installAssistantSchema(db);
  assert.deepEqual(card(), before);
  for (const kind of [
    'task',
    'task_done',
    'sales_take',
    'schedule_call',
    'reschedule_call',
    'booked_result',
    'company_update',
    'sequence_pause',
    'sequence_resume',
  ])
    change(kind);
  assert.throws(() => change('unknown'), /CHECK/);
  assert.throws(() => db.exec("UPDATE assistant_actions SET status='invalid'"), /CHECK/);
  const after = card();
  installAssistantSchema(db);
  assert.deepEqual(card(), after);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  db.exec("DELETE FROM assistant_threads WHERE project_id=1 AND id='thread'");
  assert.equal(card(), undefined);
});
