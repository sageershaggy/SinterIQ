import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { roles, type Role } from '../shared/roles';
import { createApp } from '../server/app';
import { historyFor, linksJson } from '../server/assistant/threads';
import { hash } from '../server/database';

const at = '2026-12-17T12:00:00.000Z';
const base = '/api/projects/1/assistant';

function fixture(t: TestContext, assistantBusy?: (projectId: number) => boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-threads-'));
  const { app, db } = createApp({ dataDir: dir, runJobs: false, assistantBusy });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const id of [1, 2])
    db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)').run(
      id,
      'Project ' + id,
      at,
      at,
    );
  for (const [i, role] of roles.entries()) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
       VALUES(?,?,?,?,'unused',1,?)`,
    ).run(i + 1, role, role, role, at);
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(hash(String(i + 1).repeat(64)), i + 1, role, Date.now() + 60_000);
    if (role !== 'admin')
      db.prepare(
        "INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,?,'Manager',?)",
      ).run(i + 1, at);
  }

  db.exec('INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members');
  function client(role: Role) {
    const cookie = 'innovista_session=' + String(roles.indexOf(role) + 1).repeat(64);
    return {
      get: (suffix: string) =>
        request(app)
          .get(base + suffix)
          .set('Cookie', cookie),
      remove: (url: string) =>
        request(app)
          .delete(url)
          .set('Cookie', cookie)
          .set('X-Requested-With', 'Innovista')
          .set('X-CSRF-Token', role),
    };
  }
  function thread(role: Role = 'admin', project = 1, owner = roles.indexOf(role) + 1) {
    const id = randomUUID();
    db.prepare(
      `INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
       VALUES(?,?,?,?,'Question',?,?)`,
    ).run(id, project, owner, role, at, at);
    return id;
  }
  function message(id: string, content: string, author = 'person', key = 'A', links = '[]') {
    db.prepare(
      `INSERT INTO assistant_messages(project_id,thread_id,author,content,skill,config_key,links_json,created_at)
       VALUES(1,?,?,?,'start-my-day',?,?,?)`,
    ).run(id, author, content, key, links, at);
  }
  return { app, db, client, thread, message };
}

for (const role of roles) {
  test(
    role + ' assistant routes enforce sign-in, origin, CSRF, membership and archive',
    async (t) => {
      const { app, db, client, thread, message } = fixture(t);
      const { get, remove } = client(role);
      const id = thread(role);
      message(id, 'hello');
      const detail = '/threads/' + id;
      const reads = ['/brief', '/status', '/threads', detail];
      for (const suffix of reads) {
        await request(app)
          .get(base + suffix)
          .expect(401);
        await get(suffix).set('Origin', 'https://other.example').expect(403);
        await get(suffix).expect(200);
      }
      await request(app)
        .delete(base + detail)
        .set('X-Requested-With', 'Innovista')
        .expect(401);
      await remove(base + detail)
        .set('Origin', 'https://other.example')
        .expect(403);
      await remove(base + detail)
        .unset('X-CSRF-Token')
        .expect(403);
      assert.deepEqual(
        (await get('/status')).body,
        role === 'admin' ? { ready: false, reason: 'locked' } : { ready: false },
      );
      if (role === 'admin') {
        db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
        assert.equal((await get('/brief').expect(200)).body.person.id, 2);
        for (const suffix of reads.slice(1)) await get(suffix).expect(403);
        await remove(base + detail).expect(403);
        db.exec('UPDATE sessions SET view_as_account_id=NULL WHERE account_id=1');
      }
      db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(at);
      for (const suffix of reads) await get(suffix).expect(409);
      await remove(base + detail).expect(409);
      if (role !== 'admin') {
        db.exec('DELETE FROM project_members WHERE project_id=1');
        for (const suffix of reads) await get(suffix).expect(404);
        await remove(base + detail).expect(404);
      }
      db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
      if (role !== 'admin') {
        for (const suffix of reads) await get(suffix).expect(404);
        await remove(base + detail).expect(404);
        db.exec(
          "INSERT INTO project_members SELECT 1,id,'Manager',datetime('now') FROM accounts WHERE role!='admin'",
        );
      }
      await remove(base + detail).expect(200);
      await get(detail).expect(404);
      assert.equal(
        db.prepare('SELECT count(*) FROM assistant_messages WHERE project_id=1').pluck().get(),
        0,
      );
    },
  );
}

test('even a Manager cannot read or delete another person’s or project’s thread', async (t) => {
  const { client, thread, db } = fixture(t);
  db.prepare(
    `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
     VALUES(4,'other','Other','admin','unused',1,?)`,
  ).run(at);
  const otherManager = thread('admin', 1, 4);
  const ids = roles.map((role) => thread(role));
  const elsewhere = thread('admin', 2);
  for (const [i, role] of roles.entries()) {
    const { get, remove } = client(role);
    const list = (await get('/threads').expect(200)).body.threads;
    assert.deepEqual(
      list.map((row: { id: string }) => row.id),
      [ids[i]],
    );
    for (const id of [...ids, elsewhere, otherManager]) {
      if (id === ids[i]) continue;
      await get('/threads/' + id).expect(404);
      await remove(base + '/threads/' + id).expect(404);
    }
  }
});

test('a change of role hides the old thread from its owner', async (t) => {
  const { client, thread, db } = fixture(t);
  const id = thread('researcher');
  const { get, remove } = client('researcher');
  db.exec("UPDATE accounts SET role='sales' WHERE id=2");
  assert.deepEqual((await get('/threads').expect(200)).body.threads, []);
  await get('/threads/' + id).expect(404);
  await remove(base + '/threads/' + id).expect(404);
});

test('20 threads per page even on tied dates, 50 messages in reading order', async (t) => {
  const { client, thread, message } = fixture(t);
  const { get } = client('admin');
  const ids = Array.from({ length: 21 }, () => thread())
    .sort()
    .reverse();
  const first = (await get('/threads').expect(200)).body;
  assert.equal(first.threads.length, 20);
  const rest = (await get('/threads?before=' + first.next_before).expect(200)).body;
  assert.equal(rest.next_before, null);
  assert.deepEqual(
    [...first.threads, ...rest.threads].map((row) => row.id),
    ids,
  );
  for (let i = 1; i <= 51; i++) message(ids[0], String(i));
  const url = '/threads/' + ids[0];
  const page = (await get(url).expect(200)).body;
  assert.equal(page.messages.length, 50);
  assert.equal(page.messages[0].content, '2');
  assert.equal(page.messages[49].content, '51');
  const older = (await get(url + '?before=' + page.next_before).expect(200)).body;
  assert.equal(older.messages.length, 1);
  assert.equal(older.messages[0].content, '1');
  assert.equal(older.next_before, null);
});

test('links store targets only and resolve current names only for the original company', async (t) => {
  const { client, thread, message, db } = fixture(t);
  const id = thread();
  const target = { view: 'leads' as const, company_id: 1, company_created_at: at };
  const named = { ...target, label: 'Old name', name: 'Old name' };
  const links = linksJson([named, { ...target, company_id: 2 }]);
  message(id, 'Answer', 'assistant', 'A', links);
  const stored = db
    .prepare('SELECT links_json FROM assistant_messages WHERE project_id=1 AND thread_id=?')
    .pluck()
    .get(id) as string;
  assert.deepEqual(JSON.parse(stored), [target, { ...target, company_id: 2 }]);
  for (const project of [1, 2])
    db.prepare(
      `INSERT INTO leads(id,project_id,name,name_key,created_at,updated_at)
       VALUES(?,?,'New name','new name',?,?)`,
    ).run(project, project, at, at);
  const read = async () =>
    (
      await client('admin')
        .get('/threads/' + id)
        .expect(200)
    ).body.messages[0];
  assert.deepEqual((await read()).links, [
    { label: 'New name', href: '#projects/1/leads/1/profile' },
  ]);
  db.exec("UPDATE leads SET created_at='later' WHERE project_id=1 AND id=1");
  assert.deepEqual((await read()).links, []);
});

test('history stops at a config change, masks addresses on both sides and stays in the project', (t) => {
  const { db, thread, message } = fixture(t);
  const id = thread();
  message(id, 'old A');
  message(id, 'old B', 'assistant', 'B');
  message(id, 'typed@example.org');
  message(id, 'reply@example.org', 'assistant');
  const ref = { id, project_id: 1 };
  assert.deepEqual(historyFor(db, ref, 'A', 0), [
    { role: 'user', content: '[hidden email]' },
    { role: 'assistant', content: '[redacted]', tool_calls: [] },
  ]);
  assert.deepEqual(historyFor(db, ref, 'B', 0), []);
  assert.deepEqual(historyFor(db, { id, project_id: 2 }, 'A', 0), []);
});

test('history keeps the latest 12 messages within 24,000 characters', (t) => {
  const { db, thread, message } = fixture(t);
  const ref = { id: thread(), project_id: 1 };
  for (let i = 0; i < 13; i++) message(ref.id, String(i));
  const history = historyFor(db, ref, 'A', 0);
  assert.equal(history.length, 12);
  assert.equal(history[0].content, '1');
  for (let i = 0; i < 6; i++) message(ref.id, 'a'.repeat(4000));
  assert.equal(
    historyFor(db, ref, 'A', 0)
      .map((row) => row.content)
      .join('').length,
    24_000,
  );
});

test('a busy assistant blocks deletion only in that project', async (t) => {
  const { client } = fixture(t, (id) => id === 1);
  const { remove } = client('admin');
  await remove('/api/projects/1').send({ confirm_name: 'Project 1' }).expect(409, {
    error: 'The assistant is answering in this project. Try again in a minute.',
  });
  await remove('/api/projects/2').send({ confirm_name: 'Project 2' }).expect(200);
});

test('reloading a thread returns the caller’s saved thumbs feedback per message', async (t) => {
  const { db, client, thread, message } = fixture(t);
  const id = thread('admin');
  message(id, 'How many leads?', 'person');
  message(id, 'First answer', 'assistant');
  message(id, 'Second answer', 'assistant');
  message(id, 'Unrated answer', 'assistant');
  const ids = db
    .prepare('SELECT id FROM assistant_messages WHERE thread_id=? ORDER BY id')
    .pluck()
    .all(id) as number[];
  db.prepare(
    `INSERT INTO assistant_feedback(project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
     VALUES(1,?,1,'start-my-day','up',NULL,?,?)`,
  ).run(ids[1], at, at);
  db.prepare(
    `INSERT INTO assistant_feedback(project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
     VALUES(1,?,1,'start-my-day','down','Wrong facts',?,?)`,
  ).run(ids[2], at, at);
  // Another account's rating on a message must never leak to the thread owner.
  db.prepare(
    `INSERT INTO assistant_feedback(project_id,message_id,account_id,skill,rating,reason,created_at,updated_at)
     VALUES(1,?,2,'start-my-day','up',NULL,?,?)`,
  ).run(ids[3], at, at);
  const body = (await client('admin').get('/threads/' + id).expect(200)).body;
  assert.deepEqual(
    body.messages.map((m: { feedback: unknown }) => m.feedback),
    [null, { rating: 'up', reason: null }, { rating: 'down', reason: 'Wrong facts' }, null],
  );
});
