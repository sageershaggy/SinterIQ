import {migrateOpportunities} from '../server/opportunities-schema';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { facetParams, parseFacetParams } from '../shared/lead-filters';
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

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-crm-'));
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
  const adminPassword = randomUUID(),
    bdaPassword = randomUUID(),
    salesPassword = randomUUID();
  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(
    name: string,
    username: string,
    password: string,
    role: 'researcher' | 'sales',
  ) {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      name,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');
  const outsider = await createUser('Sales Out', 'sales-out', salesPassword, 'sales');

  const p1 = (
    await admin('post', '/projects', {
      name: 'Tasks Project 1',
      description: 'One',
      website: 'https://example.org',
    })
  ).body;
  const p2 = (await admin('post', '/projects', { name: 'Tasks Project 2', description: 'Two' }))
    .body;

  for (const member of [bda, sales]) {
    assert.equal(
      (await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status,
      200,
    );
  }

  const base = '/projects/' + p1.id;
  db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES ('workspace_time_zone','Asia/Dubai')",
  ).run();
  return {
    db,
    now,
    base,
    admin,
    bda,
    sales,
    outsider,
    id: p1.id,
    other: p2.id,
    manager: setup.body.user.id,
  };
}

test('views are scoped, validated, pinned per person and protected in View as and archived projects', async (t) => {
  const { db, admin, bda, sales, outsider, id, base, other } = await fixture(t);
  const path = base + '/saved-views';
  const input = {
    page: 'companies',
    name: 'Quiet',
    filters: { inactive: ['14'] },
    sort: 'name_asc',
    columns: ['industry'],
  };
  for (const body of [
    { ...input, name: 'x'.repeat(61) },
    { ...input, filters: { inactive: ['2'] } },
    { ...input, filters: { arbitrary: 1 } },
    { ...input, columns: ['invalid'] },
    { ...input, page: 'sales', filters: { who: 'xx' } },
  ])
    await admin('post', path, body).expect(400);
  await sales
    .call('post', path, {
      page: 'sales',
      name: 'Unassigned',
      filters: { who: 'none', tab: 'new' },
      sort: 'name_desc',
    })
    .expect(201);
  await sales.call('get', base + '/sales?who=none&sort=name_desc').expect(200);
  await bda
    .call('post', path, {
      page: 'pipeline',
      name: 'Stalled',
      filters: { inactive: ['7'], lead_status: ['PROPOSAL', 'CALL_BOOKED'] },
    })
    .expect(201);
  await bda.call('get', base + '/pipeline-summary').expect(200);
  const view = (await bda.call('post', path, input).expect(201)).body;
  const url = path + '/' + view.id;
  const list = path + '?page=companies';
  assert.deepEqual((await sales.call('get', list).expect(200)).body, []);
  await admin('delete', '/projects/' + other + '/saved-views/' + view.id).expect(404);
  await bda
    .call('patch', url, { name: 'New name', filters: { inactive: '7' }, shared: true })
    .expect(200);
  await sales.call('put', url + '/pin', { pinned: true }).expect(200);
  assert.equal((await sales.call('get', list)).body[0].pinned, true);
  assert.equal((await bda.call('get', list)).body[0].pinned, false);
  await sales.call('put', url + '/pin', { pinned: false }).expect(200);
  await sales.call('patch', url, { shared: false }).expect(403);
  await sales.call('delete', url).expect(403);
  const writes = [
    ['post', path, input],
    ['patch', url, { name: 'No' }],
    ['put', url + '/pin', { pinned: true }],
    ['delete', url, {}],
  ] as const;
  await outsider.call('get', list).expect(404);
  for (const [m, u, b] of writes) await outsider.call(m, u, b).expect(404);
  await admin('post', '/admin/view-as', { account_id: bda.id }).expect(200);
  await admin('get', list).expect(200);
  await admin('get', base + '/pipeline-summary').expect(200);
  for (const [m, u, b] of writes) await admin(m, u, b).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  await admin('patch', url, { shared: false }).expect(200);
  assert.deepEqual((await sales.call('get', list)).body, []);
  db.prepare("UPDATE projects SET archived_at='2026-12-14' WHERE id=?").run(id);
  await bda.call('get', list).expect(200);
  await sales.call('get', base + '/pipeline-summary').expect(200);
  for (const [m, u, b] of writes) await bda.call(m, u, b).expect(409);
  db.prepare('UPDATE projects SET archived_at=NULL WHERE id=?').run(id);
  await admin('delete', url).expect(404);
});

test('activity filters agree with board, stage dates and monthly totals across pages', async (t) => {
  const { db, id, base, admin, manager, sales, outsider } = await fixture(t);
  const old = '2026-11-01T00:00:00Z',
    recent = '2026-12-14T02:00:00Z';
  const ids = Array.from({ length: 27 }, (_, i) => {
    const lead = Number(
      db
        .prepare(
          'INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)',
        )
        .run(id, 'Acme ' + i, 'acme' + i, old, recent).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause) VALUES(?,?,'REPLIED','PROPOSAL','Team',?,'person')",
    ).run(id, lead, i === 0 ? recent : old);
    db.prepare(
      "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by_id,given_by,given_at,expected_value,expected_currency,confidence,expected_close_date) VALUES (?,?,'Note','NOTE',?,'Manager',?,11,'USD','likely','2026-12-22')",
    ).run(id, lead, manager, i === 1 ? recent : old);
    return lead;
  });
  db.prepare(
    "INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at,updated_at) VALUES(?,?,?,'Manager','Note',?,?)",
  ).run(id, ids[2], manager, recent, recent);
  const task = (
    await admin('post', base + '/my-tasks', { lead_id: ids[3], title: 'Call back' }).expect(201)
  ).body;
  await admin('post', base + '/my-tasks/' + task.id + '/complete', {}).expect(200);
  db.prepare(
    "INSERT INTO call_logs(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'NO_ANSWER','','Team',?)",
  ).run(id, ids[4], recent);
  const scheduled = '2026-12-15T09:00:00Z';
  db.prepare(
    "INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at) VALUES(?,?,?,'PHONE',?,?,'Manager',?)",
  ).run(id, ids[4], scheduled, sales.id, manager, recent);
  const detail = await sales.call('get', base + '/leads/' + ids[4]).expect(200);
  assert.deepEqual(detail.body.scheduled_call, { scheduled_at: scheduled, caller_name: sales.name });
  assert.equal((await admin('get', base + '/leads/' + ids[5])).body.scheduled_call, undefined);
  db.prepare(
    "INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,'a@example.org','Hi','Hello','SENT','Team',?)",
  ).run(id, ids[5], recent);
  db.prepare(
    "INSERT INTO incoming_messages(project_id,lead_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,created_at) VALUES(?,?,'local','1',2,'id','[]','a@example.org','A','b@example.org','Hi','Hi',?,?)",
  ).run(id, ids[6], recent, recent);
  db.prepare(
    "INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at,updated_at) VALUES(?,?,?,'Manager','Note',?,?)",
  ).run(id, ids[7], manager, '2026-12-05', recent);
  db.prepare(
    "INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at,updated_at) VALUES(?,?,?,'Manager','Note',?,?)",
  ).run(id, ids[8], manager, '2026-11-20', recent);
  const filters = new URLSearchParams(facetParams(parseFacetParams('?inactive=7'))).toString();
  assert.equal(filters, 'inactive=7');
  const rows = (await admin('get', base + '/leads?' + filters).expect(200)).body.leads;
  assert.deepEqual(
    rows.map((l: { id: number }) => l.id),
    ids.slice(7).reverse(),
  );
  assert.equal(rows[0].entered_at, old);
  for (const [day, skip] of [
    [14, 8],
    [30, 9],
  ]) {
    const result = await admin('get', base + '/leads?inactive=' + day).expect(200);
    assert.deepEqual(
      result.body.leads.map((l: { id: number }) => l.id),
      ids.slice(skip).reverse(),
    );
  }
  migrateOpportunities(db);
  const csv = await admin('get', base + '/leads/export?inactive=7').expect(200);
  assert.ok(csv.text.includes('Acme 7'));
  assert.ok(!csv.text.includes('Acme 6'));
  const stalled = await admin(
    'get',
    base + '/pipeline-board?inactive=7&lead_status=PROPOSAL&details=1&sort=name_asc',
  ).expect(200);
  const proposal = stalled.body.columns.find((c: { stage: string }) => c.stage === 'PROPOSAL');
  assert.equal(proposal.count, 20);
  assert.equal(proposal.cards[0].move.status, 'UNREVIEWED');
  const dealBase = base + '/leads/' + ids[8] + '/deal-fields';
  const token = (await admin('get', dealBase)).body.updated_at;
  await admin('patch', dealBase, { updated_at: token, expected_close_date: '2026-12-29' }).expect(
    200,
  );
  const pushed = await admin(
    'get',
    base + '/leads?pushed=yes&entered_from=2026-12-14&tz=Asia/Dubai',
  ).expect(200);
  assert.deepEqual(
    pushed.body.leads.map((l: { id: number }) => l.id),
    [ids[8]],
  );
  const board = (await sales.call('get', base + '/pipeline-board?stage=PROPOSAL').expect(200)).body
    .columns[0];
  assert.equal(board.cards.length, 25);
  assert.deepEqual(board.totals, [{ currency: 'USD', amount: 297, weighted: 208 }]);
  assert.equal(board.cards[0].stalled, true);
  await outsider.call('get', base + '/pipeline-summary').expect(404);
  const summary = (await sales.call('get', base + '/pipeline-summary').expect(200)).body;
  assert.equal(summary.moved.offers, 1);
  assert.equal(summary.moved.pushed, 1);
  assert.equal(summary.months[0].weighted[0].amount, 208);
  assert.equal(summary.months[1].month, '2027-01');
});

test('Monday 08:00 workspace digest is opt-out, scoped, counts and links only, durable across workers', async (t) => {
  const { db, now, bda, admin, sales, id, base } = await fixture(t);
  const path = '/account/monday-summary';
  db.prepare("UPDATE accounts SET email=username||'@example.org'").run();
  await bda.call('get', path).expect(200, { enabled: true });
  await bda.call('put', path, { enabled: false }).expect(200);
  await sales.call('put', path, { enabled: 1 }).expect(400);
  await admin('post', '/admin/view-as', { account_id: bda.id }).expect(200);
  await admin('put', path, { enabled: false }).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  await sales.call('post', base + '/my-tasks', { title: 'Private note' }).expect(201);
  const sent: string[] = [];
  const send = async (to: string, body: string, html: string) => {
    assert.match(html, /<a href="https:\/\/crm.example.org\/#projects\/\d+\/tasks"/);
    sent.push(to + ' ' + body);
    return true;
  };
  const run = (time: number) => runMondaySummary(db, time, 'https://crm.example.org', send);
  await run(now - 60000);
  await run(now + 86400000);
  await runMondaySummary(db, now, 'https://crm.example.org', send, () => false);
  assert.equal(sent.length, 0);
  await Promise.all([run(now), run(now)]);
  await run(now + 60000);
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent.join(' '), /Private note|bda-one|sales-out/);
  assert.ok(
    sent.some(
      (s) =>
        s.includes('sales-one') &&
        s.includes('Tasks Project 1') &&
        !s.includes('Tasks Project 2') &&
        s.includes('/' + id + '/') &&
        s.includes('1 open'),
    ),
  );
  assert.ok(
    sent.some(
      (s) =>
        s.includes('manager-qa') &&
        s.includes('Tasks Project 1') &&
        s.includes('Tasks Project 2'),
    ),
  );
  await bda.call('put', path, { enabled: true }).expect(200);
  await run(now + 7 * 86400000);
  assert.equal(sent.length, 5);
  const next = now + 14 * 86400000;
  await runMondaySummary(db, next, 'https://crm.example.org', async () => false);
  await run(next);
  assert.equal(sent.length, 5);
  assert.equal(
    db.prepare("SELECT count(*) FROM monday_deliveries WHERE status='failed'").pluck().get(),
    3,
  );
});

test('a large export lets other requests through and keeps every company in order', async (t) => {
  const { db, admin, id: projectId } = await fixture(t);
  const add = db.prepare(
    `INSERT INTO leads(project_id,name,name_key,website,created_at,updated_at) VALUES(?,?,?,'',?,?)`,
  );
  const names = Array.from({ length: 420 }, (_, i) => 'Maple ' + String(i).padStart(3, '0'));
  const at = '2026-12-01T00:00:00.000Z';
  for (const name of names) add.run(projectId, name, name.toLowerCase().replace(' ', ''), at, at);
  const url = `/projects/${projectId}/leads/export?search=Maple&sort=name_asc`;
  for (const mode of ['', '&mode=contacts']) {
    const finished: string[] = [];
    const ends = (name: string) => (res: request.Response) => (finished.push(name), res);
    const [res] = await Promise.all([
      admin('get', url + mode).then(ends('export')),
      ...[1, 2, 3].map(() => admin('get', '/health').then(ends('health'))),
    ]);
    assert.equal(res.status, 200);
    assert.deepEqual(finished, ['health', 'health', 'health', 'export']);
    const lines = res.text.replace(/^\uFEFF/, '').split('\r\n');
    assert.deepEqual(
      lines.slice(1).map((line) => line.split(',')[0].replace(/"/g, '')),
      names,
    );
  }
});

test('the cost figures never read the large qualification texts', async (t) => {
  const { db } = await fixture(t);
  for (const [sql, args] of [
    ["SELECT model,input_tokens,output_tokens FROM qualification_runs WHERE substr(created_at,1,7)=? AND funding='workspace'", ['2026-12']],
    ['SELECT project_id,funding,model,input_tokens,output_tokens FROM qualification_runs WHERE substr(created_at,1,7)=?', ['2026-12']],
    ["SELECT DISTINCT model FROM qualification_runs WHERE model<>'' AND funding<>'agy' AND model NOT LIKE 'agy/%'", []],
    ['SELECT COUNT(*),SUM(input_tokens),SUM(output_tokens) FROM qualification_runs WHERE project_id=? AND created_at>=?', ['1', '2026-12-01']],
  ] as [string, string[]][]) {
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args) as { detail: string }[];
    assert.match(plan.map((row) => row.detail).join(' '), /COVERING INDEX runs_(month|project)_usage/);
  }
});
