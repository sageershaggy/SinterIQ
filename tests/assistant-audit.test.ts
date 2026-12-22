import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import {
  argsFingerprint,
  newTurnId,
  purgeToolEvents,
  recordToolEvent,
  toolAlerts,
} from '../server/assistant/audit';
import { toolsEnabled } from '../server/assistant/guard';
import { installAssistantSchema } from '../server/assistant/schema';
import { hash } from '../server/database';
import { omittedTables } from '../server/export-projections';
import { assertExportCoverage } from '../server/workspace-export';

const now = Date.parse('2026-12-21T12:00:00Z');
const base = '/api/projects/1/assistant/';
const block = 'members/1/block';
const event = { accountId: 1, projectId: 1, tool: 'tasks', action: 'list', outcome: 'ok' } as const;

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-tool-audit-'));
  let time = now;
  const { db, app, secrets } = createApp({ dataDir: dir, runJobs: false, clock: () => time });
  const original = process.env.ASSISTANT_TOOLS;
  delete process.env.ASSISTANT_TOOLS;
  t.after(() => {
    if (original === undefined) delete process.env.ASSISTANT_TOOLS;
    else process.env.ASSISTANT_TOOLS = original;
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const [i, role] of ['admin', 'researcher', 'sales', 'researcher', 'admin'].entries()) {
    const id = i + 1;
    db.prepare(
      `INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at)
      VALUES(?,?,?,?,'unused',1,datetime('now'))`,
    ).run(id, 'user' + id, 'Person ' + id, role);
    db.prepare(
      'INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,?,?)',
    ).run(hash(String(id).repeat(64)), id, 'csrf', Date.now() + 120000);
  }
  db.exec(`
    INSERT INTO projects(id,name,created_at,updated_at) VALUES
      (1,'One',datetime('now'),datetime('now')), (2,'Two',datetime('now'),datetime('now'));
    INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES
      (1,2,'Manager',datetime('now')),(1,3,'Manager',datetime('now')),(2,4,'Manager',datetime('now'));
  `);
  function api(id: number) {
    const headers = {
      Cookie: 'innovista_session=' + String(id).repeat(64),
      'X-Requested-With': 'Innovista',
      'X-CSRF-Token': 'csrf',
    };
    return {
      get: (query = '') =>
        request(app)
          .get(base + 'audit' + query)
          .set(headers),
      put: (route: string, body: object) =>
        request(app)
          .put(base + route)
          .set(headers)
          .send(body),
    };
  }
  return {
    db,
    app,
    secrets,
    api,
    at: (value: number) => {
      time = value;
    },
  };
}

test('events store only fixed metadata and stable keyed fingerprints, including card events', (t) => {
  const { db, secrets } = fixture(t);
  const turnId = newTurnId();
  assert.notEqual(turnId, newTurnId());
  const args = {
    title: 'Private marker',
    nested: { owner: 'Person 1', email: 'private@example.com' },
  };
  const reordered = {
    nested: { email: args.nested.email, owner: args.nested.owner },
    title: args.title,
  };
  const key = Buffer.from(secrets.fingerprint('assistant-tool-arguments:v1'), 'hex');
  const expected = createHmac('sha256', key).update(JSON.stringify(reordered)).digest('hex');
  assert.equal(argsFingerprint(args), expected);
  assert.equal(argsFingerprint(reordered), expected);
  assert.notEqual(argsFingerprint({ ...args, title: 'different' }), expected);
  const planId = randomUUID();
  recordToolEvent(db, { ...event, turnId, args, rows: 2, planId });
  for (const kind of ['confirm', 'cancel', 'undo'] as const)
    recordToolEvent(db, { ...event, turnId, event: kind, planId });
  recordToolEvent(db, {
    ...event,
    turnId: 'Private marker',
    planId: 'Private marker',
    outcome: 'error',
    tool: 'Person 1',
    action: 'private@example.com',
    code: 'Private marker',
  });
  const rows = db
    .prepare('SELECT * FROM assistant_tool_events WHERE project_id=1 ORDER BY id')
    .all() as Record<string, unknown>[];
  assert.deepEqual(
    rows.map((r) => r.event),
    ['call', 'confirm', 'cancel', 'undo', 'call'],
  );
  assert.deepEqual(rows[0], {
    id: 1,
    created_at: new Date(now).toISOString(),
    turn_id: turnId,
    account_id: 1,
    project_id: 1,
    tool: 'tasks',
    action: 'list',
    args_fp: expected,
    outcome: 'ok',
    code: null,
    rows: 2,
    plan_id: planId,
    event: 'call',
  });
  assert.deepEqual(
    rows.map((r) => r.plan_id),
    [planId, planId, planId, planId, null],
  );
  assert.doesNotMatch(JSON.stringify(rows), /Person 1|Private marker|private@example.com/);
  assertExportCoverage(db);
  for (const table of [
    'assistant_tool_events',
    'assistant_tool_usage',
    'assistant_tool_settings',
    'assistant_blocked',
  ])
    assert.ok(omittedTables[table]);
});

test('upgrading integer plan IDs preserves events and keeps new UUIDs on reinstall', async (t) => {
  const { db, api } = fixture(t);
  db.exec(`
    ALTER TABLE assistant_tool_events DROP COLUMN plan_id;
    ALTER TABLE assistant_tool_events ADD COLUMN plan_id INTEGER;
    INSERT INTO assistant_tool_events(created_at,turn_id,account_id,project_id,tool,outcome,plan_id)
    VALUES('then','original',1,1,'tasks','ok',11);
  `);
  installAssistantSchema(db);
  assert.deepEqual(
    db
      .prepare("SELECT type FROM pragma_table_info('assistant_tool_events') WHERE name='plan_id'")
      .get(),
    { type: 'TEXT' },
  );
  const planId = randomUUID();
  recordToolEvent(db, { ...event, turnId: newTurnId(), planId });
  recordToolEvent(db, { ...event, turnId: newTurnId(), planId: '11' });
  installAssistantSchema(db);
  const { events } = (await api(1).get().expect(200)).body;
  assert.deepEqual(
    events.map((row: { plan_id: string | null }) => row.plan_id),
    [null, planId, null],
  );
  assert.equal(events[2].turn_id, 'original');
});

test('retention removes only events strictly older than 180 days', (t) => {
  const { db, at } = fixture(t);
  const cutoff = now - 180 * 86400000;
  for (const stamp of [cutoff - 1, cutoff, now]) {
    at(stamp);
    recordToolEvent(db, { ...event, turnId: newTurnId() });
  }
  assert.equal(purgeToolEvents(db, now), 1);
  assert.equal(purgeToolEvents(db, now), 0);
  assert.deepEqual(
    db.prepare('SELECT id FROM assistant_tool_events ORDER BY id').pluck().all(),
    [2, 3],
  );
});

test('hourly alerts count only refusals for this project and account', (t) => {
  const { db, at } = fixture(t);
  function refuse(accountId: number, n: number, code = 'forbidden', projectId = 1) {
    for (let i = 0; i < n; i++)
      recordToolEvent(db, {
        ...event,
        turnId: newTurnId(),
        accountId,
        projectId,
        outcome: 'refused',
        code,
      });
  }
  at(now - 3600001);
  refuse(3, 2);
  at(now + 1);
  refuse(3, 2);
  at(now);
  refuse(1, 4);
  refuse(2, 2, 'daily_limit');
  refuse(2, 1, 'daily_limit', 2);
  refuse(3, 4);
  recordToolEvent(db, {
    ...event,
    turnId: newTurnId(),
    accountId: 2,
    outcome: 'error',
    code: 'daily_limit',
  });
  assert.deepEqual(toolAlerts(db, 1, now), []);
  refuse(1, 1);
  refuse(2, 1, 'daily_limit');
  assert.deepEqual(toolAlerts(db, 1, now), [
    { accountId: 1, refusals: 5, limitHits: 0 },
    { accountId: 2, refusals: 3, limitHits: 3 },
  ]);
});

test('Manager audit pages use a stable ID cursor, scope filters and keep project-wide alerts', async (t) => {
  const { db, api } = fixture(t);
  const manager = api(1);
  for (let i = 0; i < 51; i++) recordToolEvent(db, { ...event, turnId: newTurnId() });
  for (let i = 0; i < 3; i++)
    recordToolEvent(db, {
      ...event,
      turnId: newTurnId(),
      accountId: 2,
      outcome: 'refused',
      code: 'daily_limit',
    });
  recordToolEvent(db, { ...event, turnId: newTurnId(), projectId: 2 });
  const page = await manager
    .get('?account=1&outcome=ok')
    .expect(200)
    .expect('Cache-Control', 'no-store');
  assert.equal(page.body.events.length, 50);
  assert.equal(page.body.events[0].id, 51);
  assert.equal(page.body.next_before, 2);
  assert.deepEqual(page.body.alerts, [{ accountId: 2, refusals: 3, limitHits: 3 }]);
  const next = await manager.get('?before=2').expect(200);
  assert.equal(next.body.events.length, 1);
  assert.equal(next.body.events[0].id, 1);
  assert.equal(next.body.next_before, null);
  assert.equal((await manager.get('?outcome=refused').expect(200)).body.events.length, 3);
  assert.equal((await manager.get('?account=2&outcome=ok').expect(200)).body.events.length, 0);
  for (const query of [
    '?account=0',
    '?before=-1',
    '?account=1&account=2',
    '?outcome=no',
    '?limit=100',
  ])
    await manager.get(query).expect(400);
});

test('settings validate partial edits and block active project members including Managers', async (t) => {
  const { db, api } = fixture(t);
  const manager = api(1);
  assert.deepEqual((await manager.get()).body.settings, { assistant_send_enabled: false, off: false, daily_limit: 300 });
  for (const body of [
    {},
    { off: 1 },
    { off: true, extra: 1 },
    { daily_limit: 49 },
    { daily_limit: 5001 },
    { daily_limit: 50.5 },
    { daily_limit: '50' },
  ])
    await manager.put('tools', body).expect(400);
  await manager.put('tools', { off: true, daily_limit: 50 }).expect(200);
  assert.deepEqual(toolsEnabled(db, 1, 1), { ok: false, code: 'project_off' });
  assert.deepEqual((await manager.put('tools', { daily_limit: 5000 }).expect(200)).body, {
    assistant_send_enabled: false,
    off: true,
    daily_limit: 5000,
  });
  await manager.put('tools', { off: false }).expect(200);
  for (const body of [{}, { blocked: 'true' }, { blocked: true, extra: 1 }])
    await manager.put(block, body).expect(400);
  await manager.put('members/4/block', { blocked: true }).expect(404);
  db.exec('UPDATE accounts SET active=0 WHERE id=3');
  await manager.put('members/3/block', { blocked: true }).expect(404);
  for (const id of [1, 2, 5]) {
    await manager.put('members/' + id + '/block', { blocked: true }).expect(200);
    assert.deepEqual(toolsEnabled(db, 1, id), { ok: false, code: 'person_blocked' });
    assert.deepEqual(toolsEnabled(db, 2, id), { ok: true });
  }
  const state = (await manager.get().expect(200)).body;
  assert.deepEqual(state.settings, { assistant_send_enabled: false, off: false, daily_limit: 5000 });
  assert.deepEqual(state.blocked, [1, 2, 5]);
  await manager.put(block, { blocked: false }).expect(200);
  assert.deepEqual(toolsEnabled(db, 1, 1), { ok: true });
});

test('only signed-in Managers outside View as can access active-project controls', async (t) => {
  const { db, app, api } = fixture(t);
  async function check(id: number, status: number) {
    await api(id).get().expect(status);
    await api(id).put('tools', { off: true }).expect(status);
    await api(id).put(block, { blocked: true }).expect(status);
  }
  await request(app)
    .get(base + 'audit')
    .expect(401);
  await check(2, 403);
  await check(3, 403);
  await check(4, 403);
  await request(app)
    .put(base + 'tools')
    .set('Cookie', 'innovista_session=' + '1'.repeat(64))
    .set('X-Requested-With', 'Innovista')
    .send({ off: true })
    .expect(403);
  db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
  await check(1, 403);
  db.exec(
    "UPDATE sessions SET view_as_account_id=NULL; UPDATE projects SET archived_at=datetime('now') WHERE id=1",
  );
  await check(1, 409);
  assert.deepEqual(toolsEnabled(db, 1, 1), { ok: true });
});
