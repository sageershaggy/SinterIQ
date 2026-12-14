import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { readRoute } from '../src/navigation';

const url = '/api/workspace/onboarding';
const project = {
  name: 'Local sample',
  description: 'Companies seeking help with their first service desk and support workflows.',
  website: 'https://example.org',
};
const password = () => randomBytes(18).toString('hex') + 'Aa!';
async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-welcome-'));
  let calls = 0;
  const blocked = async () => {
    calls++;
    throw Error('No network');
  };
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    generate: blocked,
    fetchWebsite: blocked,
    sendMail: blocked,
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const setup = await agent
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Manager', username: 'manager-one', password: password() })
    .expect(201);
  const write = (method: 'post' | 'put', route: string, body: object = {}) =>
    agent[method](route)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', setup.body.csrf_token)
      .send(body);
  const post = (action: string, body: object = {}) => write('post', url + '/' + action, body);
  const state = async () => (await agent.get(url).expect(200)).body;
  return { app, agent, db, write, post, state, calls: () => calls };
}
test('Fresh Manager setup is computed on read and resumes after dismissal', async (t) => {
  const { agent, post, state, db } = await fixture(t);
  assert.equal(readRoute('#welcome').view, 'welcome');
  const initial = await state();
  assert.equal(initial.next_key, 'company');
  assert.equal(initial.steps.length, 5);
  assert.ok(initial.steps.every((step: { done: boolean }) => !step.done));
  assert.equal(initial.auto_open, true);
  assert.deepEqual(await state(), initial);
  await agent
    .post(url + '/skip')
    .set('X-Requested-With', 'Innovista')
    .send({ key: 'team' })
    .expect(403);
  for (const key of ['company', 'project', 'invalid']) await post('skip', { key }).expect(400);
  for (const key of ['team', 'import', 'mailbox']) await post('skip', { key }).expect(200);
  assert.ok(
    (await state()).steps
      .slice(2)
      .every((step: { skipped: boolean; done: boolean }) => step.skipped && !step.done),
  );
  await post('complete').expect(409);
  await post('dismiss').expect(200);
  const hidden = await state();
  assert.ok(hidden.dismissed && !hidden.complete && !hidden.auto_open);
  assert.equal(db.prepare('SELECT onboarded_at FROM workspace_profile').pluck().get(), null);
});
test('Manager-only onboarding rejects unsigned, non-manager and View as requests', async (t) => {
  const { app, write, agent } = await fixture(t);
  await request(app).get(url).expect(401);
  for (const role of ['researcher', 'sales']) {
    const creds = { username: 'qa-' + role, password: password() };
    const account = await write('post', '/api/users', {
      ...creds,
      name: 'QA ' + role,
      role,
    }).expect(201);
    const user = request.agent(app);
    const session = await user
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send(creds)
      .expect(200);
    await user.get(url).expect(403);
    for (const action of ['project', 'dismiss', 'skip', 'complete'])
      await user
        .post(url + '/' + action)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', session.body.csrf_token)
        .send({})
        .expect(403);
    if (role === 'sales') {
      await write('post', '/api/admin/view-as', { account_id: account.body.id }).expect(200);
      await agent.get(url).expect(403);
    }
  }
});
test('Project and its sources commit atomically with no remote calls', async (t) => {
  const { agent, post, db, calls, write } = await fixture(t);
  await post('project', { ...project, website: 'not a website' }).expect(400);
  await post('project', { ...project, template: 'absent' }).expect(400);
  assert.equal(db.prepare('SELECT COUNT(*) FROM projects').pluck().get(), 0);
  const created = (await post('project', { ...project, template: 'partner-tech' }).expect(201))
    .body;
  const sources = (await agent.get('/api/projects/' + created.id).expect(200)).body.sources;
  assert.deepEqual(sources.map((x: { kind: string }) => x.kind).sort(), ['document', 'note']);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) FROM audit_events WHERE project_id=? AND action='project.created'")
      .pluck()
      .get(created.id),
    1,
  );
  const regular = (await write('post', '/api/projects', { ...project, name: 'Second' }).expect(201))
    .body;
  assert.equal(created.website, regular.website);
  assert.equal(created.description, regular.description);
  assert.equal(calls(), 0);
});
test('Progress follows publication, DNS health, list and active team. Completing twice audits once', async (t) => {
  const { db, write, post, state } = await fixture(t);
  await write('put', '/api/workspace', { company_name: 'Test company' }).expect(200);
  const { id } = (await post('project', project).expect(201)).body;
  assert.equal((await state()).next_key, 'project');
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(id);
  await write('post', '/api/projects/' + id + '/leads', { name: 'Test lead' }).expect(201);
  await write('post', '/api/users', {
    name: 'Team member',
    role: 'researcher',
    username: 'team-member',
    password: password(),
  }).expect(201);
  await write('put', '/api/projects/' + id + '/mailbox/email', {
    host: '8.8.8.8',
    port: 465,
    username: 'test@example.org',
    password: password(),
    from_email: 'test@example.org',
    from_name: 'Local Mail',
    signature: 'Local',
  }).expect(200);
  db.prepare(
    "UPDATE mailboxes SET dns_checked_at='2026-01-01',spf_status='fail' WHERE project_id=?",
  ).run(id);
  assert.equal((await state()).next_key, 'mailbox');
  db.prepare("UPDATE mailboxes SET spf_status='pass' WHERE project_id=?").run(id);
  const done = await state();
  assert.ok(done.steps.every((step: { done: boolean }) => step.done));
  assert.ok(done.complete && !done.auto_open);
  assert.equal(db.prepare('SELECT onboarded_at FROM workspace_profile').pluck().get(), null);
  await post('complete').expect(200);
  await post('complete').expect(200);
  assert.equal(
    db
      .prepare("SELECT COUNT(*) FROM audit_events WHERE action='workspace.onboarded'")
      .pluck()
      .get(),
    1,
  );
  db.prepare("UPDATE accounts SET active=0 WHERE username='team-member'").run();
  assert.equal((await state()).steps[4].done, false);
});
