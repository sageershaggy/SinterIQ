import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { runMondaySummary } from '../server/monday-summary';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-w2a-nits-'));
  const host = 'crm.example.org';
  const now = Date.parse('2026-12-14T04:00:00Z');
  const { app, db } = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    clock: () => now,
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const adminAgent = request.agent(app);
  const setupRes = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: randomUUID(),
  });
  assert.equal(setupRes.status, 201, setupRes.text);
  const admin = makeCaller(adminAgent, setupRes.body.csrf_token, host);

  async function createUser(name: string, username: string, role: 'researcher' | 'sales') {
    const password = randomUUID();
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA One', 'bda-one', 'researcher');
  const sales = await createUser('Sales One', 'sales-one', 'sales');

  db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES ('workspace_time_zone','Asia/Dubai')",
  ).run();

  return { db, now, admin, bda, sales };
}

test('saved views: Manager cannot share or read another person’s private view, but can unshare or delete shared views', async (t) => {
  const { admin, bda, sales } = await setup(t);
  const project = (
    await admin('post', '/projects', { name: 'Alpha', description: 'One' }).expect(201)
  ).body;
  for (const member of [bda, sales]) {
    await admin('put', `/users/${member.id}/projects`, { project_ids: [project.id] }).expect(200);
  }

  const base = `/projects/${project.id}/saved-views`;
  const list = `${base}?page=companies`;

  const created = (
    await bda
      .call('post', base, {
        page: 'companies',
        name: 'BDA Secret Pipeline',
        filters: { inactive: ['14'] },
        sort: 'name_asc',
        columns: ['industry'],
        shared: false,
      })
      .expect(201)
  ).body;
  const viewUrl = `${base}/${created.id}`;

  for (const body of [
    { shared: true },
    { shared: false },
    {},
    { name: 'Tampered' },
  ]) {
    const res = await admin('patch', viewUrl, body).expect(404);
    assert.doesNotMatch(res.text, /BDA Secret Pipeline|inactive|industry/);
  }
  assert.deepEqual((await admin('get', list).expect(200)).body, []);
  assert.deepEqual((await sales.call('get', list).expect(200)).body, []);

  // Only the owner may share a private view (false -> true).
  await bda.call('patch', viewUrl, { shared: true }).expect(200);
  assert.equal((await admin('get', list).expect(200)).body.length, 1);
  assert.equal((await sales.call('get', list).expect(200)).body.length, 1);

  // Manager can still unshare a shared view (true -> false), and cannot edit other fields.
  await admin('patch', viewUrl, { name: 'Manager Rename' }).expect(403);
  const unshared = await admin('patch', viewUrl, { shared: false }).expect(200);
  assert.equal(unshared.body.shared, false);
  assert.deepEqual((await sales.call('get', list).expect(200)).body, []);

  // Once private again, Manager cannot re-share or read updated private contents via PATCH.
  await bda.call('patch', viewUrl, { name: 'Updated Secret Name' }).expect(200);
  for (const body of [{ shared: true }, { shared: false }, {}]) {
    const res = await admin('patch', viewUrl, body).expect(404);
    assert.doesNotMatch(res.text, /Updated Secret Name|inactive|industry/);
  }

  // Private views stay hidden even on DELETE. Only the owner can delete one.
  const delPrivate = await admin('delete', viewUrl).expect(404);
  assert.doesNotMatch(delPrivate.text, /Updated Secret Name|inactive|industry/);
  await bda.call('delete', viewUrl).expect(204);
  assert.deepEqual((await bda.call('get', list).expect(200)).body, []);

  // Manager can still delete another person's shared view and share their own private view.
  const sharedView = (
    await bda
      .call('post', base, { page: 'companies', name: 'BDA Shared', shared: true })
      .expect(201)
  ).body;
  const delShared = await admin('delete', `${base}/${sharedView.id}`).expect(204);
  assert.equal(delShared.text, '');

  const ownView = (
    await admin('post', base, { page: 'companies', name: 'Manager Own', shared: false }).expect(201)
  ).body;
  const ownShared = await admin('patch', `${base}/${ownView.id}`, { shared: true }).expect(200);
  assert.equal(ownShared.body.shared, true);
});

test('Monday summary groups lines under each project name and escapes HTML', async (t) => {
  const { db, now, admin, sales } = await setup(t);
  db.prepare("UPDATE accounts SET email=username||'@example.org'").run();

  const p1Name = 'Alpha & <Beta> "One"';
  const p2Name = "Gamma <script>alert('x')</script> & Co";
  const p1 = (await admin('post', '/projects', { name: p1Name, description: 'One' }).expect(201))
    .body;
  const p2 = (await admin('post', '/projects', { name: p2Name, description: 'Two' }).expect(201))
    .body;

  await admin('put', `/users/${sales.id}/projects`, { project_ids: [p1.id] }).expect(200);

  const lastWeek = '2026-12-10T10:00:00Z';
  db.prepare(
    'INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)',
  ).run(p1.id, 'Lead One', 'lead one', lastWeek, lastWeek);
  db.prepare(
    'INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)',
  ).run(p2.id, 'Lead Two', 'lead two', lastWeek, lastWeek);
  db.prepare(
    'INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)',
  ).run(p2.id, 'Lead Three', 'lead three', lastWeek, lastWeek);

  await admin('post', `/projects/${p1.id}/my-tasks`, { title: 'Manager task' }).expect(201);
  await sales.call('post', `/projects/${p1.id}/my-tasks`, { title: 'Sales task' }).expect(201);

  const sent: { to: string; body: string; html: string }[] = [];
  await runMondaySummary(db, now, 'https://crm.example.org', async (to, body, html) => {
    sent.push({ to, body, html });
    return true;
  });

  const managerMsg = sent.find((m) => m.to === 'manager-qa@example.org');
  assert.ok(managerMsg, 'expected Monday summary for manager');
  assert.equal(
    managerMsg.body,
    [
      p1Name,
      `1 new companies last week https://crm.example.org/#projects/${p1.id}/pipeline`,
      `1 open tasks https://crm.example.org/#projects/${p1.id}/tasks`,
      '',
      p2Name,
      `2 new companies last week https://crm.example.org/#projects/${p2.id}/pipeline`,
      `0 open tasks https://crm.example.org/#projects/${p2.id}/tasks`,
    ].join('\n'),
  );
  assert.ok(managerMsg.html.includes('<h3>Alpha &amp; &lt;Beta&gt; &quot;One&quot;</h3>'));
  assert.ok(
    managerMsg.html.includes(
      '<h3>Gamma &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; Co</h3>',
    ),
  );
  assert.ok(!managerMsg.html.includes('<Beta>'));
  assert.ok(!managerMsg.html.includes('<script>'));
  assert.ok(
    managerMsg.html.indexOf('<h3>Alpha &amp; &lt;Beta&gt; &quot;One&quot;</h3>') <
      managerMsg.html.indexOf(`/#projects/${p1.id}/pipeline`),
  );
  assert.ok(
    managerMsg.html.indexOf(`/#projects/${p1.id}/tasks`) <
      managerMsg.html.indexOf(
        '<h3>Gamma &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; Co</h3>',
      ),
  );

  const salesMsg = sent.find((m) => m.to === 'sales-one@example.org');
  assert.ok(salesMsg, 'expected Monday summary for sales');
  assert.ok(salesMsg.body.includes(p1Name));
  assert.ok(!salesMsg.body.includes(p2Name));
  assert.ok(salesMsg.html.includes('<h3>Alpha &amp; &lt;Beta&gt; &quot;One&quot;</h3>'));
  assert.ok(!salesMsg.html.includes('Gamma'));
});
