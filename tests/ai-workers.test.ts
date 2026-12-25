import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { AiUnavailable, contextOf } from '../server/ai-dispatch';
import { workerManagerFile } from '../server/ai-workers';
import type { WorkerUsage } from '../shared/ai-workers';
import {
  bridgeContainersFile, claudeContainers, claudeContainersFile, claudeWorkerFile, containerUrl, extraBridges,
} from '../server/funding';
import { readQuota, rememberQuota } from '../server/agy-quota';
import { fallbackOrder, setWorkerControl, workerName } from '../server/worker-controls';
import { saveProjectAi } from '../server/project-ai';
import { fixture } from './unavailable-fixture';

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 400; i++) if (await ready()) return; else await pause(10);
  assert.fail('Timed out: ' + what);
}
type Answer = [number, object];
async function server(t: TestContext, answer: (req: IncomingMessage, body: string) => Answer) {
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) body += chunk;
    const [status, data] = answer(req, body);
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  t.after(() => { http.close(); http.closeAllConnections(); });
  return 'http://127.0.0.1:' + (http.address() as { port: number }).port;
}
function dataDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-ai-workers-'));
  const before = process.env.INNOVISTA_DATA_DIR;
  process.env.INNOVISTA_DATA_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.INNOVISTA_DATA_DIR;
    else process.env.INNOVISTA_DATA_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    containers: (...urls: string[]) => fs.writeFileSync(path.join(dir, claudeContainersFile),
      JSON.stringify(urls.map((url) => ({ url, token: '1'.repeat(64) })))),
    manager: (url: string) => fs.writeFileSync(path.join(dir, workerManagerFile),
      JSON.stringify({ url, token: '2'.repeat(64) })),
  };
}
const judgement = {
  decision: 'QUALIFIED', score: 100, confidence: 90, summary: 'Makes pumps.',
  criteria: [{ criterion: 'Manufactures pumps', outcome: 'UNKNOWN', evidence: 'No verified evidence.', source_ids: [] }],
  exclusions: [], gaps: [], next_steps: [],
};
type View = { fallbacks: { revision: number; workers: string[] }; all_paused: boolean; waiting: number; add: Record<'claude' | 'agy' | 'codex', string>; added?: string;
  workers: { key: string; id: string; name: string; usual_name: string; paused: boolean; state: string; active: number; limit: number; max: number; done_today: number;
    can_delete: boolean; can_sign_in: boolean; sign_in_ends: string | null; usage: WorkerUsage }[] };
const one = (body: View, key: string) => body.workers.find((worker) => worker.key === key)!;

/** An app whose bulk checks wait until they are let through. */
async function setup(
  t: TestContext, count: number, codex: boolean | 'same' = true, health: { agy?: object; codex?: object } = {},
) {
  const open = setInterval(() => {}, 1000);
  t.after(() => clearInterval(open));
  const held: { key: string; release: () => void; refuse: () => void }[] = [];
  const f = fixture(t, {
    haltPollMs: 20, stopGraceMs: 500, workerPollMs: 10, workerPauseMs: 40,
    generate: async (config, _system, _input, options) => {
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      const job = contextOf(config)?.jobToken;
      await new Promise<void>((release, reject) => { held.push({ key: job?.helper ?? job?.engine ?? '', release,
        refuse: () => reject(new AiUnavailable('unreachable')) }); });
      return judgement;
    },
  });
  const uid = f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get();
  const agy = await server(t, () => [200, { slots: 3, ...health.agy }]);
  const env = {
    IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: uid, IMT_AGY_PROJECTS: uid,
    AGY_BRIDGE_URL: agy, AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    ...(codex && { CODEX_BRIDGE_URL: codex === 'same' ? agy : await server(t, () => [200, { slots: 1, ...health.codex }]), CODEX_BRIDGE_TOKEN: 'b'.repeat(64) }),
  };
  Object.assign(process.env, env);
  t.after(() => { for (const key of Object.keys(env)) delete process.env[key]; });
  saveProjectAi(f.db, f.secrets, 1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' });
  f.db.prepare("INSERT INTO settings(key,value) VALUES('qualification_limits',?)")
    .run(JSON.stringify({ email_code_required: false, bda_batch_size: 10, bda_hourly_cap: 30, monthly_limit_usd: null }));
  const ids: number[] = [];
  for (let i = 1; i <= count; i++)
    ids.push(await f.lead({ name: 'Works ' + i, website: 'https://works' + i + '.example.org' }));
  if (count) {
    const selection = { scope: 'ids', lead_ids: ids };
    const estimate = await f.post('qualification-jobs/estimate', { selection }).expect(200);
    await f.post('qualification-jobs', { ...selection, confirmation_token: estimate.body.confirmation_token }).expect(201);
      // Workers only share the work of a bulk import, so the job is made part of one.
      f.db.prepare("INSERT OR IGNORE INTO lead_library_config(id,drive_folder_id,service_account_email,key_secret,connected_at,connected_by) VALUES(1,'x','x','x','x','x')").run();
      f.db.prepare("INSERT OR IGNORE INTO bulk_imports(id,project_id,owner_id,config,zone) VALUES(1,1,1,'{}','UTC')").run();
      f.db.prepare("UPDATE bulk_import_runs SET finished_at=1 WHERE finished_at IS NULL").run();
      const run = f.db.prepare(
        "INSERT INTO bulk_import_runs(project_id,import_id,owner_id,config,pairs,status,scheduled_at,started_at) VALUES(1,1,1,'{}','[]','checking',1,1)",
      ).run().lastInsertRowid;
      f.db.prepare("UPDATE qualification_jobs SET bulk_run_id=?,workers_json=? WHERE id=(SELECT MAX(id) FROM qualification_jobs)")
      .run(run, JSON.stringify(['agy', 'codex', 'computer', ...claudeContainers().map((c) => workerName(c.key))].map((key) => ({ key, limit: 99 }))));
  }
  let { app } = f;
  const api = (method: 'get' | 'post' | 'put' | 'delete', url = '', body?: object) =>
    request(app)[method]('/api/ai-workers' + url)
      .set({ Cookie: 'innovista_session=' + '1'.repeat(64), 'X-Requested-With': 'Innovista', 'X-CSRF-Token': 'csrf' })
      .send(body);
  const drain = async () => {
    for (let pass = 0; pass < 600 && (await f.qualificationJobs.drain(1)) === 'wait'; pass++) await pause(20);
  };
  const restart = () => { const next = f.restart(); app = next.app; return next.db; };
  return { ...f, api, held, drain, restart, status: () => f.db.prepare(
    'SELECT status,done,failed FROM qualification_jobs WHERE project_id=1 ORDER BY id DESC').get() };
}

test('a Manager pauses, limits and resumes workers while a bulk job runs', async (t) => {
  const data = dataDir(t);
  const claude = await server(t, () => [200, { auth: 'signed_in', slots: 4, max: 4, sign_in_ends: '2027-01-20T00:00:00.000Z' }]);
  data.containers(claude);
  const f = await setup(t, 12);
  const key = 'local-' + new URL(claude).port;
  await f.api('put', '/agy', { paused: true }).expect(200);
  await f.api('put', '/' + key, { limit: 2 }).expect(200);
  const tooMany = await f.api('put', '/' + key, { limit: 5 }).expect(400);
  assert.match(tooMany.body.error, /at most 4/);
  await f.api('put', '/' + key, {}).expect(400);
  await f.api('put', '/nobody', { paused: true }).expect(404);
  const running = f.drain();
  await until(() => f.held.length === 3, 'two on Claude and one on Codex');
  await pause(100);
  assert.deepEqual(f.held.map((check) => check.key).sort(), ['codex', claude, claude].sort());

  let view = (await f.api('get').expect(200)).body as View;
  assert.equal(view.waiting, 9);
  assert.deepEqual([one(view, 'agy').state, one(view, 'agy').max], ['paused', 3]);
  assert.deepEqual([one(view, key).state, one(view, key).active, one(view, key).limit], ['working', 2, 2]);
  assert.equal(one(view, key).sign_in_ends, '2027-01-20T00:00:00.000Z');
  assert.equal(one(view, key).can_delete, false, 'not made by this server');

  // Pausing all keeps the checks in progress and the job, and hands out nothing new.
  view = (await f.api('put', '/all', { paused: true }).expect(200)).body;
  assert.deepEqual([view.all_paused, one(view, key).state, one(view, 'agy').state], [true, 'finishing', 'paused']);
  assert.deepEqual([one(view, key).paused, one(view, 'agy').paused], [false, true], 'its own setting is kept');
  for (const check of f.held.splice(0)) check.release();
  await until(() => (f.status() as { done: number }).done === 3, 'the checks in progress to finish');
  await pause(100);
  assert.equal(f.held.length, 0);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 3, failed: 0 });

  await f.api('put', '/agy', { paused: false }).expect(200);
  view = (await f.api('put', '/all', { paused: false }).expect(200)).body;
  await until(() => f.held.length === 6, 'agy to join in');
  assert.equal(f.held.filter((check) => check.key === 'agy').length, 3);
  // With a lower number, the first to finish does not start another while two still run.
  await f.api('put', '/agy', { limit: 1 }).expect(200);
  const agy = f.held.filter((check) => check.key === 'agy');
  for (const check of agy.slice(0, 2)) check.release();
  await until(() => (f.status() as { done: number }).done === 5, 'two agy checks');
  await pause(100);
  assert.equal(f.held.filter((check) => check.key === 'agy').length, 3, 'none started');
  let done = false;
  void running.then(() => { done = true; });
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 12, failed: 0 });
  view = (await f.api('get').expect(200)).body;
  assert.equal(view.workers.reduce((sum, worker) => sum + worker.done_today, 0), 12);
});

for (const [name, codex] of [['only one bridge', false], ['two names for one bridge', 'same']] as const) test('a pause also holds a bulk job that has ' + name, async (t) => {
  dataDir(t);
  const f = await setup(t, 2, codex);
  await f.api('put', '/all', { paused: true }).expect(200);
  assert.equal(await f.qualificationJobs.drain(1), 'wait');
  assert.equal(f.held.length, 0);
  await f.api('put', '/all', { paused: false }).expect(200);
  let done = false;
  void f.drain().then(() => { done = true; });
  // agy has three places, so both companies run at once.
  await until(() => f.held.length === 2, 'both checks');
  assert.equal(f.qualificationJobs.workerLoad().active.agy, 2, 'the page shows them');
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 2, failed: 0 });
});

test('a lower number also stops the Claude checks that were about to start', async (t) => {
  const data = dataDir(t);
  const claude = await server(t, () => [200, { auth: 'signed_in', slots: 3, max: 3 }]);
  data.containers(claude);
  const f = await setup(t, 6);
  for (const key of ['agy', 'codex']) await f.api('put', '/' + key, { paused: true }).expect(200);
  const key = 'local-' + new URL(claude).port;
  // Lowered at the moment the first of three takes its company.
  f.db.function('lower_limit', () => { queueMicrotask(() => setWorkerControl(f.db, key, { limit: 1 })); return 1; });
  f.db.exec(`CREATE TEMP TRIGGER lowering AFTER UPDATE OF claim_id ON qualification_job_items
    WHEN NEW.claim_id IS NOT NULL BEGIN SELECT lower_limit(); END`);
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => f.held.length, 'the first check');
  await pause(100);
  assert.equal(f.held.length, 1);
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0 });
});

test('a database error while Claude takes a company reaches the job, not the process', async (t) => {
  const data = dataDir(t);
  data.containers(await server(t, () => [200, { auth: 'signed_in', slots: 3, max: 3 }]));
  const f = await setup(t, 4);
  for (const key of ['agy', 'codex']) await f.api('put', '/' + key, { paused: true }).expect(200);
  f.db.exec(`CREATE TEMP TRIGGER failing BEFORE UPDATE OF claim_id ON qualification_job_items
    WHEN NEW.claim_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'disk trouble'); END`);
  await assert.rejects(f.qualificationJobs.drain(1), /disk trouble/);
  f.db.exec('DROP TRIGGER failing');
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0 });
});

test('Claude takes the last company again after giving it back, with the bridges paused', async (t) => {
  const data = dataDir(t);
  data.containers(await server(t, () => [200, { auth: 'signed_in', slots: 2, max: 2 }]));
  const f = await setup(t, 2);
  for (const key of ['agy', 'codex']) await f.api('put', '/' + key, { paused: true }).expect(200);
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => f.held.length === 2, 'both checks');
  const [first, last] = f.held.splice(0);
  first.release();
  await until(() => (f.status() as { done: number }).done === 1, 'the first');
  await pause(50);
  last.refuse();
  const retry = () => f.db.prepare('SELECT worker_retry FROM qualification_jobs').pluck().get() as string;
  await until(() => retry() !== '{}', 'Claude to rest');
  f.db.prepare("UPDATE qualification_jobs SET worker_retry='{}'").run();
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 2, failed: 0 });
});

test('a Claude account that is resting when a job starts joins it afterwards', async (t) => {
  const data = dataDir(t);
  const claude = await server(t, () => [200, { auth: 'signed_in', slots: 2, max: 2 }]);
  data.containers(claude);
  const f = await setup(t, 8);
  const key = 'local-' + new URL(claude).port;
  f.db.prepare('UPDATE qualification_jobs SET worker_retry=?').run(JSON.stringify({ [key]: Date.now() + 600_000 }));
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => f.held.length, 'the bridges to start');
  await pause(100);
  assert.ok(f.held.every((check) => check.key !== claude), 'it rests');
  f.db.prepare("UPDATE qualification_jobs SET worker_retry='{}'").run();
  await until(() => f.held.some((check) => check.key === claude), 'Claude to join');
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 8, failed: 0 });
});

test('agy comes back to the same job after its rest, also when the job starts during it', async (t) => {
  for (const early of [true, false]) await t.test(early ? 'already resting' : 'rests in the middle', async (t) => {
    dataDir(t);
    const f = await setup(t, 12);
    const rests = (value: object) =>
      f.db.prepare('UPDATE qualification_jobs SET worker_retry=?').run(JSON.stringify(value));
    const agy = () => f.held.filter((check) => check.key === 'agy');
    if (early) rests({ agy: Date.now() + 600_000 });
    let done = false;
    void f.drain().then(() => { done = true; });
    await until(() => f.held.length >= (early ? 1 : 4), 'the first checks');
    if (!early) {
      for (const check of agy()) { f.held.splice(f.held.indexOf(check), 1); check.refuse(); }
      await until(() => /agy/.test(f.db.prepare('SELECT worker_retry FROM qualification_jobs').pluck().get() as string), 'agy to rest');
    }
    await pause(100);
    assert.equal(agy().length, 0, 'it rests');
    assert.ok(f.held.some((check) => check.key === 'codex'), 'Codex goes on');
    rests({});
    await until(() => agy().length === 3, 'agy to come back');
    await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
    assert.deepEqual(f.status(), { status: 'DONE', done: 12, failed: 0 });
  });
});

test('a job that is told to stop does not wait for a resting worker', async (t) => {
  const data = dataDir(t);
  data.containers(await server(t, () => [200, { auth: 'signed_in', slots: 1, max: 1 }]));
  const f = await setup(t, 12);
  f.db.prepare('UPDATE qualification_jobs SET worker_retry=?').run(JSON.stringify({ agy: Date.now() + 600_000 }));
  void f.drain();
  await until(() => f.held.length === 2, 'Codex and Claude to start');
  f.db.prepare("UPDATE qualification_jobs SET last_error='The key was removed.'").run();
  await until(() => { for (const check of f.held.splice(0)) check.release();
    return (f.status() as { status: string }).status === 'STOPPED'; }, 'the job to stop');
});

test('a claim that could not be given back is taken again', async (t) => {
  dataDir(t);
  const f = await setup(t, 2);
  f.db.prepare("UPDATE qualification_job_items SET claim_id='lost',worker='agy' WHERE id=(SELECT min(id) FROM qualification_job_items)").run();
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.deepEqual(f.status(), { status: 'DONE', done: 2, failed: 0 });
});

test('each worker shows its own limits as percent used, checked before they reach the browser', async (t) => {
  const data = dataDir(t);
  const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const observedAt = at(-1), resetsAt = at(3), nextWeek = at(100);
  let usage: unknown;
  const claude = await server(t, () => [200, { auth: 'signed_in', slots: 2, max: 2, usage }]);
  data.containers(claude);
  const computer = await server(t, () => [200, { healthy: true, usage: { weekly: { used: 8, resetsAt: nextWeek, observedAt } } }]);
  const connect = (url: string) => fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, claudeWorkerFile),
    JSON.stringify({ port: Number(new URL(url).port), token: '3'.repeat(64), workers: 1 }));
  connect(computer);
  const f = await setup(t, 0, true, {
    agy: { quota: { weekly: { remaining: 0.75, resetsAt: nextWeek }, fiveHour: { remaining: 0, resetsAt }, observedAt } },
    codex: { quota: null, usage: { fiveHour: null, weekly: { used: 91, resetsAt: nextWeek, observedAt, accountId: 'private' } } },
  });
  const key = 'local-' + new URL(claude).port;
  const read = async (name: string) => one((await f.api('get').expect(200)).body, name).usage;
  assert.deepEqual(await read('agy'), {
    fiveHour: { used: 100, resetsAt, observedAt }, weekly: { used: 25, resetsAt: nextWeek, observedAt } });
  assert.deepEqual(await read('codex'), { fiveHour: null, weekly: { used: 91, resetsAt: nextWeek, observedAt } });
  assert.deepEqual(await read('computer'), { fiveHour: null, weekly: { used: 8, resetsAt: nextWeek, observedAt } });

  const none = { fiveHour: null, weekly: null };
  assert.deepEqual(await read(key), none, 'an older container reports nothing');
  const good = { used: 40, resetsAt, observedAt };
  for (const bad of [5, 'x', [], { fiveHour: 7, weekly: 'x' }, ...[
    { used: '40' }, { used: null }, { resetsAt: 'soon' }, { resetsAt: 5 }, { resetsAt: '9999-01-01T00:00:00Z' },
    { observedAt: undefined }, { observedAt: '1970-01-01T00:00:00Z' },
  ].map((wrong) => ({ fiveHour: { ...good, ...wrong } }))]) {
    usage = bad;
    assert.deepEqual(await read(key), none, JSON.stringify(bad));
  }
  usage = { fiveHour: { ...good, used: 250 }, weekly: { ...good, used: -3, observedAt: at(2) } };
  const kept = await read(key);
  assert.deepEqual([kept.fiveHour?.used, kept.weekly?.used], [100, 0]);
  assert.ok(Date.parse(kept.weekly!.observedAt) <= Date.now(), 'a fast clock cannot make a reading from the future');
  // A relay from before this feature has no such page.
  connect(await server(t, () => [404, { error: 'not_found' }]));
  assert.deepEqual(await read('computer'), none);
  assert.equal(one((await f.api('get').expect(200)).body, 'computer').state, 'ready');
});

test('unusable entries in the container list never hide a worker', (t) => {
  const data = dataDir(t);
  data.containers('x', 'x', containerUrl(1), containerUrl(1), 'http://example.org:80', containerUrl(2), containerUrl(3), containerUrl(4), containerUrl(5), containerUrl(6));
  assert.deepEqual(claudeContainers().map(({ key }) => key), [1, 2, 3, 4, 5].map(containerUrl));
});

test('settings survive a restart and an unreadable value pauses nothing', async (t) => {
  dataDir(t);
  const f = await setup(t, 0);
  await f.api('put', '/all', { paused: true }).expect(200);
  await f.api('put', '/agy', { limit: 1 }).expect(200);
  const db = f.restart();
  let view = (await f.api('get').expect(200)).body as View;
  assert.deepEqual([view.all_paused, one(view, 'agy').limit], [true, 1]);
  db.prepare("UPDATE settings SET value='{' WHERE key='ai_workers'").run();
  f.restart();
  view = (await f.api('get').expect(200)).body;
  assert.equal(view.all_paused, false);
});

test('a Claude worker is added, signed in and deleted after its checks finish', async (t) => {
  const data = dataDir(t);
  data.containers();
  const made = new Map<number, string>();
  const asked: string[] = [];
  let broken = '';
  data.manager(await server(t, (req, body) => {
    asked.push(req.method + ' ' + req.url);
    assert.equal(req.headers.authorization, 'Bearer ' + '2'.repeat(64));
    const n = Number(req.url!.split('/')[2]);
    if (req.method === 'GET') return [200, { workers: [...made.keys()].map((n) => ({ n, running: true })) }];
    if (broken.includes(req.method!)) return [502, { error: 'fakefailed' }];
    if (req.method === 'POST') { made.set(n, JSON.parse(body).token); return [201, { n }]; }
    made.delete(n);
    return [200, { n }];
  }));
  // The new container answers under its real name, which only exists on the server.
  let link = 'https://claude.com/cai/oauth/authorize?code=true';
  let auth = 'signed_out';
  const secret = 'sign-in-code#state', attempt = 'a1'.repeat(16);
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (!url.startsWith(containerUrl(1))) return real(url, init);
    assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer ' + made.get(1));
    const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/health')) return reply(200, { auth, slots: auth === 'signed_in' ? 12 : 0, max: 12 });
    if (url.endsWith('/imt/login')) return reply(200, { url: link, attempt });
    assert.equal(JSON.parse(String(init.body)).attempt, attempt);
    if (JSON.parse(String(init.body)).code !== secret) return reply(400, { error: 'bad_code' });
    auth = 'signed_in';
    return reply(200, { signed_in: true });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const f = await setup(t, 0);

  broken = 'POST';
  await f.api('post').expect(502);
  assert.deepEqual(asked.slice(-2), ['POST /workers/1', 'DELETE /workers/1'], 'nothing is left behind');
  assert.deepEqual(claudeContainers(), []);
  // When nobody can say whether it exists, it stays on the page and can be deleted there.
  broken = 'POST DELETE';
  await f.api('post').expect(502);
  assert.deepEqual(claudeContainers().map(({ key }) => key), [containerUrl(1)]);
  broken = '';
  const left = one((await f.api('get').expect(200)).body, 'claude-1');
  await f.api('delete', '/claude-1', { confirm: left.id }).expect(200);
  await until(() => !claudeContainers().length, 'the leftover to go');

  let view = (await f.api('post').expect(201)).body as View;
  assert.equal(view.added, 'claude-1');
  assert.deepEqual([one(view, 'claude-1').state, one(view, 'claude-1').limit, one(view, 'claude-1').max], ['signed_out', 8, 12]);
  assert.equal(claudeContainers()[0].route.token, made.get(1));

  assert.deepEqual((await f.api('post', '/claude-1/sign-in').expect(200)).body, { url: link, attempt });
  for (link of ['http://claude.ai/x', 'https://claude.ai.example.org/x', 'https://user@claude.ai/x', 'javascript:alert(1)'])
    await f.api('post', '/claude-1/sign-in').expect(502);
  await f.api('post', '/agy/sign-in').expect(404);
  const wrong = await f.api('post', '/claude-1/sign-in/code', { code: 'a-wrong-code', attempt }).expect(400);
  assert.doesNotMatch(wrong.text, /a-wrong-code/);
  assert.doesNotMatch((await f.api('post', '/claude-1/sign-in/code', { code: 'short', x: 1 }).expect(400)).text, /short/);
  view = (await f.api('post', '/claude-1/sign-in/code', { code: secret, attempt }).expect(200)).body;
  assert.equal(one(view, 'claude-1').state, 'ready');
  const history = JSON.stringify(f.db.prepare('SELECT * FROM audit_events').all());
  assert.match(history, /Signed in AI worker claude-1/);
  assert.ok(!history.includes(secret) && !history.includes(made.get(1)!));

  await f.api('delete', '/claude-1').expect(400);
  await f.api('delete', '/claude-1', { confirm: left.id }).expect(409); // An earlier worker with this number.
  await f.api('delete', '/agy', { confirm: 'agy' }).expect(409);
  await f.api('delete', '/claude-1', { confirm: one(view, 'claude-1').id }).expect(200);
  await until(() => !made.size && !claudeContainers().length, 'the container to go');
  view = (await f.api('get').expect(200)).body;
  assert.equal(one(view, 'claude-1'), undefined);
  assert.equal(view.add.claude, '');
});

test('without the worker manager, adding is off and says why', async (t) => {
  dataDir(t).containers();
  const f = await setup(t, 0);
  const view = (await f.api('get').expect(200)).body as View;
  for (const why of Object.values(view.add)) assert.match(why, /not set up/);
  await f.api('post').expect(409);
});

let managers = 0;
/** deploy/workers/server.mjs in front of a made-up Docker. */
async function workerManager(t: TestContext) {
  const number = ++managers;
  const socket = process.platform === 'win32'
    ? '\\\\.\\pipe\\imt-workers-' + process.pid + '-' + number : path.join(os.tmpdir(), 'imt-workers-' + process.pid + '-' + number + '.sock');
  const calls: { method: string; url: string; body: any }[] = [];
  const existing = new Map<string, object>();
  const volumes = new Map<string, Record<string, string>>();
  const fake = { label: '', failStart: false, mounts: [] as object[], volumeBusy: 0 };
  const docker = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req.setEncoding('utf8')) text += chunk;
    const url = req.url!.replace('/v1.44', ''), body = text ? JSON.parse(text) : undefined;
    const reply = (status: number, data: object = {}) => res.writeHead(status).end(status === 204 ? '' : JSON.stringify(data));
    if (req.method === 'GET' && url.startsWith('/volumes/')) {
      const labels = volumes.get(url.slice(9));
      return labels ? reply(200, { Labels: labels }) : reply(404);
    }
    if (req.method === 'GET') {
      const name = url.split('/')[2];
      return existing.has(name)
        ? reply(200, { Name: '/' + name, Mounts: fake.mounts, State: { Running: true }, Config: { Labels: { 'com.zengineering.app': fake.label || name.replace(/-\d$/, '') } } })
        : reply(404);
    }
    calls.push({ method: req.method!, url, body });
    if (url.startsWith('/containers/create')) existing.set(url.split('name=')[1], body);
    if (url.endsWith('/start')) return fake.failStart ? reply(500, { message: 'no' }) : reply(204);
    if (url === '/volumes/create') volumes.set(body.Name, body.Labels);
    if (req.method === 'DELETE' && url.startsWith('/volumes/') && fake.volumeBusy-- > 0) return reply(409, { message: 'in use' });
    if (req.method === 'DELETE') (url.startsWith('/volumes/') ? volumes : existing).delete(url.split('/')[2].split('?')[0]);
    reply(req.method === 'DELETE' ? 204 : 201);
  });
  await new Promise<void>((done) => docker.listen(socket, done));
  t.after(() => { docker.close(); docker.closeAllConnections(); });
  const token = 'd'.repeat(64), port = 18790 + number * 10;
  const child = spawn(process.execPath, ['deploy/workers/server.mjs'],
    { env: { ...process.env, WORKER_MANAGER_TOKEN: token, DOCKER_SOCKET: socket, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => child.kill());
  const ask = async (method: string, url: string, body?: object, key = token) => {
    const res = await fetch('http://127.0.0.1:' + port + url,
      { method, body: body && JSON.stringify(body), headers: { Authorization: 'Bearer ' + key } });
    return { status: res.status, body: await res.json() };
  };
  await until(() => ask('GET', '/workers').then(() => true, () => false), 'the manager to start');
  return { ask, calls, existing, volumes, docker: fake, bearer: { token: 'f'.repeat(64) } };
}

test('the worker manager only makes and removes its own five Claude containers', async (t) => {
  const { ask, calls, existing, volumes, docker, bearer } = await workerManager(t);
  assert.equal((await ask('GET', '/workers', undefined, 'e'.repeat(64))).status, 401);
  for (const url of ['/workers/0', '/workers/6', '/workers/1/../../containers', '/workers/1x', '/images'])
    assert.equal((await ask('POST', url, bearer)).status, 404, url);
  assert.equal((await ask('POST', '/workers/3', { token: 'x' })).status, 400);
  assert.equal(calls.length, 0);

  assert.equal((await ask('POST', '/workers/3', bearer)).status, 201);
  const { body } = calls.find((call) => call.url === '/containers/create?name=imt-claude-3')!;
  assert.equal(body.Image, 'imt-claude');
  assert.deepEqual(body.HostConfig.Binds, ['imt-claude-3-home:/home/claude']);
  assert.deepEqual([body.HostConfig.ReadonlyRootfs, body.HostConfig.CapDrop, body.HostConfig.Privileged], [true, ['ALL'], undefined]);
  assert.deepEqual((await ask('GET', '/workers')).body.workers, [{ n: 3, running: true }]);
  assert.equal((await ask('POST', '/workers/3', bearer)).status, 409);

  // Something else that took the name is left alone.
  docker.label = 'other';
  calls.length = 0;
  assert.equal((await ask('DELETE', '/workers/3')).status, 502);
  assert.equal(calls.length, 0);
  docker.label = '';
  assert.equal((await ask('DELETE', '/workers/3')).status, 200);
  assert.deepEqual(calls.map((call) => call.method + ' ' + call.url),
    ['DELETE /containers/imt-claude-3?force=true', 'DELETE /volumes/imt-claude-3-home']);

  docker.failStart = true;
  assert.equal((await ask('POST', '/workers/2', bearer)).status, 502);
  assert.equal(existing.size + volumes.size, 0, 'a failed start is cleaned up');

  // A sign-in kept from before is never overwritten, nor deleted unless it is ours.
  docker.failStart = false;
  calls.length = 0;
  volumes.set('imt-claude-4-home', {});
  assert.equal((await ask('POST', '/workers/4', bearer)).status, 409);
  assert.equal((await ask('DELETE', '/workers/4')).status, 502);
  assert.equal(calls.length, 0);
  assert.deepEqual((await ask('GET', '/workers')).body.workers, [{ n: 4, running: false }]);

  // A worker made by hand has no label on its sign-in: only the one it really uses goes with it.
  existing.set('imt-claude-4', {});
  assert.equal((await ask('DELETE', '/workers/4')).status, 200);
  assert.deepEqual([existing.has('imt-claude-4'), volumes.has('imt-claude-4-home')], [false, true]);
  existing.set('imt-claude-4', {});
  docker.mounts = [{ Type: 'volume', Name: 'imt-claude-4-home' }];
  assert.equal((await ask('DELETE', '/workers/4')).status, 200);
  assert.equal(volumes.has('imt-claude-4-home'), false);
});

test('the worker manager also makes extra agy and Codex workers, each from its own fixed template', async (t) => {
  const { ask, calls, volumes, docker, bearer } = await workerManager(t);
  for (const url of ['/workers/agy/1', '/workers/agy/4', '/workers/codex/1', '/workers/claude/2', '/workers/codex/2x', '/workers/other/2'])
    assert.equal((await ask('POST', url, bearer)).status, 404, url);
  assert.equal(calls.length, 0, 'the first agy and Codex are out of reach');
  for (const [kind, memory, slots] of [['agy', 1536, '4'], ['codex', 1024, '2']] as const) {
    calls.length = 0;
    const name = 'imt-' + kind + '-2';
    assert.equal((await ask('POST', '/workers/' + kind + '/2', { ...bearer, image: 'evil', env: ['X=1'] })).status, 201);
    const { body } = calls.find((call) => call.url === '/containers/create?name=' + name)!;
    assert.equal(body.Image, 'imt-' + kind + '-imt-' + kind);
    const env = Object.fromEntries(body.Env.map((line: string) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
    assert.match(env.AGY_BRIDGE_TOKENS, new RegExp('^production:' + bearer.token + ',sandbox:[a-f0-9]{64}$'));
    assert.ok(!env.AGY_BRIDGE_TOKENS.endsWith(bearer.token));
    assert.deepEqual([env.JOB_SLOTS, env.CHAT_ENABLED, env.PAGE_SIGN_IN, env.X], [slots, '0', '1', undefined]);
    const host = body.HostConfig;
    assert.deepEqual(host.Binds, [name + '-home:/home/' + kind, name + '-logs:/var/lib/imt-logs']);
    assert.equal(host.NetworkMode, name + '-prod', 'a network of its own');
    assert.deepEqual([host.Memory, host.MemorySwap], [memory * 1024 * 1024, memory * 1024 * 1024]);
    assert.deepEqual([host.ReadonlyRootfs, host.CapDrop, host.CapAdd, host.SecurityOpt, host.Sysctls],
      [true, ['ALL'], ['SETUID', 'SETGID'], ['no-new-privileges:true'], { 'net.ipv4.ip_forward': '0' }]);
    assert.ok(!host.PortBindings && !host.Privileged);
  }
  const listed = (await ask('GET', '/workers')).body;
  assert.deepEqual(listed, { workers: [], more: [{ kind: 'agy', n: 2, running: true }, { kind: 'codex', n: 2, running: true }], kinds: ['claude', 'agy', 'codex'] });
  // A volume may stay in use for a moment after its container is gone. By the next try a volume
  // without our label would no longer be known as ours.
  docker.mounts = [{ Type: 'volume', Name: 'imt-codex-2-home' }];
  docker.volumeBusy = 1;
  assert.equal((await ask('DELETE', '/workers/codex/2')).status, 200);
  assert.ok(!volumes.has('imt-codex-2-home'));
  docker.mounts = [];
  assert.equal((await ask('POST', '/workers/codex/2', bearer)).status, 201);
  // Six in all, whatever the kind.
  for (const url of ['/workers/1', '/workers/2', '/workers/3', '/workers/4'])
    assert.equal((await ask('POST', url, bearer)).status, 201, url);
  assert.deepEqual(await ask('POST', '/workers/agy/3', bearer), { status: 409, body: { error: 'full' } });
  calls.length = 0;
  assert.equal((await ask('DELETE', '/workers/agy/2')).status, 200);
  assert.deepEqual(calls.map((call) => call.method + ' ' + call.url), ['DELETE /containers/imt-agy-2?force=true',
    'DELETE /volumes/imt-agy-2-home', 'DELETE /volumes/imt-agy-2-logs']);
  assert.ok(volumes.has('imt-codex-2-home') && !volumes.has('imt-agy-2-home'));
});

test('the container signs in through its own CLI and never logs the code', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-fake-claude-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh
if [ "$2" = status ]; then [ -f "${dir}/in" ]; exit $?; fi
echo "Visit: https://claude.com/cai/oauth/authorize?code=true"
printf 'Paste code here if prompted > '
read code
[ "$code" = 'good-code#state' ] && touch "${dir}/in"
`, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.claude', '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { refreshToken: 'private-value', refreshTokenExpiresAt: Date.UTC(2027, 0, 20) } }));
  const token = 'f'.repeat(64), port = 18792;
  const child = spawn(process.execPath, ['deploy/claude/server.mjs'], {
    env: { ...process.env, CLAUDE_BRIDGE_TOKEN: token, PORT: String(port), HOME: dir, PATH: dir + ':/bin:/usr/bin' },
  });
  t.after(() => child.kill());
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const ask = async (url: string, body?: object) => {
    const res = await fetch('http://127.0.0.1:' + port + url, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Authorization: 'Bearer ' + token } });
    return { status: res.status, body: await res.json() };
  };
  await until(() => ask('/health').then(() => true, () => false), 'the container server');
  assert.equal((await ask('/imt/login/code', { code: 'good-code#state' })).status, 400, 'no link was asked for');
  const { url, attempt: older } = (await ask('/imt/login', {})).body;
  assert.equal(url, 'https://claude.com/cai/oauth/authorize?code=true');
  assert.equal((await ask('/imt/login/code', { code: 'good-code\nmore', attempt: older })).status, 400);
  assert.equal((await ask('/imt/login/code', { code: 'bad-code#state', attempt: older })).status, 400);
  const { attempt } = (await ask('/imt/login', {})).body;
  assert.equal((await ask('/imt/login/code', { code: 'good-code#state', attempt: older })).status, 400, 'an older link');
  const both = await Promise.all([1, 2].map(() => ask('/imt/login/code', { code: 'good-code#state', attempt })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 400], 'one link takes one code');
  const health = await ask('/health');
  assert.deepEqual([health.body.auth, health.body.slots, health.body.sign_in_ends], ['signed_in', 8, '2027-01-20T00:00:00.000Z']);
  assert.ok(!JSON.stringify(health.body).includes('private-value'));
  assert.ok(!output.includes('good-code') && !output.includes('oauth'));
  assert.equal((await fetch('http://127.0.0.1:' + port + '/imt/restart', { method: 'POST' })).status, 401);
  const ended = new Promise((resolve) => child.once('exit', resolve));
  assert.equal((await ask('/imt/restart', {})).status, 200);
  assert.equal(await ended, 1, 'Docker starts it again');
});

test('a Manager saves the fallback order once, with known workers, and deleting one takes it off', async (t) => {
  const data = dataDir(t);
  const gone: string[] = [];
  data.manager(await server(t, (req) => {
    if (req.method === 'DELETE') gone.push(req.url!);
    return [200, { workers: [{ n: 1 }] }];
  }));
  data.containers(containerUrl(1), containerUrl(2));
  const f = await setup(t, 0);
  const save = (revision: number, ...workers: string[]) => f.api('put', '/fallbacks', { revision, workers });
  assert.deepEqual((await f.api('get').expect(200)).body.fallbacks, { revision: 0, workers: [] }, 'empty until a Manager fills it');
  const saved = (await save(0, 'claude-1', 'codex', 'claude-2').expect(200)).body as View;
  assert.deepEqual(saved.fallbacks, { revision: 1, workers: ['claude-1', 'codex', 'claude-2'] });
  for (const bad of [['codex', 'codex'], ['agy'], ['computer'], ['claude-4'], ['nobody']])
    assert.match((await save(1, ...bad).expect(400)).body.error, /only once|still on this page/);
  assert.match((await save(0, 'codex').expect(409)).body.error, /Another Manager/);
  await f.api('put', '/fallbacks', { workers: ['codex'] }).expect(400);
  assert.deepEqual(fallbackOrder(), ['claude-1', 'codex', 'claude-2'], 'a refused change keeps the order');
  const log = f.db.prepare("SELECT detail FROM audit_events WHERE action='ai_worker.fallbacks'").pluck().all();
  assert.deepEqual(log, ["Order when agy can't answer: Claude 1, Codex, Claude 2."]);

  const next = f.restart();
  assert.deepEqual(fallbackOrder(), ['claude-1', 'codex', 'claude-2'], 'kept over a restart');
  const view = (await f.api('get').expect(200)).body as View;
  await f.api('delete', '/claude-1', { confirm: one(view, 'claude-1').id }).expect(200);
  assert.deepEqual([...fallbackOrder()], ['codex', 'claude-2']);
  await until(() => gone.length, 'the container to be removed');
  assert.deepEqual((await f.api('get').expect(200)).body.fallbacks, { revision: 2, workers: ['codex', 'claude-2'] });
  assert.match(String(next.prepare("SELECT value FROM settings WHERE key='ai_workers'").pluck().get()), /"fallbacks":\["codex","claude-2"\]/);
});

test('only a Manager outside View as may set the fallback order', async (t) => {
  dataDir(t);
  const f = await setup(t, 0);
  for (const role of ['researcher', 'sales']) {
    f.db.prepare('UPDATE accounts SET role=? WHERE id=1').run(role);
    await f.api('put', '/fallbacks', { revision: 0, workers: ['codex'] }).expect(403);
  }
  assert.deepEqual([...fallbackOrder()], []);
});

/** A server helper and new containers that only exist here. */
function newWorkers(t: TestContext, kinds: string[] | null = ['claude', 'agy', 'codex']) {
  const made = new Map<string, string>();
  const auth = new Map<string, string>();
  const asked: string[] = [];
  const answer = (req: IncomingMessage, body: string): Answer => {
    asked.push(req.method + ' ' + req.url);
    const [, , kind, n] = req.url!.split('/');
    const name = kind + '-' + n;
    if (req.method === 'GET') return [200, { workers: [], ...(kinds && { kinds,
      more: [...made.keys()].map((one) => ({ kind: one.split('-')[0], n: Number(one.split('-')[1]) })) }) }];
    if (req.method === 'POST') { made.set(name, JSON.parse(body).token); auth.set(name, 'signed_out'); return [201, { n }]; }
    made.delete(name);
    return [200, { n }];
  };
  const google = 'https://accounts.google.com/o/oauth2/auth?x=1', attempt = 'a1'.repeat(16);
  const links = { agy: google, codex: 'https://auth.openai.com/codex/device' };
  const state = { codex: 'waiting', userCode: 'ABCD-12345', secret: '4/0Agood-code', healthy: true, meanwhile: () => {} };
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const name = /^http:\/\/imt-((?:agy|codex)-\d):8790\//.exec(url)?.[1];
    if (!name) return real(url, init);
    if (!made.has(name)) throw Error('no such container');
    assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer ' + made.get(name));
    const reply = (status: number, body: object) => new Response(JSON.stringify(body), { status });
    const kind = name.split('-')[0] as 'agy' | 'codex';
    if (url.endsWith('/health')) return reply(200, { healthy: state.healthy, auth: auth.get(name), slots: 4 });
    if (url.endsWith('/imt/login')) return reply(200, { url: links[kind], attempt, ...(kind === 'codex' && { user_code: state.userCode }) });
    const body = JSON.parse(String(init.body));
    assert.equal(body.attempt, attempt);
    state.meanwhile();
    if (url.endsWith('/check')) {
      if (state.codex === 'signed_in') auth.set(name, 'signed_in');
      return reply(200, { state: state.codex });
    }
    if (body.code !== state.secret) return reply(400, { error: 'bad_code' });
    auth.set(name, 'signed_in');
    return reply(200, { signed_in: true });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return { made, asked, answer, links, state, attempt };
}

test('an extra agy worker is added, signed in with a code, used and deleted', async (t) => {
  const data = dataDir(t);
  data.containers();
  const n = newWorkers(t);
  data.manager(await server(t, n.answer));
  const f = await setup(t, 0);
  let view = (await f.api('post', '', { kind: 'agy' }).expect(201)).body as View;
  assert.equal(view.added, 'agy-2');
  assert.deepEqual(extraBridges().map((route) => [route.worker, route.engine, route.token]), [['agy-2', 'agy', n.made.get('agy-2')]]);
  let extra = one(view, 'agy-2');
  assert.deepEqual([extra.state, extra.can_sign_in, extra.can_delete], ['signed_out', true, true]);
  assert.deepEqual([one(view, 'agy').can_sign_in, one(view, 'agy').can_delete], [false, false], 'the first one stays');
  assert.deepEqual((await f.api('post', '/agy-2/sign-in').expect(200)).body, { url: n.links.agy, attempt: n.attempt });
  for (const link of ['https://claude.ai/x', 'https://accounts.google.com.example.org/', 'https://auth.openai.com/codex/device']) {
    n.links.agy = link;
    await f.api('post', '/agy-2/sign-in').expect(502);
  }
  const wrong = await f.api('post', '/agy-2/sign-in/code', { code: 'a-wrong-code', attempt: n.attempt }).expect(400);
  assert.doesNotMatch(wrong.text, /a-wrong-code|Claude/);
  const reading = { weekly: { remaining: 0.5, resetsAt: '2030-01-01T00:00:00.000Z' },
    fiveHour: { remaining: 0.5, resetsAt: '2030-01-01T00:00:00.000Z' }, observedAt: new Date().toISOString() };
  // What the earlier account had left says nothing about this one.
  rememberQuota(f.db, reading, 'agy-2');
  view = (await f.api('post', '/agy-2/sign-in/code', { code: n.state.secret, attempt: n.attempt }).expect(200)).body;
  extra = one(view, 'agy-2');
  assert.deepEqual([extra.state, extra.can_sign_in, readQuota(f.db, 'agy-2')], ['ready', false, null]);
  n.state.healthy = false;
  assert.equal(one((await f.api('get').expect(200)).body, 'agy-2').state, 'offline', 'it takes no work');
  n.state.healthy = true;
  rememberQuota(f.db, reading, 'agy-2');
  assert.deepEqual([readQuota(f.db), readQuota(f.db, 'agy-2')?.weekly.remaining], [null, 0.5], 'each has its own');
  await f.api('put', '/fallbacks', { revision: 0, workers: ['agy-2', 'codex'] }).expect(200);
  await f.api('delete', '/agy-2', { confirm: extra.id }).expect(200);
  await until(() => !extraBridges().length, 'the container to go');
  assert.ok(n.asked.includes('DELETE /workers/agy/2'));
  assert.deepEqual([[...fallbackOrder()], readQuota(f.db, 'agy-2')], [['codex'], null]);
  const history = JSON.stringify(f.db.prepare('SELECT * FROM audit_events').all());
  assert.ok(!history.includes(n.state.secret) && /Signed in AI worker agy-2/.test(history));
});

test('an extra Codex worker shows a short code and is signed in once OpenAI says so', async (t) => {
  const data = dataDir(t);
  data.containers();
  const n = newWorkers(t);
  data.manager(await server(t, n.answer));
  const f = await setup(t, 0);
  assert.equal((await f.api('post', '', { kind: 'codex' }).expect(201)).body.added, 'codex-2');
  assert.deepEqual((await f.api('post', '/codex-2/sign-in').expect(200)).body,
    { url: n.links.codex, attempt: n.attempt, user_code: 'ABCD-12345' });
  n.state.userCode = '<b>odd</b>';
  await f.api('post', '/codex-2/sign-in').expect(502);
  const check = () => f.api('post', '/codex-2/sign-in/check', { attempt: n.attempt });
  assert.match((await check().expect(409)).body.error, /not confirmed/);
  n.state.codex = 'failed';
  assert.match((await check().expect(400)).body.error, /new link/);
  n.state.codex = 'signed_in';
  // Somebody who is no Manager any more by the time the worker answers changes and sees nothing.
  const signedIn = () => f.db.prepare("SELECT count(*) FROM audit_events WHERE action='ai_worker.signed_in'").pluck().get();
  n.state.meanwhile = () => f.db.prepare("UPDATE accounts SET role='sales' WHERE id=1").run();
  assert.equal((await check().expect(403)).body.workers, undefined);
  n.state.meanwhile = () => {};
  f.db.prepare("UPDATE accounts SET role='admin' WHERE id=1").run();
  assert.equal(signedIn(), 0);
  const checked = await check().expect(200);
  assert.equal(one(checked.body, 'codex-2').state, 'ready');
  assert.match(checked.headers['ratelimit-policy'], /500/, 'counted like the other sign-in steps');
  await f.api('post', '/codex-2/sign-in/code', { code: 'some-code', attempt: n.attempt }).expect(404);
  await f.api('post', '/codex/sign-in/check', { attempt: n.attempt }).expect(404);
  assert.ok(!JSON.stringify(f.db.prepare('SELECT * FROM audit_events').all()).includes('ABCD'));
});

test('the page says why no more workers fit, for each kind and in all', async (t) => {
  const data = dataDir(t);
  data.containers(containerUrl(1), containerUrl(2), containerUrl(3));
  const n = newWorkers(t);
  data.manager(await server(t, n.answer));
  const f = await setup(t, 0);
  await f.api('post', '', { kind: 'agy' }).expect(201);
  let view = (await f.api('post', '', { kind: 'agy' }).expect(201)).body as View;
  assert.equal(view.added, 'agy-3');
  assert.match(view.add.agy, /2 extra agy workers, the most/);
  assert.equal(view.add.codex, '');
  await f.api('post', '', { kind: 'agy' }).expect(409);
  view = (await f.api('post', '', { kind: 'codex' }).expect(201)).body;
  for (const why of Object.values(view.add)) assert.match(why, /6 added workers.*memory/);
  await f.api('post', '', { kind: 'codex' }).expect(409);
  await f.api('post', '', { kind: 'other' }).expect(400);
});

test('an older server helper still makes Claude workers and refuses the new kinds clearly', async (t) => {
  const data = dataDir(t);
  data.containers();
  const n = newWorkers(t, null);
  data.manager(await server(t, n.answer));
  const f = await setup(t, 0);
  assert.match((await f.api('post', '', { kind: 'agy' }).expect(409)).body.error, /helper.*updated/);
  assert.deepEqual([extraBridges(), n.asked.filter((one) => one.startsWith('POST'))], [[], []]);
});

test('only strict entries count as extra workers', (t) => {
  dataDir(t);
  const token = '1'.repeat(64);
  const url = (key: string) => 'http://imt-' + key + ':8790';
  fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, bridgeContainersFile), JSON.stringify([
    'x', { key: 'agy-2', url: url('codex-2'), token }, { key: 'agy-2', url: 'http://example.org:8790', token },
    { key: 'agy', url: url('agy'), token }, { key: 'agy-4', url: url('agy-4'), token }, { key: 'claude-2', url: url('claude-2'), token },
    { key: 'codex-2', url: url('codex-2'), token: 'short' }, { key: 'codex-3', url: url('codex-3'), token }, { key: 'codex-3', url: url('codex-3'), token },
  ]));
  assert.deepEqual(extraBridges().map((route) => route.worker), ['codex-3']);
});

test('an extra worker joins only the bulk import it is attached to', async (t) => {
  dataDir(t);
  const extra = await server(t, () => [200, { healthy: true, auth: 'signed_in', slots: 2 }]);
  const f = await setup(t, 12);
  fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, bridgeContainersFile),
    JSON.stringify([{ key: 'agy-2', url: extra, token: '1'.repeat(64) }]));
  const attach = (...keys: string[]) => f.db.prepare('UPDATE qualification_jobs SET workers_json=?')
    .run(JSON.stringify(keys.map((key) => ({ key, limit: 9 }))));
  attach('agy', 'codex');
  let done = false;
  void f.drain().then(() => { done = true; });
  await until(() => f.held.length === 4, 'agy and Codex');
  await pause(100);
  assert.deepEqual(f.held.map((check) => check.key).sort(), ['agy', 'agy', 'agy', 'codex']);
  f.db.prepare("UPDATE qualification_jobs SET last_error='Stop for the test.'").run();
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the first job');
  f.db.prepare("UPDATE qualification_jobs SET status='RUNNING',last_error='',finished_at=NULL").run();
  attach('agy-2');
  done = false;
  void f.drain().then(() => { done = true; });
  await until(() => f.held.length === 2, 'the extra worker');
  await pause(100);
  assert.equal(f.held.length, 2, 'only its two places');
  assert.deepEqual(f.qualificationJobs.workerLoad().active, { 'agy-2': 2 });
  await until(() => { for (const check of f.held.splice(0)) check.release(); return done; }, 'the job');
  assert.equal((f.status() as { status: string }).status, 'DONE');
  assert.ok(Number(f.db.prepare("SELECT done FROM ai_worker_days WHERE worker='agy-2'").pluck().get()) > 0);
});

test('a Manager names a worker, trims and resets it, and duplicates or bad names are refused', async (t) => {
  const data = dataDir(t);
  data.containers(containerUrl(4));
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) =>
    url.startsWith(containerUrl(4))
      ? new Response(JSON.stringify({ auth: 'signed_in', slots: 4, max: 4 }), { status: 200 })
      : real(url, init)) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  const f = await setup(t, 0);
  let db = f.db;
  const initial = (await f.api('get').expect(200)).body as View;
  assert.deepEqual([one(initial, 'claude-4').name, one(initial, 'claude-4').usual_name], ['Claude 4', 'Claude 4']);
  assert.deepEqual([one(initial, 'agy').name, one(initial, 'agy').usual_name], ['agy', 'agy']);

  for (const bad of ['a'.repeat(41), 'Night\nshift', 'Night\tshift', 'Night\0shift', 'Night\u202Eshift', 'Night\u200Fshift', 'Night\u2066shift', '\u200B'])
    await f.api('put', '/claude-4', { name: bad }).expect(400);

  let view = (await f.api('put', '/claude-4', { name: '  Night   shift  ' }).expect(200)).body as View;
  assert.deepEqual([one(view, 'claude-4').name, one(view, 'claude-4').usual_name], ['Night shift', 'Claude 4']);
  const audits = () =>
    db.prepare("SELECT detail FROM audit_events WHERE action LIKE 'ai_worker.%' ORDER BY id").pluck().all() as string[];
  assert.equal(audits().at(-1), 'Claude 4: named Night shift.');

  for (const taken of ['Night shift', 'night shift', 'Claude 4', 'claude 4', 'AGY', 'agy 2', 'Claude 3']) {
    const refused = await f.api('put', '/codex', { name: taken }).expect(409);
    assert.match(refused.body.error, /already/i);
  }

  await f.api('put', '/fallbacks', { revision: 0, workers: ['claude-4'] }).expect(200);
  assert.equal(audits().at(-1), "Order when agy can't answer: Claude 4 (Night shift).");
  await f.api('put', '/claude-4', { name: 'Late shift', id: 'claude-4-before' }).expect(409);
  await f.api('put', '/codex', { name: 'Cafe\u0301' }).expect(200);
  assert.equal((await f.api('put', '/claude-4', { name: 'Caf\u00E9' }).expect(409)).status, 409);
  // Two at the same moment: only one may have the name.
  const both = await Promise.all(['/codex', '/agy'].map((path) => f.api('put', path, { name: 'Twin' })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  const overLimit = await f.api('put', '/claude-4', { limit: 99 }).expect(400);
  assert.match(overLimit.body.error, /^Night shift can check at most/);

  db = f.restart();
  view = (await f.api('get').expect(200)).body;
  assert.deepEqual([one(view, 'claude-4').name, one(view, 'claude-4').usual_name], ['Night shift', 'Claude 4']);

  const forty = 'N'.repeat(40);
  view = (await f.api('put', '/codex', { name: forty }).expect(200)).body;
  assert.equal(one(view, 'codex').name, forty);

  view = (await f.api('put', '/claude-4', { name: '   ' }).expect(200)).body;
  assert.deepEqual([one(view, 'claude-4').name, one(view, 'claude-4').usual_name], ['Claude 4', 'Claude 4']);
  assert.ok(audits().at(-1)?.includes('Night shift') && audits().at(-1)?.includes('Claude 4'));
  view = (await f.api('put', '/codex', { name: 'Night shift' }).expect(200)).body;
  assert.deepEqual([one(view, 'codex').name, one(view, 'codex').usual_name], ['Night shift', 'Codex']);
});

test('only a Manager outside View as may name a worker', async (t) => {
  dataDir(t);
  const f = await setup(t, 0);
  f.db.prepare("INSERT INTO accounts(id,username,password_hash,name,role,active,created_at) VALUES(2,'bda','x','Team member','researcher',1,'2026-01-01')").run();
  f.db.prepare('UPDATE sessions SET view_as_account_id=2').run();
  await f.api('put', '/agy', { name: 'Day shift' }).expect(403);
  f.db.prepare('UPDATE sessions SET view_as_account_id=NULL').run();
  for (const role of ['researcher', 'sales']) {
    f.db.prepare('UPDATE accounts SET role=? WHERE id=1').run(role);
    await f.api('put', '/agy', { name: 'Day shift' }).expect(403);
  }
  f.db.prepare("UPDATE accounts SET role='admin' WHERE id=1").run();
  assert.equal(one((await f.api('get').expect(200)).body, 'agy').name, 'agy');
  const named = (await f.api('put', '/agy', { name: 'Day shift' }).expect(200)).body as View;
  assert.equal(one(named, 'agy').name, 'Day shift');
});

test('deleting a worker forgets its name, a new one with that number starts with the usual name, and the name never leaves IMT', async (t) => {
  const data = dataDir(t);
  data.containers();
  const n = newWorkers(t);
  const helperBodies: string[] = [];
  data.manager(await server(t, (req, body) => {
    if (body) helperBodies.push(body);
    return n.answer(req, body);
  }));
  const bridgePrompts: string[] = [];
  const f = await setup(t, 1);
  let view = (await f.api('post', '', { kind: 'agy' }).expect(201)).body as View;
  assert.deepEqual([one(view, 'agy-2').name, one(view, 'agy-2').usual_name], ['agy 2', 'agy 2']);
  view = (await f.api('put', '/agy-2', { name: 'Night shift' }).expect(200)).body;
  assert.deepEqual([one(view, 'agy-2').name, one(view, 'agy-2').usual_name], ['Night shift', 'agy 2']);

  await f.api('post', '/agy-2/sign-in').expect(200);
  await f.api('post', '/agy-2/sign-in/code', { code: n.state.secret, attempt: n.attempt }).expect(200);
  const logs = () =>
    f.db.prepare("SELECT detail FROM audit_events WHERE action LIKE 'ai_worker.%' ORDER BY id").pluck().all() as string[];
  assert.ok(logs().includes('Signed in AI worker agy-2 (Night shift).'));

  const extraServer = await server(t, (_req, body) => {
    if (body) bridgePrompts.push(body);
    return [200, { healthy: true, auth: 'signed_in', slots: 2 }];
  });
  fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, bridgeContainersFile),
    JSON.stringify([{ key: 'agy-2', url: extraServer, token: n.made.get('agy-2') }]));
  await f.api('get').expect(200);
  fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, bridgeContainersFile),
    JSON.stringify([{ key: 'agy-2', url: 'http://imt-agy-2:8790', token: n.made.get('agy-2') }]));

  await f.api('delete', '/agy-2', { confirm: one(view, 'agy-2').id }).expect(200);
  assert.ok(logs().includes('Asked to delete agy 2 (Night shift).'));
  await until(() => !extraBridges().length, 'the worker to be removed');
  assert.ok(logs().includes('Deleted AI worker agy-2 (Night shift).'));
  assert.doesNotMatch(String(f.db.prepare("SELECT value FROM settings WHERE key='ai_workers'").pluck().get()), /Night shift|agy-2/);

  view = (await f.api('post', '', { kind: 'agy' }).expect(201)).body;
  assert.equal(view.added, 'agy-2');
  assert.deepEqual([one(view, 'agy-2').name, one(view, 'agy-2').usual_name], ['agy 2', 'agy 2']);
  assert.ok(n.asked.concat(helperBodies, bridgePrompts).every((entry) => !entry.includes('Night shift')));
});

test('the main agy starts at 20 of up to 50, comes first, and the owner’s computer shows only while connected', async (t) => {
  const data = dataDir(t);
  data.containers(await server(t, () => [200, { auth: 'signed_in', slots: 2, max: 2 }]));
  const f = await setup(t, 0, true, { agy: { slots: 50 }, codex: { slots: 50 } });
  const { body } = await f.api('get').expect(200);
  assert.deepEqual(body.workers.map((worker: { kind: string }) => worker.kind), ['agy', 'codex', 'container']);
  assert.deepEqual([one(body, 'agy').limit, one(body, 'agy').max, one(body, 'codex').limit, one(body, 'codex').max], [20, 50, 20, 50]);
  await f.api('put', '/agy').send({ limit: 50 }).expect(200);
  await f.api('put', '/agy').send({ limit: 51 }).expect(400);
  await f.api('put', '/computer').send({ paused: false }).expect(404);
});
