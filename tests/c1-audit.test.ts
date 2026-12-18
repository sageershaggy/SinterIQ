import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { parse } from 'csv-parse/sync';
import { createApp } from '../server/app';
import { audit } from '../server/database';
import type { Generate } from '../server/ai';
import type { Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-audit-'));
  const host = 'audit.example.com';

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
  });

  const makeReq = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
  };

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Audit Manager',
      username: 'audit-manager',
      password: 'ManagerSecret-Password-2026!',
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeReq(adminAgent, setup.body.csrf_token);

  const p1 = (await admin('post', '/projects', { name: 'Alpha Audit' })).body as Project;
  const p2 = (await admin('post', '/projects', { name: 'Beta Audit' })).body as Project;

  async function addUser(name: string, username: string, role: 'researcher' | 'sales', password: string) {
    const res = await admin('post', '/users', { name, username, password, role });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    await admin('put', `/users/${id}/projects`, { project_ids: [p1.id] });
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    return { id, agent, req: makeReq(agent, login.body.csrf_token) };
  }

  const bda = await addUser('BDA Person', 'bda-person', 'researcher', 'BdaSecret-Password-2026!');
  const sales = await addUser('Sales Person', 'sales-person', 'sales', 'SalesSecret-Password-2026!');

  return {
    ...instance,
    host,
    p1,
    p2,
    admin,
    bda,
    sales,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('failed and successful sign-ins are recorded with typed username (<=64 chars), hashed IP, and never the password', async () => {
  const f = await createFixture();
  try {
    const longTypedUsername = '  MixedCaseUser_' + 'X'.repeat(80) + '  ';
    const wrongPassword = 'SuperSecretWrongPassword-NeverStoreMe-999!';
    const anon = request.agent(f.app);

    const failRes = await anon
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: longTypedUsername, password: wrongPassword });
    assert.equal(failRes.status, 401);

    const okPassword = 'BdaSecret-Password-2026!';
    const okRes = await anon
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'bda-person', password: okPassword });
    assert.equal(okRes.status, 200);

    // Check DB directly: no password anywhere in audit_events
    const allAudit = JSON.stringify(f.db.prepare('SELECT * FROM audit_events').all());
    assert.ok(!allAudit.includes(wrongPassword), 'wrong password must NEVER be stored');
    assert.ok(!allAudit.includes(okPassword), 'valid password must NEVER be stored');
    assert.ok(!allAudit.includes('ManagerSecret-Password-2026!'));
    assert.ok(!allAudit.includes('127.0.0.1'), 'raw IP address must not be stored');

    // Verify failed sign-in record via API
    const failedRes = await f.admin('get', '/admin/audit?action=auth.sign_in_failed');
    assert.equal(failedRes.status, 200, failedRes.text);
    assert.equal(failedRes.body.items.length, 1);
    const failedItem = failedRes.body.items[0];
    assert.equal(failedItem.action, 'auth.sign_in_failed');
    assert.equal(failedItem.action_label, 'Failed sign-in');
    assert.equal(failedItem.actor.length, 64, 'username trimmed to 64 characters');
    assert.ok(failedItem.actor.startsWith('MixedCaseUser_'), 'username preserved as typed');
    assert.match(failedItem.detail, /IP [a-f0-9]{16}/, 'detail must carry hashed IP');

    // Verify successful sign-in record via API
    const okAuditRes = await f.admin('get', '/admin/audit?action=auth.sign_in');
    assert.equal(okAuditRes.status, 200, okAuditRes.text);
    assert.ok(
      okAuditRes.body.items.some(
        (item: { actor: string; action_label: string }) =>
          item.actor === 'BDA Person' && item.action_label === 'Signed in',
      ),
    );
  } finally {
    f.dispose();
  }
});

test('GET /api/admin/audit enforces Manager-only access and refuses View as', async () => {
  const f = await createFixture();
  try {
    // Manager -> 200
    assert.equal((await f.admin('get', '/admin/audit')).status, 200);
    // BDA -> 403
    assert.equal((await f.bda.req('get', '/admin/audit')).status, 403);
    assert.equal((await f.bda.req('get', '/admin/audit?format=csv')).status, 403);
    // Sales -> 403
    assert.equal((await f.sales.req('get', '/admin/audit')).status, 403);
    // Unauthenticated -> 401
    const anon = await request(f.app).get('/api/admin/audit').set('Host', f.host);
    assert.equal(anon.status, 401);

    // Manager in View as -> 403 (both JSON and CSV)
    const start = await f.admin('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(start.status, 200, start.text);
    assert.equal((await f.admin('get', '/admin/audit')).status, 403);
    assert.equal((await f.admin('get', '/admin/audit?format=csv')).status, 403);
    await f.admin('delete', '/admin/view-as');
  } finally {
    f.dispose();
  }
});

test('GET /api/admin/audit filters by person, project, action, from, to, supports paging, and escapes CSV formulas', async () => {
  const f = await createFixture();
  try {
    // Seed controlled audit rows with known timestamps and formula characters
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(f.p1.id, 'BDA Person', 'lead.created', '=HYPERLINK("http://evil.example","Click")', '2026-12-01T10:00:00.000Z');
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(f.p2.id, 'Sales Person', 'sales.deal_saved', '+1+1 deal detail', '2026-12-05T10:00:00.000Z');
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(null, '@evil_actor', 'auth.sign_in_failed', '-2+3 attempt', '2026-12-10T10:00:00.000Z');
    audit(f.db, f.p1.id, 'BDA Person', 'lead.updated', 'Normal detail');

    // Filter by project
    const byProject = await f.admin('get', `/admin/audit?project=${f.p2.id}`);
    assert.equal(byProject.status, 200, byProject.text);
    assert.ok(byProject.body.items.length >= 1);
    assert.ok(byProject.body.items.every((i: { project_id: number }) => i.project_id === f.p2.id));

    // Filter by workspace-only project
    const workspaceOnly = await f.admin('get', '/admin/audit?project=workspace');
    assert.equal(workspaceOnly.status, 200, workspaceOnly.text);
    assert.ok(workspaceOnly.body.items.every((i: { project_id: number | null }) => i.project_id === null));

    // Filter by person
    const byPerson = await f.admin('get', '/admin/audit?person=Sales%20Person');
    assert.equal(byPerson.status, 200, byPerson.text);
    assert.ok(byPerson.body.items.length >= 1);
    assert.ok(byPerson.body.items.every((i: { actor: string }) => i.actor.includes('Sales Person')));

    // Filter by action
    const byAction = await f.admin('get', '/admin/audit?action=sales.deal_saved');
    assert.equal(byAction.status, 200, byAction.text);
    assert.equal(byAction.body.items.length, 1);
    assert.equal(byAction.body.items[0].action_label, 'Deal saved');

    // Filter by from / to date range
    const byRange = await f.admin('get', '/admin/audit?from=2026-12-04&to=2026-12-06');
    assert.equal(byRange.status, 200, byRange.text);
    assert.equal(byRange.body.items.length, 1);
    assert.equal(byRange.body.items[0].action, 'sales.deal_saved');

    // Paging
    const page1 = await f.admin('get', '/admin/audit?page=1&page_size=2');
    assert.equal(page1.status, 200, page1.text);
    assert.equal(page1.body.items.length, 2);
    assert.equal(page1.body.has_more, true);
    const page2 = await f.admin('get', '/admin/audit?page=2&page_size=2');
    assert.equal(page2.status, 200, page2.text);
    assert.equal(page2.body.items.length, 2);
    assert.notEqual(page1.body.items[0].id, page2.body.items[0].id);

    // CSV export with formula escaping
    const csvRes = await f.admin('get', '/admin/audit?format=csv&from=2026-12-01&to=2026-12-11');
    assert.equal(csvRes.status, 200, csvRes.text);
    assert.match(csvRes.headers['content-type'] || '', /text\/csv/i);
    assert.match(csvRes.headers['content-disposition'] || '', /audit-history\.csv/i);

    const rows = parse(csvRes.text, { columns: true }) as Array<Record<string, string>>;
    assert.equal(rows.length, 3);
    const hyper = rows.find((r) => r.Details.includes('HYPERLINK'));
    assert.ok(hyper, 'HYPERLINK row must appear in CSV');
    assert.ok(hyper.Details.startsWith("'="), 'leading = must be neutralized with leading quote');
    const plus = rows.find((r) => r.Details.includes('deal detail'));
    assert.ok(plus?.Details.startsWith("'+"), 'leading + must be neutralized');
    const atActor = rows.find((r) => r.Person.includes('evil_actor'));
    assert.ok(atActor?.Person.startsWith("'@"), 'leading @ must be neutralized');
    assert.ok(atActor?.Details.startsWith("'-"), 'leading - must be neutralized');
    assert.equal(atActor?.Action, 'Failed sign-in');
  } finally {
    f.dispose();
  }
});
