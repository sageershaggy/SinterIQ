import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { parse } from 'csv-parse/sync';
import { createApp } from '../server/app';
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
    addUser,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('auth_events records sign-in successes and failures with trimmed username, hashed IP, identical 401 responses, and zero passwords', async () => {
  const f = await createFixture();
  try {
    const longTypedUsername = '  MixedCaseUser_' + 'X'.repeat(80) + '  ';
    const wrongPassword = 'SuperSecretWrongPassword-NeverStoreMe-999!';
    const anon = request.agent(f.app);

    // 1. Unknown user -> 401
    const unknownRes = await anon
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: longTypedUsername, password: wrongPassword });
    assert.equal(unknownRes.status, 401);

    // 2. Existing user, wrong password -> exact same 401 response, account_id recorded in auth_events
    const wrongPwRes = await anon
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'bda-person', password: wrongPassword });
    assert.equal(wrongPwRes.status, 401);
    assert.deepEqual(wrongPwRes.body, unknownRes.body, 'failure responses must be identical');

    // 3. Successful sign-in
    const okPassword = 'BdaSecret-Password-2026!';
    const okRes = await anon
      .post('/api/auth/login')
      .set('Host', f.host)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'bda-person', password: okPassword });
    assert.equal(okRes.status, 200);

    // Verify dedicated auth_events table directly
    const authRows = f.db.prepare('SELECT * FROM auth_events ORDER BY id').all() as Array<{
      event: string;
      account_id: number | null;
      username_typed: string;
      ip_hash: string;
    }>;
    assert.ok(authRows.length >= 3);
    const unknownRow = authRows.find((r) => r.username_typed.startsWith('MixedCaseUser_'));
    assert.ok(unknownRow);
    assert.equal(unknownRow.event, 'sign_in_failed');
    assert.equal(unknownRow.account_id, null);
    assert.equal(unknownRow.username_typed.length, 64);
    assert.match(unknownRow.ip_hash, /^[a-f0-9]{16}$/);

    const knownFailRow = authRows.find(
      (r) => r.event === 'sign_in_failed' && r.username_typed === 'bda-person',
    );
    assert.ok(knownFailRow);
    assert.equal(knownFailRow.account_id, f.bda.id);

    // Zero passwords or raw IPs in either auth_events or audit_events
    const allStored = JSON.stringify([
      ...f.db.prepare('SELECT * FROM auth_events').all(),
      ...f.db.prepare('SELECT * FROM audit_events').all(),
    ]);
    assert.ok(!allStored.includes(wrongPassword));
    assert.ok(!allStored.includes(okPassword));
    assert.ok(!allStored.includes('ManagerSecret-Password-2026!'));
    assert.ok(!allStored.includes('127.0.0.1'));

    // Unified GET /api/admin/audit surfaces auth_events with plain-English labels
    const failedApi = await f.admin('get', '/admin/audit?action=auth.sign_in_failed');
    assert.equal(failedApi.status, 200, failedApi.text);
    assert.equal(failedApi.body.items.length, 2);
    assert.ok(failedApi.body.items.every((i: { action_label: string }) => i.action_label === 'Failed sign-in'));
  } finally {
    f.dispose();
  }
});

test('GET /api/admin/audit enforces Manager-only access and blocks View as on both JSON and CSV', async () => {
  const f = await createFixture();
  try {
    assert.equal((await f.admin('get', '/admin/audit')).status, 200);
    assert.equal((await f.bda.req('get', '/admin/audit')).status, 403);
    assert.equal((await f.bda.req('get', '/admin/audit?format=csv')).status, 403);
    assert.equal((await f.sales.req('get', '/admin/audit')).status, 403);
    assert.equal((await request(f.app).get('/api/admin/audit').set('Host', f.host)).status, 401);

    assert.equal((await f.admin('post', '/admin/view-as', { account_id: f.bda.id })).status, 200);
    assert.equal((await f.admin('get', '/admin/audit')).status, 403);
    assert.equal((await f.admin('get', '/admin/audit?format=csv')).status, 403);
    assert.equal((await f.admin('delete', '/admin/view-as')).status, 200);
  } finally {
    f.dispose();
  }
});

test('filtering by stable account_id works across account renames and never confuses duplicate names', async () => {
  const f = await createFixture();
  try {
    // Two distinct accounts sharing the exact same display name
    const samOne = await f.addUser('Sam Taylor', 'sam-one', 'researcher', 'SamOne-Password-2026!');
    const samTwo = await f.addUser('Sam Taylor', 'sam-two', 'researcher', 'SamTwo-Password-2026!');

    // Each creates a lead (writing audit_events automatically tagged with their account_id)
    const leadOne = await samOne.req('post', `/projects/${f.p1.id}/leads`, { name: 'Sam One Co' });
    assert.equal(leadOne.status, 201, leadOne.text);
    const leadTwo = await samTwo.req('post', `/projects/${f.p1.id}/leads`, { name: 'Sam Two Co' });
    assert.equal(leadTwo.status, 201, leadTwo.text);

    // Filter by samOne's stable account_id -> sees ONLY samOne's events, never samTwo's
    const onlyOne = await f.admin('get', `/admin/audit?account_id=${samOne.id}`);
    assert.equal(onlyOne.status, 200, onlyOne.text);
    assert.ok(onlyOne.body.items.length >= 2, 'must include sign-in and lead creation');
    assert.ok(
      onlyOne.body.items.every((i: { account_id: number | null }) => i.account_id === samOne.id),
      'duplicate display name must never leak the other account’s events',
    );
    assert.ok(
      !JSON.stringify(onlyOne.body.items).includes('Sam Two Co'),
      'Sam Two Co must not appear in Sam One filter',
    );

    // Rename samOne to "Sam Renamed" and perform another action
    f.db.prepare("UPDATE accounts SET name='Sam Renamed' WHERE id=?").run(samOne.id);
    const leadOneAfter = await samOne.req('post', `/projects/${f.p1.id}/leads`, {
      name: 'Sam Renamed Co',
    });
    assert.equal(leadOneAfter.status, 201, leadOneAfter.text);

    // Filtering by stable account_id still returns BOTH pre-rename and post-rename events
    const afterRename = await f.admin('get', `/admin/audit?account_id=${samOne.id}&action=lead.created`);
    assert.equal(afterRename.status, 200, afterRename.text);
    assert.equal(afterRename.body.items.length, 2, 'must include both pre-rename and post-rename events');
    assert.ok(afterRename.body.items.every((i: { actor: string }) => i.actor === 'Sam Renamed'));
  } finally {
    f.dispose();
  }
});

test('cursor paging stays stable across live inserts and identical timestamps, and CSV escapes every formula cell', async () => {
  const f = await createFixture();
  try {
    // Seed events with IDENTICAL timestamps across both tables and formula-injection strings
    const tiedTime = '2026-12-05T10:00:00.000Z';
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(f.p1.id, 'BDA Person', 'lead.created', '=HYPERLINK("http://evil.example","Click")', '2026-12-01T10:00:00.000Z', f.bda.id);
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(f.p2.id, 'Sales Person', 'sales.deal_saved', '+1+1 deal detail', tiedTime, f.sales.id);
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(f.p2.id, 'Sales Person', 'lead.updated', '-2+3 second tied row', tiedTime, f.sales.id);
    f.db
      .prepare(
        "INSERT INTO auth_events (event, account_id, username_typed, ip_hash, created_at) VALUES ('sign_in_failed', NULL, '@evil_actor', '0123456789abcdef', ?)",
      )
      .run(tiedTime);

    // Walk all rows in date range [2026-12-01, 2026-12-10] with page_size=2 using cursor
    const seen = new Set<string>();
    const p1Res = await f.admin('get', '/admin/audit?from=2026-12-01&to=2026-12-10&page_size=2');
    assert.equal(p1Res.status, 200, p1Res.text);
    assert.equal(p1Res.body.items.length, 2);
    assert.equal(p1Res.body.has_more, true);
    assert.ok(p1Res.body.next_cursor);
    for (const item of p1Res.body.items) seen.add(item.uid);

    // Insert a BRAND NEW event inside the same date range BETWEEN page 1 and page 2!
    f.db
      .prepare(
        'INSERT INTO audit_events (project_id, actor, action, detail, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(f.p1.id, 'Audit Manager', 'project.updated', 'Live insert mid-pagination', '2026-12-09T12:00:00.000Z', 1);

    const p2Res = await f.admin(
      'get',
      `/admin/audit?from=2026-12-01&to=2026-12-10&page_size=2&cursor=${encodeURIComponent(p1Res.body.next_cursor)}`,
    );
    assert.equal(p2Res.status, 200, p2Res.text);
    assert.equal(p2Res.body.items.length, 2);
    assert.equal(p2Res.body.has_more, false);
    for (const item of p2Res.body.items) {
      assert.ok(!seen.has(item.uid), `cursor paging must never duplicate row ${item.uid}`);
      seen.add(item.uid);
    }
    assert.equal(seen.size, 4, 'must visit all 4 original rows cleanly without skips or duplicates');

    // CSV export formula-injection checks across every cell
    const csvRes = await f.admin('get', '/admin/audit?format=csv&from=2026-12-01&to=2026-12-06');
    assert.equal(csvRes.status, 200, csvRes.text);
    assert.match(csvRes.headers['content-type'] || '', /text\/csv/i);
    const rows = parse(csvRes.text, { columns: true }) as Array<Record<string, string>>;
    assert.equal(rows.length, 4);

    assert.ok(rows.find((r) => r.Details.includes('HYPERLINK'))?.Details.startsWith("'="));
    assert.ok(rows.find((r) => r.Details.includes('deal detail'))?.Details.startsWith("'+"));
    assert.ok(rows.find((r) => r.Details.includes('second tied row'))?.Details.startsWith("'-"));
    const atActor = rows.find((r) => r.Person.includes('evil_actor'));
    assert.ok(atActor?.Person.startsWith("'@"));
    assert.equal(atActor?.Action, 'Failed sign-in');
  } finally {
    f.dispose();
  }
});
