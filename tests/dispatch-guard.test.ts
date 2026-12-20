import { generate } from '../server/ai';
import { guardGeneration, installLimits } from '../server/limits';
import { searchGooglePlaces } from '../server/google-places';
import { test, type TestContext } from 'node:test';
import dns from 'node:dns/promises';
import https from 'node:https';
import { publicRequest } from '../server/network';
import { budgetedQualification } from '../server/qualification-limits';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, now } from '../server/database';
import { routeForDispatch, resolveProjectAi } from '../server/ai-task-config';
import { AiUnavailable, guardDispatch, jobToken } from '../server/ai-dispatch';

function providerFixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-dispatch-'));
  const { db, secrets } = openDatabase(dir);
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ['IMT_FUNDING_MODE', 'IMT_INHOUSE_PROJECTS', 'LLM_API_KEY', 'LLM_MODEL',
      'GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES (1,'Test',?,?)").run(now(), now());
  process.env.IMT_FUNDING_MODE = 'strict';
  process.env.IMT_INHOUSE_PROJECTS = String(db.prepare('SELECT ai_uid FROM projects').pluck().get());
  process.env.LLM_API_KEY = 'workspace-test-credential';
  process.env.LLM_MODEL = 'gpt-6-sol';
  const route = (token = jobToken()) =>
    routeForDispatch(db, secrets, 'qualification', 1, 'qualification', token);
  return { db, route };
}

test('Gemini ignores the environment base URL override', async (t) => {
  const { route } = providerFixture(t);
  process.env.GEMINI_API_KEY = 'gemini-test-credential';
  process.env.GOOGLE_GEMINI_BASE_URL = 'https://override.example.org';
  const origins: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: Request | string | URL) => {
    origins.push(new URL(input instanceof Request ? input.url : input).origin);
    return Response.json({ candidates: [{ content: { parts: [{ text: '{"ok": true}' }] } }] });
  });
  const result = await generate(route().config, '', {}, { op: 'qualification' });
  assert.deepEqual(result.data, { ok: true });
  assert.deepEqual(origins, ['https://generativelanguage.googleapis.com']);
});

test('Unsafe provider model still settles qualification usage at the requested model', async (t) => {
  const { db, route } = providerFixture(t);
  const { config } = route();
  const billed: unknown[] = [];
  const call = budgetedQualification(db, 1, (c, system, input, options) =>
    generate(c, system, input, options, async (url) => ({
      url, status: 200, contentType: 'application/json',
      text: JSON.stringify({
        model: 'vendor/' + config.api_key,
        usage: { prompt_tokens: 23, completion_tokens: 9 },
        choices: [{ message: { content: '{}' } }],
      }),
    })),
  );
  await assert.rejects(call(config, '', {}, {
    op: 'qualification', onUsage: (usage) => billed.push(usage),
  }), { status: 400, message: 'Enter a valid model name.' });
  assert.deepEqual(billed, [{ model: 'gpt-6-sol', input_tokens: 23, output_tokens: 9 }]);
  assert.deepEqual(db.prepare('SELECT cost_micros FROM qualification_charges').pluck().all(), [136]);
  assert.equal(db.prepare('SELECT COUNT(*) FROM qualification_reservations').pluck().get(), 0);
});

test('Dispatch rechecks funding and cancellation after DNS on first attempts and retries', async (t) => {
  const { route } = providerFixture(t);
  const open = t.mock.method(https, 'request', () => { throw new Error('Unexpected socket'); });
  let duringLookup: () => void;
  const lookup = t.mock.method(dns, 'lookup', async () => {
    duringLookup();
    return [{ address: '8.8.8.8', family: 4 }];
  });
  for (const retry of [false, true]) {
    for (const change of ['funding', 'cancel', 'deadline']) {
      const token = jobToken(Date.now() + 60_000);
      const { config } = route(token);
      duringLookup = () => {
        if (change === 'funding') process.env.LLM_MODEL = 'replacement';
        if (change === 'cancel') token.cancel();
        if (change === 'deadline') token.deadline = Date.now() - 1;
      };
      let attempts = 0;
      const pending = generate(config, '', {}, { op: 'qualification' }, async (url, options) => {
        assert.equal(options?.signal, token.signal);
        assert.equal(options?.deadline, token.deadline);
        attempts++;
        if (retry && attempts === 1)
          return { url, status: 400, text: 'response_format', contentType: 'text/plain' };
        return publicRequest(url, options);
      });
      const code = change === 'funding' ? 'settings_changed' : change === 'cancel' ? 'cancelled' : 'timeout';
      await assert.rejects(pending, (e) => e instanceof AiUnavailable && e.code === code);
      assert.equal(attempts, retry ? 2 : 1);
      process.env.LLM_MODEL = 'gpt-6-sol';
    }
  }
  assert.equal(lookup.mock.callCount(), 6);
  assert.equal(open.mock.callCount(), 0);
});

test('retry and queued attempts recheck grant, identity, suspension and job deadline', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-guard-'));
  const { db, secrets } = openDatabase(dir);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.IMT_FUNDING_MODE = 'strict';
  process.env.LLM_API_KEY = 'workspace-only-secret';
  const insert = db.prepare('INSERT INTO projects(id,name,created_at,updated_at) VALUES (1,?,?,?)');
  insert.run('Test', now(), now());
  const grant = () =>
    (process.env.IMT_INHOUSE_PROJECTS = String(
      db.prepare('SELECT ai_uid FROM projects').pluck().get(),
    ));
  grant();
  const route = routeForDispatch(db, secrets, 'qualification', 1, 'qualification');
  assert.equal(route.kind, 'api');
  const sent: string[] = [];
  const response = (status: number, text: string) => ({
    url: 'https://example.org',
    contentType: 'application/json',
    status,
    text,
  });
  const http: string[] = [];
  await assert.rejects(
    generate(route.config, '', {}, { op: 'qualification' }, async (_, o) => {
      http.push(o!.headers!.Authorization);
      delete process.env.IMT_INHOUSE_PROJECTS;
      return response(400, 'response_format');
    }),
    AiUnavailable,
  );
  assert.deepEqual(http, ['Bearer workspace-only-secret']);
  grant();
  const result = await generate(route.config, '', {}, { op: 'qualification' }, async () =>
    response(
      200,
      JSON.stringify({
        model: 'actual-model',
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: {
          prompt_tokens: 23,
          completion_tokens: 9,
          prompt_tokens_details: { cached_tokens: 3 },
          completion_tokens_details: { reasoning_tokens: 6 },
        },
      }),
    ),
  );
  assert.deepEqual(result, {
    data: { ok: true },
    model: 'actual-model',
    usage: { input: 23, output: 9, cache_read: 3, thinking: 6 },
  });
  const pages: string[] = [];
  await assert.rejects(
    searchGooglePlaces(
      {
        dispatch: route.ctx,
        apiKey: 'fake-places',
        query: 'test',
        location: 'Paris',
        maxResults: 60,
      },
      async (_, o) => {
        pages.push(o!.headers!['X-Goog-Api-Key']);
        delete process.env.IMT_INHOUSE_PROJECTS;
        return response(200, JSON.stringify({ places: [], nextPageToken: 'more' }));
      },
    ),
    AiUnavailable,
  );
  assert.deepEqual(pages, ['fake-places']);
  grant();
  installLimits(db, { ai_tokens_month: 1000 });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const send = guardGeneration(db, async (c) => {
    calls.push(c.api_key);
    await held;
  });
  const first = send(route.config, '', {}, { op: 'qualification' });
  await Promise.resolve();
  const waiting = send(route.config, '', {}, { op: 'qualification' });
  delete process.env.IMT_INHOUSE_PROJECTS;
  release();
  await first;
  await assert.rejects(waiting, AiUnavailable);
  assert.deepEqual(calls, ['workspace-only-secret']);
  grant();
  const attempt = () => {
    guardDispatch(db, route.ctx);
    sent.push(route.config.api_key);
  };
  attempt();
  delete process.env.IMT_INHOUSE_PROJECTS;
  assert.throws(attempt, AiUnavailable);
  grant();
  const queued = Promise.resolve().then(attempt);
  delete process.env.IMT_INHOUSE_PROJECTS;
  await assert.rejects(queued, AiUnavailable);
  grant();
  process.env.IMT_AI_SUSPENDED = '1';
  assert.throws(attempt, AiUnavailable);
  delete process.env.IMT_AI_SUSPENDED;
  assert.throws(
    () => guardDispatch(db, { ...route.ctx, jobToken: jobToken(Date.now() - 1) }),
    AiUnavailable,
  );
  db.exec('DELETE FROM projects WHERE id=1');
  insert.run('Replacement', now(), now());
  grant();
  assert.throws(attempt, AiUnavailable);
  assert.deepEqual(sent, ['workspace-only-secret']);
  assert.equal(resolveProjectAi(db, secrets, 'qualification', null, 'qualification').ok, false);
});
