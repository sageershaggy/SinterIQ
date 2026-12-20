import { generate } from '../server/ai';
import { guardGeneration, installLimits } from '../server/limits';
import { searchGooglePlaces } from '../server/google-places';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase, now } from '../server/database';
import { routeForDispatch, resolveProjectAi } from '../server/ai-task-config';
import { AiUnavailable, guardDispatch, jobToken } from '../server/ai-dispatch';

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
