import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { AiUnavailable, contextOf } from '../server/ai-dispatch';
import { claudeBridge, claudeWorkerFile } from '../server/funding';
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

async function lane(
  t: TestContext,
  count: number,
  judge: (engine: string | undefined, name: string) => Promise<unknown> | unknown,
  workerPauseMs = 40,
) {
  // The real server stays open by itself. Waiting workers do not hold a process open.
  const open = setInterval(() => {}, 1000);
  t.after(() => clearInterval(open));
  const calls: [string | undefined, string][] = [];
  const f = fixture(t, {
    haltPollMs: 20, stopGraceMs: 500, workerPollMs: 10, workerPauseMs,
    generate: async (config, _system, input, options) => {
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      const engine = contextOf(config)?.jobToken?.engine;
      const name = (input as { lead: { name: string } }).lead.name;
      calls.push([engine, name]);
      return (await judge(engine, name)) ?? judgement;
    },
  });
  const uid = f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get();
  const env = {
    IMT_FUNDING_MODE: 'strict', IMT_INHOUSE_PROJECTS: uid, IMT_AGY_PROJECTS: uid,
    AGY_BRIDGE_URL: 'http://imt-agy', AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    CODEX_BRIDGE_URL: 'http://imt-codex', CODEX_BRIDGE_TOKEN: 'b'.repeat(64),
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
  };
  await start();
  const status = () => f.db.prepare(
    'SELECT status,done,failed,skipped FROM qualification_jobs WHERE project_id=1 ORDER BY id DESC').get();
  return { ...f, calls, status, start };
}
async function finish(f: { qualificationJobs: { drain(id: number): Promise<string> } }) {
  for (let pass = 0; pass < 40 && (await f.qualificationJobs.drain(1)) === 'wait'; pass++) await pause(45);
}
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('a connected computer checks companies beside agy and Codex, each company once', async (t) => {
  workerDir(t).connect(3);
  let running = 0, most = 0;
  const f = await lane(t, 12, async () => {
    most = Math.max(most, ++running);
    await pause(30);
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

test('the job stops when nobody is left', async (t) => {
  const worker = workerDir(t);
  worker.connect(1);
  const f = await lane(t, 5, (engine) => {
    if (engine === 'claude') fs.rmSync(worker.file, { force: true });
    throw new AiUnavailable('quota_exhausted');
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
});

test('a broken computer stops the job without marking companies as failed', async (t) => {
  workerDir(t).connect(1);
  const f = await lane(t, 8, (engine) => {
    throw new AiUnavailable(engine === 'claude' ? 'agy_failed' : 'quota_exhausted');
  });
  // A pause ends the pass, and the server starts the next one a few seconds later.
  await finish(f);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
  assert.equal(f.calls.filter(([engine]) => engine === 'claude').length, 6);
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
  const f = await lane(t, 8, async (engine) => {
    await pause(10);
    if (engine === 'claude') return { summary: 'No decision.' };
  });
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 8, failed: 0, skipped: 0 });
});

test('a signed-out computer cannot keep a job running for ever', async (t) => {
  workerDir(t).connect(1);
  const f = await lane(t, 4, (engine) => {
    throw new AiUnavailable(engine === 'claude' ? 'signed_out' : 'quota_exhausted');
  }, 4);
  await finish(f);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
});

test('a reconnected computer starts with a clean record', async (t) => {
  const worker = workerDir(t);
  worker.connect(1);
  let broken = true;
  const f = await lane(t, 3, async (engine) => {
    if (engine !== 'claude' || broken) throw new AiUnavailable('signed_out');
  });
  await finish(f);
  assert.equal((f.status() as { status: string }).status, 'STOPPED');
  broken = false;
  worker.connect(1, 'd'.repeat(64));
  await f.start();
  await finish(f);
  assert.deepEqual(f.status(), { status: 'DONE', done: 3, failed: 0, skipped: 0 });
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
  child.stdin.end();
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(fs.existsSync(worker.file), false);
});
