import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { hn } from '../server/signal-sources/hn';
import { ashby, greenhouse, lever } from '../server/signal-sources/job-boards';
import type { FetchJson, SourceQuery } from '../server/signal-sources/types';
import { web } from '../server/signal-sources/web';
import { searchCitations } from '../server/web-search';
import hnData from './fixtures/signal-sources/hn.json';
import boards from './fixtures/signal-sources/job-boards.json';
import webData from './fixtures/signal-sources/web.json';

const baseQuery = {
  id: 1,
  project_id: 2,
  query: 'CRM integration',
  board_token: 'acme',
  enabled: true,
  last_run_at: null,
  last_error: null,
};
const webSearch = async () => searchCitations(webData);
const noFetch = async (): Promise<never> => assert.fail('Unexpected network request');

test('HN gets latest hiring story and only matching top-level comments', async () => {
  const urls: string[] = [];
  const posts = await hn(
    { ...baseQuery, source: 'hn' },
    {
      webSearch,
      fetchJson: async (url) => {
        urls.push(url);
        return urls.length === 1 ? hnData.results : hnData.story;
      },
    },
  );
  assert.equal(new URL(urls[0]).searchParams.get('tags'), 'story');
  assert.equal(urls[1], 'https://hn.algolia.com/api/v1/items/11');
  assert.deepEqual(posts, [
    {
      source: 'hn',
      url: 'https://news.ycombinator.com/item?id=12',
      title: 'Hacker News hiring post',
      text: 'Acme needs CRM integration.',
      posted_at: '2026-12-01',
      company_hint: '',
    },
  ]);
});

test('each public job board maps only the fields needed for a signal', async (t) => {
  const sources = [
    [
      'greenhouse',
      greenhouse,
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
      'https://boards.greenhouse.io/acme/jobs/1',
      'Configure our CRM. Email sales@example.com.',
      'Acme',
    ],
    [
      'lever',
      lever,
      'https://api.lever.co/v0/postings/acme?mode=json',
      'https://jobs.lever.co/acme/2',
      'Configure our CRM.\nRequirements: CRM experience',
      '',
    ],
    [
      'ashby',
      ashby,
      'https://api.ashbyhq.com/posting-api/job-board/acme',
      'https://jobs.ashbyhq.com/acme/3',
      'Configure our CRM.',
      '',
    ],
  ] as const;
  for (const [source, connect, address, url, text, company_hint] of sources) {
    await t.test(source, async () => {
      const posts = await connect(
        { ...baseQuery, source },
        {
          webSearch,
          fetchJson: async (requested) => {
            assert.equal(requested, address);
            return boards[source];
          },
        },
      );
      assert.deepEqual(posts, [
        {
          source,
          url,
          title: 'CRM integration partner',
          text,
          company_hint,
          posted_at: '2026-12-01',
        },
      ]);
    });
  }
});

test('web searches for the configured category and consumes citation metadata alone', async () => {
  const posts = await web(
    { ...baseQuery, source: 'web' },
    {
      fetchJson: noFetch,
      webSearch: async ({ query }) => {
        assert.equal(query, 'hiring CRM integration');
        return webSearch();
      },
    },
  );
  assert.deepEqual(posts, [
    {
      source: 'web',
      url: 'https://acme.com/careers',
      title: 'Acme is hiring a CRM integration partner',
      text: 'Acme is hiring a CRM integration partner',
      company_hint: '',
      posted_at: null,
    },
  ]);
});

const password = 'Disposable-sources-user-2026';
type Agent = ReturnType<typeof request.agent>;
function call(
  agent: Agent,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  csrf: string,
) {
  return agent[method]('/api' + url)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', csrf);
}

async function fixture(t: TestContext, fetchJson: FetchJson = noFetch) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-signal-pulls-'));
  const inputs: unknown[] = [];
  const app = createApp({
    dataDir,
    runJobs: false,
    fetchJson,
    webSearch,
    generate: async (_config, _system, input) => {
      inputs.push(input);
      return {
        company_name: 'Acme',
        matched_category: 'CRM integration',
        quote: 'Configure our CRM.',
      };
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Sources QA',
    username: 'sources-qa',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);
  async function project(name: string) {
    const created = await admin('post', '/projects').send({ name });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    app.db
      .prepare(
        `INSERT INTO training_versions
      (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,?,?,?)`,
      )
      .run(
        id,
        JSON.stringify({ rubric: { categories: [{ name: 'CRM integration' }] } }),
        new Date().toISOString(),
        'Sources QA',
      );
    app.db
      .prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?')
      .run(id);
    return { id, path: '/projects/' + id + '/signals/queries' };
  }
  return { ...app, admin, inputs, project, first: await project('Sources project') };
}

test('pulls are durable and daily, skip duplicates, redact inputs and isolate a failed source', async (t) => {
  const calls: string[] = [];
  const f = await fixture(t, async (url) => {
    calls.push(url);
    if (url.includes('lever.co')) throw new Error('PRIVATE_PROVIDER_ERROR');
    return boards.greenhouse;
  });
  const other = await f.project('Other sources project');
  for (const [project, source] of [
    [f.first, 'lever'],
    [f.first, 'greenhouse'],
    [other, 'greenhouse'],
  ] as const) {
    const response = await f.admin('post', project.path).send({ source, board_token: 'acme' });
    assert.equal(response.status, 201, response.text);
  }
  const manual = await f.admin('post', other.path.replace('/queries', '')).send({
    url: 'https://boards.greenhouse.io/acme/jobs/1',
    title: 'Already captured',
    text: 'Configure our CRM.',
  });
  assert.equal(manual.status, 201, manual.text);
  f.inputs.length = 0;
  const tick = new Date('2026-12-06T06:00:00.000Z');
  await Promise.all([f.signalPulls.runDuePulls(tick), f.signalPulls.runDuePulls(tick)]);
  await f.signalPulls.runDuePulls(new Date('2026-12-07T05:59:59.999Z'));
  assert.equal(calls.length, 3);
  assert.equal(f.inputs.length, 1);
  assert.doesNotMatch(JSON.stringify(f.inputs), /sales@example.com/);
  const saved = (await f.admin('get', f.first.path.replace('/queries', ''))).body.signals;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].source, 'greenhouse');
  assert.equal(saved[0].posted_at, '2026-12-01');
  assert.equal(saved[0].status, 'NEW');
  assert.equal(saved[0].lead_id, null);
  const { queries } = (await f.admin('get', f.first.path)).body;
  assert.ok(queries[0].last_error);
  assert.doesNotMatch(queries[0].last_error, /PRIVATE_PROVIDER_ERROR/);
  assert.equal(queries[1].last_error, null);
  assert.equal(queries[1].last_run_at, tick.toISOString());
  assert.equal((await f.admin('delete', f.first.path + '/' + queries[1].id)).status, 204);
  assert.equal(
    (await f.admin('post', f.first.path).send({ source: 'greenhouse', board_token: 'acme' }))
      .status,
    201,
  );
  await f.signalPulls.runDuePulls(tick);
  assert.equal(calls.length, 3);
  await f.signalPulls.runDuePulls(new Date('2026-12-07T06:00:00.000Z'));
  assert.equal(calls.length, 6);
  assert.equal(f.inputs.length, 1);
});

test('only project administrators can manage queries and project scope comes first', async (t) => {
  const f = await fixture(t);
  const other = await f.project('Other sources project');
  const researcher = request.agent(f.app);
  const user = await f
    .admin('post', '/users')
    .send({ name: 'Researcher', username: 'sources-researcher', password, role: 'researcher' });
  assert.equal(user.status, 201, user.text);
  const assignment = await f
    .admin('put', '/users/' + user.body.id + '/projects')
    .send({ project_ids: [f.first.id] });
  assert.equal(assignment.status, 200, assignment.text);
  const login = await call(researcher, 'post', '/auth/login', '').send({
    username: 'sources-researcher',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200, login.text);
  const data: Pick<SourceQuery, 'source' | 'query'> = { source: 'web', query: 'CRM integration' };
  assert.equal(
    (await call(researcher, 'post', f.first.path, login.body.csrf_token).send(data)).status,
    403,
  );
  assert.equal(
    (await call(researcher, 'post', other.path, login.body.csrf_token).send(data)).status,
    404,
  );
  assert.equal(
    (await f.admin('post', f.first.path).send({ ...data, query: 'Unpublished' })).status,
    400,
  );
  const created = await f.admin('post', f.first.path).send(data);
  assert.equal(created.status, 201, created.text);
  const queryId = '/' + created.body.query.id;
  assert.equal((await f.admin('patch', other.path + queryId).send({ enabled: false })).status, 404);
  const disabled = await f.admin('patch', f.first.path + queryId).send({ enabled: false });
  assert.equal(disabled.body.query.enabled, false);
});
