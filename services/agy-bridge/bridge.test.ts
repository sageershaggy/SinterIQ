import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { qualificationFormat } from '../../server/qualification-format.ts';
import { AgyTimeout, agyArgs, agyMessage, parseAgyOutput, runTimeout } from './agy.ts';
import { cleanAgyHome } from './cleanup.ts';
import { buildInput, schemaGuard, TooLarge, validateInput } from './input.ts';
import { freeMemory, Queue } from './queue.ts';
import { jobsNear, parseGroups, parseUsage } from './quota.ts';
import { createBridge } from './server.ts';

const prod = 'ab'.repeat(32);
const sb = 'cd'.repeat(32);
const tokens = 'production:' + prod + ',sandbox:' + sb;
const op = 'qualification';
const reply = (result: object) =>
  JSON.stringify({ event: 'init' }) + '\n' + JSON.stringify({ event: 'result', result }) + '\n';
const ok = reply({
  status: 'SUCCESS',
  response: 'answer',
  structured_output: { pass: true },
  usage: {
    input_tokens: 7858,
    output_tokens: 8905,
    thinking_tokens: 6652,
    cache_read_tokens: 4540,
    total_tokens: 16763,
  },
});
const input = {
  manifest: 'input.json\ntraining-1.md',
  parts: [
    { name: 'input.json', text: '{"training":{"$file":"training-1.md"}}' },
    { name: 'training-1.md', text: 'Evidence नमस्ते' },
  ],
};
const job = { op, system: 'rules', input };
const reset = '2030-01-01T00:00:00Z';
function usage(weekly = 0.8, fiveHour = 0.7, claude = 0.8) {
  return {
    command: {
      data: {
        groups: [
          { name: 'Claude and GPT models', buckets: [
            { id: 'claude-gpt-weekly', remaining_fraction: claude, reset_time: reset },
          ] },
          { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', remaining_fraction: weekly, reset_time: reset }] },
          { buckets: [{ id: 'gemini-5h', remaining_fraction: fiveHour, reset_time: reset }] },
        ],
      },
    },
  };
}

async function folder(t: TestContext) {
  const dir = await mkdtemp(resolve('.tmp-bridge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(
  t: TestContext,
  opts: {
    logDir?: string;
    weekly?: number;
    fiveHour?: number;
    age?: number;
    floor?: number;
    maxInputBytes?: number;
    slots?: number;
  } = {},
) {
  const jobs = await folder(t);
  const calls: string[][] = [];
  const probeTimeouts: number[] = [];
  let restarts = 0;
  const fake = {
    login: 'Signed in as fake@example.org (Google OAuth).',
    beforeLogin: async () => {},
    usage: JSON.stringify(usage()),
    clean: async () => {},
    run: async (_cwd: string, _signal: AbortSignal, _stdin?: string) => ok,
  };
  const env = opts.slots === undefined ? {} : { JOB_SLOTS: String(opts.slots) };
  const server = createBridge(
    {
      tokens,
      jobs,
      logDir: opts.logDir,
      floor: opts.floor,
      maxInputBytes: opts.maxInputBytes,
      initial: {
        auth: 'signed_in',
        ...parseGroups(usage(opts.weekly, opts.fiveHour), Date.now() - (opts.age ?? 0)),
      },
      restart: () => void restarts++,
      cleanHome: () => fake.clean(),
      spawn: async (args, cwd, ms, signal, stdin) => {
        calls.push(args);
        if (args[0] !== '-p') probeTimeouts.push(ms);
        if (args[0] === 'login') {
          await fake.beforeLogin();
          return fake.login;
        }
        if (args[0] === 'usage') return fake.usage;
        assert.equal(ms, args.includes('gemini-pro-orchestrator-neon') ? 720_000 : 180_000);
        return fake.run(cwd, signal!, stdin);
      },
    },
    env,
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const client = request(server);
  const health = () => client.get('/health').auth(prod, { type: 'bearer' });
  const post = (path: string, token = prod) =>
    client.post('/imt/' + path).auth(token, { type: 'bearer' });
  const lease = (extra: object = {}, token = prod) => post('lease', token).send({ op, ...extra });
  const run = (id?: string, extra: object = {}, token = prod) =>
    post('run', token).send({ ...job, lease: id, ...extra });
  async function queued(n: number) {
    for (let i = 0; i < 50; i++) if ((await health()).body.queued === n) return;
    assert.fail('queue length did not reach ' + n);
  }
  return { jobs, fake, calls, probeTimeouts, client, health, post, lease, run, queued, restarts: () => restarts };
}

test('logs isolate callers, persist across restart and never save input, output or exceptions', async (t) => {
  const logDir = await folder(t);
  const { client, lease, run, fake } = await setup(t, { logDir });
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => lines.push(line));
  await client.get('/logs').expect(401);
  await client.get('/logs').auth('wrong', { type: 'bearer' }).expect(401);
  const sentinel = 'prompt-secret-sentinel';
  const trace = '12'.repeat(16);
  fake.run = async () => ok.replace('answer', sentinel);
  await run((await lease()).body.lease, { system: sentinel })
    .set('X-IMT-Trace-Id', trace)
    .set('X-IMT-Project-Id', '8')
    .expect(200);
  fake.run = async () => {
    throw new AgyTimeout('/tmp/' + sentinel + prod);
  };
  await run((await lease()).body.lease).expect(504);
  const fetchLog = (token: string) =>
    client.get('/logs?op=qualification&outcome=timeout&limit=1').auth(token, { type: 'bearer' });
  assert.deepEqual((await fetchLog(sb)).body.entries, []);
  const [failure] = (await fetchLog(prod)).body.entries;
  assert.equal(failure.error_code, 'timeout');
  assert.equal(failure.error_message, 'The time limit expired.');
  const restarted = await setup(t, { logDir });
  const logs = await restarted.client
    .get('/logs?op=qualification&since=0')
    .auth(prod, { type: 'bearer' })
    .expect(200);
  assert.equal(logs.body.entries.length, 4);
  const row = logs.body.entries.find((r: { trace_id: string }) => r.trace_id === trace);
  assert.equal(row.project_id, 8);
  assert.equal(row.output_chars, sentinel.length);
  assert.equal(lines.map((l) => JSON.parse(l)).filter((r) => r.phase === 'run').length, 2);
  for (const value of [
    lines.join(''),
    logs.text,
    await readFile(join(logDir, 'calls.jsonl'), 'utf8'),
  ]) {
    assert.ok(!value.includes(sentinel) && !value.includes(prod) && !value.includes(sb));
  }
});

test('CLI metrics capture first output and a non-zero exit without retaining the output', async (t) => {
  const { runCli } = await import('./cli.ts');
  const metrics = {
    started_at: new Date().toISOString(),
    exit_code: null as number | null,
    first_output_ms: null as number | null,
  };
  await runCli(
    process.execPath,
    { env: {} },
    ['-e', "console.log('private'); process.exitCode=2"],
    await folder(t),
    10000,
    undefined,
    undefined,
    false,
    metrics,
  );
  assert.equal(metrics.exit_code, 2);
  assert.ok(metrics.first_output_ms !== null && metrics.first_output_ms >= 0);
  assert.doesNotMatch(JSON.stringify(metrics), /private/);
});

test('the disk ring rotates and reloads only recent requests', async (t) => {
  const { requestLog } = await import('./request-log.ts');
  const { ServerResponse, IncomingMessage } = await import('node:http');
  const { Socket } = await import('node:net');
  const dir = await folder(t);
  const logs = requestLog('agy', dir, 3);
  for (let i = 1; i <= 9; i++) {
    const req = new IncomingMessage(new Socket());
    req.headers['x-imt-project-id'] = String(i);
    const res = new ServerResponse(req);
    logs.start(req, res, 'production', 'run');
    res.emit('close');
  }
  const restored = requestLog('agy', dir, 3);
  assert.deepEqual(
    restored.list('production', new URLSearchParams())?.map((r) => r.project_id),
    [9, 8, 7],
  );
  assert.equal((await readFile(join(dir, 'calls.jsonl'), 'utf8')).trim().split('\n').length, 3);
});

test('locked arguments, fixed prompt and all model choices', () => {
  const start = [
    '-p',
    '',
    '--agent',
    'imt-worker',
    '--no-server',
    '--disable-slash-commands',
    '--settings',
    '/opt/agy/locked.json',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
  ];
  for (const [model, ops] of Object.entries({
    'gemini-4-neon-low': ['screening', 'reply', 'discovery'],
    'gemini-4-neon-high': ['training', 'writing', 'audit_gemini'],
    'gemini-helium-medium': ['dna'],
    'gemini-pro-orchestrator-neon': ['video'],
    'claude-opus-5-5-high': ['video_kit', 'video_kit_check'],
    'gemini-helium-high': ['qualification', 'research'],
  })) {
    for (const name of ops) {
      const end = ['--model', model, '--print-timeout', name === 'video' ? '725s' : '185s'];
      assert.deepEqual(agyArgs(name), [...start, ...end]);
      assert.deepEqual(agyArgs(name, 'schema.json'), [
        ...start,
        '--json-schema',
        'schema.json',
        ...end,
      ]);
      assert(!agyArgs(name).includes('--dangerously-skip-permissions'));
    }
  }
});

test('the 28 Dec limit blocks only Claude models before a lease or an engine call', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-28T12:00:00Z') });
  const b = await setup(t, { age: 61000 });
  // Reconstructed from the reported Claude limit and date. The Gemini values are fixtures.
  const resetsAt = '2027-01-03T00:00:00Z';
  b.fake.usage = JSON.stringify({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', remaining_fraction: 0.75, reset_time: reset },
      { id: 'gemini-5h', remaining_fraction: 0.5, reset_time: reset },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: 'claude-gpt-weekly', remaining_fraction: 0, reset_time: resetsAt },
    ] },
  ] } } });
  for (const op of ['audit_sonnet', 'audit_opus', 'video_kit']) {
    const { body } = await b.lease({ op }).expect(429);
    assert.equal(body.error, 'quota_exhausted');
    assert.deepEqual(body.quota.weekly, { remaining: 0, resetsAt });
  }
  const { usageByOp, quota } = (await b.health()).body;
  assert.deepEqual(usageByOp.audit_sonnet.weekly, { used: 100, resetsAt, observedAt: quota.observedAt });
  assert.deepEqual(usageByOp.audit_opus, usageByOp.video_kit);
  assert.equal(usageByOp.dna.weekly.used, 25);
  assert.deepEqual(usageByOp.audit_gemini, usageByOp.dna);
  assert.deepEqual(usageByOp.video, usageByOp.dna);
  assert.equal(b.calls.filter(([arg]) => arg === '-p').length, 0);
  const audit = { op: 'audit_gemini', schema: { type: 'object' } };
  const result = await b.run((await b.lease(audit).expect(200)).body.lease, audit).expect(200);
  assert.equal(result.body.model, 'gemini-4-neon-high');
  assert.deepEqual(result.body.data, { pass: true });
  assert.equal(result.body.quota.weekly.remaining, 0.75);
  assert.ok(b.calls.some((args) => args.includes('--json-schema') && args.includes(result.body.model)));
  const dna = { op: 'dna' };
  await b.run((await b.lease(dna).expect(200)).body.lease, dna).expect(200);
});

test('the Claude group stands alone and respects its own short window when reported', () => {
  const group = { display_name: 'Claude and GPT models', buckets: [
    { id: 'partner-weekly', remaining_fraction: 0, reset_time: reset },
    { id: 'partner-5h', remaining_fraction: 0.6, reset_time: reset },
  ] };
  const windows = parseGroups({ command: { data: { groups: [group] } } });
  assert.equal(windows.quota, null);
  assert.equal(windows.claude?.weekly.remaining, 0);
  assert.equal(windows.claude?.fiveHour?.remaining, 0.6);
});

test('Claude runs recheck their own window after leasing even when Gemini has room', async (t) => {
  const job = { op: 'audit_sonnet' };
  const other = await setup(t, { age: 55_000 });
  const ticket = (await other.lease(job).expect(200)).body;
  other.fake.usage = JSON.stringify(usage(1, 1, 0));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 10_000 });
  assert.equal((await other.run(ticket.lease, job).expect(429)).body.error, 'quota_exhausted');
  assert.ok(!other.calls.some(([arg]) => arg === '-p'));
});

test('missing Claude usage never borrows Gemini and an empty Gemini week leaves Claude available', async (t) => {
  const b = await setup(t, { age: 61_000 });
  const report = usage(0, 1, 0.75);
  report.command.data.groups[0].buckets[0].id = 'partner-weekly';
  b.fake.usage = JSON.stringify(report);
  const job = { op: 'audit_opus' };
  await b.lease({ op: 'audit_gemini' }).expect(429);
  const { lease } = (await b.lease(job).expect(200)).body;
  assert.equal((await b.run(lease, job).expect(200)).body.quota.weekly.remaining, 0.75);
  const missing = await setup(t, { age: 61_000 });
  report.command.data.groups.shift();
  missing.fake.usage = JSON.stringify(report);
  assert.equal((await missing.lease(job).expect(503)).body.error, 'quota_unknown');
});

test('the video kit and its check run on agy Claude with the writing timeout', async (t) => {
  const b = await setup(t);
  for (const op of ['video_kit', 'video_kit_check']) {
    const { lease } = (await b.lease({ op }).expect(200)).body;
    const response = await b.run(lease, { op }).expect(200);
    assert.equal(response.body.model, 'claude-opus-5-5-high');
  }
  assert.deepEqual(b.calls.filter((args) => args[0] === '-p'), [
    agyArgs('video_kit'),
    agyArgs('video_kit_check'),
  ]);
});

test('usage includes thinking and cache read, schema requires structured output', () => {
  assert.deepEqual(parseAgyOutput(ok, true).usage, {
    input: 7858,
    output: 8905,
    thinking: 6652,
    cache_read: 4540,
  });
  const plain = reply({ status: 'SUCCESS', response: 'yes' });
  assert.equal(parseAgyOutput(plain, false).text, 'yes');
  assert.throws(() => parseAgyOutput(plain, true));
  assert.throws(() => parseAgyOutput(reply({ status: 'ERROR' }), false));
  for (const text of ['', 'warning: ignored', plain + plain])
    assert.throws(() => parseAgyOutput(text, false));
});

test('schemaGuard accepts real 20 + 20 rules and checks keywords, depth and bytes', () => {
  const rules = Array.from({ length: 20 }, (_, i) => String(i));
  const shape = qualificationFormat(rules, rules).json_schema.schema;
  assert(schemaGuard(shape));
  assert(schemaGuard({ properties: { pattern: { type: 'string' } } }));
  assert(!schemaGuard({ properties: { x: { anyOf: [{ items: { $ref: 'external' } }] } } }));
  assert(!schemaGuard({ additionalProperties: { pattern: 'foo' } }));
  assert(!schemaGuard({ description: 'अ'.repeat(12000) }));
  let deep: object = {};
  for (let i = 0; i < 13; i++) deep = { items: deep };
  assert(!schemaGuard(deep));
  assert(!schemaGuard({ const: deep }));
});

test('semantic input splits paragraphs, sentences and Unicode without slicing JSON', () => {
  const text =
    'a'.repeat(20000) +
    '\n\n' +
    'b'.repeat(15000) +
    '. ' +
    '😀'.repeat(15000) +
    '\nline'.repeat(700);
  const { manifest, parts } = buildInput({ training: text, id: 3 });
  assert.deepEqual(JSON.parse(parts[0].text), { training: { $file: 'training-1.md' }, id: 3 });
  assert.equal(manifest, parts.map((p) => p.name).join('\n'));
  assert(parts.length >= 5);
  assert(!parts[1].text.includes('bbb'));
  assert(!parts[2].text.includes('😀'));
  let joined = '';
  for (const [i, p] of parts.entries()) {
    if (!i) continue;
    assert(Buffer.byteLength(p.text) <= 30 * 1024 && p.text.split('\n').length <= 600);
    assert.equal(Buffer.from(p.text).toString(), p.text);
    const marker = parts[i + 1] ? '\n(continued in ' + parts[i + 1].name + ')' : '';
    assert(p.text.endsWith(marker));
    joined += p.text.slice(0, p.text.length - marker.length);
  }
  assert.equal(joined, text);
});

test('CRLF stays together at both line and byte limits', () => {
  const marker = '\n(continued in doc-2.md)';
  const prefix = 'x'.repeat(30 * 1024 - Buffer.byteLength(marker) - 1);
  for (const doc of ['a\r\n'.repeat(600), prefix + '\r\n' + 'y'.repeat(100)]) {
    const [, first, second] = buildInput({ doc }).parts;
    assert(first.text.endsWith(marker));
    const before = first.text.slice(0, -marker.length);
    assert(!before.endsWith('\r'));
    assert(!second.text.startsWith('\n'));
    assert.equal(before + second.text, doc);
  }
});

test('input allows 256 files and counts manifest bytes', () => {
  const parts = [
    { name: 'input.json', text: '{}' },
    ...Array.from({ length: 255 }, (_, i) => ({ name: i + '.md', text: '' })),
  ];
  const payload = () => ({ parts, manifest: parts.map((part) => part.name).join('\n') });
  const bytes = Buffer.byteLength(payload().manifest) + 2;
  assert.equal(validateInput(payload(), bytes).parts.length, 256);
  assert.throws(() => validateInput(payload(), bytes - 1), TooLarge);
  parts.push({ name: 'more.md', text: '' });
  assert.throws(() => validateInput(payload(), 1024 * 1024), TooLarge);
});

test('bearer required, unknown op 400, lease bound to caller and op and single use', async (t) => {
  const b = await setup(t);
  await b.client.get('/health').expect(401);
  await b.lease({}, 'bogus').expect(401);
  await b.lease({ op: 'constructor' }).expect(400);
  await b.run(undefined, { op: 'unknown' }).expect(400);
  await b.run().expect(409);
  const { lease } = (await b.lease().expect(200)).body;
  await b.run(lease, {}, sb).expect(409);
  await b.run(lease, { op: 'dna' }).expect(409);
  await b.run('wrong').expect(409);
  await b.run(lease).expect(200);
  await b.run(lease).expect(409);
  assert.equal(b.calls.filter((a) => a[0] === '-p').length, 1);
});

test('the message carries the rules and every part behind an unpredictable fence', () => {
  const content = () => {
    const line = agyMessage('rules', input);
    assert.equal(line.indexOf('\n'), line.length - 1);
    const event = JSON.parse(line);
    assert.equal(event.event, 'user');
    assert.equal(event.message.role, 'user');
    return event.message.content as string;
  };
  const text = content();
  assert(text.startsWith('rules\n'));
  for (const part of input.parts) assert(text.includes(part.text));
  const fence = (sent: string) => /BEGIN DATA input\.json ([a-f0-9]{32})/.exec(sent)![1];
  assert.equal(text.split(fence(text)).length - 1, 2 * input.parts.length);
  assert.notEqual(fence(text), fence(content()));
});

test('one message on stdin, schema, response and wipe before reply', async (t) => {
  const b = await setup(t);
  const schema = { type: 'object' };
  b.fake.run = async (cwd, _signal, stdin) => {
    // Nothing but the schema touches the disk, and nothing from the job is an argument.
    assert.deepEqual(await readdir(cwd), ['schema.json']);
    assert.equal(await readFile(join(cwd, 'schema.json'), 'utf8'), JSON.stringify(schema));
    for (const part of input.parts) assert(JSON.parse(stdin!).message.content.includes(part.text));
    assert(!b.calls.flat().some((arg) => arg.includes('Evidence') || arg.includes('rules')));
    return ok;
  };
  for (const name of [
    '../evil.md',
    'instructions.md',
    'manifest.md',
    'input.json',
    'training-1.md',
  ]) {
    const id = (await b.lease()).body.lease;
    await b
      .run(id, { input: { ...input, parts: [...input.parts, { name, text: 'duplicate' }] } })
      .expect(400);
  }
  await b.run((await b.lease()).body.lease, { schema: { pattern: 'x' } }).expect(400);
  const { body } = await b.run((await b.lease()).body.lease, { schema }).expect(200);
  assert.equal(body.model, 'gemini-helium-high');
  assert.equal(body.data.pass, true);
  assert.equal(body.usage.cache_read, 4540);
  assert.deepEqual(await readdir(b.jobs), []);
});

test('400 and 413 release only a matching run lease immediately', async (t) => {
  const b = await setup(t);
  for (const [system, code] of [
    [null, 400],
    ['x'.repeat(61441), 413],
  ] as const) {
    const id = (await b.lease().expect(200)).body.lease;
    await b.run(id, { system }, sb).expect(409);
    assert.equal((await b.health()).body.busy, true);
    await b.run(id, { system }).expect(code);
    assert.equal((await b.health()).body.busy, false);
    await b.run(id).expect(409);
  }
  assert.deepEqual(b.calls, []);
});

test('lease body stops at 4 KiB and run keeps the larger HTTP cap', async (t) => {
  const maxInputBytes = 4096;
  const b = await setup(t, { maxInputBytes });
  const request = JSON.stringify({ op }).padEnd(4096);
  await b
    .post('lease')
    .type('json')
    .send(request + ' ')
    .expect(413);
  const { lease } = (await b.post('lease').type('json').send(request).expect(200)).body;
  const cap = 2 * maxInputBytes + 256 * 1024;
  const body = JSON.stringify({ ...job, lease });
  const raw = body + ' '.repeat(cap - Buffer.byteLength(body));
  await b
    .post('run')
    .type('json')
    .send(raw + ' ')
    .expect(413);
  // An unreadable body cannot establish lease ownership.
  await b.post('run').type('json').send(raw).expect(200);
});

test('decoded UTF-8 parts and system limits independent of HTTP cap', async (t) => {
  const b = await setup(t, { maxInputBytes: 4096 });
  const payload = (n: number) => ({
    manifest: 'input.json',
    parts: [{ name: 'input.json', text: JSON.stringify('é'.repeat(2042) + 'x'.repeat(n)) }],
  });
  const freshLease = async () => (await b.lease().expect(200)).body.lease;
  await b.run(await freshLease(), { input: payload(1) }).expect(413);
  await b.run(await freshLease(), { system: '界'.repeat(20481) }).expect(413);
  await b.run(await freshLease(), { input: payload(0), system: '界'.repeat(20480) }).expect(200);
});

test('queue caps both tiers together at 64 waiters', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queue = new Queue();
  const controllers = Array.from({ length: 64 }, () => new AbortController());
  assert(await queue.acquire('production', new AbortController().signal));
  const waiting = controllers.map(({ signal }, i) =>
    queue.acquire(i % 2 ? 'production' : 'sandbox', signal),
  );
  assert.equal(queue.queued, 64);
  const overflow = queue.acquire('production', new AbortController().signal);
  assert.equal(queue.queued, 64);
  assert.equal(await overflow, false);
  for (const controller of controllers) controller.abort();
  await Promise.all(waiting);
  assert.equal(queue.queued, 0);
});

test('unused lease expires at 20 seconds and production goes first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const b = await setup(t);
  const first = (await b.lease()).body;
  assert.equal(Date.parse(first.expiresAt), Date.now() + 20000);
  const sandbox = b.lease({ caller: 'production' }, sb).then((r) => r);
  await b.queued(1);
  const production = b.lease().then((r) => r);
  await b.queued(2);
  t.mock.timers.tick(19999);
  await b.queued(2);
  t.mock.timers.tick(1);
  await b.run(first.lease).expect(409);
  await b.run((await production).body.lease).expect(200);
  await b.run((await sandbox).body.lease, {}, sb).expect(200);
});

test('busy at 30s sandbox and 120s production during a run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const b = await setup(t);
  let release!: () => void;
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  b.fake.run = () =>
    new Promise((done) => {
      release = () => done(ok);
      start();
    });
  const running = b.run((await b.lease()).body.lease).then((r) => r);
  await started;
  const sandbox = b.lease({}, sb).then((r) => r);
  const production = b.lease().then((r) => r);
  await b.queued(2);
  t.mock.timers.tick(29999);
  await b.queued(2);
  t.mock.timers.tick(1);
  assert.equal((await sandbox).status, 503);
  assert.equal((await sandbox).body.error, 'busy');
  t.mock.timers.tick(89999);
  await b.queued(1);
  t.mock.timers.tick(1);
  assert.equal((await production).status, 503);
  assert.equal((await production).body.error, 'busy');
  release();
  assert.equal((await running).status, 200);
});

test('reserved, exhausted, project thresholds and floor refuse without spawning', async (t) => {
  for (const [weekly, fiveHour, floor, reserve, error] of [
    [0.2, 0.6, 0.05, undefined, 'quota_reserved'],
    [0.7, 0.15, 0.05, undefined, 'quota_reserved'],
    [0.1, 0, 0.05, undefined, 'quota_exhausted'],
    [0.05, 0.8, 0.05, { weekly: 0.01, fiveHour: 0.01 }, 'quota_reserved'],
    [0.8, 0.2, 0.2, { weekly: 0.01, fiveHour: 0.01 }, 'quota_reserved'],
    [0.4, 0.5, 0.05, { weekly: 0.4, fiveHour: 0.2 }, 'quota_reserved'],
  ] as const) {
    const b = await setup(t, { weekly, fiveHour, floor });
    assert.equal((await b.lease({ reserve }).expect(429)).body.error, error);
    assert.deepEqual(b.calls, []);
  }
});

test('stale or near reserve refreshes, missing bucket is quota_unknown', async (t) => {
  for (const opts of [{ age: 61000 }, { weekly: 0.24 }]) {
    const b = await setup(t, opts);
    b.fake.usage = JSON.stringify(usage(0.18));
    assert.equal((await b.lease().expect(429)).body.error, 'quota_reserved');
    assert(b.calls.some((a) => a[0] === 'usage'));
  }
  const b = await setup(t, { age: 301000 });
  const missing = usage();
  missing.command.data.groups.pop();
  b.fake.usage = JSON.stringify(missing);
  assert.equal((await b.lease().expect(503)).body.error, 'quota_unknown');
  const { quota, usageByOp } = (await b.health()).body;
  assert.equal(quota, null);
  assert.equal(usageByOp.dna.weekly.resetsAt, reset);
  assert.equal(usageByOp.dna.fiveHour, null);
  b.fake.usage = JSON.stringify(usage());
  await b.lease().expect(200);
});

test('failed refresh needs both margins >= 0.05 and age <= 5 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const [age, weekly, fiveHour, expected] of [
    [300000, 0.25, 0.2, 200],
    [300001, 0.8, 0.8, 503],
    [90000, 0.249, 0.6, 503],
    [90000, 0.8, 0.199, 503],
  ]) {
    const b = await setup(t, { age, weekly, fiveHour });
    b.fake.usage = 'invalid';
    const result = await b.lease().expect(expected);
    if (expected === 503) assert.equal(result.body.error, 'quota_unknown');
  }
});

test('run keeps the leased reserve when quota ages during the handshake', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const b = await setup(t, { age: 59000 });
  const id = (await b.lease({ reserve: { weekly: 0.55, fiveHour: 0.3 } }).expect(200)).body.lease;
  t.mock.timers.tick(1001);
  b.fake.usage = JSON.stringify(usage(0.5));
  const result = await b.run(id, { reserve: { weekly: 0.05, fiveHour: 0.05 } }).expect(429);
  assert.equal(result.body.error, 'quota_reserved');
  assert(!b.calls.some((args) => args[0] === '-p'));
});

test('success replies after cleanup while refresh still holds the slot', async (t) => {
  const b = await setup(t);
  const id = (await b.lease()).body.lease;
  const waiting = b.lease().then((r) => r);
  await b.queued(1);
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  b.fake.beforeLogin = () => gate;
  b.fake.usage = JSON.stringify(usage(0));
  try {
    const reply = await b.run(id).timeout(10000).expect(200);
    assert.equal(reply.body.quota.weekly.remaining, 0.8);
    assert.deepEqual(await readdir(b.jobs), []);
    assert.equal((await b.health()).body.queued, 1);
  } finally {
    resume();
  }
  assert.equal((await waiting).body.error, 'quota_exhausted');
  assert.deepEqual(b.probeTimeouts, [20_000, 20_000]);
});

test('stale handshake reuses the final probe cleanup before running', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const b = await setup(t, { age: 59000 });
  const id = (await b.lease()).body.lease;
  t.mock.timers.tick(1001);
  let cleans = 0;
  b.fake.clean = async () => {
    cleans++;
  };
  let beforeRun = 0;
  b.fake.run = async () => {
    beforeRun = cleans;
    return ok;
  };
  await b.run(id).expect(200);
  assert.equal(beforeRun, 2);
  assert.deepEqual(
    b.calls.slice(0, 3).map(([cmd]) => cmd),
    ['login', 'usage', '-p'],
  );
});

test('login timeout preserves quota but blocks work until sign-in is confirmed', async (t) => {
  const b = await setup(t, { age: 61000 });
  const snapshot = (await b.health()).body.quota;
  b.fake.beforeLogin = async () => {
    throw new AgyTimeout();
  };
  const denied = await b.lease().expect(503);
  assert.equal(denied.body.error, 'unreachable');
  assert.deepEqual(denied.body.quota, snapshot);
  b.fake.beforeLogin = async () => {};
  b.fake.usage = 'invalid';
  await b.lease().expect(200);
});

test('failed runs refresh before classifying the error', async (t) => {
  const b = await setup(t);
  b.fake.run = async () => {
    b.fake.login = 'Logged out';
    throw Error('private');
  };
  const reply = await b.run((await b.lease()).body.lease).expect(409);
  assert.equal(reply.body.error, 'signed_out');
  assert.equal(reply.body.quota, null);
});

test('a failed status cleanup latches unhealthy before issuing a lease', async (t) => {
  const b = await setup(t, { age: 61000 });
  let cleans = 0;
  b.fake.clean = async () => {
    if (++cleans === 2) throw Error('private');
  };
  await b.lease().expect(503);
  await b.lease().expect(503);
  assert.equal((await b.health()).body.healthy, false);
  assert.equal(cleans, 2);
});

for (const failure of ['quota', 'auth', 'cleanup']) {
  test('queued lease rechecks ' + failure + ' after release', async (t) => {
    const b = await setup(t);
    const id = (await b.lease()).body.lease;
    const waiting = b.lease({ reserve: { weekly: 0.5, fiveHour: 0.2 } }).then((r) => r);
    await b.queued(1);
    b.fake.run = async () => {
      if (failure === 'auth') b.fake.login = 'Logged out';
      if (failure === 'quota') b.fake.usage = JSON.stringify(usage(0.49));
      if (failure === 'cleanup')
        b.fake.clean = async () => {
          throw Error('private');
        };
      return ok;
    };
    // The finished answer comes back even when cleaning up afterwards fails.
    await b.run(id).expect(200);
    const result = await waiting;
    assert.equal(
      result.body.error,
      { quota: 'quota_reserved', auth: 'signed_out', cleanup: 'unreachable' }[failure],
    );
    if (failure === 'cleanup') {
      b.fake.clean = async () => {};
      assert.equal((await b.health()).body.healthy, false);
      await b.lease().expect(503);
    }
  });
}

test('early close aborts run, normal response close leaves signal alone', async (t) => {
  const b = await setup(t);
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let aborted!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    aborted = resolve;
  });
  b.fake.run = async (_, signal) => {
    start();
    await new Promise<void>((done) =>
      signal.addEventListener('abort', () => {
        aborted();
        done();
      }),
    );
    throw Error('cancelled');
  };
  const req = b.run((await b.lease()).body.lease);
  req.end(() => {});
  await started;
  req.abort();
  await cancelled;
  let normal!: AbortSignal;
  b.fake.run = async (_, signal) => {
    normal = signal;
    return ok;
  };
  await b.run((await b.lease()).body.lease).expect(200);
  await b.health();
  assert.equal(normal.aborted, false);
  assert.deepEqual(await readdir(b.jobs), []);
});

test('bridge deadline precedes CLI timeout by five seconds and returns 504', async (t) => {
  const args = agyArgs(op);
  assert.equal(args[args.indexOf('--print-timeout') + 1], runTimeout / 1000 + 5 + 's');
  const b = await setup(t);
  b.fake.run = async () => {
    throw new AgyTimeout('private');
  };
  const failed = await b.run((await b.lease()).body.lease).expect(504);
  assert.equal(failed.body.error, 'timeout');
  assert(!failed.text.includes('private'));
});

for (const failure of ['auth', 'cleanup']) {
  test('timeout survives a subsequent ' + failure + ' failure', async (t) => {
    const b = await setup(t);
    b.fake.run = async () => {
      if (failure === 'auth') b.fake.login = 'Logged out';
      else
        b.fake.clean = async () => {
          throw Error('cleanup failed');
        };
      throw new AgyTimeout();
    };
    const reply = await b.run((await b.lease()).body.lease).expect(504);
    assert.equal(reply.body.error, 'timeout');
    const next = await b.lease().expect(failure === 'auth' ? 409 : 503);
    assert.equal(next.body.error, failure === 'auth' ? 'signed_out' : 'unreachable');
  });
}

test('response cap and secret redaction', async (t) => {
  const b = await setup(t);
  b.fake.run = async () => ok.replace('answer', '界'.repeat(400000));
  await b.run((await b.lease()).body.lease).expect(502);
  b.fake.run = async () => ok.replace('answer', prod + ' ya29.private ' + sb);
  const reply = await b.run((await b.lease()).body.lease).expect(200);
  for (const secret of [prod, sb, 'private']) assert(!reply.text.includes(secret));
});

test('cleanup keeps only login, agent and builtins', async (t) => {
  const home = await folder(t);
  const keep = [
    'antigravity-oauth-token-unified',
    'antigravity-oauth-token-unified-session',
    'installation_id',
    'jetski_state.pbtxt',
    'agents',
    'builtin',
  ];
  for (const name of [...keep, 'brain', 'conversations', 'log', 'future'])
    await mkdir(join(home, name));
  await writeFile(join(home, 'conversation_summaries.db'), 'private');
  await cleanAgyHome(home);
  assert.deepEqual((await readdir(home)).sort(), keep.sort());
});

test('health reports per-caller request counts without payloads', async (t) => {
  const b = await setup(t);
  await b.client.get('/health').expect(401);
  const { lease } = (await b.lease().expect(200)).body;
  await b.run(lease).expect(200);
  await b.client.get('/health').auth(sb, { type: 'bearer' }).expect(200);
  const { requests } = (await b.health().expect(200)).body;
  assert.deepEqual(requests.production, { health: 1, lease: 1, run: 1 });
  assert.deepEqual(requests.sandbox, { health: 1, lease: 0, run: 0 });
  assert.equal(Object.keys(requests).length, 2);
});

/** Runs that stay open until told to end, in the order they started. */
function held(b: Awaited<ReturnType<typeof setup>>) {
  const open: { cwd: string; end: (output?: string) => void }[] = [];
  b.fake.run = (cwd) =>
    new Promise((done) => open.push({ cwd, end: (output = ok) => done(output) }));
  async function started(n: number) {
    for (let i = 0; i < 200 && open.length < n; i++) await b.health();
    assert.equal(open.length, n);
  }
  const begin = async (extra: object = {}, token = prod) => {
    const { lease } = (await b.lease(extra, token).expect(200)).body;
    return { lease, reply: b.run(lease, {}, token).then((r) => r) };
  };
  return { open, started, begin };
}

test('JOB_SLOTS defaults to one, is bounded and is reported by /health', async (t) => {
  assert.equal((await (await setup(t)).health()).body.slots, 1);
  const b = await setup(t, { slots: 3 });
  const { body } = await b.health();
  assert.deepEqual([body.slots, body.active, body.busy], [3, 0, false]);
  const bridge = (JOB_SLOTS: string) => createBridge({ tokens, jobs: '.' }, { JOB_SLOTS });
  for (const bad of ['0', '51', '-1', '1.5', 'many'])
    assert.throws(() => bridge(bad), /Invalid JOB_SLOTS/, bad);
  for (const good of ['', ' 2 ', '50']) bridge(good);
  assert.throws(() => createBridge({ tokens, jobs: '.' }, { BRIDGE_ENGINE: 'codex', CODEX_MODEL: 'gpt-test', JOB_SLOTS: '51' }), /Invalid JOB_SLOTS/);
});

test('several jobs run at once, each with its own lease and folder', async (t) => {
  const b = await setup(t, { slots: 3 });
  const { open, started, begin } = held(b);
  const [first, second, third] = [await begin(), await begin(), await begin()];
  await started(3);
  assert.equal(new Set([first.lease, second.lease, third.lease]).size, 3);
  assert.equal(new Set(open.map((run) => run.cwd)).size, 3);
  await b.run(second.lease).expect(409);
  const waiting = b.lease().then((r) => r);
  await b.queued(1);
  assert.equal((await b.health()).body.active, 3);
  open[1].end();
  // Runs start in the order their requests arrive, which need not be the order they were sent.
  await Promise.race([first.reply, second.reply, third.reply]);
  assert.equal((await waiting).status, 200);
  assert.deepEqual(
    (await readdir(b.jobs)).sort(),
    [open[0].cwd, open[2].cwd].map((cwd) => basename(cwd)).sort(),
    'the finished job removed only its own folder',
  );
  open[0].end();
  open[2].end();
  for (const { reply } of [first, second, third]) assert.equal((await reply).status, 200);
  assert.deepEqual(await readdir(b.jobs), []);
});

test('the home folder is cleaned only when no other job uses it, and jobs wait for that', async (t) => {
  const b = await setup(t, { slots: 2 });
  const { open, started, begin } = held(b);
  let cleaning = false;
  let cleans = 0;
  const go = { now: () => {} };
  b.fake.clean = async () => {
    assert.equal(open.length - ended, 0, 'a job was using the home folder');
    cleans++;
  };
  let ended = 0;
  const one = await begin();
  const two = await begin();
  await started(2);
  const before = cleans;
  ended++;
  open[0].end();
  await Promise.race([one.reply, two.reply]);
  await b.lease().expect(200);
  assert.equal(cleans, before, 'the second job is still running');
  ended++;
  open[1].end();
  await Promise.all([one.reply, two.reply]);
  for (let i = 0; i < 50 && cleans === before; i++) await b.health();
  assert(cleans > before);
  // A job that starts during a rewrite waits until it is over.
  const gated = await setup(t, { slots: 2 });
  b.fake.clean = async () => {};
  gated.fake.clean = async () => {
    cleaning = true;
    await new Promise<void>((done) => {
      go.now = done;
    });
    cleaning = false;
  };
  let overlapped: boolean | undefined;
  gated.fake.run = async () => {
    overlapped = cleaning;
    gated.fake.clean = async () => {};
    return ok;
  };
  const reply = gated.run((await gated.lease()).body.lease).then((r) => r);
  while (!cleaning) await gated.health();
  go.now();
  assert.equal((await reply).status, 200);
  assert.equal(overlapped, false);
});

test('under constant load the bridge drains, cleans the home folder and goes on', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const b = await setup(t, { slots: 2 });
  const { open, started, begin } = held(b);
  let cleans = 0;
  b.fake.clean = async () => {
    cleans++;
  };
  // Two jobs overlap all the time: one always starts before the other ends.
  const replies = [(await begin()).reply, (await begin()).reply];
  await started(2);
  const before = cleans;
  open[0].end();
  replies.push((await begin()).reply);
  await started(3);
  assert.equal(cleans, before, 'never idle, so not cleaned yet');
  t.mock.timers.tick(30 * 60_000);
  b.fake.usage = JSON.stringify(usage());
  open[1].end();
  const next = b.lease().then((r) => r);
  await b.queued(1);
  await new Promise((done) => setTimeout(done, 100));
  assert.equal((await b.health()).body.active, 1, 'no new job while the last one runs');
  open[2].end();
  assert.equal((await next).status, 200);
  assert(cleans > before);
  await Promise.all(replies);
});

test('planning a video does not hold back the other jobs for a clean-up', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const b = await setup(t, { slots: 3 });
  const { open, started, begin } = held(b);
  let cleans = 0;
  b.fake.clean = async () => {
    cleans++;
  };
  const replies = [(await begin()).reply, (await begin()).reply];
  await started(2);
  t.mock.timers.tick(30 * 60_000);
  b.fake.usage = JSON.stringify(usage());
  // A video that is let in but has not begun counts too.
  const { lease } = (await b.lease({ op: 'video' }).expect(200)).body;
  const before = cleans;
  open[0].end();
  replies.push((await begin()).reply);
  await started(3);
  replies.push(b.run(lease, { op: 'video' }).then((r) => r));
  open[1].end();
  replies.push((await begin()).reply);
  assert.equal(cleans, before);
  // Once the video has ended, the clean-up takes its turn.
  for (let i = 0; i < 50 && cleans === before; i++) {
    for (const run of open) run.end();
    await new Promise((done) => setTimeout(done, 20));
  }
  assert(cleans > before);
  assert.equal((await b.lease()).status, 200);
  for (const reply of await Promise.all(replies)) assert.equal(reply.status, 200);
});

test('a paused queue grants nothing until it resumes', async () => {
  const queue = new Queue(2);
  const { signal } = new AbortController();
  assert(await queue.acquire('production', signal));
  queue.pause();
  let granted = false;
  const waiting = queue.acquire('production', signal).then((ok) => (granted = ok));
  queue.release();
  await Promise.resolve();
  assert.equal(granted, false);
  assert.equal(queue.busy, false);
  queue.resume();
  assert.equal(await waiting, true);
  assert.equal(queue.active, 1);
});

test('people go before bulk jobs, and production before sandbox', async () => {
  const queue = new Queue(2);
  const { signal } = new AbortController();
  for (let i = 0; i < 2; i++) assert(await queue.acquire('production', signal, true));
  const order: string[] = [];
  const wait = (name: string, caller: 'production' | 'sandbox', bulk: boolean) =>
    queue.acquire(caller, signal, bulk).then(() => order.push(name));
  const all = [
    wait('sandbox bulk', 'sandbox', true),
    wait('sandbox person', 'sandbox', false),
    wait('bulk 1', 'production', true),
    wait('bulk 2', 'production', true),
    wait('person', 'production', false),
  ];
  for (let i = 0; i < 5; i++) {
    queue.release();
    await Promise.resolve();
  }
  await Promise.all(all);
  assert.deepEqual(order, ['person', 'bulk 1', 'bulk 2', 'sandbox person', 'sandbox bulk']);
  assert.equal(queue.active, 2);
});

test('a waiting bulk lease lets a later person through first', async (t) => {
  const b = await setup(t);
  const first = (await b.lease()).body.lease;
  const bulk = b.lease({ bulk: true }).then((r) => r);
  await b.queued(1);
  const person = b.lease().then((r) => r);
  await b.queued(2);
  await b.run(first).expect(200);
  const { lease } = (await person).body;
  assert.equal((await b.health()).body.queued, 1);
  await b.run(lease).expect(200);
  assert.equal((await bulk).status, 200);
});

test('status probes never overlap, and a failed run is judged by a probe that began after it', async (t) => {
  const b = await setup(t, { slots: 3 });
  const { open, started, begin } = held(b);
  let probing = 0;
  let probes = 0;
  const gates: (() => void)[] = [];
  const runs = [await begin(), await begin(), await begin()];
  await started(3);
  b.fake.beforeLogin = async () => {
    assert.equal(++probing, 1);
    probes++;
    await new Promise<void>((done) => gates.push(done));
    probing--;
  };
  open[0].end();
  while (gates.length < 1) await b.health();
  // These end while the first probe is running. They share the one that follows it.
  open[1].end('broken');
  open[2].end('broken');
  await new Promise((done) => setTimeout(done, 50));
  b.fake.login = 'Logged out';
  gates[0]();
  while (gates.length < 2) await b.health();
  gates[1]();
  const statuses = (await Promise.all(runs.map((run) => run.reply))).map((r) => r.status);
  assert.deepEqual(statuses.sort(), [200, 409, 409]);
  assert.equal(probes, 2);
});

test('a few percent above the reserve ten jobs still run together', async (t) => {
  const b = await setup(t, { slots: 12, weekly: 0.23 });
  b.fake.usage = JSON.stringify(usage(0.23));
  const { open, started, begin } = held(b);
  const runs = [];
  for (let i = 0; i < 10; i++) runs.push(await begin());
  await started(10);
  let answered = false;
  const next = b.lease().then((r) => ((answered = true), r));
  await new Promise((done) => setTimeout(done, 250));
  assert.equal(answered, false);
  open[0].end();
  assert.equal((await next).status, 200);
  for (const run of open) run.end();
  for (const run of runs) assert.equal((await run.reply).status, 200);
});

test('a caller that keeps more back does not slow one that keeps less', async (t) => {
  const b = await setup(t, { slots: 3, weekly: 0.21 });
  b.fake.usage = JSON.stringify(usage(0.21));
  const { open, started, begin } = held(b);
  const first = await begin();
  await started(1);
  const strict = b.lease().then((r) => r);
  await b.queued(1);
  const reserve = { weekly: 0.05, fiveHour: 0.05 };
  const other = await b.lease({ reserve });
  assert.equal(other.status, 200);
  const run = b.run(other.body.lease).then((r) => r);
  await started(2);
  for (const one of open) one.end();
  assert.deepEqual([(await first.reply).status, (await run).status], [200, 200]);
  assert.equal((await strict).status, 200);
});

test('the bridge ends itself for a restart only when no job is within its time limit', async (t) => {
  const b = await setup(t);
  const { open, started, begin } = held(b);
  const restart = (token = prod) => b.client.post('/imt/restart').auth(token, { type: 'bearer' }).send({});
  await restart(sb).expect(404);
  const first = await begin();
  await started(1);
  await restart().expect(409);
  assert.equal(b.restarts(), 0);
  assert.equal(b.restarts(), 0);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 7 * 60_000);
  await restart().expect(200);
  assert.equal(b.restarts(), 1);
  open[0].end();
  await first.reply;
});

test('a limit that has renewed does not lift the care for the other one', async (t) => {
  const q = parseUsage(usage(0.2001, 0.9), Date.now())!;
  const reserve = { weekly: 0.2, fiveHour: 0.15 };
  q.fiveHour.resetsAt = new Date(Date.now() - 1000).toISOString();
  assert.equal(jobsNear(q, reserve), 1);
  q.weekly.resetsAt = q.fiveHour.resetsAt;
  assert.equal(jobsNear(q, reserve), Infinity);
});

test('the bridge refuses a restart while a lease waits for its run', async (t) => {
  const b = await setup(t);
  await b.lease();
  await b.client.post('/imt/restart').auth(prod, { type: 'bearer' }).send({}).expect(409);
  assert.equal(b.restarts(), 0);
});

test('close to the reserve jobs go one at a time, each on the quota the last one left', async (t) => {
  const b = await setup(t, { slots: 3, weekly: 0.21 });
  b.fake.usage = JSON.stringify(usage(0.21));
  const { open, started, begin } = held(b);
  const first = await begin();
  await started(1);
  let answered = 0;
  const others = [b.lease(), b.lease()].map((lease) =>
    lease.then((r) => {
      answered++;
      return r;
    }),
  );
  await new Promise((done) => setTimeout(done, 250));
  assert.equal(answered, 0);
  b.fake.usage = JSON.stringify(usage(0.19));
  open[0].end();
  assert.equal((await first.reply).status, 200);
  for (const other of others) assert.equal((await other).body.error, 'quota_reserved');
  assert.equal((await b.health()).body.active, 0);
});

test('jobs that arrive together close to the reserve share one status probe but not the go-ahead', async (t) => {
  const b = await setup(t, { slots: 3, weekly: 0.8, age: 61_000 });
  b.fake.usage = JSON.stringify(usage(0.21));
  let probed!: () => void;
  const gate = new Promise<void>((done) => {
    probed = done;
  });
  b.fake.beforeLogin = () => gate;
  let answered = 0;
  const all = [b.lease(), b.lease(), b.lease()].map((lease) =>
    lease.then((r) => {
      answered++;
      return r;
    }),
  );
  while ((await b.health()).body.active < 3);
  probed();
  const { lease } = (await Promise.race(all)).body;
  await new Promise((done) => setTimeout(done, 250));
  assert.equal(answered, 1);
  b.fake.usage = JSON.stringify(usage(0.19));
  await b.run(lease).expect(200);
  assert.deepEqual((await Promise.all(all)).map((r) => r.status).sort(), [200, 429, 429]);
});

test('waiting close to the reserve keeps the order and ends as busy, then all slots return', async (t) => {
  const b = await setup(t, { slots: 2, weekly: 0.21 });
  b.fake.usage = JSON.stringify(usage(0.21));
  const { open, started, begin } = held(b);
  const first = await begin();
  await started(1);
  const person = b.lease().then((r) => r);
  await b.queued(1);
  const bulk = b.lease({ bulk: true }).then((r) => r);
  await b.queued(2);
  assert.equal((await b.health()).body.active, 1, 'a waiting job holds no slot');
  open[0].end();
  await first.reply;
  const { lease } = (await person).body;
  assert.equal((await b.health()).body.queued, 1, 'the bulk job still waits');
  b.fake.usage = JSON.stringify(usage(0.8));
  const second = b.run(lease).then((r) => r);
  await started(2);
  open[1].end();
  await second;
  assert.equal((await bulk).status, 200);
  await b.lease().expect(200);
  assert.equal((await b.health()).body.active, 2);
});

test('a request that gave its slot back goes before its equals, even in a full queue', async () => {
  const queue = new Queue(1);
  const { signal } = new AbortController();
  assert(await queue.acquire('production', signal));
  const order: string[] = [];
  const wait = (name: string, ...args: Parameters<Queue['acquire']>) =>
    queue.acquire(...args).then((ok) => ok && order.push(name));
  const all = Array.from({ length: 64 }, (_, i) =>
    i ? wait('bulk', 'production', signal, true) : wait('person', 'production', signal),
  );
  all.push(wait('refused', 'production', signal));
  all.push(wait('sandbox again', 'sandbox', signal, false, 5));
  all.push(wait('bulk again', 'production', signal, true, 5));
  all.push(wait('person again', 'production', signal, false, 5));
  for (let i = 0; i < 67; i++) {
    queue.release();
    await Promise.resolve();
  }
  await Promise.all(all);
  assert.deepEqual(order.slice(0, 4), ['person again', 'person', 'bulk again', 'bulk']);
  assert.equal(order.at(-1), 'sandbox again');
  assert.equal(order.length, 67);
});

test('memory for new runs is what the server can spare, or what the container has left when that is less', () => {
  const files = (available: number, max: string, current: number, cache: number) => (file: string) => {
    if (file === '/proc/meminfo') return 'MemTotal: 1 kB\nMemAvailable:   ' + available * 1024 + ' kB\n';
    if (file.endsWith('memory.max')) return max + '\n';
    if (file.endsWith('memory.current')) return current * 1024 * 1024 + '\n';
    if (file.endsWith('memory.stat')) return 'anon 1\ninactive_file ' + cache * 1024 * 1024 + '\n';
    throw new Error('unexpected ' + file);
  };
  const nine = String(9216 * 1024 * 1024);
  assert.equal(freeMemory(files(10_000, nine, 1000, 0)), 7704, 'the container is the tighter one');
  assert.equal(freeMemory(files(3000, nine, 1000, 0)), 1464, 'the server is the tighter one');
  assert.equal(freeMemory(files(10_000, nine, 9000, 2000)), 1704, 'file cache does not count as used');
  assert.equal(freeMemory(files(10_000, 'max', 9000, 0)), 8464, 'no container limit');
  assert.equal(freeMemory(() => { throw new Error('not Linux'); }), Infinity);
});

test('when the quota rises, those in line go before a newcomer', async () => {
  const queue = new Queue(2), signal = new AbortController().signal, order: string[] = [];
  let most = 1;
  const ask = (name: string, bulk = false) => queue.acquire('production', signal, bulk, undefined, () => most).then(() => order.push(name));
  await ask('first');
  void ask('second');
  most = 2;
  void ask('bulk', true);
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(order, ['first', 'second']);
  queue.release();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(order, ['first', 'second', 'bulk']);
});

test('fifty Codex runs fit in five gigabytes, and those that waited for memory start later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const signal = new AbortController().signal;
  const all = new Queue(50, () => 4600, 80);
  for (let i = 0; i < 50; i++) void all.acquire('production', signal);
  assert.equal(all.active, 50);
  const some = new Queue(50, () => 1700);
  for (let i = 0; i < 15; i++) void some.acquire('production', signal);
  assert.equal(some.active, 10);
  t.mock.timers.tick(20_200);
  assert.equal(some.active, 15);
});

test('a queue of fifty starts fewer while the server is short of memory, but never stands still', async () => {
  const { signal } = new AbortController();
  let free = 2500;
  const queue = new Queue(50, () => free);
  let granted = 0;
  const all = Array.from({ length: 50 }, () => queue.acquire('production', signal).then((yes) => (yes && granted++, yes)));
  await new Promise(setImmediate);
  // 170 MB for each run that has only just started.
  assert.equal(queue.active, 14);
  free = -500;
  for (let i = 0; i < 12; i++) queue.release();
  await new Promise(setImmediate);
  assert.equal(queue.active, 4, 'four go on whatever the memory says');
  free = 32_000;
  queue.release();
  await new Promise(setImmediate);
  assert.equal(queue.queued, 0);
  assert.equal(granted, 50);
  while (queue.active) queue.release();
  assert.ok((await Promise.all(all)).every(Boolean));
});
