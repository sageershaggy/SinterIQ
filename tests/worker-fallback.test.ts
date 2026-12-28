import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateData } from '../server/ai';
import { AiUnavailable, contextOf, jobToken, type JobToken } from '../server/ai-dispatch';
import { agyRetry } from '../server/agy';
import { meteredGenerate } from '../server/ai-cost';
import { projectConfig } from '../server/ai-task-config';
import { bridgeContainersFile, claudeContainersFile } from '../server/funding';
import { saveProjectAi } from '../server/project-ai';
import { qualificationFormat } from '../server/qualification-format';
import { setFallbacks, setWorkerControl, workerName } from '../server/worker-controls';
import { keptForPeople, poolOf, poolTimes, stateOf, waitForPlace } from '../server/worker-pool';
import { fixture } from './unavailable-fixture';

agyRetry.waitMs = 1;
Object.assign(poolTimes, { pollMs: 10, graceMs: 60, waitMs: 400, lookMs: 5 });

const lease = 'ab'.repeat(32);
const usage = { input: 40, output: 12, thinking: 0, cache_read: 0 };
const models = { agy: 'gemini-4-neon-high', codex: 'gpt-5', claude: 'claude-haiku-5-5' };
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) if (ready()) return; else await pause(10);
  assert.fail('Timed out: ' + what);
}
const reply = (res: ServerResponse, body: unknown, status = 200) => {
  if (!res.destroyed) res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

/** One worker that answers like the real bridges: it has `slots`, and agy keeps a line when full. */
async function worker(t: TestContext, name: string, engine: keyof typeof models, log: string[], slots = 1) {
  const w = {
    slots, active: 0, most: 0, health: {} as object,
    refuse: undefined as string | undefined,
    refusalQuota: null as object | null,
    fail: undefined as string | undefined,
    /** Runs wait until this is resolved. */
    hold: undefined as Promise<void> | undefined,
    lose: false,
    url: '',
    line: [] as (() => void)[],
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) body += chunk;
    if (req.url === '/health')
      return reply(res, { healthy: true, auth: 'signed_in', slots: w.slots, ...w.health });
    if (req.url === '/imt/lease') {
      if (w.refuse) {
        log.push(name + ' refused');
        return reply(res, { error: w.refuse, quota: w.refusalQuota }, w.refusalQuota ? 429 : 503);
      }
      const grant = () => {
        w.most = Math.max(w.most, ++w.active);
        reply(res, { lease });
      };
      if (w.active < w.slots) return grant();
      log.push(name + ' full');
      if (engine === 'claude') return reply(res, { error: 'busy' }, 503);
      w.line.push(grant);
      res.once('close', () => { w.line = w.line.filter((one) => one !== grant); });
      return;
    }
    log.push(name);
    const fail = w.fail;
    if (w.lose) {
      w.active--;
      return void res.destroy();
    }
    await w.hold;
    w.active--;
    w.line.shift()?.();
    if (fail) return reply(res, { error: fail }, 502);
    reply(res, { data: { from: name }, text: '', model: models[engine], ms: 5, usage, quota: null });
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  w.url = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  return w;
}

async function setup(t: TestContext, slots: { agy?: number; codex?: number; claude?: number; extra?: number } = {}) {
  const log: string[] = [];
  const agy = await worker(t, 'agy', 'agy', log, slots.agy);
  const codex = await worker(t, 'codex', 'codex', log, slots.codex);
  const claude = await worker(t, 'claude', 'claude', log, slots.claude);
  const extra = await worker(t, 'agy-2', 'agy', log, slots.extra);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-fallback-'));
  fs.writeFileSync(path.join(dir, claudeContainersFile), JSON.stringify([{ url: claude.url, token: '1'.repeat(64) }]));
  if (slots.extra) fs.writeFileSync(path.join(dir, bridgeContainersFile),
    JSON.stringify([{ key: 'agy-2', url: extra.url, token: '2'.repeat(64) }]));
  const open = setInterval(() => {}, 1000);
  const judged: [string | undefined, string][] = [];
  let judge: (engine: string | undefined, name: string) => Promise<unknown> = async () => {};
  const f = fixture(t, {
    haltPollMs: 20, stopGraceMs: 500, workerPollMs: 10, workerPauseMs: 40, busyPatienceMs: 400,
    generate: async (config, _system, input, options) => {
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      const engine = contextOf(config)?.jobToken?.engine;
      const { name } = (input as { lead: { name: string } }).lead;
      const worker = contextOf(config)?.jobToken?.worker;
      judged.push([worker?.startsWith('local') ? 'claude' : worker, name]);
      await judge(engine, name);
      return {
        decision: 'QUALIFIED', score: 100, confidence: 90, summary: 'Makes pumps.',
        criteria: [{ criterion: 'Manufactures pumps', outcome: 'UNKNOWN', evidence: 'No verified evidence.', source_ids: [] }],
        exclusions: [], gaps: [], next_steps: [],
      };
    },
  });
  const uid = String(f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get());
  const env: Record<string, string> = {
    IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: uid, IMT_AGY_PROJECTS: uid, INNOVISTA_DATA_DIR: dir,
    AGY_BRIDGE_URL: agy.url, AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    CODEX_BRIDGE_URL: codex.url, CODEX_BRIDGE_TOKEN: 'b'.repeat(64),
  };
  const before = Object.keys(env).map((key) => process.env[key]);
  Object.assign(process.env, env);
  t.after(() => {
    clearInterval(open);
    Object.keys(env).forEach((key, i) => {
      if (before[i] === undefined) delete process.env[key];
      else process.env[key] = before[i];
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  saveProjectAi(f.db, f.secrets, 1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' });
  const claudeKey = workerName(claude.url);
  const list = (...keys: ('codex' | 'claude' | 'agy-2')[]) =>
    setFallbacks(f.db, keys.map((key) => (key === 'claude' ? claudeKey : key)));
  const ask = async (op: 'qualification' | 'writing' = 'qualification', token: JobToken = jobToken()) => {
    const config = projectConfig(f.db, f.secrets, op, 1, op, token);
    const call = meteredGenerate(f.db, generateData, { feature: op === 'writing' ? 'drafts' : op, projectId: 1, op });
    const options = op === 'qualification'
      ? { op, qualificationFormat: qualificationFormat(['rule'], ['exclude']) } as const : { op } as const;
    return ((await call(config, 'rules', { id: 1 }, options)) as { from: string }).from;
  };
  const job = async (count: number) => {
    f.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('qualification_limits',?)")
      .run(JSON.stringify({ email_code_required: false, bda_batch_size: 50, bda_hourly_cap: 90, monthly_limit_usd: null }));
    const ids: number[] = [];
    for (let i = 1; i <= count; i++)
      ids.push(await f.lead({ name: 'Works ' + i, website: 'https://works' + i + '.example.org' }));
    const selection = { scope: 'ids', lead_ids: ids };
    const estimate = await f.post('qualification-jobs/estimate', { selection }).expect(200);
    await f.post('qualification-jobs', { ...selection, confirmation_token: estimate.body.confirmation_token }).expect(201);
  };
  const status = () => f.db.prepare('SELECT status,done,failed,last_error FROM qualification_jobs ORDER BY id DESC').get() as
    { status: string; done: number; failed: number; last_error: string };
  const attempts = () => (f.db.prepare('SELECT engine,outcome FROM ai_service_attempts ORDER BY id').all() as
    { engine: string; outcome: string }[]).map((one) => one.engine + ' ' + one.outcome);
  return { ...f, agy, codex, claude, extra, claudeKey, log, list, ask, job, status, attempts, judged,
    onJudge: (next: typeof judge) => { judge = next; } };
}
function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

test('an empty list, as after the release, never asks Codex or Claude', async (t) => {
  const f = await setup(t);
  for (const code of ['agy_failed', 'timeout', 'quota_exhausted', 'signed_out'] as const) {
    f.agy.refuse = code;
    await assert.rejects(f.ask(), { code });
  }
  f.agy.refuse = undefined;
  // Full: it waits in agy's own line.
  const held = gate();
  f.agy.hold = held.wait;
  const both = [f.ask(), f.ask()];
  await until(() => f.agy.line.length, 'the second to wait');
  await pause(100);
  held.open();
  assert.deepEqual(await Promise.all(both), ['agy', 'agy']);
  assert.ok(f.log.every((one) => one.startsWith('agy')), f.log.join());
});

test('agy fails twice, then the list goes on in its order, and each attempt is in the log', async (t) => {
  const f = await setup(t);
  f.list('claude', 'codex');
  assert.equal(await f.ask(), 'agy', 'agy still comes first');
  f.log.length = 0;
  f.agy.fail = 'agy_failed';
  assert.equal(await f.ask(), 'claude');
  assert.deepEqual(f.log, ['agy', 'agy', 'claude']);
  f.claude.fail = 'agy_failed';
  f.log.length = 0;
  assert.equal(await f.ask(), 'codex');
  assert.deepEqual(f.log, ['agy', 'agy', 'claude', 'codex']);
  assert.deepEqual(f.attempts().slice(-4), ['agy failed', 'agy failed', 'claude failed', 'codex ok']);
  f.list('codex', 'claude');
  f.log.length = 0;
  assert.equal(await f.ask(), 'codex');
  assert.deepEqual(f.log, ['agy', 'agy', 'codex']);
});

test('at its limit agy is not asked twice, and with nobody left its own reason is given', async (t) => {
  const f = await setup(t);
  f.list('codex');
  f.agy.refuse = 'quota_exhausted';
  assert.equal(await f.ask(), 'codex');
  assert.deepEqual(f.log, ['agy refused', 'codex']);
  f.codex.fail = 'agy_failed';
  await assert.rejects(f.ask(), (e: AiUnavailable) =>
    ['quota_exhausted', 'agy_failed'].includes(e.code) && / No other worker could take over\.$/.test(e.message));
  assert.ok(!f.log.some((one) => one.startsWith('claude')));
});

test('a paused, signed out, limited or absent worker is skipped', async (t) => {
  const f = await setup(t);
  f.list('codex', 'claude');
  f.agy.fail = 'agy_failed';
  setWorkerControl(f.db, 'codex', { paused: true });
  assert.equal(await f.ask(), 'claude');
  setWorkerControl(f.db, 'codex', { paused: false });
  f.codex.health = { auth: 'signed_out' };
  await pause(20);
  await f.ask();
  await pause(50);
  f.log.length = 0;
  assert.equal(await f.ask(), 'claude');
  assert.ok(!f.log.includes('codex'), f.log.join());
  f.codex.health = {};
  // A Claude account that is signed out or at its limit reports no places.
  f.claude.slots = 0;
  await pause(20);
  await f.ask().catch(() => {});
  await pause(50);
  f.log.length = 0;
  assert.equal(await f.ask(), 'codex');
  assert.ok(!f.log.some((one) => one.startsWith('claude')), f.log.join());
  // A refusal for its limit rests the worker, so the next request does not try it again.
  f.codex.refuse = 'quota_exhausted';
  await assert.rejects(f.ask());
  f.log.length = 0;
  await assert.rejects(f.ask());
  assert.ok(!f.log.some((one) => one.startsWith('codex')), f.log.join());
});

test('Claude is skipped for work its containers are not set up for', async (t) => {
  const f = await setup(t);
  f.list('claude', 'codex');
  f.agy.fail = 'agy_failed';
  assert.equal(await f.ask('writing'), 'codex');
  f.list('claude');
  await assert.rejects(f.ask('writing'), { code: 'agy_failed' });
  assert.ok(!f.log.some((one) => one.startsWith('claude')));
});

test('a lost reply, a cancel and the end of the deadline are never passed on', async (t) => {
  const f = await setup(t);
  f.list('codex', 'claude');
  f.agy.lose = true;
  await assert.rejects(f.ask(), { code: 'unreachable' });
  assert.deepEqual(f.log, ['agy']);
  f.agy.lose = false;
  f.agy.fail = 'agy_failed';
  f.log.length = 0;
  await assert.rejects(f.ask('qualification', jobToken(Date.now() + 30_000)));
  assert.deepEqual(f.log, ['agy'], 'no time left for another answer');
  f.agy.fail = undefined;
  const held = gate();
  f.agy.hold = held.wait;
  const token = jobToken();
  const asked = f.ask('qualification', token);
  await until(() => f.agy.active, 'agy to run');
  token.cancel();
  await assert.rejects(asked, { code: 'cancelled' });
  held.open();
  assert.ok(!f.log.some((one) => /codex|claude/.test(one)));
});

test('a full agy passes work on at once, in order, and all run at the same time', async (t) => {
  const f = await setup(t, { agy: 2, codex: 1, claude: 2 });
  f.list('codex', 'claude');
  await f.ask();
  const held = gate();
  f.agy.hold = f.codex.hold = f.claude.hold = held.wait;
  f.log.length = 0;
  const asked = [];
  for (let i = 0; i < 5; i++) {
    asked.push(f.ask());
    await until(() => f.log.length === i + 1, 'request ' + (i + 1));
  }
  assert.deepEqual(f.log, ['agy', 'agy', 'codex', 'claude', 'claude']);
  // Everyone is full. The next waits, and takes the first free place.
  const sixth = f.ask();
  await pause(80);
  assert.equal(f.log.length, 6);
  assert.equal(f.log[5], 'agy full', 'it stands in the line of agy');
  held.open();
  await sixth;
  assert.deepEqual((await Promise.all(asked)).sort(), ['agy', 'agy', 'claude', 'claude', 'codex']);
  assert.deepEqual([f.agy.most, f.codex.most, f.claude.most], [2, 1, 2]);
});

test('with everyone full the first free place is used, on a fallback or on agy', async (t) => {
  const f = await setup(t);
  f.list('codex');
  await f.ask();
  for (const [first, slow] of [['codex', 'agy'], ['agy', 'codex']] as const) {
    const quick = gate(), late = gate();
    f[first].hold = quick.wait;
    f[slow].hold = late.wait;
    const running = [f.ask(), f.ask()];
    await until(() => f.agy.active && f.codex.active, 'both to run');
    const third = f.ask();
    await pause(80);
    f[first].hold = undefined;
    quick.open();
    assert.equal(await third, first);
    late.open();
    await Promise.all(running);
    f[slow].hold = undefined;
  }
  assert.deepEqual([...poolOf(f.db).used.values()].filter(Boolean), [], 'every place is given back');
  assert.deepEqual([...poolOf(f.db).waiting.values()].filter(Boolean), []);
});

test('the limit a Manager set holds for daily work, and waiting people come before jobs', async (t) => {
  const f = await setup(t, { codex: 4 });
  f.list('codex');
  setWorkerControl(f.db, 'codex', { limit: 1 });
  await f.ask();
  const held = gate();
  f.agy.hold = f.codex.hold = held.wait;
  const running = [f.ask(), f.ask()];
  await until(() => f.agy.active && f.codex.active, 'both to run');
  const third = f.ask();
  await until(() => keptForPeople(f.db, 'codex') === 2, 'the third to wait for a place');
  assert.equal(stateOf(f.db, 'codex', true), 'full', 'a job leaves the next place to a person');
  assert.equal(f.codex.most, 1);
  held.open();
  await Promise.all([...running, third]);
});

test('a job fills agy first, then the list, side by side, and no company is done twice', async (t) => {
  const f = await setup(t, { agy: 2, codex: 1, claude: 2 });
  f.list('codex', 'claude');
  let running = 0, most = 0;
  const everyone = gate();
  f.onJudge(async () => {
    most = Math.max(most, ++running);
    // The first ones wait until every place is taken.
    if (running === 5) everyone.open();
    await Promise.race([everyone.wait, pause(5000)]);
    await pause(30);
    running--;
  });
  await f.job(12);
  await f.qualificationJobs.drain(1);
  assert.deepEqual({ ...f.status(), last_error: '' }, { status: 'DONE', done: 12, failed: 0, last_error: '' });
  assert.equal(most, 5);
  assert.deepEqual(f.judged.slice(0, 5).map(([engine]) => engine), ['agy', 'agy', 'codex', 'claude', 'claude']);
  assert.equal(new Set(f.judged.map(([, name]) => name)).size, 12);
  assert.equal(f.judged.length, 12);
});

test('two companies fit on agy, so a small job never reaches the list', async (t) => {
  const f = await setup(t, { agy: 2 });
  f.list('codex', 'claude');
  await f.job(2);
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.judged.map(([engine]) => engine), ['agy', 'agy']);
});

test('one worker at its limit or failing does not stop the others or the job', async (t) => {
  const f = await setup(t, { agy: 2, codex: 1, claude: 1 });
  f.list('codex', 'claude');
  let agy = 0;
  f.onJudge(async (engine) => {
    await pause(20);
    if (engine === 'agy' && agy++ < 2) throw new AiUnavailable('quota_exhausted');
    if (engine === 'codex') throw new AiUnavailable('busy');
  });
  await f.job(6);
  await f.qualificationJobs.drain(1);
  assert.deepEqual({ ...f.status(), last_error: '' }, { status: 'DONE', done: 6, failed: 0, last_error: '' });
});

test('with no list a job of many companies stays on agy', async (t) => {
  const f = await setup(t, { agy: 2, codex: 2, claude: 2 });
  await f.job(6);
  await f.qualificationJobs.drain(1);
  assert.deepEqual({ ...f.status(), last_error: '' }, { status: 'DONE', done: 6, failed: 0, last_error: '' });
  assert.ok(f.judged.every(([engine]) => engine === 'agy'));
});

test('with agy paused a job runs on the list, and one person asking still gets agy', async (t) => {
  const f = await setup(t, { agy: 2, codex: 2 });
  f.list('codex');
  setWorkerControl(f.db, 'agy', { paused: true });
  assert.equal(await f.ask(), 'agy');
  await f.job(4);
  await f.qualificationJobs.drain(1);
  assert.equal(f.status().done, 4);
  assert.ok(f.judged.every(([engine]) => engine === 'codex'));
});

test('a job that ends while it waits for a place gives the place back', async (t) => {
  const f = await setup(t);
  f.list('codex');
  await f.ask();
  // The stop comes between taking the place and asking the worker for it.
  let asked = 0;
  const token = jobToken(Infinity, () => ++asked < 1_000_000);
  f.agy.refuse = 'quota_exhausted';
  await f.ask();
  const held = gate();
  f.codex.hold = held.wait;
  const first = f.ask();
  await until(() => f.codex.active, 'codex to run');
  const second = f.ask('qualification', token);
  await until(() => keptForPeople(f.db, 'codex') === 2, 'the second to wait');
  asked = 1_000_000;
  held.open();
  await first;
  await assert.rejects(second, { code: 'cancelled' });
  assert.deepEqual([...poolOf(f.db).used.values()].filter(Boolean), []);
  assert.equal(await f.ask(), 'codex', 'its only place is free again');
});

test('while agy rests and the list is only busy, agy is left alone', async (t) => {
  const f = await setup(t);
  f.list('codex');
  f.agy.refuse = 'quota_unknown';
  assert.equal(await f.ask(), 'codex');
  const held = gate();
  f.codex.hold = held.wait;
  const first = f.ask();
  await until(() => f.codex.active, 'codex to run');
  f.log.length = 0;
  const second = f.ask();
  await pause(80);
  assert.equal(keptForPeople(f.db, 'codex'), 2, 'it waits for the fallback');
  held.open();
  assert.deepEqual(await Promise.all([first, second]), ['codex', 'codex']);
  assert.ok(!f.log.some((one) => one.startsWith('agy')), 'agy was not asked again');
});

test('a job whose fallback fails never lands on a paused agy or past its limit', async (t) => {
  const f = await setup(t, { agy: 2 });
  f.list('codex', 'claude');
  f.codex.fail = 'agy_failed';
  const token = () => Object.assign(jobToken(), { engine: 'codex' as const, fallback: true });
  await f.ask();
  setWorkerControl(f.db, 'agy', { paused: true });
  f.log.length = 0;
  assert.equal(await f.ask('qualification', token()), 'claude');
  f.list('codex');
  await assert.rejects(f.ask('qualification', token()), { code: 'agy_failed' });
  assert.deepEqual(f.log, ['codex', 'claude', 'codex']);
  // A person still gets agy, and so does the job once agy takes jobs again.
  assert.equal(await f.ask(), 'agy');
  setWorkerControl(f.db, 'agy', { paused: false });
  assert.equal(await f.ask('qualification', token()), 'agy');
  assert.deepEqual([...poolOf(f.db).used.values()].filter(Boolean), []);
});

test('nobody stays for a fallback that does not answer the first look', async (t) => {
  const f = await setup(t);
  const slow = gate();
  poolOf(f.db).looks.set('codex', { at: 0, ready: false, asking: slow.wait });
  const stop = new AbortController();
  const waiting = waitForPlace(f.db, ['codex'], stop.signal);
  stop.abort();
  assert.equal(await Promise.race([waiting, pause(1000).then(() => 'late')]), null);
  slow.open();
});

test('a job that must stop ends although no worker can take a company', async (t) => {
  const f = await setup(t, { agy: 2 });
  f.list('codex');
  f.onJudge(async () => {
    // Everyone goes away while this company fails for good.
    setWorkerControl(f.db, 'agy', { paused: true });
    setWorkerControl(f.db, 'codex', { paused: true });
    throw new AiUnavailable('not_allowed');
  });
  await f.job(4);
  const done = f.qualificationJobs.drain(1);
  await until(() => f.status().status === 'STOPPED', 'the job to stop');
  await done;
});

test('with no list a lost reply fails that company, and the job goes on', async (t) => {
  const f = await setup(t);
  let lost = '';
  f.onJudge(async (_engine, name) => {
    if (lost) return;
    lost = name;
    f.agy.lose = true;
    try {
      await f.ask();
    } finally {
      f.agy.lose = false;
    }
  });
  await f.job(4);
  await f.qualificationJobs.drain(1);
  assert.deepEqual({ ...f.status(), last_error: '' }, { status: 'DONE', done: 3, failed: 1, last_error: '' });
  assert.equal(f.judged.filter(([, name]) => name === lost).length, 1, 'nobody repeats it');
});

test('the worker of a job hands a company on, and the worker of a bulk import never does', async (t) => {
  const f = await setup(t);
  f.list('codex', 'claude');
  f.agy.fail = f.codex.fail = 'agy_failed';
  const token = (engine: 'agy' | 'codex', fallback: boolean) => Object.assign(jobToken(), { engine, fallback });
  await assert.rejects(f.ask('qualification', token('agy', false)), { code: 'agy_failed' });
  await assert.rejects(f.ask('qualification', token('codex', false)), { code: 'agy_failed' });
  assert.deepEqual(f.log, ['agy', 'agy', 'codex']);
  f.log.length = 0;
  assert.equal(await f.ask('qualification', token('agy', true)), 'claude');
  assert.deepEqual(f.log, ['agy', 'agy', 'codex', 'claude']);
  f.log.length = 0;
  f.agy.fail = undefined;
  assert.equal(await f.ask('qualification', token('codex', true)), 'agy');
  assert.deepEqual(f.log, ['codex', 'agy']);
});

test('an extra agy shares the daily work with agy, before the list', async (t) => {
  const f = await setup(t, { extra: 1 });
  await f.ask();
  const held = gate();
  f.agy.hold = f.extra.hold = f.codex.hold = held.wait;
  f.list('codex');
  f.log.length = 0;
  const asked = [];
  for (let i = 0; i < 3; i++) {
    asked.push(f.ask());
    await until(() => f.log.length === i + 1, 'request ' + (i + 1));
  }
  assert.deepEqual(f.log, ['agy', 'agy-2', 'codex']);
  held.open();
  await Promise.all(asked);
  // One agy at its limit says nothing about the other.
  f.agy.refuse = 'quota_exhausted';
  f.log.length = 0;
  assert.equal(await f.ask(), 'agy-2');
  assert.equal(await f.ask(), 'agy-2');
  assert.ok(!f.log.includes('codex'));
});

async function kitPool(t: TestContext) {
  const f = await setup(t, { extra: 1 });
  const third = await worker(t, 'agy-3', 'agy', f.log);
  fs.writeFileSync(path.join(process.env.INNOVISTA_DATA_DIR!, bridgeContainersFile), JSON.stringify([
    { key: 'agy-2', url: f.extra.url, token: '2'.repeat(64) },
    { key: 'agy-3', url: third.url, token: '3'.repeat(64) },
  ]));
  const ask = async (op: 'video_kit' | 'video_kit_check', token = jobToken()) => {
    const config = projectConfig(f.db, f.secrets, 'writing', 1, op, token);
    await generateData(config, 'rules', { id: 1 }, { op, answerSchema: { type: 'object' } });
  };
  return { f, third, ask };
}

test('Flow writers and checks use every free agy in daily order and skip other engines', async (t) => {
  const { f, ask } = await kitPool(t);
  f.list('codex', 'claude', 'agy-2');
  const token = jobToken();
  // agy-3 shares the daily load, while agy-2 comes after the listed non-agy workers.
  poolOf(f.db).jobs = (key) => Number(key === 'agy');
  await ask('video_kit', token);
  poolOf(f.db).jobs = (key) => Number(key === 'agy' || key === 'agy-3');
  await ask('video_kit_check', token);
  assert.deepEqual(f.log, ['agy-3', 'agy-2']);
  assert.deepEqual(f.attempts(), ['agy ok', 'agy ok']);
});

test('an exhausted agy-2 leaves agy-3 available for Flow even when Codex is off', async (t) => {
  const { f, third, ask } = await kitPool(t);
  const observedAt = new Date().toISOString();
  const resetsAt = new Date(Date.now() + 86_400_000).toISOString();
  const health = (used: number) => ({ usageByOp: { video_kit: { weekly: { used, observedAt, resetsAt } } } });
  f.agy.health = health(30);
  poolOf(f.db).jobs = (key) => Number(key === 'agy');
  f.extra.refuse = 'quota_exhausted';
  f.extra.refusalQuota = { observedAt, weekly: { remaining: 0, resetsAt } };
  third.health = health(10);
  for (const enabled of [true, false]) {
    saveProjectAi(f.db, f.secrets, 1,
      { source: 'agy', revision: enabled ? 1 : 2, flow_kit_codex: enabled },
      { id: 1, name: 'Manager', role: 'admin' });
    const token = jobToken();
    await ask('video_kit', token);
    await ask('video_kit_check', token);
    assert.deepEqual(f.log.splice(0), ['agy-2 refused', 'agy-3', 'agy-3']);
  }
  // A health reading from the primary is also specific to that worker.
  f.agy.health = health(100);
  poolOf(f.db).jobs = () => 0;
  await ask('video_kit');
  assert.deepEqual(f.log.splice(0), ['agy-2 refused', 'agy-3']);
  third.refuse = 'quota_exhausted';
  third.refusalQuota = f.extra.refusalQuota;
  await assert.rejects(ask('video_kit'), /Codex is off/);
  assert.deepEqual(f.log, ['agy-2 refused', 'agy-3 refused']);
});

test('an extra agy on the fallback list only helps in its place there', async (t) => {
  const f = await setup(t, { extra: 1 });
  f.list('codex', 'agy-2');
  f.agy.fail = 'agy_failed';
  assert.equal(await f.ask(), 'codex');
  f.codex.fail = 'agy_failed';
  f.log.length = 0;
  assert.equal(await f.ask('writing'), 'agy-2');
  assert.deepEqual(f.log, ['agy', 'agy', 'codex', 'agy-2']);
});

test('a job uses the places of both agy workers', async (t) => {
  const f = await setup(t, { agy: 2, extra: 2 });
  let running = 0;
  const everyone = gate();
  f.onJudge(async () => {
    if (++running === 4) everyone.open();
    await Promise.race([everyone.wait, pause(5000)]);
  });
  await f.job(8);
  await f.qualificationJobs.drain(1);
  assert.deepEqual({ ...f.status(), last_error: '' }, { status: 'DONE', done: 8, failed: 0, last_error: '' });
  assert.deepEqual(f.judged.slice(0, 4).map(([key]) => key).sort(), ['agy', 'agy', 'agy-2', 'agy-2']);
  assert.equal(new Set(f.judged.map(([, name]) => name)).size, 8);
});

test('a job never lands on an extra agy that is paused or at its limit', async (t) => {
  const f = await setup(t, { extra: 2 });
  f.list('codex');
  f.agy.fail = 'agy_failed';
  const ask = () => f.ask('qualification', Object.assign(jobToken(), { engine: 'agy' as const, worker: 'agy', fallback: true }));
  assert.equal(await ask(), 'agy-2');
  setWorkerControl(f.db, 'agy-2', { paused: true });
  assert.equal(await ask(), 'codex');
  setWorkerControl(f.db, 'agy-2', { paused: false, limit: 1 });
  const held = gate();
  f.extra.hold = held.wait;
  const first = ask();
  await until(() => f.extra.active, 'agy-2 to run');
  assert.equal(await ask(), 'codex', 'its one place is taken');
  held.open();
  assert.equal(await first, 'agy-2');
  // The extra worker's own job goes back to agy only when agy takes jobs.
  f.agy.fail = undefined;
  f.extra.fail = f.codex.fail = 'agy_failed';
  setWorkerControl(f.db, 'agy', { paused: true });
  await assert.rejects(f.ask('qualification',
    Object.assign(jobToken(), { engine: 'agy' as const, worker: 'agy-2', fallback: true })), { code: 'agy_failed' });
});

test('an extra agy that is not surely signed in gets no work', async (t) => {
  const f = await setup(t, { extra: 1 });
  f.list('codex');
  f.extra.health = { auth: 'unknown' };
  const held = gate();
  f.agy.hold = held.wait;
  const first = f.ask();
  await until(() => f.agy.active, 'agy to run');
  assert.equal(await f.ask(), 'codex');
  held.open();
  await first;
  assert.deepEqual(f.log.filter((one) => one.startsWith('agy-2')), []);
});

test('an extra agy that fails leaves agy its second try and its own reason', async (t) => {
  const f = await setup(t, { extra: 1 });
  await f.ask();
  f.log.length = 0;
  const held = gate();
  f.agy.hold = held.wait;
  const first = f.ask();
  // Not only its place: a run that has started no longer sees the failure set below.
  await until(() => f.log.includes('agy'), 'agy to run');
  f.extra.refuse = 'quota_exhausted';
  f.agy.fail = 'agy_failed';
  f.log.length = 0;
  const second = assert.rejects(f.ask(), { code: 'agy_failed' });
  await until(() => f.agy.line.length, 'the second to wait for agy');
  held.open();
  await Promise.all([first, second]);
  assert.deepEqual(f.log.filter((one) => one !== 'agy full'), ['agy-2 refused', 'agy', 'agy']);
});
