import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/*
 * The real container server and claude-ask.mjs against a fake Claude CLI. A module hook swaps only
 * the program that starts, so this also runs on Windows, where a script cannot stand in for claude.
 */
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
const five = 1_900_000_000, week = 1_900_500_000;
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const limits = (unifiedWindows: unknown) =>
  JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows } });
const answer = (result: string, is_error = false) => JSON.stringify({
  type: 'result', is_error, result,
  usage: { input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 },
});

async function container(t: TestContext, port: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-claude-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name: string) => path.join(dir, name);
  fs.writeFileSync(file('out'), '');
  fs.writeFileSync(file('claude.mjs'), `
import fs from 'node:fs';
const [, , ...args] = process.argv, dir = import.meta.dirname + '/';
if (args[0] === 'auth') {
  if (args[1] === 'status') process.exit(fs.existsSync(dir + 'signed-out') ? 1 : 0);
  console.log('Visit: https://claude.com/authorize?code=true');
  process.stdin.once('data', () => process.exit(0));
} else {
  fs.writeFileSync(dir + 'args', JSON.stringify(args));
  const out = fs.readFileSync(dir + 'out', 'utf8');
  const wait = fs.existsSync(dir + 'hold');
  process.stdin.resume().once('end', async () => {
    while (wait && fs.existsSync(dir + 'hold')) await new Promise((done) => setTimeout(done, 20));
    process.stdout.write(out);
  });
}`);
  fs.writeFileSync(file('spawn.mjs'), `
import { spawn as start } from 'node:child_process';
export const spawn = (_name, args, options) => start(process.execPath, [${JSON.stringify(file('claude.mjs'))}, ...args], options);`);
  fs.writeFileSync(file('hook.mjs'), `
import { registerHooks } from 'node:module';
registerHooks({ resolve: (name, context, next) =>
  name === 'node:child_process' && /claude-ask|server\\.mjs/.test(context.parentURL ?? '')
    ? { url: ${JSON.stringify(pathToFileURL(file('spawn.mjs')).href)}, shortCircuit: true } : next(name, context) });`);
  const token = 'f'.repeat(64);
  const child = spawn(process.execPath, ['--import', pathToFileURL(file('hook.mjs')).href, 'deploy/claude/server.mjs'],
    { env: { ...process.env, CLAUDE_BRIDGE_TOKEN: token, PORT: String(port) }, stdio: 'ignore' });
  t.after(() => child.kill());
  const ask = async (url: string, body?: object) => {
    const res = await fetch('http://127.0.0.1:' + port + url, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { Authorization: 'Bearer ' + token } });
    return { status: res.status, body: await res.json() };
  };
  const health = async () => (await ask('/health')).body;
  for (let i = 0; i < 200; i++) {
    if (await health().then(({ auth }) => auth === 'signed_in', () => false)) break;
    await pause(50);
  }
  const start = async () => {
    const { lease } = (await ask('/imt/lease', { op: 'qualification' })).body;
    return () => ask('/imt/run', { lease, op: 'qualification', system: 'S', input: { manifest: 'M', parts: [] } });
  };
  const run = async (...lines: string[]) => {
    fs.writeFileSync(file('out'), lines.join('\n') + '\n');
    return (await start())();
  };
  const args = () => JSON.parse(fs.readFileSync(file('args'), 'utf8')) as string[];
  return { file, ask, health, run, args };
}

test('the container remembers the limits Claude prints beside an answer, and answers as before', async (t) => {
  const c = await container(t, 18794);
  assert.equal((await c.health()).usage, null, 'nothing read yet');
  const before = Date.now();
  const reply = await c.run(
    '{"type":"system","subtype":"init"}',
    limits({ five_hour: { utilization: 0.62, resetsAt: five }, seven_day: { utilization: 0.47, resetsAt: week } }),
    answer('{"old":true}'),
    answer('Here: {"pass":true}'),
  );
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.body, {
    data: { pass: true }, usage: { input: 10, output: 7, thinking: 0, cache_read: 3 }, model: 'claude-haiku-5-5' });
  const args = c.args();
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(args.includes('--verbose'));
  const { usage } = await c.health();
  assert.ok(Date.parse(usage.fiveHour.observedAt) >= before);
  assert.deepEqual([usage.fiveHour.used, usage.fiveHour.resetsAt], [62, iso(five)]);
  assert.deepEqual([usage.weekly.used, usage.weekly.resetsAt], [47, iso(week)]);

  // Only one window this time: the other keeps its reading and its age.
  assert.equal((await c.run(limits({ five_hour: { utilization: 1.01, resetsAt: five } }), answer('{}'))).status, 200);
  const next = (await c.health()).usage;
  assert.equal(next.fiveHour.used, 100);
  assert.deepEqual(next.weekly, usage.weekly);

  // Broken or missing limit lines change nothing.
  for (const line of ['{"type":"rate_limit_event"', '{"type":"rate_limit_event"}', 'null', '7',
    limits(null), limits('x'), limits({ five_hour: null, seven_day: 5 }),
    limits({ five_hour: { utilization: '0.5', resetsAt: five }, seven_day: { utilization: 0.5, resetsAt: 1e300 } }),
    limits({ five_hour: { utilization: -1, resetsAt: five }, seven_day: { utilization: 0.5 } })]) {
    assert.deepEqual((await c.run(line, answer('{"pass":1}'))).body.data, { pass: 1 }, line);
    assert.deepEqual((await c.health()).usage, next, line);
  }
});

test('errors keep their codes, and a limit is reported with its reading', async (t) => {
  const c = await container(t, 18796);
  for (const lines of [[''], ['not json'], [limits({})], [answer('no object')], [answer('Overloaded', true)]]) {
    const reply = await c.run(...lines);
    assert.deepEqual([reply.status, reply.body], [502, { error: 'agy_failed' }], lines[0]);
  }
  const reply = await c.run(limits({ five_hour: { utilization: 1.01, resetsAt: five, status: 'rejected' } }),
    answer("You've hit your session limit", true));
  assert.deepEqual([reply.status, reply.body], [429, { error: 'quota_exhausted' }]);
  let health = await c.health();
  assert.deepEqual([health.limited, health.slots, health.usage.fiveHour.used, health.usage.weekly], [true, 0, 100, null]);

  // Another account signs in: neither the limit nor the reading is its own.
  const { attempt } = (await c.ask('/imt/login', {})).body;
  assert.equal((await c.ask('/imt/login/code', { code: 'good-code', attempt })).status, 200);
  health = await c.health();
  assert.deepEqual([health.limited, health.slots, health.usage], [false, 8, null]);

  // An answer that the earlier account was still giving does not count for the new one.
  fs.writeFileSync(c.file('hold'), '');
  const late = c.run(limits({ five_hour: { utilization: 0.9, resetsAt: five } }), answer('{}'));
  for (let i = 0; i < 200 && !(await c.health()).active; i++) await pause(10);
  const again = (await c.ask('/imt/login', {})).body.attempt;
  assert.equal((await c.ask('/imt/login/code', { code: 'good-code', attempt: again })).status, 200);
  fs.rmSync(c.file('hold'));
  assert.equal((await late).status, 200);
  assert.equal((await c.health()).usage, null);

  assert.deepEqual((await c.run(answer('Please log in', true))).body, { error: 'signed_out' });
  assert.equal((await c.health()).usage, null);
});
