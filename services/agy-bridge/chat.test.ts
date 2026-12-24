import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createBridge } from './server.ts';
import { agyChatConfig } from './cleanup.ts';
import {
  chatArgs,
  parseEvents,
  promptOf,
  type ChatEngine,
  type EngineEvent,
  type Session,
  type Message,
} from './chat-engine.ts';
import { streamRedactor } from './chat-redaction.ts';
import { forward, rpc } from './mcp-relay.ts';

const prod = 'ab'.repeat(32),
  sb = 'cd'.repeat(32);
// Linux allows 107 characters for a socket path, so a long checkout folder would not fit.
const scratch = process.platform === 'win32' ? resolve('.tmp-bridge-') : '/tmp/imt-';
const turn = 'test-1234';
const tools = [{ name: 'lookup', description: 'Lookup', parameters: { type: 'object' } }];
const messages = [{ role: 'user', content: 'Question' }];
const openBody = () => ({
  turn,
  tools,
  system: 'Instructions',
  max_tokens: 4000,
  deadline: Date.now() + 180_000,
});
const events = (response: request.Response) =>
  response.text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

class Fake implements ChatEngine {
  session!: Session;
  emit!: (event: EngineEvent) => void;
  sent: Message[][] = [];
  cancelled = false;
  closed = false;
  advertised = ['mcp__imt__lookup'];
  onEvent(emit: Fake['emit']) {
    this.emit = emit;
  }
  async start(session: Session) {
    this.session = session;
    this.emit({ type: 'init', tools: this.advertised });
  }
  run = () => {};
  send(messages: Message[]) {
    this.sent.push(messages);
    this.run();
  }
  cancel() {
    this.cancelled = true;
  }
  async close() {
    this.closed = true;
  }
}

async function fixture(t: TestContext, env: NodeJS.ProcessEnv = {}, remaining = 0.9) {
  const dir = await mkdtemp(scratch);
  const jobs = join(dir, 'jobs');
  await mkdir(jobs);
  const workers: Fake[] = [];
  let cleaned = 0;
  const state = { configure: (_: Fake) => {} };
  const bucket = { remaining, resetsAt: '2030-01-01' };
  const server = createBridge(
    {
      jobs,
      tokens: 'production:' + prod + ',sandbox:' + sb,
      initial: {
        auth: 'signed_in',
        quota: { weekly: bucket, fiveHour: bucket, observedAt: new Date().toISOString() },
      },
      cleanHome: async () => {
        cleaned++;
      },
      spawn: async (args) =>
        args[0] === 'login'
          ? 'Logged in using ChatGPT\n'
          : '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}\n',
      chatEngine: () => {
        const worker = new Fake();
        state.configure(worker);
        workers.push(worker);
        return worker;
      },
    },
    env,
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  function post(action: string, body: object, token = prod) {
    return request(server)
      .post('/imt/' + action)
      .auth(token, { type: 'bearer' })
      .send(body);
  }
  const chat = (action: string, body: object, token = prod) => post('chat/' + action, body, token);
  async function open(token = prod, extra = {}) {
    const r = await chat('open', { ...openBody(), ...extra }, token).expect(200);
    assert.match(r.body.session, /^[a-f0-9]{64}$/);
    assert.equal(r.body.engine, env.BRIDGE_ENGINE ?? 'agy');
    return { turn, session: r.body.session as string };
  }
  return { post, chat, open, workers, state, jobs, cleaned: () => cleaned };
}

test('authenticated chat slots are caller-specific and ownership covers every action', async (t) => {
  const b = await fixture(t);
  await b.chat('open', openBody(), '00').expect(401);
  const sandbox = await b.open(sb);
  await b.chat('open', openBody(), sb).expect(503, { error: 'busy' });
  const own = await b.open();
  for (const action of ['step', 'cancel', 'close']) {
    await b.chat(action, sandbox).expect(404);
    await b.chat(action, { ...own, turn: 'wrong-id' }).expect(404);
  }
  await b.chat('step', { ...own, seq: 2, messages }).expect(409, { error: 'bad_step' });
  await b
    .chat('step', { ...own, seq: 1, messages: [{ role: 'assistant', content: 'x' }] })
    .expect(409);
  await b.chat('close', own).expect(200, { ok: true });
  await b.chat('close', own).expect(200, { ok: true });
  await b.open();
});

test('slot overrides and input limits apply before starting a worker', async (t) => {
  const b = await fixture(t, { CHAT_SLOTS_SANDBOX: '2', CHAT_SLOTS_PRODUCTION: '0' });
  await b.chat('open', { ...openBody(), model: '--unsafe' }, sb).expect(400);
  await b.chat('open', { ...openBody(), system: 'a'.repeat(61 * 1024) }, sb).expect(413);
  await b.chat('open', { ...openBody(), deadline: Date.now() - 1 }, sb).expect(400);
  assert.equal(b.workers.length, 0);
  await b.open(sb);
  await b.open(sb, { turn: 'second-id' });
  for (const caller of [prod, sb])
    await b.chat('open', openBody(), caller).expect(503, { error: 'busy' });
});

test('parallel MCP calls use one pass and results match by id, with no prompt replay', async (t) => {
  const b = await fixture(t);
  const auth = await b.open();
  const w = b.workers[0];
  let replies!: Promise<void>;
  w.run = () => {
    w.emit({ type: 'usage', input: 10, output: 2 });
    replies = Promise.all([1, 2, 3, 4, 5].map((i) => forward(w.session.dir, 'lookup', { i }))).then(
      (results) => {
        const good = results.filter((r) => !r.isError);
        assert.equal(good.length, 4);
        results.forEach((r, i) => {
          if (!r.isError) assert.equal(r.text, 'reply' + (i + 1));
        });
        w.emit({ type: 'delta', text: 'Answer ya2' });
        w.emit({ type: 'delta', text: '9.secret' });
        w.emit({ type: 'usage', input: 11, output: 5 });
        w.emit({ type: 'done', text: 'Answer ya29.secret' });
      },
    );
  };
  const start = { ...auth, seq: 1, messages };
  const r = await b
    .chat('step', start)
    .expect(200)
    .expect('Content-Type', /application\/x-ndjson/);
  const [usage, terminal] = events(r);
  assert.deepEqual(usage, { type: 'usage', input_tokens: 10, output_tokens: 2, model: 'default' });
  assert.equal(terminal.type, 'tool_calls');
  assert.equal(terminal.calls.length, 4);
  const results = terminal.calls
    .map((c: { id: string; arguments: string }) => ({
      role: 'tool',
      tool_call_id: c.id,
      content: 'reply' + JSON.parse(c.arguments).i,
    }))
    .reverse();
  await b.chat('step', start).expect(409);
  for (const invalid of [results.slice(1), [results[0], ...results.slice(0, 3)], messages])
    await b.chat('step', { ...auth, seq: 2, messages: invalid }).expect(409);
  const response = await b
    .chat('step', { ...auth, seq: 2, messages: results, final: true })
    .expect(200);
  await replies;
  assert.deepEqual(events(response), [
    { type: 'delta', text: 'Answer [redacted]' },
    { type: 'usage', input_tokens: 11, output_tokens: 5, model: 'default' },
    { type: 'done', text: 'Answer [redacted]' },
  ]);
  assert.deepEqual(w.sent, [messages]);
  assert(w.closed);
  await b.open();
});

test('usage distinguishes reported zero from missing or partial counters on the next step', async (t) => {
  const b = await fixture(t);
  const auth = await b.open();
  const w = b.workers[0];
  const parse = parseEvents(tools, w.emit, 'agy');
  let reply!: Promise<void>;
  w.run = () => {
    parse('{"usage":{"input_tokens":0,"output_tokens":0}}');
    reply = forward(w.session.dir, 'lookup', {}).then(() => {
      parse(
        '{"event":"result","result":{"status":"SUCCESS","response":"ok","usage":{"input_tokens":10}}}',
      );
    });
  };
  const [usage, calls] = events(await b.chat('step', { ...auth, seq: 1, messages }));
  assert.deepEqual(usage, { type: 'usage', model: 'default', input_tokens: 0, output_tokens: 0 });
  const result = { role: 'tool', tool_call_id: calls.calls[0].id, content: 'reply' };
  const response = await b.chat('step', { ...auth, seq: 2, messages: [result] });
  await reply;
  assert.deepEqual(events(response), [
    { type: 'usage', model: 'default', reported: false },
    { type: 'done', text: 'ok' },
  ]);
});

test('reject overlapping steps and interrupt the first stream once', async (t) => {
  const b = await fixture(t);
  const auth = await b.open();
  const worker = b.workers[0];
  const sent = new Promise<void>((resolve) => {
    worker.run = resolve;
  });
  const step = { ...auth, seq: 1, messages };
  const stream = b.chat('step', step).then(events);
  await sent;
  await b.chat('step', { ...step, seq: 2 }).expect(409);
  await b.chat('cancel', auth).expect(200, { ok: true });
  worker.emit({ type: 'done', text: 'late' });
  const result = await stream;
  assert.deepEqual(result, [
    { type: 'usage', model: 'default', reported: false },
    { type: 'error', code: 'cancelled' },
  ]);
  assert(worker.cancelled);
  await b.open();
});

test('idle expiry frees a slot and deadline interrupts active generation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const b = await fixture(t);
  await b.open();
  t.mock.timers.tick(89_999);
  assert(!b.workers[0].cancelled);
  t.mock.timers.tick(1);
  assert(b.workers[0].cancelled);
  const auth = await b.open(prod, { deadline: Date.now() + 123 });
  const sent = new Promise<void>((resolve) => {
    b.workers[1].run = resolve;
  });
  const step = b.chat('step', { ...auth, seq: 1, messages }).then(events);
  await sent;
  t.mock.timers.tick(123);
  assert.deepEqual((await step).at(-1), { type: 'error', code: 'timeout' });
});

test('a batch job and its probes wipe only job files while chat is open', async (t) => {
  const b = await fixture(t, { BRIDGE_ENGINE: 'codex' });
  const op = 'dna';
  const lease = (await b.post('lease', { op }).expect(200)).body.lease;
  await b.open();
  const { dir } = b.workers[0].session;
  await b
    .post('run', {
      lease,
      op,
      system: 'system',
      input: { manifest: 'input.json', parts: [{ name: 'input.json', text: '{}' }] },
    })
    .expect(200);
  assert.equal(b.cleaned(), 0);
  assert.deepEqual(await readdir(b.jobs), []);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'tools.json'), 'utf8')), tools);
});

test('only agy is told the fields of each tool, and not for a final answer', () => {
  const parameters = { $schema: 'x', type: 'object', properties: { to: { enum: ['bda'] } } };
  const session = { system: 'Rules', max_tokens: 9, tools: [{ name: 'assign', description: 'd', parameters }] };
  const ask = (engine: 'agy' | 'codex', final = false) =>
    promptOf(engine, session, [{ role: 'user', content: 'Q' }], final);
  assert.match(ask('agy'), /assign: d\nFields: \{"type":"object","properties":\{"to":\{"enum":\["bda"\]\}\}\}/);
  assert.doesNotMatch(ask('codex'), /assign/);
  assert.doesNotMatch(ask('agy', true), /assign/);
});

test('any tool use outside the relay ends the session; relay calls pass', () => {
  const tools = [{ name: 'lookup', description: 'x', parameters: { type: 'object' } }];
  const run = (line: object) => {
    const seen: string[] = [];
    parseEvents(tools as never, (e) => seen.push(e.type === 'error' ? 'error:' + e.code : e.type))(
      JSON.stringify(line),
    );
    return seen;
  };
  // agy: a native tool step, and call_mcp_tool aimed at another server.
  assert.deepEqual(run({ event: 'step_update', step_update: { step_type: 'tool', tool_call: { name: 'run_command' } } }), ['error:agy_failed']);
  assert.deepEqual(
    run({ event: 'step_update', step_update: { step_type: 'tool', tool_call: { name: 'call_mcp_tool', arguments: { server_name: 'fs', tool_name: 'read' } } } }),
    ['error:agy_failed'],
  );
  assert.deepEqual(
    run({ event: 'step_update', step_update: { step_type: 'tool', tool_call: { name: 'call_mcp_tool', arguments: { server_name: 'imt', tool_name: 'lookup' } } } }),
    [],
  );
  // codex: shell or web items, and an MCP call to another server.
  for (const type of ['command_execution', 'web_search', 'file_change'])
    assert.deepEqual(run({ type: 'item.started', item: { type } }), ['error:agy_failed']);
  assert.deepEqual(run({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'other', tool: 'lookup' } }), ['error:agy_failed']);
  assert.deepEqual(run({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'imt', tool: 'lookup' } }), []);
  // agy 1.6 real shape: tool_info.parameters carries ServerName/ToolName.
  const agyTool = (server: string) => ({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'call_mcp_tool', tool_info: { name: 'call_mcp_tool', parameters: { Arguments: {}, ServerName: server, ToolName: 'lookup' } } } });
  assert.deepEqual(run(agyTool('imt')), []);
  assert.deepEqual(run(agyTool('fs')), ['error:agy_failed']);
  assert.deepEqual(run({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Hi' } }), ['delta']);
  // codex code mode carries relay calls; any other tool_call is refused.
  assert.deepEqual(run({ type: 'item.started', item: { type: 'tool_call', tool: 'exec' } }), []);
  assert.deepEqual(run({ type: 'item.started', item: { type: 'tool_call', tool: 'shell' } }), ['error:agy_failed']);
  assert.deepEqual(run({ type: 'item.completed', item: { type: 'error', severity: 'warning', message: 'x' } }), []);
  assert.deepEqual(run({ type: 'item.completed', item: { type: 'error', message: 'x' } }), ['error:agy_failed']);
  // agy's init lists its global registry; it is not trusted and not refused.
  assert.deepEqual(run({ event: 'init', init: { tools: ['run_command', 'call_mcp_tool'] } }), ['init']);
});

test('fail closed when chat is disabled or the agy reserve is reached', async (t) => {
  const disabled = await fixture(t, { CHAT_ENABLED: '0' });
  await disabled.chat('open', openBody()).expect(502, { error: 'agy_failed' });
  const reserved = await fixture(t, {}, 0.1);
  await reserved.chat('open', openBody()).expect(429, { error: 'quota_reserved' });
});

test('chat validates both reserve windows like leases and applies the project thresholds', async (t) => {
  const b = await fixture(t, {}, 0.3);
  for (const reserve of [
    null,
    [],
    { weekly: 0.2 },
    { weekly: '0.1', fiveHour: 0.1 },
    { weekly: -0.1, fiveHour: 0.1 },
    { weekly: 0.1, fiveHour: 0.91 },
  ]) {
    await b.post('lease', { op: 'dna', reserve }).expect(400);
    await b.chat('open', { ...openBody(), reserve }).expect(400, { error: 'bad_request' });
  }
  for (const reserve of [
    { weekly: 0.5, fiveHour: 0 },
    { weekly: 0, fiveHour: 0.3 },
  ])
    await b.chat('open', { ...openBody(), reserve }).expect(429, { error: 'quota_reserved' });
  assert.equal(b.workers.length, 0);
  await b.open();
  const low = await fixture(t, {}, 0.1);
  await low.open(prod, { reserve: { weekly: 0, fiveHour: 0 } });
  const floor = await fixture(t, {}, 0.05);
  await floor
    .chat('open', { ...openBody(), reserve: { weekly: 0, fiveHour: 0 } })
    .expect(429, { error: 'quota_reserved' });
});

test('a call on the final pass is terminal and never reaches the app', async (t) => {
  const b = await fixture(t);
  const auth = await b.open();
  const w = b.workers[0];
  w.run = () => {
    void forward(w.session.dir, 'lookup', {}).catch(() => {});
  };
  const stream = await b.chat('step', { ...auth, seq: 1, messages, final: true });
  assert.deepEqual(
    events(stream).map((e) => e.type),
    ['usage', 'error'],
  );
  assert.equal(events(stream).at(-1).code, 'agy_failed');
});

test('Codex turn.failed after a generic error blocks jobs and sandbox for 15 minutes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const b = await fixture(t, { BRIDGE_ENGINE: 'codex' });
  const auth = await b.open();
  const w = b.workers[0];
  w.run = () => {
    const parse = parseEvents(tools, w.emit, 'codex');
    parse('{"type":"error","message":"connection failed"}');
    setImmediate(() => parse('{"type":"turn.failed","error":{"message":"Usage limit reached"}}'));
  };
  const stream = await b.chat('step', { ...auth, seq: 1, messages });
  assert.deepEqual(events(stream), [
    { type: 'usage', model: 'default', reported: false },
    { type: 'error', code: 'quota_exhausted' },
  ]);
  t.mock.timers.tick(15 * 60_000 - 1);
  await b.chat('open', openBody(), sb).expect(429, { error: 'quota_exhausted' });
  await b.post('lease', { op: 'dna' }).expect(429);
  t.mock.timers.tick(1);
  await b.open(sb);
});

test('Codex AGY_ERROR after a generic error records sign-out', async (t) => {
  const b = await fixture(t, { BRIDGE_ENGINE: 'codex' });
  const auth = await b.open();
  const w = b.workers[0];
  w.run = () => {
    const parse = parseEvents(tools, w.emit, 'codex');
    parse('{"type":"error","message":"connection failed"}');
    parse('AGY_ERROR: {"message":"401 Unauthorized"}');
  };
  const stream = await b.chat('step', { ...auth, seq: 1, messages });
  assert.equal(events(stream).at(-1).code, 'signed_out');
  await b.chat('open', openBody(), sb).expect(409, { error: 'signed_out' });
});

test('a buffered Codex refusal still triggers cooldown after a generic failure', async (t) => {
  const b = await fixture(t, { BRIDGE_ENGINE: 'codex' });
  const auth = await b.open();
  const w = b.workers[0];
  const abort = new AbortController();
  w.cancel = () => abort.abort();
  const parse = parseEvents(tools, w.emit, 'codex', abort.signal);
  w.run = () => parse('{"type":"error","message":"connection failed"}');
  const stream = await b.chat('step', { ...auth, seq: 1, messages });
  assert.deepEqual(events(stream), [
    { type: 'usage', model: 'default', reported: false },
    { type: 'error', code: 'agy_failed' },
  ]);
  assert(abort.signal.aborted);
  parse('{"type":"turn.failed","error":{"message":"quota exhausted"}}');
  await b.post('lease', { op: 'dna' }).expect(429);
});

test('a generic Codex error still fails promptly and cannot become a success', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const seen: EngineEvent[] = [];
  const parse = parseEvents(tools, (e) => seen.push(e), 'codex');
  parse('{"type":"error","message":"connection failed"}');
  parse('{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}');
  parse('{"type":"turn.completed"}');
  assert.deepEqual(seen, []);
  t.mock.timers.tick(250);
  assert.deepEqual(seen, [{ type: 'error', code: 'agy_failed' }]);
});

test('MCP declares only tools, ignores notifications and correlates JSON-RPC replies', async () => {
  const call = (method: string, params: object = {}) =>
    rpc(JSON.stringify({ jsonrpc: '2.0', id: 0, method, params }), tools, async (name, args) => ({
      text: name + args.a,
    }));
  assert.deepEqual(await call('initialize', { protocolVersion: '2025-06-18' }), {
    jsonrpc: '2.0',
    id: 0,
    result: {
      capabilities: { tools: {} },
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'imt', version: '1' },
    },
  });
  assert.deepEqual(await call('tools/list'), {
    jsonrpc: '2.0',
    id: 0,
    result: { tools: [{ name: 'lookup', description: 'Lookup', inputSchema: { type: 'object' } }] },
  });
  assert.deepEqual(await call('tools/call', { name: 'lookup', arguments: { a: 42 } }), {
    jsonrpc: '2.0',
    id: 0,
    result: { content: [{ type: 'text', text: 'lookup42' }], isError: false },
  });
  assert.match(JSON.stringify(await call('resources/list')), /-32601/);
  assert.match(JSON.stringify(await call('tools/call', { name: 'shell' })), /-32602/);
  assert.equal(
    await rpc('{"jsonrpc":"2.0","method":"notifications/initialized"}', tools, async () => ({
      text: '',
    })),
    undefined,
  );
});

test('stream redaction spans chunks even for secrets longer than 200 characters', () => {
  for (const secret of [
    prod,
    '1//0' + 'a'.repeat(32),
    'sk-' + 'a'.repeat(52),
    'ya29.' + 'a'.repeat(800),
    'eyJ' + 'a'.repeat(500) + '.bbbbbbbbbb.cccccccccc',
  ]) {
    const r = streamRedactor([prod]);
    const source = 'x'.repeat(220) + ' ' + secret + ' end';
    let output = '';
    for (const c of source) output += r.push(c);
    output += r.push('', true);
    assert.equal(output, 'x'.repeat(220) + ' [redacted] end');
    const end = streamRedactor([prod]);
    assert.equal(
      end.push(source.slice(0, -4)) + end.push('', true),
      'x'.repeat(220) + ' [redacted]',
    );
  }
});

test('the stdio relay reads the session tool list and returns the app result via IPC', async (t) => {
  const b = await fixture(t);
  const auth = await b.open();
  const worker = b.workers[0];
  const relay = spawn(
    process.execPath,
    ['--experimental-strip-types', resolve('services/agy-bridge/mcp-relay.ts')],
    {
      cwd: worker.session.dir,
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  t.after(() => {
    relay.kill();
  });
  const lines = createInterface({ input: relay.stdout });
  const ask = async (method: string, params: object = {}) => {
    const result = once(lines, 'line');
    relay.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) + '\n');
    return JSON.parse((await result)[0]);
  };
  assert.equal((await ask('tools/list')).result.tools[0].name, 'lookup');
  let answer!: Promise<void>;
  worker.run = () => {
    answer = ask('tools/call', { name: 'lookup', arguments: {} }).then((r) => {
      assert.equal(r.id, 7);
      assert.equal(r.result.content[0].text, 'from app');
      worker.emit({ type: 'done', text: 'ok' });
    });
  };
  const [usage, event] = events(await b.chat('step', { ...auth, seq: 1, messages }));
  assert.deepEqual(usage, { type: 'usage', model: 'default', reported: false });
  const reply = { role: 'tool', tool_call_id: event.calls[0].id, content: 'from app' };
  const response = await b.chat('step', { ...auth, seq: 2, messages: [reply] });
  await answer;
  assert.equal(events(response).at(-1).type, 'done');
  relay.stdin.end();
  await once(relay, 'close');
});

test('chat uses the locked agy agent and a single fixed MCP configuration', async (t) => {
  const dir = await mkdtemp(scratch);
  t.after(() => rm(dir, { recursive: true, force: true }));
  await agyChatConfig(dir);
  await agyChatConfig(dir, true);
  const path = join(dir, 'mcp_config.json');
  assert.deepEqual(Object.keys(JSON.parse(await readFile(path, 'utf8')).mcpServers), ['imt']);
  await writeFile(path, '{}');
  await assert.rejects(agyChatConfig(dir, true));
  await agyChatConfig(dir);
  await agyChatConfig(dir, true);
  const args = chatArgs('agy', dir, 'default');
  assert.deepEqual(args.slice(-2), ['-p', '']);
  assert.equal(args[args.indexOf('--agent') + 1], 'imt-chat');
  const codex = chatArgs('codex', dir, 'default');
  for (const flag of [
    '--json',
    '--ephemeral',
    'read-only',
    'mcp_servers.imt.default_tools_approval_mode="approve"',
  ])
    assert(codex.includes(flag));
  assert.equal(codex.at(-1), '-');
});

test('adapter accepts only IMT calls and answer text from agy and Codex events', () => {
  const emitted: EngineEvent[] = [];
  const parse = parseEvents(tools, (e) => emitted.push(e));
  const line = (e: object) => parse(JSON.stringify(e));
  line({
    event: 'step_update',
    step_update: {
      step_type: 'tool',
      tool_call: { name: 'call_mcp_tool', arguments: { server_name: 'imt', tool_name: 'lookup' } },
      text_delta: 'private',
    },
  });
  line({ event: 'step_update', step_update: { step_type: 'thinking', text_delta: 'private' } });
  line({ event: 'step_update', step_update: { step_type: 'text', text_delta: 'Hi' } });
  const usage = { input_tokens: 10, output_tokens: 1 };
  line({ event: 'result', result: { response: 'Hi', status: 'SUCCESS', usage } });
  assert.deepEqual(
    emitted.map((e) => e.type),
    ['delta', 'usage', 'done'],
  );
  emitted.length = 0;
  line({
    type: 'item.started',
    item: { type: 'mcp_tool_call', server: 'imt', tool: 'lookup', arguments: {} },
  });
  line({ type: 'item.completed', item: { type: 'agent_message', text: 'Hi' } });
  line({ type: 'turn.completed', usage });
  assert.deepEqual(
    emitted.map((e) => e.type),
    ['usage', 'delta', 'done'],
  );
  emitted.length = 0;
  line({ type: 'item.started', item: { type: 'command_execution' } });
  line({ event: 'step_update', step_update: { step_type: 'tool', tool_name: 'read_file' } });
  line({ type: 'item.started', item: { type: 'mcp_tool_call', server: 'other', tool: 'lookup' } });
  parse('AGY_ERROR: {"message":"quota exhausted"}');
  line({ type: 'turn.failed', error: { message: '401 Unauthorized' } });
  assert.deepEqual(
    emitted,
    ['agy_failed', 'agy_failed', 'agy_failed', 'quota_exhausted', 'signed_out'].map((code) => ({
      type: 'error',
      code,
    })),
  );
});
