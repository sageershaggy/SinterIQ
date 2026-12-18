import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Opportunities } from '../src/Opportunities';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { installOpportunitiesSchema, migrateOpportunities } from '../server/opportunities-schema';
import type { Opportunity } from '../server/opportunities';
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
  let now = Date.parse('2026-12-14T04:00:00Z');
  const { app, db, reminders } = createApp({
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
    reminders,
    setClock: (stamp: string) => {
      now = Date.parse(stamp);
    },
    base,
    admin,
    bda,
    sales,
    outsider,
    createUser,
    id: p1.id,
    other: p2.id,
    manager: setup.body.user.id,
  };
}

function company(f: Awaited<ReturnType<typeof fixture>>, name = 'Stellar') {
  const { db, id, manager, sales, base } = f;
  const stamp = '2026-11-01T00:00:00.000Z';
  const lead = Number(
    db
      .prepare(
        'INSERT INTO leads(project_id,name,name_key,created_at,updated_at) VALUES(?,?,?,?,?)',
      )
      .run(id, name, name.toLowerCase(), stamp, stamp).lastInsertRowid,
  );
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause) VALUES(?,?,'REPLIED','PROPOSAL','Team',?,'person')",
  ).run(id, lead, stamp);
  db.prepare(
    "INSERT INTO sales_handoffs(project_id,lead_id,note,source,given_by_id,given_by,given_at,owner_id) VALUES (?,?,'Note','NOTE',?,'Manager',?,?)",
  ).run(id, lead, manager, stamp, sales.id);
  return { lead, url: base + '/leads/' + lead + '/deal-fields' };
}
const offer = {
  action: 'create',
  name: 'Retainer',
  expected_value: 1000,
  expected_currency: 'USD',
  expected_close_date: '2026-12-21',
  confidence: 'likely',
  sales_next_step: 'Send quote',
};

test('migration counts only candidates, preserves terms, history and close date, and runs twice', async (t) => {
  const f = await fixture(t),
    { db, id, manager } = f;
  assert.equal(migrateOpportunities(db), 0);
  const a = company(f),
    b = company(f, 'Orbit'),
    c = company(f, 'Comet');
  assert.deepEqual((await f.admin('get', c.url)).body.opportunities, []);
  db.prepare(
    "UPDATE sales_handoffs SET expected_value=300, expected_currency='EUR', confidence='possible', close_date_pushes=2 WHERE project_id=? AND lead_id=?",
  ).run(id, a.lead);
  db.prepare(
    "INSERT INTO deal_field_history(project_id,lead_id,field,new_value,changed_by,changed_at) VALUES(?,?,'expected_value','300','Manager','2026-11-02')",
  ).run(id, a.lead);
  // Simulate pre-upgrade tables before legacy writes are connected.
  db.exec('DROP TRIGGER opportunity_on_deal_insert');
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause) VALUES(?,?,'PROPOSAL','WON','Team','2026-11-04','person')",
  ).run(id, b.lead);
  db.prepare(
    "INSERT INTO deals(project_id,lead_id,outcome,plan,monthly_value,currency,reason_code,created_by_id,created_by,created_at,updated_at) VALUES(?,?,'WON','Support',500,'AED','Speed',?,'Manager','2026-11-02','2026-12-02')",
  ).run(id, b.lead, manager);
  assert.equal(migrateOpportunities(db), 2);
  assert.equal(migrateOpportunities(db), 0);
  const rows = db
    .prepare('SELECT * FROM opportunities WHERE project_id=? ORDER BY lead_id')
    .all(id) as Opportunity[];
  assert.deepEqual(
    rows.map((r) => r.lead_id),
    [a.lead, b.lead],
  );
  assert.equal(rows[0].close_date_pushes, 2);
  assert.equal(rows[0].owner_id, f.sales.id);
  assert.equal(rows[0].expected_value, 300);
  assert.equal(
    db
      .prepare('SELECT deal_id FROM deal_field_history WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(id, a.lead),
    rows[0].id,
  );
  assert.equal(rows[1].closed_at, '2026-11-04');
  assert.equal(rows[1].reason_code, 'Speed');
  assert.equal(rows[1].monthly_value, 500);
  assert.equal(rows[1].currency, 'AED');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('two deals share a company, never a forecast, stale token, close date or revenue', async (t) => {
  const f = await fixture(t),
    { admin, sales, base, db, id } = f;
  const { url, lead } = company(f);
  const first = (await sales.call('patch', url, offer).expect(200)).body.opportunities[0];
  const second = (
    await admin('patch', url, {
      ...offer,
      name: 'Design',
      expected_currency: 'EUR',
      confidence: 'possible',
    }).expect(200)
  ).body.opportunities[1];
  const patch = {
    action: 'edit',
    deal_id: first.id,
    updated_at: first.updated_at,
    expected_close_date: '2026-12-23',
  };
  const [a, b] = (await sales.call('patch', url, patch).expect(200)).body.opportunities;
  await admin('patch', url, patch).expect(409);
  assert.deepEqual([a.close_date_pushes, b.close_date_pushes], [1, 0]);
  assert.equal(b.updated_at, second.updated_at);
  assert.equal(
    db
      .prepare('SELECT expected_value FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(id, lead),
    null,
  );
  const board = async () =>
    (await admin('get', base + '/pipeline-board?stage=PROPOSAL').expect(200)).body.columns[0];
  const col = await board();
  assert.equal(col.count, 2);
  assert.deepEqual(
    col.cards.map((c: { deal_name: string }) => c.deal_name),
    ['Retainer', 'Design'],
  );
  assert.deepEqual(
    col.totals.map((v: { weighted: number }) => v.weighted),
    [400, 700],
  );
  const summary = async () =>
    (await admin('get', base + '/pipeline-summary').expect(200)).body.months[0];
  assert.deepEqual((await summary()).weighted, [
    { currency: 'USD', amount: 700 },
    { currency: 'EUR', amount: 400 },
  ]);
  const close = { action: 'close', deal_id: b.id, updated_at: b.updated_at, outcome: 'WON' };
  await admin('patch', url, close).expect(400);
  await sales.call('patch', url, { ...close, reason_code: 'Speed' }).expect(200);
  assert.equal((await board()).count, 1);
  assert.deepEqual((await summary()).won, [{ currency: 'EUR', amount: 1000 }]);
  assert.deepEqual((await summary()).weighted, [{ currency: 'USD', amount: 700 }]);
  await admin('patch', url, {
    ...close,
    deal_id: a.id,
    updated_at: a.updated_at,
    outcome: 'LOST',
    reason_code: 'Price',
    competitor_name: 'Nova',
  }).expect(200);
  assert.deepEqual((await summary()).weighted, []);
  assert.equal((await board()).count, 0);
  assert.equal((await admin('get', base + '/pipeline-summary')).body.moved.won, 1);
  const lost = await admin(
    'get',
    base + '/revenue/deals?from=2026-12-01&to=2026-12-31&outcome=LOST',
  ).expect(200);
  assert.equal(lost.body.deals[0].competitor_name, 'Nova');
  assert.equal(lost.body.deals[0].monthly_value, 1000);
  const report = (
    await admin('get', base + '/sales/reasons-summary?from=2026-12-01&to=2026-12-31').expect(200)
  ).body;
  assert.deepEqual(report.won, [{ reason: 'Speed', count: 1 }]);
  assert.deepEqual(report.lost, [{ reason: 'Price', count: 1 }]);
  assert.deepEqual(report.competitors, [{ competitor: 'Nova', count: 1 }]);
});

test('scope, ownership, View as and archives apply to every deal', async (t) => {
  const f = await fixture(t),
    { admin, bda, outsider, sales, id, base } = f;
  const { url } = company(f);
  await outsider.call('get', url).expect(404);
  await bda.call('patch', url, offer).expect(403);
  await admin('patch', url, { ...offer, owner_id: bda.id }).expect(400);
  await admin('put', '/users/' + outsider.id + '/projects', { project_ids: [id] }).expect(200);
  await outsider.call('patch', url, offer).expect(403);
  const [deal] = (await admin('patch', url, { ...offer, owner_id: outsider.id }).expect(200)).body
    .opportunities;
  assert.equal((await bda.call('get', url)).body.opportunities[0].expected_value, 1000);
  const edit = { action: 'edit', deal_id: deal.id, updated_at: deal.updated_at, name: 'Support' };
  await sales.call('patch', url, edit).expect(403);
  await sales.call('patch', url, { expected_value: 0, updated_at: deal.updated_at }).expect(403);
  await outsider.call('patch', company(f, 'Other').url, edit).expect(404);
  await admin('post', '/admin/view-as', { account_id: sales.id }).expect(200);
  await admin('patch', url, edit).expect(403);
  await admin('delete', '/admin/view-as').expect(200);
  await outsider.call('patch', url, edit).expect(200);
  await admin('post', base + '/archive', {}).expect(200);
  await admin('patch', url, offer).expect(409);
});

test('merge keeps both opportunities and their scoped history', async (t) => {
  const f = await fixture(t),
    { admin, base, db, id } = f;
  const keep = company(f),
    drop = company(f, 'Stellar LLC');
  for (const c of [keep, drop]) await admin('patch', c.url, offer).expect(200);
  await admin('post', base + '/duplicates/merge', {
    keep_id: keep.lead,
    drop_id: drop.lead,
    confirm: true,
  }).expect(200);
  const rows = (await admin('get', keep.url)).body.opportunities;
  assert.equal(rows.length, 2);
  assert.equal(
    db
      .prepare(
        'SELECT count(DISTINCT deal_id) FROM deal_field_history WHERE project_id=? AND lead_id=?',
      )
      .pluck()
      .get(id, keep.lead),
    2,
  );
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('legacy form and call cannot overwrite a stale or independently closed opportunity', async (t) => {
  const f = await fixture(t);
  const { url, lead } = company(f);
  const sales = f.base + '/leads/' + lead + '/sales';
  const first = (await f.admin('patch', url, offer).expect(200)).body.opportunities[0];
  const originalVersion = (await f.admin('get', sales)).body.opportunity_updated_at;
  const lost = { outcome: 'LOST', reason_code: 'Price' };
  await f.admin('put', sales + '/deal', lost).expect(409);
  assert.equal(originalVersion, first.updated_at);
  await f.admin('put', sales + '/deal', { ...lost, opportunity_updated_at: 'stale' }).expect(409);
  const won = (
    await f
      .admin('patch', url, {
        action: 'close',
        deal_id: first.id,
        updated_at: first.updated_at,
        outcome: 'WON',
        reason_code: 'Speed',
      })
      .expect(200)
  ).body.opportunities[0];
  await f.admin('put', sales + '/deal', lost).expect(409);
  const call = f.db
    .prepare(
      `INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
    VALUES(?,?,?,'PHONE',?,?,'Manager',?)`,
    )
    .run(f.id, lead, won.closed_at, f.sales.id, f.manager, won.closed_at).lastInsertRowid;
  await f
    .admin('put', sales + '/deal', { ...lost, opportunity_updated_at: won.updated_at })
    .expect(409);
  await f
    .admin('post', sales + '/calls/' + call + '/result', {
      result: 'LOST',
      deal: { reason_code: 'Price' },
      opportunity_updated_at: won.updated_at,
    })
    .expect(409);
  // A company reopening at the same time as an independent deal closure cannot undo it.
  const move = f.db.prepare(
    `INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause)
     VALUES(?,?,?,?,'Manager',?,'person')`,
  );
  move.run(f.id, lead, 'PROPOSAL', 'WON', won.closed_at);
  move.run(f.id, lead, 'WON', 'PROPOSAL', won.closed_at);
  assert.deepEqual((await f.admin('get', url)).body.opportunities, [won]);
  assert.equal(
    f.db
      .prepare('SELECT count(*) FROM deals WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(f.id, lead),
    0,
  );
});

test('Today and deal alerts count opportunity closures once by owner and close date', async (t) => {
  const f = await fixture(t);
  const { url } = company(f);
  f.setClock('2026-11-02T12:00:00Z');
  const first = (await f.admin('patch', url, offer).expect(200)).body.opportunities[0];
  f.setClock('2026-12-14T04:00:00Z');
  await f
    .admin('patch', url, {
      action: 'close',
      deal_id: first.id,
      updated_at: first.updated_at,
      outcome: 'WON',
      reason_code: 'Speed',
    })
    .expect(200);
  const today = (await f.admin('get', f.base + '/today').expect(200)).body;
  assert.equal(today.sales.find((s: { account_id: number }) => s.account_id === f.sales.id).won, 1);
  await f.reminders.tick();
  await f.reminders.tick();
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT object_key FROM alert_deliveries WHERE project_id=? AND event='deal_won' AND bell_status='SENT'",
      )
      .pluck()
      .all(f.id),
    ['opportunity:' + first.id + ':WON'],
  );
});

test('single-deal inline edits and Sales terms share a row and a close date', async (t) => {
  const f = await fixture(t);
  const { url, lead } = company(f);
  const value = (
    await f.sales
      .call('patch', url, { expected_value: 980, confidence: 'likely', updated_at: null })
      .expect(200)
  ).body;
  const salesUrl = f.base + '/leads/' + lead + '/sales';
  assert.equal((await f.admin('get', salesUrl)).body.expected_value, 980);
  assert.equal((await f.admin('get', f.base + '/leads/' + lead)).body.handoff.expected_value, 980);
  const result = await f.sales
    .call('put', salesUrl + '/deal', {
      outcome: 'WON',
      plan: 'Starter',
      opportunity_updated_at: value.opportunities[0].updated_at,
      monthly_value: 900,
      reason_code: 'Speed',
    })
    .expect(200);
  assert.equal(result.body.stage, 'WON');
  const after = (await f.bda.call('get', url).expect(200)).body;
  assert.equal(after.opportunities.length, 1);
  assert.equal(after.opportunities[0].id, value.opportunities[0].id);
  assert.equal(after.opportunities[0].stage, 'WON');
  assert.equal(after.opportunities[0].monthly_value, 900);
  assert.equal(after.opportunities[0].expected_value, 980);
  assert.equal(after.opportunities[0].closed_at, new Date(f.now).toISOString());
  await f.admin('patch', url, offer).expect(200);
  await f.sales
    .call('put', salesUrl + '/deal', {
      outcome: 'LOST',
      reason_code: 'Price',
      updated_at: result.body.deal.updated_at,
    })
    .expect(409);
  const summary = (await f.admin('get', f.base + '/pipeline-summary')).body.months[0];
  assert.deepEqual(summary.won, [{ currency: 'USD', amount: 900 }]);
  assert.deepEqual(summary.unweighted, [{ currency: 'USD', amount: 1000 }]);
});

test('Kanban pagination preserves deal IDs and the related list shows five rows and role-aware actions', async (t) => {
  const f = await fixture(t);
  const { url } = company(f);
  for (let i = 1; i <= 26; i++)
    await f.admin('patch', url, { ...offer, name: 'Service ' + i }).expect(200);
  const board = async (offset: number) =>
    (await f.admin('get', f.base + '/pipeline-board?stage=PROPOSAL&offset=' + offset).expect(200))
      .body.columns[0];
  const first = await board(0),
    last = await board(25);
  assert.equal(first.count, 26);
  assert.equal(first.companies, 1);
  assert.equal(first.cards.length, 25);
  assert.equal(last.cards.length, 1);
  assert.equal(new Set([...first.cards, ...last.cards].map((row) => row.deal_id)).size, 26);
  const data = (await f.admin('get', url)).body;
  const render = (role: 'sales' | 'researcher', readOnly = false) =>
    renderToStaticMarkup(
      createElement(Opportunities, {
        user: { role, id: f.sales.id, name: 'Test', username: 'test' },
        data,
        readOnly,
        currencies: ['USD'],
        save: async () => {},
        reload: () => {},
      }),
    );
  assert.match(render('sales'), /New deal/);
  assert.match(render('sales'), /Service 5</);
  assert.doesNotMatch(render('sales'), /Service 6</);
  assert.doesNotMatch(render('sales', true), /New deal/);
  assert.doesNotMatch(render('researcher'), /New deal/);
});

test('two wins use their own close dates and remain separate in the drawer', async (t) => {
  const f = await fixture(t);
  const { url, lead } = company(f);
  await f.admin('patch', url, offer).expect(200);
  const { opportunities } = (
    await f.admin('patch', url, { ...offer, name: 'Service', expected_value: 250 }).expect(200)
  ).body;
  const win = async (o: Opportunity) =>
    f
      .admin('patch', url, {
        action: 'close',
        deal_id: o.id,
        updated_at: o.updated_at,
        outcome: 'WON',
        reason_code: 'Relationship',
      })
      .expect(200);
  await win(opportunities[0]);
  f.setClock('2026-12-31T21:00:00Z');
  await win(opportunities[1]);
  const drawer = async (from: string, to: string) =>
    (
      await f.bda
        .call('get', f.base + '/revenue/deals?outcome=WON&tz=Asia/Dubai&from=' + from + '&to=' + to)
        .expect(200)
    ).body;
  assert.deepEqual((await drawer('2026-12-01', '2026-12-31')).totals, [
    { currency: 'USD', amount: 1000 },
  ]);
  assert.deepEqual((await drawer('2027-01-01', '2027-01-31')).totals, [
    { currency: 'USD', amount: 250 },
  ]);
  const both = await drawer('2026-12-01', '2027-01-31');
  assert.deepEqual(both.totals, [{ currency: 'USD', amount: 1250 }]);
  assert.deepEqual(
    both.deals.map((d: { lead_id: number; deal_id: number }) => [d.lead_id, d.deal_id]),
    [
      [lead, opportunities[1].id],
      [lead, opportunities[0].id],
    ],
  );
});

test('reassigning a hand-off moves all open deals of the old owner and leaves won and other-owner deals unchanged', async (t) => {
  const f = await fixture(t);
  const salesA = f.sales;
  const salesB = await f.createUser('Sales B', 'sales-b', randomUUID(), 'sales');
  const salesC = await f.createUser('Sales C', 'sales-c', randomUUID(), 'sales');
  for (const member of [salesB, salesC]) {
    await f.admin('put', `/users/${member.id}/projects`, { project_ids: [f.id] }).expect(200);
  }

  const { url, lead } = company(f);
  await salesA.call('patch', url, { ...offer, name: 'Open A1' }).expect(200);
  await salesA.call('patch', url, { ...offer, name: 'Open A2' }).expect(200);
  const withWonDraft = (
    await salesA.call('patch', url, { ...offer, name: 'Won A' }).expect(200)
  ).body.opportunities as Opportunity[];
  const wonDraft = withWonDraft.find((o) => o.name === 'Won A')!;
  await salesA
    .call('patch', url, {
      action: 'close',
      deal_id: wonDraft.id,
      updated_at: wonDraft.updated_at,
      outcome: 'WON',
      reason_code: 'Speed',
    })
    .expect(200);
  const before = (
    await f.admin('patch', url, { ...offer, name: 'Open B', owner_id: salesB.id }).expect(200)
  ).body.opportunities as Opportunity[];
  const beforeWonA = before.find((o) => o.name === 'Won A')!;
  const beforeOpenB = before.find((o) => o.name === 'Open B')!;

  const salesUrl = `${f.base}/leads/${lead}/sales`;
  const handoff = (await f.admin('get', salesUrl).expect(200)).body;
  await f
    .admin('put', `${salesUrl}/owner`, {
      account_id: salesC.id,
      updated_at: handoff.updated_at,
    })
    .expect(200);

  const after = (await f.admin('get', url).expect(200)).body.opportunities as Opportunity[];
  const byName = new Map(after.map((o) => [o.name, o]));
  const movedA1 = byName.get('Open A1')!;
  const movedA2 = byName.get('Open A2')!;
  const keptWonA = byName.get('Won A')!;
  const keptOpenB = byName.get('Open B')!;

  assert.equal(movedA1.owner_id, salesC.id);
  assert.equal(movedA2.owner_id, salesC.id);
  assert.equal(keptWonA.owner_id, salesA.id);
  assert.equal(keptWonA.stage, 'WON');
  assert.equal(keptWonA.updated_at, beforeWonA.updated_at);
  assert.equal(keptOpenB.owner_id, salesB.id);
  assert.equal(keptOpenB.stage, 'OPEN');
  assert.equal(keptOpenB.updated_at, beforeOpenB.updated_at);

  for (const deal of [movedA1, movedA2]) {
    await salesA
      .call('patch', url, {
        action: 'edit',
        deal_id: deal.id,
        updated_at: deal.updated_at,
        sales_next_step: 'Old owner edit',
      })
      .expect(403);
    const edited = (
      await salesC
        .call('patch', url, {
          action: 'edit',
          deal_id: deal.id,
          updated_at: deal.updated_at,
          sales_next_step: 'New owner edit',
        })
        .expect(200)
    ).body.opportunities as Opportunity[];
    assert.equal(edited.find((o) => o.id === deal.id)?.sales_next_step, 'New owner edit');
  }
});

test('QA 4 - independent closure after reopening replaces signed terms and locks the Sales form', async (t) => {
  const f = await fixture(t);
  const { url, lead } = company(f);
  const path = f.base + '/leads/' + lead;
  const terms = {
    outcome: 'WON',
    plan: 'Starter',
    monthly_value: 850,
    setup_fee: 50,
    minimum_term_months: 3,
    currency: 'USD',
    reason_code: 'Speed',
  };
  await f.sales.call('put', path + '/sales/deal', terms).expect(200);
  await f
    .admin('put', path + '/pipeline-status', {
      from: 'WON',
      status: 'PROPOSAL',
      reason: 'Return to discussions',
    })
    .expect(200);
  const first = (await f.admin('get', url)).body.opportunities[0];
  assert.equal(first.stage, 'OPEN');
  assert.equal(first.monthly_value, null);
  assert.equal(first.reason_code, null);
  assert.equal((await f.admin('get', path + '/sales')).body.deal, null);
  const edited = (
    await f
      .admin('patch', url, {
        action: 'edit',
        deal_id: first.id,
        updated_at: first.updated_at,
        expected_value: 950,
      })
      .expect(200)
  ).body.opportunities[0];
  await f
    .admin('patch', url, {
      action: 'close',
      deal_id: first.id,
      updated_at: edited.updated_at,
      outcome: 'LOST',
      reason_code: 'Timing',
    })
    .expect(200);
  const sales = (await f.admin('get', path + '/sales')).body;
  assert.equal(sales.deal.outcome, 'LOST');
  assert.equal(sales.deal.monthly_value, 950);
  assert.equal(sales.deal.reason_code, 'Timing');
  assert.equal(sales.deal.setup_fee, null);
  await f
    .admin('put', path + '/sales/deal', {
      ...terms,
      updated_at: sales.deal.updated_at,
      opportunity_updated_at: sales.opportunity_updated_at,
    })
    .expect(409);
  assert.equal((await f.admin('get', url)).body.opportunities[0].stage, 'LOST');
});

test('QA 7 - deal creation retries count once and distinct submissions can match', async (t) => {
  const f = await fixture(t);
  const { url } = company(f);
  const submit = (body: object) => f.sales.call('patch', url, body).expect(200);
  await Promise.all([submit(offer), submit(offer)]);
  assert.equal((await f.admin('get', url)).body.opportunities.length, 1);
  const another = { ...offer, request_id: randomUUID() };
  await Promise.all([submit(another), submit(another)]);
  assert.equal((await f.admin('get', url)).body.opportunities.length, 2);
  await f.sales.call('patch', url, { ...another, expected_value: 5000 }).expect(409);
});

test('QA 4 - existing mismatched Sales terms cannot override the recorded opportunity', async (t) => {
  const f = await fixture(t);
  const { lead } = company(f);
  const sales = f.base + '/leads/' + lead + '/sales';
  const terms = {
    outcome: 'WON',
    plan: 'Starter',
    monthly_value: 850,
    currency: 'USD',
    reason_code: 'Speed',
  };
  await f.admin('put', sales + '/deal', terms).expect(200);
  // Simulate the pre-fix state where the legacy link survived an independent close.
  f.db
    .prepare(
      `UPDATE opportunities SET stage='LOST',monthly_value=950,reason_code='Timing',
    updated_at='2026-12-15T08:00:00Z' WHERE project_id=? AND lead_id=?`,
    )
    .run(f.id, lead);
  const current = (await f.admin('get', sales).expect(200)).body;
  assert.equal(current.deal.outcome, 'LOST');
  assert.equal(current.deal.monthly_value, 950);
  await f
    .admin('put', sales + '/deal', {
      ...terms,
      updated_at: current.deal.updated_at,
      opportunity_updated_at: current.opportunity_updated_at,
    })
    .expect(409);
});

for (const signed of [false, true]) {
  test(
    'delta: reconcile pre-upgrade reopen ' + (signed ? 'with signed terms' : 'without terms'),
    async (t) => {
      const f = await fixture(t);
      const { db, id } = f;
      const { lead } = company(f);
      const independent = company(f, 'Independent').lead;
      db.exec(`
      DELETE FROM meta WHERE key='opportunities_reopen_v1';
      DROP TRIGGER opportunity_reopen;
      DROP TRIGGER opportunity_on_deal_insert;
      UPDATE sales_handoffs SET expected_value=900 WHERE project_id=${id};
      INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause)
      SELECT project_id,id,'PROPOSAL','WON','Team','2026-11-04','person' FROM leads WHERE project_id=${id};
    `);
      if (signed)
        db.prepare(
          `INSERT INTO deals(project_id,lead_id,outcome,plan,monthly_value,currency,
      setup_fee,minimum_term_months,reason_code,created_by_id,created_by,created_at,updated_at)
      VALUES(?,?,'WON','Support',500,'AED',25,3,'Speed',?,'Manager','2026-11-04','2026-11-04')`,
        ).run(id, lead, f.manager);
      assert.equal(migrateOpportunities(db), 2);
      db.prepare(
        "UPDATE opportunities SET reason_code='Speed' WHERE project_id=? AND lead_id=?",
      ).run(id, independent);
      db.exec(`
      INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause)
      SELECT project_id,id,'WON','PROPOSAL','Team','2026-11-06','person' FROM leads WHERE project_id=${id};
    `);
      if (signed)
        db.prepare(
          "UPDATE opportunities SET stage='OPEN',closed_at=NULL WHERE project_id=? AND lead_id=?",
        ).run(id, lead);
      const rows = () =>
        db
          .prepare('SELECT * FROM opportunities WHERE project_id=? ORDER BY lead_id')
          .all(id) as (Opportunity & {
          plan: string;
          setup_fee: number | null;
          minimum_term_months: number | null;
        })[];
      const original = rows()[1];
      installOpportunitiesSchema(db);
      const after = rows();
      installOpportunitiesSchema(db);
      assert.deepEqual(rows(), after);
      assert.deepEqual(after[1], original);
      const row = after[0];
      assert.equal(row.stage, 'OPEN');
      assert.equal(row.closed_at, null);
      assert.equal(row.expected_value, 900);
      assert.equal(row.plan, '');
      assert.equal(row.monthly_value, null);
      assert.equal(row.reason_code, null);
      assert.equal(row.setup_fee, null);
      assert.equal(row.minimum_term_months, null);
      if (signed)
        assert.equal(
          db
            .prepare('SELECT plan FROM deals WHERE project_id=? AND lead_id=?')
            .pluck()
            .get(id, lead),
          'Support',
        );
      assert.deepEqual(db.pragma('foreign_key_check'), []);
    },
  );
}

test('delta: legacy creation deduplication expires and closes with the original deal', async (t) => {
  const f = await fixture(t);
  const { url } = company(f);
  const create = async () => (await f.admin('patch', url, offer).expect(200)).body.opportunities;
  const [first] = await create();
  await f
    .admin('patch', url, {
      action: 'close',
      deal_id: first.id,
      updated_at: first.updated_at,
      outcome: 'WON',
      reason_code: 'Speed',
    })
    .expect(200);
  assert.equal((await create()).length, 2);
  assert.equal((await create()).length, 2);
  f.setClock('2026-12-15T04:00:00Z');
  assert.equal((await create()).length, 3);
});
