import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { installSignalPullsSchema } from '../server/signal-pulls-schema';
import { buildUpworkFilterVariables, upwork } from '../server/signal-sources/upwork';
import type { UpworkGraphqlRequest, UpworkTokenExchange } from '../server/upwork';

const password = 'Disposable-upwork-user-2026';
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

const sampleUpworkResponse = {
  data: {
    marketplaceJobPostingsSearch: {
      totalCount: 2,
      edges: [
        {
          node: {
            id: '1001',
            ciphertext: '~01abcdef123456',
            title: 'Need AI automation engineer for workflow pipelines',
            description:
              'We need an experienced team to build an AI automation workflow connecting our CRM and invoicing. Reach out on Upwork.',
            createdDateTime: '2026-12-07T08:00:00Z',
            publishedDateTime: '2026-12-07T08:05:00Z',
            experienceLevel: 'EXPERT',
            durationLabel: '3 to 6 months',
            totalApplicants: 8,
            amount: { rawValue: '4500', currency: 'USD' },
            skills: [{ name: 'AI Automation' }, { name: 'Node.js' }],
            client: {
              location: { country: 'United States' },
              verificationStatus: 'VERIFIED',
              totalSpent: { rawValue: '42000' },
              totalHires: 14,
              totalFeedback: 4.92,
            },
          },
        },
        {
          node: {
            id: '1002',
            ciphertext: '~01lowbudget999',
            title: 'Quick $50 script fix',
            description: 'Tiny unverified script task.',
            createdDateTime: '2026-12-07T07:00:00Z',
            experienceLevel: 'ENTRY',
            amount: { rawValue: '50', currency: 'USD' },
            skills: [{ name: 'Python' }],
            client: {
              location: { country: 'Unknown' },
              verificationStatus: 'UNVERIFIED',
              totalSpent: { rawValue: '0' },
              totalHires: 0,
            },
          },
        },
      ],
    },
  },
};

test('upwork connector builds GraphQL filter variables and applies client quality filters', async () => {
  const vars = buildUpworkFilterVariables('AI Automation', {
    job_type: 'FIXED',
    min_budget: 1000,
    payment_verified_only: true,
    min_client_spend: 5000,
    experience_level: 'EXPERT',
    max_results: 10,
  });
  assert.deepEqual(vars.marketPlaceJobFilter, {
    searchExpression_eq: 'AI Automation',
    pagination_eq: { first: 10, after: '0' },
    jobType_eq: 'FIXED',
    experienceLevel_eq: 'EXPERT',
    verifiedPaymentOnly_eq: true,
    budgetRange_eq: { rangeStart: 1000 },
  });

  const posts = await upwork(
    {
      id: 1,
      project_id: 1,
      source: 'upwork',
      query: 'AI Automation',
      board_token: '',
      enabled: true,
      interval_minutes: 15,
      filters: {
        job_type: 'FIXED',
        min_budget: 1000,
        min_hourly_rate: null,
        payment_verified_only: true,
        min_client_spend: 5000,
        experience_level: 'EXPERT',
        max_results: 10,
        max_proposals: null,
      },
      last_run_at: null,
      last_error: null,
    },
    {
      fetchJson: async () => assert.fail('Unexpected fetchJson'),
      webSearch: async () => assert.fail('Unexpected webSearch'),
      upworkGraphql: async () => ({
        accessToken: 'tok-test',
        graphql: async ({ accessToken }) => {
          assert.equal(accessToken, 'tok-test');
          return sampleUpworkResponse;
        },
      }),
    },
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'https://www.upwork.com/jobs/~01abcdef123456');
  assert.equal(posts[0].source, 'upwork');
  assert.equal(posts[0].posted_at, '2026-12-07');
  assert.equal(posts[0].metadata?.budget, 4500);
  assert.equal(posts[0].metadata?.client_payment_verified, true);
  assert.equal(posts[0].metadata?.client_total_spent, 42000);
  assert.deepEqual(posts[0].metadata?.skills, ['AI Automation', 'Node.js']);
});

async function fixture(
  t: TestContext,
  overrides: {
    upworkGraphql?: UpworkGraphqlRequest;
    upworkTokenExchange?: UpworkTokenExchange;
  } = {},
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-upwork-'));
  const app = createApp({
    dataDir,
    runJobs: false,
    upworkGraphql: overrides.upworkGraphql ?? (async () => sampleUpworkResponse),
    upworkTokenExchange:
      overrides.upworkTokenExchange ??
      (async ({ grant_type }) => ({
        access_token: grant_type === 'refresh_token' ? 'refreshed-access-tok' : 'oauth-access-tok',
        refresh_token: 'oauth-refresh-tok',
        expires_in: 3600,
      })),
    generate: async (_config, system) => {
      if (system.includes('Upwork proposal')) {
        return {
          proposal:
            'Hi there, we specialize in AI automation workflows connecting CRMs and invoicing systems. Based on your requirement, we can architect and ship this cleanly in milestones. Which CRM are you currently using?',
        };
      }
      return {
        company_name: '',
        matched_category: 'AI Automation',
        quote: 'We need an experienced team to build an AI automation workflow',
      };
    },
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Upwork Admin',
    username: 'upwork-admin',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const created = await admin('post', '/projects').send({
    name: 'Agency Services',
    description: 'AI automation and web engineering agency.',
  });
  assert.equal(created.status, 201, created.text);
  const projectId = created.body.id as number;
  app.db
    .prepare(
      `INSERT INTO training_versions
       (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,?,?,?)`,
    )
    .run(
      projectId,
      JSON.stringify({
        project: { name: 'Agency Services', description: 'AI & Web agency', website: '' },
        rubric: {
          summary: 'We deliver AI automation and custom React apps.',
          criteria: ['Needs workflow automation'],
          exclusions: [],
          questions: [],
          categories: [
            { name: 'AI Automation', description: 'Workflow automation & CRM integrations' },
            { name: 'Web Development', description: 'Custom React/TypeScript web apps' },
          ],
        },
        sources: [],
      }),
      new Date().toISOString(),
      'Upwork Admin',
    );
  app.db
    .prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?')
    .run(projectId);

  return { ...app, agent, admin, projectId, csrf: setup.body.csrf_token as string };
}

test('Upwork OAuth 2.0 encrypts credentials, connects, tests, syncs services, polls on configurable interval, and supports proposal workflow', async (t) => {
  let graphqlCalls = 0;
  let refreshed = false;
  const f = await fixture(t, {
    upworkGraphql: async ({ accessToken }) => {
      graphqlCalls++;
      assert.ok(accessToken);
      return sampleUpworkResponse;
    },
    upworkTokenExchange: async ({ grant_type, code }) => {
      if (grant_type === 'refresh_token') refreshed = true;
      if (grant_type === 'authorization_code') assert.equal(code, 'auth-code-123');
      return {
        access_token: grant_type === 'refresh_token' ? 'refreshed-tok' : 'initial-oauth-tok',
        refresh_token: 'refresh-tok-1',
        expires_in: 3600,
      };
    },
  });

  // 1. Save Client ID & Secret — encrypted at rest, never returned raw
  const saved = await f.admin('put', '/settings/upwork').send({
    client_id: 'upwork_client_987654321',
    client_secret: 'super_secret_upwork_value',
    default_interval_minutes: 15,
  });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.body.has_credentials, true);
  assert.equal(saved.body.client_id_preview, '••••4321');
  assert.equal(saved.body.default_interval_minutes, 15);
  assert.doesNotMatch(saved.text, /super_secret_upwork_value/);
  const rawDbSecret = f.db
    .prepare("SELECT value FROM settings WHERE key='upwork_client_secret'")
    .get() as { value: string };
  assert.ok(rawDbSecret.value && !rawDbSecret.value.includes('super_secret_upwork_value'));

  // 2. OAuth start -> callback
  const start = await f.admin('post', '/settings/upwork/oauth/start').send({});
  assert.equal(start.status, 200, start.text);
  const authUrl = new URL(start.body.authorize_url);
  assert.equal(authUrl.origin, 'https://www.upwork.com');
  const state = authUrl.searchParams.get('state');
  assert.ok(state);

  const cb = await f.agent
    .get('/api/integrations/upwork/callback')
    .query({ code: 'auth-code-123', state });
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.location, '/#settings?section=upwork');

  // Replaying state fails
  const replay = await f.agent
    .get('/api/integrations/upwork/callback')
    .query({ code: 'auth-code-123', state });
  assert.equal(replay.status, 400);

  // 3. Test connection
  const tested = await f.admin('post', '/settings/upwork/test').send({});
  assert.equal(tested.status, 200, tested.text);
  assert.equal(tested.body.connected, true);
  assert.equal(tested.body.status?.ok, true);

  // 4. Sync Upwork queries from published Service categories
  const synced = await f
    .admin('post', `/projects/${f.projectId}/signals/upwork/sync-services`)
    .send({
      interval_minutes: 15,
      filters: { payment_verified_only: true, min_budget: 1000 },
    });
  assert.equal(synced.status, 201, synced.text);
  assert.equal(synced.body.created, 2);
  assert.equal(synced.body.queries.length, 2);
  assert.equal(synced.body.queries[0].interval_minutes, 15);
  assert.equal(synced.body.queries[0].filters.payment_verified_only, true);

  // Re-sync creates 0 duplicates
  const resync = await f
    .admin('post', `/projects/${f.projectId}/signals/upwork/sync-services`)
    .send({});
  assert.equal(resync.status, 200);
  assert.equal(resync.body.created, 0);

  // 5. Polling honors configured 15-minute interval (not locked to 24h)
  graphqlCalls = 0;
  await f.admin('put', '/settings/ai-tasks').send({
    revision: 1,
    tasks: { screening: 'quick', qualification: 'judge', writing: 'writer', dna: 'reader', assistant: 'dialogue' },
  }).expect(200);
  const t0 = new Date('2026-12-07T10:00:00.000Z');
  await f.signalPulls.runDuePulls(t0);
  assert.equal(graphqlCalls, 2);

  // 10 minutes later -> not due yet
  await f.signalPulls.runDuePulls(new Date('2026-12-07T10:10:00.000Z'));
  assert.equal(graphqlCalls, 2);

  // Force token expiry to verify automatic refresh on next due pull (15 minutes later)
  f.db
    .prepare("UPDATE settings SET value=? WHERE key='upwork_token_expires_at'")
    .run(new Date(Date.now() - 60_000).toISOString());
  await f.signalPulls.runDuePulls(new Date('2026-12-07T10:15:00.000Z'));
  assert.equal(graphqlCalls, 4);
  assert.equal(refreshed, true);

  // 6. Inspect pulled Upwork signal & run Proposal workflow
  const ctx = await f.admin('get', `/projects/${f.projectId}/signals/context`);
  assert.equal(ctx.status, 200, ctx.text);
  assert.equal(ctx.body.upwork_connected, true);
  const list = await f.admin('get', `/projects/${f.projectId}/signals?source=upwork`);
  assert.equal(list.status, 200, list.text);
  assert.equal(list.body.signals.length, 1);
  const sig = list.body.signals[0];
  assert.equal(sig.source, 'upwork');
  assert.equal(sig.matched_category, 'AI Automation');
  assert.equal(sig.metadata.budget, 4500);
  assert.equal(sig.metadata.client_payment_verified, true);
  assert.equal(sig.workflow_status, 'NEW');

  // Generate AI proposal draft -> auto-moves to SHORTLISTED
  const drafted = await f
    .admin('post', `/projects/${f.projectId}/signals/${sig.id}/proposal`)
    .send({});
  assert.equal(drafted.status, 200, drafted.text);
  assert.equal(drafted.body.signal.workflow_status, 'SHORTLISTED');
  assert.match(drafted.body.signal.proposal_draft, /AI automation/i);
  assert.deepEqual(
    f.db.prepare('SELECT DISTINCT task, model FROM ai_usage_events ORDER BY task').all(),
    [{ task: 'screening', model: 'quick' }, { task: 'writing', model: 'writer' }],
  );

  // Assign to project admin & advance stage to PROPOSAL_SENT
  const adminId = ctx.body.members[0].id as number;
  const updated = await f
    .admin('patch', `/projects/${f.projectId}/signals/${sig.id}/workflow`)
    .send({ workflow_status: 'PROPOSAL_SENT', assigned_to: adminId });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.body.signal.workflow_status, 'PROPOSAL_SENT');
  assert.equal(updated.body.signal.assigned_to, adminId);

  // Manual "Pull now" endpoint works
  const queryId = synced.body.queries[0].id as number;
  const manualRun = await f
    .admin('post', `/projects/${f.projectId}/signals/queries/${queryId}/run`)
    .send({});
  assert.equal(manualRun.status, 200, manualRun.text);
  assert.equal(manualRun.body.created, 0); // already deduplicated by URL

  // 7. Researcher access control: 403 on Upwork settings, 404 on unassigned project
  const createdUser = await f.admin('post', '/users').send({
    name: 'Other Researcher',
    username: 'upwork-researcher',
    password,
    role: 'researcher',
  });
  assert.equal(createdUser.status, 201);
  const researcher = request.agent(f.app);
  const login = await call(researcher, 'post', '/auth/login', '').send({
    username: 'upwork-researcher',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200);
  assert.equal(
    (await call(researcher, 'get', '/settings/upwork', login.body.csrf_token)).status,
    403,
  );
  assert.equal(
    (
      await call(
        researcher,
        'patch',
        `/projects/${f.projectId}/signals/${sig.id}/workflow`,
        login.body.csrf_token,
      ).send({ workflow_status: 'WON' })
    ).status,
    404,
  );
  // Assigning an unassigned researcher is refused with 400
  const badAssign = await f
    .admin('patch', `/projects/${f.projectId}/signals/${sig.id}/workflow`)
    .send({ assigned_to: createdUser.body.id });
  assert.equal(badAssign.status, 400);
});

test('installSignalPullsSchema safely migrates legacy signal_queries table to allow upwork', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-migrate-upwork-'));
  const db = new Database(path.join(dir, 'test.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY);
    INSERT INTO projects (id) VALUES (1);
    CREATE TABLE signal_queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('hn','greenhouse','lever','ashby','web')),
      query TEXT NOT NULL,
      board_token TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
      last_run_at TEXT,
      last_error TEXT
    );
    INSERT INTO signal_queries (project_id,source,query,board_token,enabled) VALUES (1,'hn','react','',1);
  `);

  installSignalPullsSchema(db);
  db.prepare(
    `INSERT INTO signal_queries (project_id,source,query,board_token,enabled,interval_minutes,filters_json)
     VALUES (1,'upwork','AI Automation','',1,30,'{}')`,
  ).run();
  const rows = db.prepare('SELECT source, query, interval_minutes FROM signal_queries ORDER BY id').all();
  assert.deepEqual(rows, [
    { source: 'hn', query: 'react', interval_minutes: 1440 },
    { source: 'upwork', query: 'AI Automation', interval_minutes: 30 },
  ]);
});
