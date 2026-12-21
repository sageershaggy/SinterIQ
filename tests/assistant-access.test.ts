import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { passwordHash } from '../server/auth';

const url = '/api/projects/1/assistant/brief';
const at = '2026-12-16T22:00:00Z';

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-brief-access-'));
  let calls = 0;
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    clock: () => Date.parse(at),
    generate: async () => {
      calls++;
      throw new Error('Unexpected AI call');
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(calls, 0);
  });
  const password = 'Disposable-access-2026';
  const hash = await passwordHash(password);
  for (const [i, role] of ['admin', 'researcher', 'sales'].entries()) {
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,?,1,?)`,
    ).run(i + 1, role, role, role, hash, at);
  }
  db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,?,?,?)').run(
    'Project',
    at,
    at,
  );
  db.prepare(
    `INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at)
    SELECT 1,id,'Manager',? FROM accounts WHERE role <> 'admin'`,
  ).run(at);
  db.exec('INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members');
  async function login(username: string) {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password })
      .expect(200);
    return {
      brief: (query = '') => agent.get(url + query).set('X-Requested-With', 'Innovista'),
      viewAs: (account_id: number) =>
        agent
          .post('/api/admin/view-as')
          .set('X-Requested-With', 'Innovista')
          .set('X-CSRF-Token', res.body.csrf_token)
          .send({ account_id })
          .expect(200),
    };
  }
  return { app, db, login };
}

test('brief checks sign-in, membership, archive and person in order for BDA and Sales', async (t) => {
  const { app, db, login } = await fixture(t);
  await request(app).get(url).set('X-Requested-With', 'Innovista').expect(401);
  const bda = await login('researcher');
  const sales = await login('sales');
  const own = await sales.brief().expect(200);
  assert.equal(own.body.person.role, 'sales');
  for (const user of [bda, sales]) await user.brief('?person=1').expect(403);
  db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(at);
  for (const user of [bda, sales]) await user.brief('?person=1').expect(409);
  db.exec('DELETE FROM project_members WHERE project_id=1');
  for (const user of [bda, sales]) await user.brief().expect(404);
  db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
  for (const user of [bda, sales]) await user.brief().expect(404);
});

test('Manager gets the BDA counts by person and in View as, without calling AI', async (t) => {
  const { db, login } = await fixture(t);
  for (const id of [1, 2]) {
    const name = 'Company ' + id;
    db.prepare(
      `INSERT INTO leads(id,project_id,name,name_key,assigned_to,created_at,updated_at)
      VALUES(?,1,?,?,2,?,?)`,
    ).run(id, name, name, at, at);
    db.prepare(
      `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at)
      VALUES(1,?,'NEW','ASSIGNED','Manager',?)`,
    ).run(id, at);
  }
  const manager = await login('admin');
  const bda = await login('researcher');
  const query = '?tz=Asia/Dubai';
  const own = (await bda.brief(query).expect(200)).body;
  assert.equal(own.today, '2026-12-17');
  assert.deepEqual(own.person, { id: 2, role: 'researcher', name: 'researcher' });
  assert.equal(own.top[0].id, 'to_check');
  assert.equal(own.top[0].count, 2);
  await manager.brief('?person=bad').expect(400);
  await manager.brief('?person=999').expect(400);
  assert.equal((await manager.brief().expect(200)).body.top[0].id, 'slowest_bda');
  assert.deepEqual((await manager.brief(query + '&person=2').expect(200)).body, own);
  await manager.viewAs(2);
  assert.deepEqual((await manager.brief(query).expect(200)).body, own);
  assert.deepEqual((await manager.brief(query + '&person=3').expect(200)).body, own);
  db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=2');
  await manager.brief(query).expect(404);
});
