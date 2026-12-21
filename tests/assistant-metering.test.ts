import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import express from 'express';
import type { AiConfig } from '../server/ai';
import { openDatabase, type DB } from '../server/database';
import { installInspection } from '../server/inspection';
import { guardGeneration, installLimits, limitsFor } from '../server/limits';
import { createRequestTelemetry, tracedJob } from '../server/request-telemetry';
import { HttpError } from '../server/validation';
import { AccessChanged } from '../server/assistant/access';
import { estimateTokens, usedThisMonth } from '../server/assistant/budget';
import {
  AiFailure,
  createConverse,
  requestBody,
  type ConverseRequest,
} from '../server/assistant/converse';
import { meteredConverse } from '../server/assistant/metering';
import { configKey } from '../server/assistant/settings';

const config: AiConfig = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  model: 'example-model',
  base_url: 'https://openrouter.ai/api/v1',
  api_key: 'private-key-marker',
  source: 'environment',
};
const ctx = {
  projectId: 1,
  actor: 'Member',
  clock: Date.now,
  beforeSend: () => ({ monthlyTokens: 100_000 }),
};
const usage = { input_tokens: 30, output_tokens: 12 };
const reply = { content: 'private-answer-marker', tool_calls: [], usage };
function request(): ConverseRequest {
  return {
    system: 'private-system-marker',
    messages: [
      { role: 'user', content: 'private-prompt-marker' },
      { role: 'tool', tool_call_id: 'a', content: 'private-tool-marker' },
    ],
    tools: [],
    max_tokens: 4000,
    deadline: Date.now() + 60_000,
  };
}

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-assistant-metering-'));
  const { db, secrets } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec("INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Project','now','now')");
  installLimits(db, { ai_tokens_month: 1000 });
  return { db, secrets };
}

for (const [name, failure, reported, used] of [
  ['success', null, usage, 42],
  ['success without counts', null, null, null],
  ['charged failure', new AiFailure('reply', true, usage), usage, 42],
  ['charged failure without counts', new AiFailure('timeout', true), null, null],
  ['refusal', new AiFailure('key'), null, 0],
] as const) {
  test(name + ' records one usage event and settles one reservation', async (t) => {
    const { db } = fixture(t);
    const input = request();
    const estimate = estimateTokens(requestBody(config, input), input.max_tokens);
    const call = meteredConverse(
      db,
      async () => {
        assert.equal(usedThisMonth(db, Date.now()), estimate);
        if (failure) throw failure;
        return { ...reply, usage: reported };
      },
      ctx,
    );
    if (failure) await assert.rejects(call(config, input), (error) => error === failure);
    else assert.deepEqual(await call(config, input), { ...reply, usage: reported });
    assert.deepEqual(
      db.prepare('SELECT used, settled_at IS NOT NULL AS closed FROM assistant_budget').all(),
      [{ used, closed: 1 }],
    );
    assert.equal(usedThisMonth(db, Date.now()), used ?? estimate);
    assert.equal(limitsFor(db)[0].used, used ?? estimate);
    assert.deepEqual(
      db
        .prepare(
          'SELECT project_id,actor,feature,task,model,input_tokens,output_tokens FROM ai_usage_events',
        )
        .all(),
      [
        {
          project_id: 1,
          actor: ctx.actor,
          feature: 'other',
          task: 'assistant',
          model: config.model,
          input_tokens: reported?.input_tokens ?? null,
          output_tokens: reported?.output_tokens ?? null,
        },
      ],
    );
  });
}

test('invalid Assistant models never reserve, dispatch or record usage', async (t) => {
  const { db } = fixture(t);
  const send = meteredConverse(db, async () => assert.fail('unexpected dispatch'), ctx);
  for (const model of [config.api_key, 'sk-or-private', 'bad model']) {
    await assert.rejects(send({ ...config, model }, request()), { status: 400 });
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_budget').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_usage_events').pluck().get(), 0);
});

test('the platform limit blocks the next queued call but does not apply to a saved key', async (t) => {
  const { db } = fixture(t);
  installLimits(db, { ai_tokens_month: 42 });
  let sent = 0;
  const call = meteredConverse(
    db,
    async () => {
      sent++;
      return reply;
    },
    ctx,
  );
  const first = call(config, request());
  await assert.rejects(call(config, request()), /Your plan includes 42 AI tokens/);
  await first;
  assert.equal(sent, 1);
  assert.equal(usedThisMonth(db, Date.now()), 42);
  await call({ ...config, source: 'database' }, request());
  assert.equal(limitsFor(db)[0].used, 42);
  assert.equal(usedThisMonth(db, Date.now()), 84);
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_usage_events').pluck().get(), 2);
});

async function blockPlatform(db: DB) {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ahead = guardGeneration(db, async () => blocked)(config, '', {}, { op: 'diagnostic' });
  await turn();
  return async () => {
    release();
    await ahead;
  };
}

function assertNoSpend(db: DB) {
  assert.equal(db.prepare('SELECT COUNT(*) FROM assistant_budget').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM ai_usage_events').pluck().get(), 0);
  assert.equal(limitsFor(db)[0].used, 0);
}

test('beforeSend checks access, settings, credentials and the current limit after waiting', async (t) => {
  const { db } = fixture(t);
  for (const change of ['access', 'off', 'model', 'key', 'source', 'limit', 'deadline']) {
    const release = await blockPlatform(db);
    const input = request();
    const live = { ...config };
    let now = Date.now();
    let allowed = true;
    let enabled = true;
    let monthlyTokens = 100_000;
    let checked = 0;
    const call = meteredConverse(db, async () => assert.fail('unexpected send'), {
      ...ctx,
      clock: () => now,
      beforeSend() {
        checked++;
        if (!allowed) throw new AccessChanged();
        if (
          !enabled ||
          configKey(live) !== configKey(config) ||
          live.api_key !== config.api_key ||
          live.source !== config.source
        )
          throw new HttpError(409, 'The assistant is not switched on yet.');
        return { monthlyTokens };
      },
    });
    const pending = call(config, input);
    await turn();
    assert.equal(checked, 0);
    assertNoSpend(db);
    if (change === 'access') allowed = false;
    if (change === 'off') enabled = false;
    if (change === 'model') live.model = 'different';
    if (change === 'key') live.api_key = 'replacement';
    if (change === 'source') live.source = 'database';
    if (change === 'limit') monthlyTokens = 1;
    if (change === 'deadline') now = input.deadline;
    const rejected = assert.rejects(
      pending,
      change === 'deadline' ? { kind: 'timeout' } : { status: 409 },
    );
    await release();
    await rejected;
    assertNoSpend(db);
  }
});

test('a credential changed in place cannot replace the one admitted by the queue', async (t) => {
  const { db } = fixture(t);
  for (const field of ['api_key', 'source'] as const) {
    const release = await blockPlatform(db);
    const admitted = { ...config };
    const call = meteredConverse(db, async () => assert.fail('unexpected send'), ctx);
    const pending = call(admitted, request());
    admitted[field] = 'changed';
    const rejected = assert.rejects(pending, { status: 409 });
    await release();
    await rejected;
    assertNoSpend(db);
  }
});

test(
  'an expired waiter leaves a stalled platform queue without sending or freeing the slot',
  { timeout: 3000 },
  async (t) => {
    const { db } = fixture(t);
    const release = await blockPlatform(db);
    let checked = 0;
    const call = meteredConverse(db, async () => reply, {
      ...ctx,
      beforeSend: () => {
        checked++;
        return ctx.beforeSend();
      },
    });
    const expired = call(config, { ...request(), deadline: Date.now() + 40 });
    const next = call(config, request());
    await assert.rejects(expired, { kind: 'timeout', charged: false });
    await turn();
    assert.equal(checked, 0);
    assertNoSpend(db);
    await release();
    assert.deepEqual(await next, reply);
    assert.equal(checked, 1);
    assert.equal(usedThisMonth(db, Date.now()), 42);
  },
);

test('inspection records timing, model and counts but no assistant payload, even on failure', async (t) => {
  const { db, secrets } = fixture(t);
  installInspection(express(), db, secrets, createRequestTelemetry(db));
  db.exec("INSERT INTO settings(key,value) VALUES('inspection_session','enabled')");
  await tracedJob(db, { project: 1, name: 'qualification' }, async () => {
    await meteredConverse(db, async () => reply, ctx)(config, request());
    const fail = meteredConverse(
      db,
      async () => {
        throw new AiFailure('reply', true, usage);
      },
      ctx,
    );
    await assert.rejects(fail(config, request()), AiFailure);
  });
  await turn();
  assert.deepEqual(
    db
      .prepare(
        'SELECT ok,model,input_tokens,output_tokens,duration_ms>=0 AS timed FROM request_operations WHERE ai=1 ORDER BY id',
      )
      .all(),
    [1, 0].map((ok) => ({
      ok,
      model: config.model,
      ...usage,
      timed: 1,
    })),
  );
  assert.equal(db.prepare('SELECT COUNT(*) FROM inspection_payloads').pluck().get(), 0);
  assert.equal(db.serialize().includes('private-'), false);
});

function needsOff(reported: typeof usage | null = null) {
  const failure = new AiFailure('model', reported !== null, reported);
  failure.needsReasoningOff = true;
  return failure;
}

test('a reasoning-off retry runs the live checks again and records its own usage', async (t) => {
  const { db } = fixture(t);
  let checked = 0;
  const sent: ConverseRequest[] = [];
  const call = meteredConverse(
    db,
    async (_config, input) => {
      sent.push(input);
      if (sent.length === 1) throw needsOff();
      return reply;
    },
    {
      ...ctx,
      beforeSend: () => {
        checked++;
        return ctx.beforeSend();
      },
    },
  );
  assert.deepEqual(
    await call(config, { ...request(), tools: [{ name: 't', description: 'd', parameters: {} }] }),
    reply,
  );
  assert.equal(sent.length, 2);
  assert.equal(sent[0].reasoning_off, undefined);
  assert.equal(sent[1].reasoning_off, true);
  assert.equal(checked, 2);
  assert.equal(usedThisMonth(db, Date.now()), 42);
  // The refused first attempt is a free, priced-as-zero row, not an unpriced one.
  const rows = db
    .prepare('SELECT input_tokens, output_tokens FROM ai_usage_events ORDER BY id')
    .all() as { input_tokens: number | null; output_tokens: number | null }[];
  assert.deepEqual(rows[0], { input_tokens: 0, output_tokens: 0 });
});

test('later calls reserve the full learned reasoning-off body even without usage', async (t) => {
  const { db } = fixture(t);
  const target = { ...config, base_url: 'https://api.openai.com/v1', model: 'gpt-6-meter-test' };
  const input = {
    ...request(),
    tools: [{ name: 't', description: 'd', parameters: {} }],
    max_tokens: 10,
  };
  const bodies: string[] = [];
  const base = createConverse(async (url, options) => {
    bodies.push(options!.body!);
    const refused = bodies.length === 1;
    return {
      url,
      status: refused ? 400 : 200,
      contentType: 'application/json',
      text: JSON.stringify(
        refused
          ? { error: { message: 'Function tools with reasoning_effort are not supported' } }
          : { choices: [{ message: { content: 'OK' } }] },
      ),
    };
  });
  const send = meteredConverse(db, base, ctx);
  await send(target, input); // Refusal and retry.
  await send(target, input); // New call, same model.
  assert.equal(bodies.length, 3);
  assert.equal(JSON.parse(bodies[2]).reasoning_effort, 'none');
  assert.equal(bodies[2], bodies[1]);
  const expected = estimateTokens(bodies[2], input.max_tokens);
  assert.equal(usedThisMonth(db, Date.now()), 2 * expected);
  assert.equal(limitsFor(db)[0].used, 2 * expected);
  const limited = meteredConverse(db, base, {
    ...ctx,
    beforeSend: () => ({ monthlyTokens: 3 * expected - 1 }),
  });
  await assert.rejects(limited(target, input), /month's limit/);
  assert.equal(bodies.length, 3);
});

test('no retry when access changed before it, or when the refusal reported usage', async (t) => {
  const { db } = fixture(t);
  let sent = 0;
  let checked = 0;
  const revoked = meteredConverse(
    db,
    async () => {
      sent++;
      throw needsOff();
    },
    {
      ...ctx,
      beforeSend: () => {
        if (++checked === 2) throw new HttpError(403, 'Access changed.');
        return ctx.beforeSend();
      },
    },
  );
  await assert.rejects(revoked(config, request()), { status: 403 });
  assert.equal(sent, 1);

  sent = 0;
  const reported = meteredConverse(
    db,
    async () => {
      sent++;
      throw needsOff(usage);
    },
    ctx,
  );
  await assert.rejects(reported(config, request()), { kind: 'model' });
  assert.equal(sent, 1);
  assert.equal(usedThisMonth(db, Date.now()), 42);
});

test('Stop releases a turn waiting in the platform queue at once, with nothing reserved or sent', async (t) => {
  const { db } = fixture(t);
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let sent = 0;
  const send = meteredConverse(
    db,
    async () => {
      sent++;
      await held;
      return reply;
    },
    ctx,
  );
  const first = send(config, request());
  await turn();
  const controller = new AbortController();
  const waiting = send(config, { ...request(), signal: controller.signal });
  await turn();
  const started = Date.now();
  controller.abort();
  await assert.rejects(waiting, (error) => error instanceof AiFailure && error.kind === 'cancelled');
  assert.ok(Date.now() - started < 1000);
  assert.equal(sent, 1);
  assert.equal(db.prepare('SELECT count(*) FROM assistant_budget').pluck().get(), 1);
  release();
  await first;
  // The queue still serves the next caller after the stopped one left it.
  assert.deepEqual(await send(config, request()), reply);
  assert.equal(sent, 2);
});
