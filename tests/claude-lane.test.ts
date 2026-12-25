import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { AiUnavailable, contextOf } from '../server/ai-dispatch';
import { allBridgeSlots, allClaudeSlots, bridgeSlots, claudeSlots, learnBridgeSlots, learnClaudeSlots } from '../server/bridge-slots';
import { claudeBridge, claudeContainers, claudeContainersFile, claudeHelper, claudeWorkerFile, type BridgeRoute } from '../server/funding';
import { setFallbacks, workerName } from '../server/worker-controls';
import { HttpError } from '../server/validation';
import { saveProjectAi } from '../server/project-ai';
import { fixture } from './unavailable-fixture';

const judgement = {
  decision: 'QUALIFIED', score: 100, confidence: 90, summary: 'Makes pumps.',
  criteria: [{ criterion: 'Manufactures pumps', outcome: 'UNKNOWN', evidence: 'No verified evidence.', source_ids: [] }],
  exclusions: [], gaps: [], next_steps: [],
};

function workerDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-claude-lane-'));
  const before = process.env.INNOVISTA_DATA_DIR;
  process.env.INNOVISTA_DATA_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.INNOVISTA_DATA_DIR;
    else process.env.INNOVISTA_DATA_DIR = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, claudeWorkerFile);
  return {
    file,
    connect: (workers: number, token = 'c'.repeat(64)) =>
      fs.writeFileSync(file, JSON.stringify({ port: 45678, token, workers })),
  };
}

const everyone = () => ['agy', 'codex', 'computer', ...claudeContainers().map(({ key }) => workerName(key))];
async function lane(
  t: TestContext,
  count: number,
  judge: (engine: string | undefined, name: string) => Promise<unknown> | unknown,
  workerPauseMs = 40,
  more: { AGY_BRIDGE_URL?: string; CODEX_BRIDGE_URL?: string; busyPatienceMs?: number; bulk?: boolean;
    /** Workers attached to the import. Null: none named. Everyone when left out. */
    chosen?: string[] | null } = {},
) {
  const bulk = more.bulk ?? true;
  // The real server stays open by itself. Waiting workers do not hold a process open.
  const open = setInterval(() => {}, 1000);
  t.after(() => clearInterval(open));
  const calls: [string | undefined, string][] = [];
  let check: ((engine: string | undefined, helper: string | undefined) => Promise<unknown>) | undefined;
  const f = fixture(t, {
    haltPollMs: 20, stopGraceMs: 500, workerPollMs: 10, workerPauseMs, busyPatienceMs: more.busyPatienceMs,
    generate: async (config, _system, input, options) => {
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      const engine = contextOf(config)?.jobToken?.engine;
      const name = (input as { lead: { name: string } }).lead.name;
      calls.push([engine, name]);
      if (check) return (await check(engine, contextOf(config)?.jobToken?.helper)) ?? judgement;
      return (await judge(engine, name)) ?? judgement;
    },
  });
  const uid = f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get();
  const env = {
    IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: uid, IMT_AGY_PROJECTS: uid,
    AGY_BRIDGE_URL: more.AGY_BRIDGE_URL ?? 'http://127.0.0.1:9', AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    CODEX_BRIDGE_URL: more.CODEX_BRIDGE_URL ?? 'http://127.0.0.1:10', CODEX_BRIDGE_TOKEN: 'b'.repeat(64),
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
  const selection = { scope: 'ids', lead_ids: ids };
  const start = async () => {
    const estimate = await f.post('qualification-jobs/estimate', { selection }).expect(200);
    await f.post('qualification-jobs', { ...selection, confirmation_token: estimate.body.confirmation_token }).expect(201);
    if (!bulk) return;
    // Workers only share the work of a bulk import, so the job is made part of one.
    f.db.prepare("INSERT OR IGNORE INTO lead_library_config(id,drive_folder_id,service_account_email,key_secret,connected_at,connected_by) VALUES(1,'x','x','x','x','x')").run();
    f.db.prepare("INSERT OR IGNORE INTO bulk_imports(id,project_id,owner_id,config,zone) VALUES(1,1,1,'{}','UTC')").run();
    f.db.prepare("UPDATE bulk_import_runs SET finished_at=1 WHERE finished_at IS NULL").run();
    const run = f.db.prepare(
      "INSERT INTO bulk_import_runs(project_id,import_id,owner_id,config,pairs,status,scheduled_at,started_at) VALUES(1,1,1,'{}','[]','checking',1,1)",
    ).run().lastInsertRowid;
    f.db.prepare("UPDATE qualification_jobs SET bulk_run_id=?,workers_json=? WHERE id=(SELECT MAX(id) FROM qualification_jobs)")
      .run(run, JSON.stringify(more.chosen === null ? null : (more.chosen ?? everyone()).map((key) => ({ key, limit: 99 }))));
  };
  await start();
  const status = () => f.db.prepare(
    'SELECT status,done,failed,skipped FROM qualification_jobs WHERE project_id=1 ORDER BY id DESC').get();
  return { ...f, calls, status, start, onCheck: (next: typeof check) => { check = next; } };
}
async function finish(f: { qualificationJobs: { drain(id: number): Promise<string> } }) {
  for (let pass = 0; pass < 40 && (await f.qualificationJobs.drain(1)) === 'wait'; pass++) await pause(45);
}
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(ready: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) if (ready()) return; else await pause(10);
  assert.fail('Timed out: ' + what);
}

test('a connected computer checks companies beside agy and Codex, each company once', async (t) => {
  workerDir(t).connect(3);
  let running = 0, most = 0;
  const f = await lane(t, 12, async () => {
    most = Math.max(most, ++running);
    await pause(200);
    running--;
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 12, failed: 0, skipped: 0 });
  assert.equal(new Set(f.calls.map(([, name]) => name)).size, 12);
  assert.equal(f.calls.length, 12);
  assert.deepEqual([...new Set(f.calls.map(([engine]) => engine))].sort(), ['agy', 'claude', 'codex']);
  assert.equal(most, 5, 'agy, Codex and three on the computer');
});

test('without a connected computer only agy and Codex work', async (t) => {
  workerDir(t);
  const f = await lane(t, 4, () => {});
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0, skipped: 0 });
  assert.ok(!f.calls.some(([engine]) => engine === 'claude'));
});

test('a computer that drops out gives its company back without counting an attempt', async (t) => {
  workerDir(t).connect(2);
  const f = await lane(t, 6, async (engine) => {
    if (engine === 'claude') throw new AiUnavailable('unreachable');
    await pause(15);
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });
  assert.equal(f.db.prepare('SELECT SUM(attempts) FROM qualification_job_items').pluck().get(), 0);
});

test('the computer finishes the job when agy and Codex both refuse', async (t) => {
  workerDir(t).connect(2);
  const f = await lane(t, 6, (engine) => {
    if (engine !== 'claude') throw new AiUnavailable('quota_exhausted');
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });
  assert.equal(f.calls.filter(([engine]) => engine !== 'claude').length, 2);
});

test('a bulk import waits when nobody is left, and no company fails', async (t) => {
  const worker = workerDir(t);
  worker.connect(1);
  const f = await lane(t, 5, (engine) => {
    if (engine === 'claude') fs.rmSync(worker.file, { force: true });
    throw new AiUnavailable('quota_exhausted');
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 0, failed: 0, skipped: 0 });
});

test('a bulk import waits for a broken computer without marking companies as failed', async (t) => {
  workerDir(t).connect(1);
  const f = await lane(t, 8, (engine) => {
    throw new AiUnavailable(engine === 'claude' ? 'agy_failed' : 'quota_exhausted');
  });
  // A pause ends the pass, and the server starts the next one a few seconds later.
  await finish(f);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 0, failed: 0, skipped: 0 });
  assert.ok(f.calls.filter(([engine]) => engine === 'claude').length <= 6);
});

test('one answer the computer cannot give goes to another worker', async (t) => {
  workerDir(t).connect(2);
  const f = await lane(t, 6, async (engine, name) => {
    if (engine === 'claude' && name === 'Works 3') throw new AiUnavailable('agy_failed');
    await pause(10);
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });
});

test('a company whose answer from the computer has the wrong shape goes to another worker', async (t) => {
  workerDir(t).connect(3);
  // Wrong once for each company, with the repair that follows: how often a fast computer gets the same
  // one again depends on the machine. The others start after its first answer.
  const wrong = new Map<string, number>();
  const f = await lane(t, 8, async (engine, name) => {
    if (engine !== 'claude') return void (await until(() => wrong.size, 'the computer'));
    const tries = wrong.get(name) ?? 0;
    if (tries > 1) return;
    wrong.set(name, tries + 1);
    return { summary: 'No decision.' };
  });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 8, failed: 0, skipped: 0 });
  assert.ok([...wrong].some(([, tries]) => tries === 2), 'an answer and its repair were wrong');
});

test('a signed-out computer fails no company', async (t) => {
  workerDir(t).connect(1);
  const f = await lane(t, 4, (engine) => {
    throw new AiUnavailable(engine === 'claude' ? 'signed_out' : 'quota_exhausted');
  }, 4);
  await finish(f);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 0, failed: 0, skipped: 0 });
});

test('a company given back after the only computer worker ran out of work is still checked', async (t) => {
  workerDir(t).connect(1);
  let returned = 0;
  const f = await lane(t, 3, async (engine) => {
    if (engine === 'claude') return;
    await pause(60);
    if (returned++ < 2) throw new AiUnavailable('quota_exhausted');
  });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 3, failed: 0, skipped: 0 });
});

test('workers waiting for a busy slot leave the server free', async (t) => {
  workerDir(t);
  let busy = true, tries = 0;
  const f = await lane(t, 4, () => {
    tries++;
    if (busy) throw new HttpError(429, 'One check at a time');
  });
  const drained = finish(f);
  const from = Date.now();
  await pause(60);
  assert.ok(Date.now() - from < 500, 'timers still run');
  assert.ok(tries < 40, 'no hot loop: ' + tries);
  busy = false;
  await drained;
  assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0, skipped: 0 });
});

test('a recorded limit ends new claims but lets checks in progress finish', async (t) => {
  workerDir(t).connect(2);
  const f = await lane(t, 12, async () => {
    f.db.prepare("UPDATE qualification_jobs SET last_error='Hourly limit reached.'").run();
    await pause(700);
  });
  await f.qualificationJobs.drain(1);
  const job = f.status() as { status: string; done: number };
  assert.equal(job.status, 'STOPPED');
  assert.equal(job.done, f.calls.length, 'longer than the grace period, still saved');
});

test('the queue is read through its own index', async (t) => {
  workerDir(t);
  const f = await lane(t, 2, () => {});
  const plan = f.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM qualification_job_items
    WHERE project_id=1 AND job_id=1 AND status='PENDING' AND claim_id IS NULL ORDER BY attempts,id LIMIT 1`)
    .all() as { detail: string }[];
  assert.match(plan.map((row) => row.detail).join(), /qualification_items_unclaimed/);
  assert.doesNotMatch(plan.map((row) => row.detail).join(), /TEMP B-TREE/);
  await f.qualificationJobs.drain(1);
});

test('a stale or malformed capacity file means no computer', (t) => {
  const worker = workerDir(t);
  assert.equal(claudeBridge(), null);
  worker.connect(3);
  assert.equal(claudeBridge()?.workers, 3);
  const old = new Date(Date.now() - 61_000);
  fs.utimesSync(worker.file, old, old);
  assert.equal(claudeBridge(), null);
  worker.connect(99);
  assert.equal(claudeBridge(), null);
});

test('the relay passes one leased job to the computer, checks its token and cleans up', async (t) => {
  const worker = workerDir(t);
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/claude-relay.ts', '1'],
    { env: process.env, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.deepEqual(JSON.parse((await lines.next()).value), { ready: 1 });
  const bridge = claudeBridge()!;
  const post = (url: string, body: object, token = bridge.token) => fetch(bridge.origin + url, {
    method: 'POST', body: JSON.stringify(body), headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal((await post('/imt/lease', {}, 'd'.repeat(64))).status, 401);
  const { lease } = await (await post('/imt/lease', { op: 'qualification' })).json();
  assert.equal((await post('/imt/lease', { op: 'qualification' })).status, 503);
  assert.equal((await post('/imt/run', { lease: 'e'.repeat(64) })).status, 409);
  const reply = post('/imt/run', { lease, op: 'qualification', system: 'S\u2028T', input: { manifest: 'M', parts: [] }, schema: {} });
  const job = JSON.parse((await lines.next()).value);
  assert.equal(job.system, 'S\u2028T');
  assert.equal(job.lease, undefined);
  child.stdin.write(JSON.stringify({ id: job.id, data: { a: '\u2029' }, usage: { input: 1 }, model: 'claude-x' }) + '\n');
  assert.deepEqual(await (await reply).json(), { data: { a: '\u2029' }, usage: { input: 1 }, model: 'claude-x' });
  const health = async () => (await fetch(bridge.origin + '/health', { headers: { Authorization: 'Bearer ' + bridge.token } })).json();
  assert.deepEqual(await health(), { healthy: true, usage: null }, 'tokens of an answer are not limits');
  const usage = { fiveHour: null, weekly: { used: 12, resetsAt: '2030-01-01T00:00:00.000Z', observedAt: '2029-12-30T00:00:00.000Z' } };
  child.stdin.write(JSON.stringify({ usage }) + '\n');
  for (let i = 0; i < 100 && !(await health()).usage; i++) await pause(20);
  assert.deepEqual((await health()).usage, usage);
  child.stdin.end();
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(fs.existsSync(worker.file), false);
});

/** A bridge that only answers GET /health. */
async function healthBridge(t: TestContext, body: object | (() => object)) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(typeof body === 'function' ? body() : body));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
}
const slotted = async (t: TestContext, agy: object, codex: object) => ({
  AGY_BRIDGE_URL: await healthBridge(t, agy),
  CODEX_BRIDGE_URL: await healthBridge(t, codex),
});
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

test('a bulk job fills every slot the bridges report and leaves room for a person', async (t) => {
  workerDir(t);
  const full = gate(), release = gate();
  const now: Record<string, number> = { agy: 0, codex: 0 };
  const most: Record<string, number> = { agy: 0, codex: 0 };
  const f = await lane(t, 10, async (engine) => {
    if (!engine) return;
    most[engine] = Math.max(most[engine], ++now[engine]);
    if (now.agy + now.codex === 5) full.open();
    await release.wait;
    now[engine]--;
  }, 40, await slotted(t, { slots: 3 }, { slots: 2 }));
  const step = f.qualificationJobs.drain(1);
  try {
    await full.wait;
    assert.deepEqual(
      f.db.prepare('SELECT worker FROM qualification_job_items WHERE claim_id IS NOT NULL ORDER BY worker').pluck().all(),
      ['agy', 'agy:2', 'agy:3', 'codex', 'codex:2'],
    );
    const other = await f.lead({ name: 'Interactive', website: 'https://person.example.org' });
    await f.post('leads/' + other + '/qualify').expect(200);
    assert.deepEqual(f.calls.at(-1), [undefined, 'Interactive']);
  } finally {
    release.open();
    await step;
  }
  assert.deepEqual(f.status(), { status: 'DONE', done: 10, failed: 0, skipped: 0 });
  assert.deepEqual(most, { agy: 3, codex: 2 });
  assert.equal(f.calls.length, 11, 'each company once');
});

test('bridges that report no slot count run one check each', async (t) => {
  workerDir(t);
  const now: Record<string, number> = { agy: 0, codex: 0 };
  const f = await lane(t, 6, async (engine) => {
    assert.equal(++now[engine!], 1);
    await pause(60);
    now[engine!]--;
  }, 40, await slotted(t, { healthy: true }, { healthy: true }));
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });
});

test('the slot count is bounded, and an unanswered question keeps the last one', async (t) => {
  let slots: unknown = 3;
  const origin = await healthBridge(t, () => ({ slots }));
  const route: BridgeRoute = { origin, token: 'a'.repeat(64), engine: 'agy' };
  assert.equal(bridgeSlots(route), 1);
  for (const [reported, used] of [[3, 3], [99, 50], [0, 1], ['3', 1], [2.5, 1], [2, 2]]) {
    slots = reported;
    await learnBridgeSlots(route);
    assert.equal(bridgeSlots(route), used, String(reported));
  }
  await learnBridgeSlots(route, AbortSignal.abort());
  assert.equal(bridgeSlots(route), 2);
  slots = 99;
  const codex: BridgeRoute = { ...route, engine: 'codex' };
  await learnBridgeSlots(codex);
  assert.equal(bridgeSlots(codex), 8, 'Codex keeps the smaller maximum');
  Object.assign(process.env, { AGY_BRIDGE_URL: origin, AGY_BRIDGE_TOKEN: route.token });
  t.after(() => { delete process.env.AGY_BRIDGE_URL; delete process.env.AGY_BRIDGE_TOKEN; });
  assert.equal(allBridgeSlots(), 51, 'fifty checks may still be running on it, and one on Codex');
});

for (const alone of [false, true]) test('a job of several companies runs on agy in parallel, ' + (alone ? 'with no other bridge set up' : 'and never on Codex or Claude'), async (t) => {
  workerDir(t).connect(3);
  let codexAsked = 0;
  const env = {
    AGY_BRIDGE_URL: await healthBridge(t, { slots: 3 }),
    CODEX_BRIDGE_URL: alone ? '' : await healthBridge(t, () => ({ slots: 3 + 0 * ++codexAsked })),
  };
  let running = 0, most = 0;
  const f = await lane(t, 9, async () => {
    most = Math.max(most, ++running);
    await pause(150);
    running--;
  }, 40, { ...env, bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 9, failed: 0, skipped: 0 });
  assert.deepEqual([...new Set(f.calls.map(([engine]) => engine))], ['agy']);
  assert.equal(most, 3, 'every agy slot');
  assert.equal(codexAsked, 0);
});

const stopped = (f: Awaited<ReturnType<typeof lane>>) =>
  f.db.prepare('SELECT last_error FROM qualification_jobs').pluck().get() as string;
const kept = (f: Awaited<ReturnType<typeof lane>>) => f.db.prepare(`SELECT COUNT(*) FROM qualification_job_items
  WHERE status='PENDING' AND claim_id IS NULL AND worker IS NULL AND attempts=0`).pluck().get();

test('outside bulk import a used-up agy limit stops the job, says until when and keeps its companies', async (t) => {
  workerDir(t).connect(3);
  const f = await lane(t, 5, () => {
    throw new AiUnavailable('quota_exhausted', undefined, '2026-12-24T15:00:00.000Z');
  }, 40, { bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
  assert.deepEqual(f.calls.map(([engine]) => engine), ['agy']);
  assert.match(stopped(f), /^The agy limit is reached until 24 Dec, 15:00 UTC\./);
  assert.doesNotMatch(stopped(f), /Codex|Claude/);
  assert.equal(kept(f), 5);
});

test('a company agy cannot finish goes behind the others, and fails alone', async (t) => {
  workerDir(t);
  const f = await lane(t, 6, (_engine, name) => {
    if (name === 'Works 2') throw new AiUnavailable('timeout');
  }, 40, { bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 5, failed: 1, skipped: 0 });
  const names = f.calls.map(([, name]) => name);
  assert.equal(names.filter((name) => name === 'Works 2').length, 2);
  assert.equal(names.at(-1), 'Works 2');
  assert.ok(f.calls.every(([engine]) => engine === 'agy'));
});

test('three agy failures in a row stop the job before it spends on every company', async (t) => {
  workerDir(t);
  const f = await lane(t, 8, () => { throw new AiUnavailable('agy_failed'); }, 40, { bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
  assert.equal(f.calls.length, 3);
  assert.match(stopped(f), /3 times in a row/);
});

test('when agy reaches its limit, its other checks are kept before the job stops', async (t) => {
  workerDir(t);
  const both = gate();
  let agy = 0;
  const f = await lane(t, 8, async () => {
    const mine = ++agy;
    if (agy === 2) both.open();
    await both.wait;
    if (mine === 1) throw new AiUnavailable('quota_exhausted');
    await pause(900);
  }, 40, { ...(await slotted(t, { slots: 2 }, { slots: 2 })), bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 1, failed: 0, skipped: 0 },
    'longer than the grace period, still saved');
  assert.equal(kept(f), 7);
});

for (const code of ['busy', 'unreachable'] as const) test('a ' + code + ' agy is waited for, but not for ever', async (t) => {
  workerDir(t);
  let refusals = 0;
  const f = await lane(t, 6, async () => {
    if (refusals++ < 2) throw new AiUnavailable(code);
    await pause(20);
  }, 40, { bulk: false });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });

  const g = await lane(t, 5, () => { throw new AiUnavailable(code); }, 40, { busyPatienceMs: 50, bulk: false });
  await g.qualificationJobs.drain(1);
  assert.deepEqual(g.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
  assert.equal(kept(g), 5);
});

test('a job that Codex had taken over before the release goes on with agy', async (t) => {
  workerDir(t);
  const f = await lane(t, 4, () => {}, 40, { bulk: false });
  f.db.prepare("UPDATE qualification_jobs SET codex_since='2026-12-23T10:00:00.000Z',codex_unavailable=1").run();
  f.db.prepare("UPDATE qualification_job_items SET claim_id='old',worker='codex' WHERE id=(SELECT MIN(id) FROM qualification_job_items)").run();
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0, skipped: 0 });
  assert.ok(f.calls.every(([engine]) => engine === 'agy'));
});

for (const [chosen, engine] of [[['agy'], 'agy'], [['codex'], 'codex'], [['computer'], 'claude'], [null, 'agy']] as const)
  test('a bulk import ' + (chosen ? 'with only ' + chosen : 'that names no worker uses agy and') + ' checks companies in parallel', async (t) => {
    workerDir(t).connect(3);
    let running = 0, most = 0;
    const f = await lane(t, 9, async () => {
      most = Math.max(most, ++running);
      await pause(150);
      running--;
    }, 40, { ...(await slotted(t, { slots: 3 }, { slots: 3 })), chosen: chosen && [...chosen] });
    await finish(f);
    assert.deepEqual(f.status(), { status: 'DONE', done: 9, failed: 0, skipped: 0 });
    assert.deepEqual([...new Set(f.calls.map(([used]) => used))], [engine]);
    assert.equal(most, 3);
  });

test('a bulk import ignores the fallback list for daily work', async (t) => {
  workerDir(t);
  const f = await lane(t, 5, () => pause(20), 40, { chosen: ['agy'] });
  setFallbacks(f.db, ['codex']);
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 5, failed: 0, skipped: 0 });
  assert.ok(f.calls.every(([engine]) => engine === 'agy'));
});

test('a bulk import whose only worker is not there waits instead of using another one', async (t) => {
  workerDir(t);
  const f = await lane(t, 3, () => {}, 40, { chosen: ['computer'] });
  assert.equal(await f.qualificationJobs.drain(1), 'wait');
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 0, failed: 0, skipped: 0 });
  assert.equal(f.calls.length, 0);
  const g = await lane(t, 3, () => {}, 40, { chosen: ['codex'], CODEX_BRIDGE_URL: '' });
  assert.equal(await g.qualificationJobs.drain(1), 'wait');
  assert.equal(g.calls.length, 0);
});

const containers = (worker: { file: string }, ...urls: string[]) =>
  fs.writeFileSync(path.join(path.dirname(worker.file), claudeContainersFile),
    JSON.stringify(urls.map((url, i) => ({ url, token: String(i + 1).repeat(64) }))));

test('Claude containers work beside the owner\'s computer, each up to its own slots', async (t) => {
  const worker = workerDir(t);
  worker.connect(2);
  const one = await healthBridge(t, { slots: 3 }), two = await healthBridge(t, { slots: 1 });
  containers(worker, one, two);
  const full = gate();
  const now = new Map<string, number>(), most = new Map<string, number>();
  let running = 0;
  const f = await lane(t, 16, async () => {}, 40);
  f.onCheck(async (engine, helper) => {
    const key = helper ?? engine!;
    now.set(key, (now.get(key) ?? 0) + 1);
    most.set(key, Math.max(most.get(key) ?? 0, now.get(key)!));
    if (++running === 8) full.open();
    await full.wait;
    await pause(10);
    now.set(key, now.get(key)! - 1);
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 16, failed: 0, skipped: 0 });
  assert.equal(f.calls.length, 16, 'each company once');
  assert.deepEqual(Object.fromEntries(most), { agy: 1, codex: 1, computer: 2, [one]: 3, [two]: 1 });
});

test('a container at its limit rests alone while the other one works', async (t) => {
  const worker = workerDir(t);
  const one = await healthBridge(t, { slots: 1 }), two = await healthBridge(t, { slots: 1 });
  containers(worker, one, two);
  const f = await lane(t, 6, () => {}, 10_000);
  const used: string[] = [];
  f.onCheck(async (engine, helper) => {
    if (engine !== 'claude') throw new AiUnavailable('quota_exhausted');
    used.push(helper!);
    await pause(5);
    if (helper === one) throw new AiUnavailable('quota_exhausted');
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 6, failed: 0, skipped: 0 });
  assert.equal(used.filter((key) => key === one).length, 1);
});

test('a container that recovered between jobs is used before the job gives up', async (t) => {
  const worker = workerDir(t);
  let slots = 0;
  containers(worker, await healthBridge(t, () => ({ slots })));
  await learnClaudeSlots();
  slots = 1;
  const f = await lane(t, 3, (engine) => {
    if (engine !== 'claude') throw new AiUnavailable('quota_exhausted');
  });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 3, failed: 0, skipped: 0 });
});

test('a container that is always busy fails no company', async (t) => {
  const worker = workerDir(t);
  containers(worker, await healthBridge(t, { slots: 1 }));
  const f = await lane(t, 3, (engine) => {
    throw new AiUnavailable(engine === 'claude' ? 'busy' : 'quota_exhausted');
  }, 4, { busyPatienceMs: 100 });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 0, failed: 0, skipped: 0 });
  assert.ok(f.calls.some(([engine]) => engine === 'claude'), 'the container was tried');
});

test('a check on a container that then reports no room is kept', async (t) => {
  const worker = workerDir(t);
  let slots = 1;
  containers(worker, await healthBridge(t, () => ({ slots })));
  const f = await lane(t, 3, async (engine) => {
    if (engine !== 'claude') throw new AiUnavailable('quota_exhausted');
    slots = 0;
    await learnClaudeSlots();
    await pause(900);
  });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'RUNNING', done: 1, failed: 0, skipped: 0 },
    'longer than the grace period, still saved');
});

test('an import without a Claude worker does not ask the containers', async (t) => {
  const worker = workerDir(t);
  let asked = 0;
  containers(worker, await healthBridge(t, () => ({ slots: ++asked && 0 })));
  const f = await lane(t, 2, () => {}, 40, { chosen: ['agy', 'codex'] });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 2, failed: 0, skipped: 0 });
  assert.equal(asked, 0);
});

test('a signed-out or missing container gets no work, and only private addresses are used', async (t) => {
  const worker = workerDir(t);
  let slots = 0;
  const origin = await healthBridge(t, () => ({ slots }));
  containers(worker, origin, 'http://127.0.0.1:9');
  await learnClaudeSlots();
  assert.deepEqual([claudeSlots(origin), claudeSlots('http://127.0.0.1:9')], [0, 0]);
  const f = await lane(t, 3, () => {});
  await f.qualificationJobs.drain(1);
  assert.ok(!f.calls.some(([engine]) => engine === 'claude'));
  slots = 99;
  await learnClaudeSlots();
  assert.equal(claudeSlots(origin), 8, 'eight until a Manager sets a number');
  assert.equal(allClaudeSlots(), 12);
  assert.equal(claudeHelper(origin)?.token, '1'.repeat(64));
  containers(worker, 'http://example.com:8790', 'https://imt-claude-1:8790', 'http://imt-claude-1:8790/x', 'http://imt-claude-1:8790');
  assert.deepEqual(claudeContainers().map(({ key }) => key), ['http://imt-claude-1:8790']);
});

test('the container server checks its token and offers nothing until Claude is signed in', async (t) => {
  const token = 'f'.repeat(64), port = 18790;
  const child = spawn(process.execPath, ['deploy/claude/server.mjs'],
    { env: { ...process.env, CLAUDE_BRIDGE_TOKEN: token, PORT: String(port), PATH: '', Path: '' }, stdio: 'ignore' });
  t.after(() => child.kill());
  const ask = (url: string, body?: object, key = token) => fetch('http://127.0.0.1:' + port + url,
    { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Authorization: 'Bearer ' + key } });
  for (let i = 0; i < 100; i++) if (await ask('/health').then(() => true, () => false)) break; else await pause(50);
  assert.equal((await ask('/health', undefined, 'e'.repeat(64))).status, 401);
  assert.equal((await (await ask('/health')).json()).slots, 0);
  const refused = await ask('/imt/lease', { op: 'qualification' });
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), { error: 'signed_out' });
  assert.equal((await ask('/imt/run', { lease: 'a' })).status, 409);
});

test('Claude answers DNA with the stronger model and everything else with the set one', async () => {
  // @ts-expect-error A plain JavaScript file without types.
  const { modelFor } = await import('../scripts/claude-ask.mjs');
  assert.equal(modelFor('dna', 'claude-haiku-5-5'), 'claude-sonnet-5-6');
  assert.equal(modelFor('qualification', 'claude-haiku-5-5'), 'claude-haiku-5-5');
});
