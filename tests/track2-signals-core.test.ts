import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { installSignalPullsSchema } from '../server/signal-pulls-schema';
import { installSignalsSchema } from '../server/signals-schema';
import { upwork } from '../server/signal-sources/upwork';
import {
  defaultUpworkFilters,
  upworkWinabilityScore,
  type UpworkJobMetadata,
} from '../shared/upwork';
import boards from './fixtures/signal-sources/job-boards.json';

const password = 'Disposable-track2-core-2026';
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

test('upworkWinabilityScore ranks fresh low-competition verified jobs high and stale crowded jobs low', () => {
  const now = Date.parse('2026-12-07T12:00:00.000Z');
  const strong: UpworkJobMetadata = {
    job_id: '~strong',
    job_type: 'FIXED',
    budget: 2000,
    hourly_min: null,
    hourly_max: null,
    currency: 'USD',
    experience_level: 'EXPERT',
    duration: '1 to 3 months',
    skills: ['TypeScript'],
    proposals_count: 3,
    client_country: 'United States',
    client_payment_verified: true,
    client_total_spent: 15000,
    client_total_hires: 8,
    client_rating: 4.9,
  };
  const weak: UpworkJobMetadata = {
    job_id: '~weak',
    job_type: 'FIXED',
    budget: 100,
    hourly_min: null,
    hourly_max: null,
    currency: 'USD',
    experience_level: 'ENTRY',
    duration: 'Less than 1 month',
    skills: [],
    proposals_count: 45,
    client_country: 'Unknown',
    client_payment_verified: false,
    client_total_spent: 0,
    client_total_hires: 0,
    client_rating: null,
  };

  const highScore = upworkWinabilityScore(
    strong,
    '2026-12-07T11:15:00.000Z',
    '2026-12-07T11:20:00.000Z',
    now,
  );
  const lowScore = upworkWinabilityScore(
    weak,
    '2026-12-05T10:00:00.000Z',
    '2026-12-05T10:05:00.000Z',
    now,
  );

  assert.ok(highScore >= 85, `Expected high score >= 85, got ${highScore}`);
  assert.ok(lowScore <= 25, `Expected low score <= 25, got ${lowScore}`);
});

test('schema migrations upgrade pre-rss signals and signal_queries tables preserving rows and adding feed_url', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-migrate-'));
  const db = new Database(path.join(dir, 'test.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY);
    CREATE TABLE leads (id INTEGER PRIMARY KEY);
    CREATE TABLE accounts (id INTEGER PRIMARY KEY);
    INSERT INTO projects (id) VALUES (1);
    CREATE TABLE signals (
      id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('linkedin','upwork','indeed','hn','greenhouse','lever','ashby','web','other')),
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      posted_at TEXT,
      captured_at TEXT NOT NULL,
      text TEXT NOT NULL CHECK (length(text) <= 20000),
      company_name TEXT NOT NULL,
      company_website TEXT NOT NULL,
      matched_category TEXT,
      quote TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','ACCEPTED','DISMISSED')),
      lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
      created_by TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '',
      workflow_status TEXT NOT NULL DEFAULT 'NEW'
        CHECK (workflow_status IN ('NEW','SHORTLISTED','PROPOSAL_SENT','INTERVIEWING','WON','DISMISSED')),
      assigned_to INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      proposal_draft TEXT NOT NULL DEFAULT '',
      UNIQUE(project_id, url)
    );
    INSERT INTO signals (project_id,source,url,title,captured_at,text,company_name,company_website,quote,created_by)
      VALUES (1,'hn','https://news.ycombinator.com/item?id=1','Old HN','2026-12-01T00:00:00Z','Need help','Acme','','Need help','Admin');

    CREATE TABLE signal_queries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('hn','greenhouse','lever','ashby','web','upwork')),
      query TEXT NOT NULL,
      board_token TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
      interval_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (interval_minutes >= 15 AND interval_minutes <= 1440),
      filters_json TEXT NOT NULL DEFAULT '{}',
      last_run_at TEXT,
      last_error TEXT
    );
    INSERT INTO signal_queries (project_id,source,query,board_token,enabled,interval_minutes,filters_json)
      VALUES (1,'hn','react','',1,1440,'{}');
  `);

  installSignalsSchema(db);
  installSignalPullsSchema(db);

  db.prepare(
    `INSERT INTO signals (project_id,source,url,title,captured_at,text,company_name,company_website,quote,created_by)
     VALUES (1,'rss','https://feeds.example/post/1','RSS Job','2026-12-07T00:00:00Z','We need an agency','Beta','','We need an agency','Automated source')`,
  ).run();
  db.prepare(
    `INSERT INTO signal_queries (project_id,source,query,board_token,feed_url,enabled,interval_minutes,filters_json)
     VALUES (1,'rss','agency','','https://feeds.example/rss.xml',1,60,'{}')`,
  ).run();

  const signalSources = db.prepare('SELECT source FROM signals ORDER BY id').pluck().all();
  assert.deepEqual(signalSources, ['hn', 'rss']);

  const queryRows = db
    .prepare('SELECT source, query, feed_url, interval_minutes FROM signal_queries ORDER BY id')
    .all();
  assert.deepEqual(queryRows, [
    { source: 'hn', query: 'react', feed_url: '', interval_minutes: 1440 },
    {
      source: 'rss',
      query: 'agency',
      feed_url: 'https://feeds.example/rss.xml',
      interval_minutes: 60,
    },
  ]);
});

test('upwork connector enforces max_proposals client filter', async () => {
  const response = {
    data: {
      marketplaceJobPostingsSearch: {
        edges: [
          {
            node: {
              id: '2001',
              ciphertext: '~lowcomp',
              title: 'Fresh AI workflow project',
              description: 'Need an AI automation team for CRM.',
              publishedDateTime: '2026-12-07T10:00:00Z',
              totalApplicants: 8,
              amount: { rawValue: '2500', currency: 'USD' },
              client: { verificationStatus: 'VERIFIED', totalSpent: { rawValue: '10000' } },
            },
          },
          {
            node: {
              id: '2002',
              ciphertext: '~crowded',
              title: 'Crowded AI project',
              description: 'Need an AI automation team for CRM.',
              publishedDateTime: '2026-12-07T10:00:00Z',
              totalApplicants: 15,
              amount: { rawValue: '2500', currency: 'USD' },
              client: { verificationStatus: 'VERIFIED', totalSpent: { rawValue: '10000' } },
            },
          },
        ],
      },
    },
  };

  const posts = await upwork(
    {
      id: 1,
      project_id: 1,
      source: 'upwork',
      query: 'AI automation',
      board_token: '',
      feed_url: '',
      enabled: true,
      interval_minutes: 30,
      filters: { ...defaultUpworkFilters, max_proposals: 10 },
      last_run_at: null,
      last_error: null,
    },
    {
      fetchJson: async () => assert.fail('Unexpected fetchJson'),
      webSearch: async () => assert.fail('Unexpected webSearch'),
      upworkGraphql: async () => ({
        accessToken: 'tok',
        graphql: async () => response,
      }),
    },
  );

  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'https://www.upwork.com/jobs/~lowcomp');
});

test('signal-pulls allows 60m and 360m intervals for non-Upwork queries, rejects <60m, and respects per-query cadence', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-intervals-'));
  const calls: string[] = [];
  const app = createApp({
    dataDir,
    runJobs: false,
    fetchJson: async (url) => {
      calls.push(url);
      return url.includes('greenhouse') ? boards.greenhouse : boards.lever;
    },
    generate: async () => ({
      company_name: 'Acme',
      matched_category: 'CRM integration',
      quote: 'Configure our CRM.',
    }),
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Admin',
    username: 'track2-admin',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const proj = await admin('post', '/projects').send({ name: 'Intervals Project' });
  assert.equal(proj.status, 201);
  const basePath = `/projects/${proj.body.id}/signals/queries`;

  // Reject < 60m for non-Upwork
  const tooFast = await admin('post', basePath).send({
    source: 'greenhouse',
    board_token: 'acme',
    interval_minutes: 30,
  });
  assert.equal(tooFast.status, 400, tooFast.text);

  // Accept 60m and 360m for non-Upwork
  const hourly = await admin('post', basePath).send({
    source: 'greenhouse',
    board_token: 'acme',
    interval_minutes: 60,
  });
  assert.equal(hourly.status, 201, hourly.text);
  assert.equal(hourly.body.query.interval_minutes, 60);

  const sixHour = await admin('post', basePath).send({
    source: 'lever',
    board_token: 'acme',
    interval_minutes: 360,
  });
  assert.equal(sixHour.status, 201, sixHour.text);
  assert.equal(sixHour.body.query.interval_minutes, 360);

  // T0: both run
  await app.signalPulls.runDuePulls(new Date('2026-12-07T06:00:00.000Z'));
  assert.equal(calls.length, 2);

  // T0 + 59m: neither due
  await app.signalPulls.runDuePulls(new Date('2026-12-07T06:59:00.000Z'));
  assert.equal(calls.length, 2);

  // T0 + 60m: only hourly (greenhouse) runs
  await app.signalPulls.runDuePulls(new Date('2026-12-07T07:00:00.000Z'));
  assert.equal(calls.length, 3);
  assert.match(calls[2], /greenhouse/);

  // T0 + 6h: both hourly and 6-hour run
  await app.signalPulls.runDuePulls(new Date('2026-12-07T12:00:00.000Z'));
  assert.equal(calls.length, 5);
});
