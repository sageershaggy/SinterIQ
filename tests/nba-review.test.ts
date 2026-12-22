// Reproductions for the Codex review of Track A (findings 1-9). Each test failed before its fix.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import type { Generate } from '../server/ai';
import { configKey } from '../server/assistant/settings';
import { saveProjectAi } from '../server/project-ai';
import { daysAgo, headers, nbaFixture, now, old } from './nba-fixture';

const at = Date.parse(now);

function stubEngine(reply: (input: unknown) => unknown, sent: unknown[] = []) {
  return {
    sent,
    engine: () => ({
      kind: 'agy' as const,
      send: async (_system: string, input: unknown) => {
        sent.push(input);
        return reply(input);
      },
    }),
  };
}

function company(t: TestContext) {
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.checkRun(5, daysAgo(40));
  return f;
}

const clientEnv = { IMT_FUNDING_MODE: 'strict' };
const client = {
  provider: 'openai_compatible' as const,
  preset: 'openrouter' as const,
  base_url: 'https://openrouter.ai/api/v1',
  model: 'client-model',
};
const clientKey = 'client-project-key-123456';

async function clientRanking(t: TestContext, spy: Generate) {
  const { resolveNbaEngine } = await import('../server/nba/rank');
  Object.assign(process.env, clientEnv);
  t.after(() => {
    for (const k of ['IMT_FUNDING_MODE', 'IMT_ASSISTANT_CHAT', 'IMT_ASSISTANT_TESTED'])
      delete process.env[k];
  });
  const f = company(t);
  const manager = { id: 1, name: 'Manager', role: 'admin' as const };
  saveProjectAi(
    f.db,
    f.secrets,
    1,
    { source: 'project_key', ...client, api_key: clientKey, revision: 0 },
    manager,
  );
  saveProjectAi(
    f.db,
    f.secrets,
    1,
    { source: 'project_key', assistant_enabled: true, revision: 1 },
    manager,
  );
  // Chat is locked on this server (IMT_ASSISTANT_CHAT unset): no paid ranking.
  assert.equal(resolveNbaEngine(f.db, f.secrets, spy, 1), null);
  process.env.IMT_ASSISTANT_CHAT = '1';
  // The model was never tested: still no paid ranking.
  assert.equal(resolveNbaEngine(f.db, f.secrets, spy, 1), null);
  process.env.IMT_ASSISTANT_TESTED = configKey({ ...client, api_key: clientKey });
  const engine = () => resolveNbaEngine(f.db, f.secrets, spy, 1, () => at);
  return { db: f.db, clock: () => at, engine };
}

test('client ranking caps provider output even on compatibility retry', async (t) => {
  const { generate } = await import('../server/ai');
  const limits: number[] = [];
  const f = await clientRanking(t, async (config, system, input, options) => {
    const response = await generate(config, system, input, options, async (url, request) => {
      limits.push(JSON.parse(request!.body!).max_tokens);
      const retry = limits.length === 1;
      return {
        url,
        contentType: 'application/json',
        status: retry ? 400 : 200,
        text: retry ? 'temperature' : JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
      };
    });
    return response.data;
  });
  await f.engine()!.send('system', { candidates: [] });
  assert.deepEqual(limits, [600, 600]);
});

test('daily ranking usage counts dispatches and survives provider failure', async (t) => {
  const { rankRecord } = await import('../server/nba/worker');
  const calls: number[][] = [];
  const f = await clientRanking(t, async () => {
    calls.push(usage());
    throw new Error('Lost response');
  });
  const usage = () =>
    f.db.prepare('SELECT used FROM nba_usage ORDER BY project_id').pluck().all() as number[];
  f.db.prepare(
    "INSERT INTO assistant_budget(id,month,reserved,used,created_at,project_id,funding,settled_at) VALUES('spent',?,5000000,5000000,?,1,'project',?)",
  ).run(now.slice(0, 7), now, now);
  await rankRecord(f, 1, 5);
  assert.deepEqual(calls, []);
  assert.ok(usage().every((n) => n === 0), 'no daily charge before dispatch');
  f.db.exec(
    "DELETE FROM assistant_budget WHERE id='spent'; INSERT INTO nba_settings(project_id,daily_limit) VALUES(1,1)",
  );
  await rankRecord(f, 1, 5);
  await rankRecord(f, 1, 5);
  assert.deepEqual(calls, [[1, 1]]);
  assert.deepEqual(usage(), [1, 1]);
});

test('1. client ranking needs live Assistant readiness and uses the monthly Assistant budget', async (t) => {
  const calls: string[] = [];
  const f = await clientRanking(t, async (_config, _system, _input, options) => {
    calls.push(options.op);
    options.onUsage?.({ input_tokens: 100, output_tokens: 20, model: 'client-model' });
    return { order: ['check'], facts: {} };
  });
  const engine = f.engine();
  assert.equal(engine?.kind, 'client');
  await engine!.send('system', { candidates: [] });
  const row = f.db
    .prepare('SELECT project_id,funding,used,settled_at FROM assistant_budget')
    .get() as { project_id: number; funding: string; used: number; settled_at: string | null };
  assert.equal(row.project_id, 1);
  assert.equal(row.funding, 'project');
  assert.equal(row.used, 120);
  assert.ok(row.settled_at);
  // Monthly budget spent: refused before the provider is called.
  f.db
    .prepare(
      "INSERT INTO assistant_budget(id,month,reserved,used,created_at,project_id,funding,settled_at) VALUES('spent',?,5000000,5000000,?,1,'project',?)",
    )
    .run(now.slice(0, 7), now, now);
  const before = calls.length;
  await assert.rejects(engine!.send('system', { candidates: [] }));
  assert.equal(calls.length, before);
});

test('2. a workspace-wide daily ceiling and a Manager-only project limit', async (t) => {
  const q = await import('../server/nba/queue');
  const f = company(t);
  assert.equal(q.readWorkspaceLimit(f.db), 1000);
  assert.throws(() => q.saveWorkspaceLimit(f.db, 20001));
  q.saveWorkspaceLimit(f.db, 2);
  f.db.exec(
    `INSERT INTO projects(id,name,created_at,updated_at) VALUES(3,'Third','${old}','${old}')`,
  );
  const day = '2026-12-17';
  assert.equal(q.reserveRanking(f.db, 1, day, 200), true);
  assert.equal(q.reserveRanking(f.db, 2, day, 200), true);
  assert.equal(q.reserveRanking(f.db, 3, day, 200), false, 'workspace ceiling reached');
  assert.equal(f.db.prepare('SELECT used FROM nba_usage WHERE project_id=3').pluck().get() ?? 0, 0);
  q.saveWorkspaceLimit(f.db, 0);
  assert.equal(q.reserveRanking(f.db, 1, '2026-12-18', 200), false, '0 means rules only');
  const put = (body: object, user = 1) =>
    request(f.app).put('/api/projects/1/nba/settings').set(headers(user)).send(body);
  const { body } = await request(f.app)
    .get('/api/projects/1/nba/settings')
    .set(headers(1))
    .expect(200);
  assert.deepEqual(body, { daily_limit: 200, used_today: 1 });
  await request(f.app).get('/api/projects/1/nba/settings').set(headers(2)).expect(403);
  await put({ daily_limit: 0 }, 2).expect(403);
  await put({ daily_limit: 5001 }).expect(400);
  await put({ daily_limit: 0, extra: 1 }).expect(400);
  await put({ daily_limit: 0 }).expect(200);
  assert.equal(q.readDailyLimit(f.db, 1), 0);
  f.db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
  await put({ daily_limit: 10 }).expect(403);
});

test('3. a saved order applies only with the same version, permissions and a live engine', async (t) => {
  const { rankRecord, readRanking } = await import('../server/nba/rank').then(async (r) => ({
    ...r,
    ...(await import('../server/nba/worker')),
  }));
  const f = company(t);
  const { engine } = stubEngine(() => ({ order: ['details', 'check'], facts: {} }));
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  const record = { type: 'company' as const, id: 5 };
  const read = (eligible = true) =>
    readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible }).source;
  assert.equal(read(), 'ai');
  // Engine off or limit 0: rules.
  assert.equal(read(false), 'rules');
  // Through the route there is no engine in tests, so the saved order must not show.
  const { body } = await request(f.app)
    .get('/api/projects/1/nba?type=company&id=5')
    .set(headers(2));
  assert.equal(body.source, 'rules');
  // The company changed after ranking (a note-free revision bump): rules again.
  f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=5').run();
  assert.equal(read(), 'rules');
  // Re-rank, then a training change invalidates it.
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  assert.equal(read(), 'ai');
  f.db.prepare('UPDATE projects SET active_version=active_version+1 WHERE id=1').run();
  assert.equal(read(), 'rules');
});

test('4. the worker re-checks each viewer before dispatch and before saving', async (t) => {
  const { rankRecord } = await import('../server/nba/worker');
  const f = company(t);
  f.db.exec(
    `INSERT INTO nba_views(project_id,account_id,record_id,viewed_at) VALUES(1,1,5,'${daysAgo(1)}')`,
  );
  // While the Manager's ranking is pending, the BDA is removed from the project.
  const first = stubEngine(() => {
    f.db.prepare('DELETE FROM project_members WHERE project_id=1 AND account_id=2').run();
    return { order: ['check'], facts: {} };
  });
  assert.equal(await rankRecord({ db: f.db, clock: () => at, engine: first.engine }, 1, 5), 1);
  assert.equal(first.sent.length, 1, 'the removed BDA is never dispatched');
  // While the BDA's own ranking is pending, the account is deactivated: nothing is saved.
  f.db.exec('DELETE FROM nba_rankings; DELETE FROM nba_views;');
  f.db
    .prepare(
      "INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,2,'Manager',?)",
    )
    .run(old);
  const second = stubEngine(() => {
    f.db.prepare('UPDATE accounts SET active=0 WHERE id=2').run();
    return { order: ['check'], facts: {} };
  });
  assert.equal(await rankRecord({ db: f.db, clock: () => at, engine: second.engine }, 1, 5), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_rankings').pluck().get(), 0);
});

test('5. qualification, task deletion and relinking, contact status and comments advance the version', async (t) => {
  const f = company(t);
  f.lead(6, 'ASSIGNED');
  const version = (id: number) =>
    (f.db
      .prepare("SELECT version FROM nba_versions WHERE record_type='company' AND record_id=?")
      .pluck()
      .get(id) as number) ?? 0;
  const queued = () =>
    f.db.prepare('SELECT record_id FROM nba_queue ORDER BY record_id').pluck().all() as number[];
  let v = version(5);
  f.db.prepare('UPDATE leads SET latest_run_id=NULL, qualified_revision=NULL WHERE id=5').run();
  assert.ok(version(5) > v, 'qualification fields');
  v = version(5);
  f.db.prepare("UPDATE leads SET contact_status='NOT_FOUND' WHERE id=5").run();
  assert.ok(version(5) > v, 'contact status');
  f.task(5, 2, old);
  const task = f.db.prepare('SELECT max(id) FROM tasks').pluck().get() as number;
  f.db.exec('DELETE FROM nba_queue');
  f.db.prepare('UPDATE tasks SET lead_id=6 WHERE id=?').run(task);
  assert.deepEqual(queued(), [5, 6], 'both companies when a task moves');
  f.db.exec('DELETE FROM nba_queue');
  v = version(6);
  f.db.prepare('DELETE FROM tasks WHERE id=?').run(task);
  assert.ok(version(6) > v, 'task deletion');
  assert.deepEqual(queued(), [6]);
  v = version(5);
  f.db
    .prepare(
      "INSERT INTO lead_comments(project_id,lead_id,author_id,author,body,created_at) VALUES(1,5,1,'Manager','Private comment',?)",
    )
    .run(old);
  assert.ok(version(5) > v, 'comment');
});

test('6. batches rotate across more projects than the batch size', async (t) => {
  const { nextBatch } = await import('../server/nba/queue');
  const f = nbaFixture(t);
  for (let p = 3; p <= 21; p++)
    f.db
      .prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)')
      .run(p, 'P' + p, old, old);
  f.db.exec('DELETE FROM nba_queue');
  const insert = f.db.prepare(
    "INSERT INTO nba_queue(project_id,record_type,record_id,queued_at) VALUES(?,'company',?,?)",
  );
  for (let p = 1; p <= 21; p++) for (let i = 1; i <= 5; i++) insert.run(p, p * 100 + i, old);
  const served = new Set<number>();
  for (let batch = 0; batch < 2; batch++)
    for (const row of nextBatch(f.db, 20)) served.add(row.project_id);
  assert.ok(served.has(21), 'project 21 is served within two batches');
});

test('7. outreach candidates respect suppression and the recipient limit', async (t) => {
  const { candidatesFor } = await import('../server/nba/candidates');
  const f = nbaFixture(t);
  f.lead(6, 'QUALIFIED');
  f.db.exec("UPDATE leads SET contact_email='Opted.Out@example.org' WHERE id=6");
  f.db
    .prepare(
      "INSERT INTO email_suppressions(recipient,reason,created_at) VALUES('opted.out@example.org','Unsubscribed',?)",
    )
    .run(old);
  const ids = candidatesFor(
    f.db,
    f.project(),
    f.viewer(2),
    { type: 'company', id: 6 },
    at,
    'UTC',
  ).map((c) => c.id);
  assert.ok(!ids.includes('draft') && !ids.includes('sequence'), ids.join());
});

test('8. Not now is kept per permission', async (t) => {
  const { dismiss, readRanking } = await import('../server/nba/rank');
  const f = company(t);
  const record = { type: 'company' as const, id: 5 };
  const ids = () => {
    const r = readRanking(f.db, f.project(), f.viewer(2), record, at);
    return [r.next, ...r.also].map((i) => i?.id);
  };
  dismiss(f.db, 1, f.viewer(2), record, 'details', at);
  assert.ok(!ids().includes('details'));
  // Ownership moves: different permissions, so the old Not now no longer applies.
  f.db.prepare('UPDATE leads SET assigned_to=1 WHERE id=5').run();
  assert.ok(ids().includes('details'));
});

test('9. chat prompts are left out when chat is not available', async (t) => {
  const { readRanking } = await import('../server/nba/rank');
  const f = nbaFixture(t);
  f.lead(10, 'CALL_BOOKED');
  f.handoff(10, 3);
  f.call(10, '2026-12-18T10:00:00.000Z');
  const { body } = await request(f.app)
    .get('/api/projects/1/nba?type=company&id=10')
    .set(headers(1))
    .expect(200);
  const all = [body.next, ...body.also].filter(Boolean).map((i: { id: string }) => i.id);
  assert.ok(!all.includes('prepare'), all.join());
  const live = readRanking(f.db, f.project(), f.viewer(1), { type: 'company', id: 10 }, at, {
    chat: true,
  });
  assert.equal(live.next?.id, 'prepare');
});
