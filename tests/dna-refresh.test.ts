import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { z } from 'zod';
import { createApp, getProject } from '../server/app';
import { bindConfig, contextOf, dispatchContext, fundingOf, type JobToken } from '../server/ai-dispatch';
import { openDatabase, type DB } from '../server/database';
import { installDnaRefreshSchema } from '../server/dna-refresh-schema';
import {
  createDnaRefresh,
  DNA_REFRESH_ACTOR,
  getDnaSettings,
  getDnaRefreshUsage,
  isWithinDubaiWindow,
  saveSnapshot,
  setDnaSettings,
} from '../server/dna-refresh';
import { salesGuard } from '../server/roles';
import { HttpError } from '../server/validation';
import type { AiConfig, Generate } from '../server/ai';
import { resolveProjectAi } from '../server/ai-task-config';
import type { RobotsRequestFn } from '../server/dna-sources';
import type { fetchWebsite, WebsitePage } from '../server/network';
import type { User } from '../shared/types';
import { DNA_REFRESH_ASSUMPTIONS, DNA_REFRESH_DEFAULTS } from '../shared/dna-refresh';

/** 2026-12-13T19:00:00.000Z = 23:00 Asia/Dubai (inside 22:00-06:00 off-peak window). */
const DUBAI_23_00 = Date.parse('2026-12-13T19:00:00.000Z');
/** 2026-12-13T10:00:00.000Z = 14:00 Asia/Dubai (outside 22:00-06:00 off-peak window). */
const DUBAI_14_00 = Date.parse('2026-12-13T10:00:00.000Z');
/** 2026-12-14T01:00:00.000Z = 05:00 Asia/Dubai (inside 22:00-06:00 off-peak window). */
const DUBAI_05_00 = Date.parse('2026-12-14T01:00:00.000Z');
/** 2026-12-14T02:00:00.000Z = 06:00 Asia/Dubai (window end is exclusive -> outside). */
const DUBAI_06_00 = Date.parse('2026-12-14T02:00:00.000Z');

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const configuredAi: AiConfig = {
  provider: 'gemini',
  preset: 'gemini',
  model: 'gemini-2.5-flash',
  base_url: 'https://api.openai.com/v1',
  api_key: 'test-offline-key',
  source: 'database',
};

interface HarnessOptions {
  generate?: Generate;
  fetchPage?: typeof fetchWebsite;
  fetchText?: (url: string) => Promise<string>;
  robotsRequest?: RobotsRequestFn;
  aiConfig?: (id: number, token?: JobToken) => AiConfig | null;
  clock?: () => number;
}

function createHarness(t: TestContext, opts: HarnessOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-refresh-'));
  const { db, secrets } = openDatabase(dir);
  db.prepare("INSERT INTO settings(key,value) VALUES('api_key',?)").run(secrets.encrypt('test-offline-key'));
  installDnaRefreshSchema(db);
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stamp = new Date(DUBAI_23_00 - 40 * DAY_MS).toISOString();

  const insertAccount = (
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
  ): User => {
    const id = Number(
      db
        .prepare(
          'INSERT INTO accounts (username,name,password_hash,role,active,created_at) VALUES (?,?,?,?,1,?)',
        )
        .run(username, name, 'scrypt:v1:salt:hash', role, stamp).lastInsertRowid,
    );
    return { id, username, name, role };
  };

  const manager = insertAccount('mgr', 'Manager One', 'admin');
  const bda1 = insertAccount('bda1', 'BDA One', 'researcher');
  const bda2 = insertAccount('bda2', 'BDA Two', 'researcher');
  const sales1 = insertAccount('sales1', 'Sales One', 'sales');
  const sales2 = insertAccount('sales2', 'Sales Two', 'sales');
  const usersById = new Map<number, User>(
    [manager, bda1, bda2, sales1, sales2].map((u) => [u.id, u]),
  );

  const createProject = (name: string, published = true) => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO projects (name,description,website,revision,trained_revision,active_version,created_at,updated_at)
           VALUES (?,?,?,1,?,?,?,?)`,
        )
        .run(name, '', '', published ? 1 : null, published ? 1 : null, stamp, stamp).lastInsertRowid,
    );
    if (published) {
      db.prepare(
        `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
         VALUES (?,1,1,'{"rubric":{"summary":"Test","criteria":["A"],"exclusions":[],"questions":[]}}',?,?)`,
      ).run(id, stamp, manager.name);
    }
    return id;
  };

  const addMember = (projectId: number, userId: number) => {
    db.prepare(
      'INSERT OR IGNORE INTO project_members (project_id,account_id,assigned_by,assigned_at) VALUES (?,?,?,?)',
    ).run(projectId, userId, manager.name, stamp);
  };

  const projectA = createProject('Project Alpha', true);
  const projectB = createProject('Project Beta', true);
  addMember(projectA, bda1.id);
  addMember(projectA, sales1.id);
  addMember(projectB, bda2.id);
  addMember(projectB, sales2.id);

  const insertQualifiedLead = (params: {
    projectId?: number;
    name: string;
    website?: string;
    score?: number | null;
    archivedAt?: string | null;
    staleRevision?: boolean;
    staleTraining?: boolean;
    noRun?: boolean;
    stage?: string;
    assignedTo?: number | null;
    contactName?: string;
    contactEmail?: string;
    contactPhone?: string;
    runCreatedAt?: string;
  }) => {
    const projectId = params.projectId ?? projectA;
    const website = params.website ?? `https://${params.name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.com`;
    const runAt = params.runCreatedAt ?? stamp;
    const leadId = Number(
      db
        .prepare(
          `INSERT INTO leads (
             project_id,name,name_key,website,website_key,status,score,confidence,
             revision,qualified_revision,training_version,archived_at,assigned_to,
             contact_name,contact_email,contact_phone,created_at,updated_at
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          projectId,
          params.name,
          params.name.toLowerCase().replace(/[^a-z0-9]/g, ''),
          website,
          website ? new URL(website).hostname : '',
          params.score === null || params.score === undefined ? 'UNREVIEWED' : 'QUALIFIED',
          params.score === undefined ? 85 : params.score,
          90,
          params.staleRevision ? 2 : 1,
          1,
          params.staleTraining ? 99 : 1,
          params.archivedAt ?? null,
          params.assignedTo ?? null,
          params.contactName ?? '',
          params.contactEmail ?? '',
          params.contactPhone ?? '',
          stamp,
          stamp,
        ).lastInsertRowid,
    );
    if (!params.noRun) {
      const runId = Number(
        db
          .prepare(
            `INSERT INTO qualification_runs (
               project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
               provider,model,created_at,created_by,input_tokens,output_tokens
             ) VALUES (?,?,1,1,'{"decision":"QUALIFIED"}','[]','gemini','gemini-2.5-flash',?,?,100,50)`,
          )
          .run(projectId, leadId, runAt, manager.name).lastInsertRowid,
      );
      db.prepare('UPDATE leads SET latest_run_id=? WHERE id=?').run(runId, leadId);
    }
    if (params.stage) {
      db.prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW',?,?,?,?, 'person', '')`,
      ).run(projectId, leadId, params.stage, manager.id, manager.name, stamp);
    }
    return leadId;
  };

  let currentNow = DUBAI_23_00;
  const clock = opts.clock ?? (() => currentNow);

  const aiCalls: Array<{ system: string; input: unknown; temperature?: number }> = [];
  const defaultGenerate: Generate = async (_config, system, input, options) => {
    aiCalls.push({ system, input, temperature: options?.temperature });
    options?.onUsage?.({ input_tokens: 300, output_tokens: 100 });
    const candidates = (input as { candidates?: Array<{ id: string; text: string }> }).candidates ?? [];
    return {
      notes: candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 160) })),
      material: false,
    };
  };

  const pagesByUrl = new Map<string, WebsitePage>();
  const defaultFetchPage = async (url: string): Promise<WebsitePage> => {
    const page = pagesByUrl.get(url);
    if (!page) throw new Error('Page not found in fixture: ' + url);
    return page;
  };

  const dnaRefresh = createDnaRefresh({
    db,
    getProject,
    generate: opts.generate ?? defaultGenerate,
    resolveProjectAi: (id, token) => {
      if (!opts.aiConfig) return resolveProjectAi(db, secrets, 'dna', id, 'dna', token);
      const config = opts.aiConfig(id, token);
      if (!config) return { ok: false, reason: 'no_project_key', message: 'No fixture route.' };
      // Simulate the payer on the bound context while using only the offline API generator.
      const ctx = {
        ...(contextOf(config) ?? dispatchContext(db, id, 'dna')),
        funding: fundingOf(config),
        jobToken: token,
      };
      return {
        ok: true,
        route: {
          kind: 'api',
          config: bindConfig(config, ctx),
          funding: ctx.funding === 'project' ? 'project' : 'workspace',
          ctx,
          fingerprint: ctx.fingerprint,
          modelHint: config.model,
        },
      };
    },
    fetchPage: opts.fetchPage ?? defaultFetchPage,
    fetchText: opts.fetchText,
    robotsRequest: opts.robotsRequest,
    now: clock,
  });

  // Standalone Express harness with real salesGuard & error handler (no live startup wiring).
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const rawId = Number(req.header('x-test-user-id') || manager.id);
    const user = usersById.get(rawId);
    if (!user) return next(new HttpError(401, 'Not signed in.'));
    req.user = user;
    next();
  });
  app.use('/api/projects/:projectId', salesGuard);
  dnaRefresh.install(app);
  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError) {
      return void res.status(400).json({ error: error.issues.map((i) => i.message).join('; ') });
    }
    res.status(500).json({ error: 'Internal error.' });
  };
  app.use(errorHandler);

  const asUser = (user: User) => ({
    get: (url: string) => request(app).get('/api' + url).set('x-test-user-id', String(user.id)),
    post: (url: string, body?: object) =>
      request(app)
        .post('/api' + url)
        .set('x-test-user-id', String(user.id))
        .send(body ?? {}),
    put: (url: string, body?: object) =>
      request(app)
        .put('/api' + url)
        .set('x-test-user-id', String(user.id))
        .send(body ?? {}),
  });

  return {
    db,
    app,
    dnaRefresh,
    manager,
    bda1,
    bda2,
    sales1,
    sales2,
    projectA,
    projectB,
    createProject,
    addMember,
    insertQualifiedLead,
    pagesByUrl,
    aiCalls,
    asUser,
    setNow: (ms: number) => {
      currentNow = ms;
    },
  };
}

function seedCompletedRefresh(
  db: DB,
  projectId: number,
  leadId: number,
  finishedAt: string,
  opts: { status?: string; inputTokens?: number; outputTokens?: number; startedAt?: string } = {},
) {
  db.prepare(
    `INSERT INTO dna_refresh_runs (
       project_id,lead_id,trigger,band,status,pages_read,pages_changed,
       input_tokens,output_tokens,material,requalify_suggested,started_at,finished_at,created_by
     ) VALUES (?,?,'SCHEDULE','WEEKLY',?,1,0,?,?,0,0,?,?,?)`,
  ).run(
    projectId,
    leadId,
    opts.status ?? 'NO_CHANGE',
    opts.inputTokens ?? 0,
    opts.outputTokens ?? 0,
    opts.startedAt ?? finishedAt,
    finishedAt,
    DNA_REFRESH_ACTOR,
  );
}

for (const change of ['workspace to project', 'project to workspace', 'model', 'run funding', 'model after hold'] as const) {
  test(`DNA refresh skips a changed reservation before dispatch: ${change}`, async (t) => {
    let resolutions = 0;
    let token: JobToken | undefined;
    const h = createHarness(t, {
      aiConfig(id, job): AiConfig {
        resolutions++;
        token = job;
        return bindConfig(configuredAi, dispatchContext(h.db, id, 'dna', job));
      },
    });
    const { db, projectA } = h;
    const website = 'https://pumps.example.com';
    const lead = h.insertQualifiedLead({ name: 'Pumps', website });
    const content = 'We build industrial pumps for packaging lines. Our factory is in Germany. We supply automotive manufacturers.';
    const page = { url: website, content, truncated: false };
    saveSnapshot(db, projectA, lead, [{ page, category: 'home' }], new Date(DUBAI_23_00 - DAY_MS).toISOString());
    h.pagesByUrl.set(website, { ...page, content: content + ' We introduced a stainless cleanroom actuator series this week.' });

    const client = change === 'project to workspace';
    db.prepare('INSERT INTO project_ai_settings(project_id,source) VALUES (?,?)')
      .run(projectA, client ? 'project_key' : 'workspace_key');
    if (client) {
      setDnaSettings(db, { dna_daily_max: 1 }, h.manager.name);
      const prior = h.insertQualifiedLead({ name: 'Prior' });
      seedCompletedRefresh(db, projectA, prior, new Date(DUBAI_23_00).toISOString());
    }
    // Exercise both the pre-crawl guard and the dispatch guard after a workspace hold.
    const changes = {
      'workspace to project': "UPDATE project_ai_settings SET source='project_key' WHERE project_id=NEW.project_id",
      'project to workspace': "UPDATE project_ai_settings SET source='workspace_key' WHERE project_id=NEW.project_id",
      model: "INSERT OR REPLACE INTO settings(key,value) VALUES ('model','different-model')",
      'model after hold': "INSERT OR REPLACE INTO settings(key,value) VALUES ('model','different-model')",
      'run funding': "UPDATE dna_refresh_runs SET funding='project' WHERE project_id=NEW.project_id AND id=NEW.id",
    };
    db.exec(`
      CREATE TEMP TRIGGER switch_route AFTER ${change === 'model after hold'
        ? 'UPDATE OF reserved_tokens ON dna_refresh_runs WHEN NEW.reserved_tokens > 0'
        : 'INSERT ON dna_refresh_runs'}
      BEGIN ${changes[change]}; END;
      CREATE TEMP TABLE holds (tokens INTEGER);
      CREATE TEMP TRIGGER observe_hold AFTER UPDATE OF reserved_tokens ON dna_refresh_runs
      WHEN NEW.reserved_tokens > 0 BEGIN INSERT INTO holds VALUES (NEW.reserved_tokens); END;
    `);
    const res = await h.asUser(h.manager).post(`/projects/${projectA}/leads/${lead}/dna/refresh`);
    assert.equal(res.status, 202, res.text);
    await h.dnaRefresh.waitForBackground();
    assert.equal(resolutions, 1);
    assert.equal(token?.running(), false);
    assert.equal(h.aiCalls.length, 0);
    assert.deepEqual(
      db.prepare('SELECT status,skip_reason,reserved_tokens,funding FROM dna_refresh_runs WHERE project_id=? AND id=?')
        .get(projectA, res.body.run_id),
      {
        status: 'SKIPPED',
        skip_reason: "This project's AI settings changed. Confirm the job again.",
        reserved_tokens: 0,
        funding: client || change === 'run funding' ? 'project' : 'workspace',
      },
    );
    assert.equal(db.prepare('SELECT COUNT(*) FROM holds').pluck().get(), change === 'model after hold' ? 1 : 0);
  });
}

test('DNA funding continues with project and agy after hitting a workspace cap mid-batch', async (t) => {
  const configs = new Map<number, AiConfig>();
  const h = createHarness(t, { aiConfig: id => configs.get(id) ?? null });
  const agy = h.createProject('Granted fixture');
  configs.set(h.projectA, configuredAi);
  configs.set(h.projectB, { ...configuredAi, source: 'project' });
  configs.set(agy, bindConfig(configuredAi, { ...dispatchContext(h.db, agy, 'dna'), funding: 'agy' }));
  setDnaSettings(h.db, { dna_refresh_enabled: true, dna_batch: 3, dna_daily_max: 1 }, h.manager.name);
  for (const [i, projectId] of [h.projectA, h.projectA, h.projectB, agy].entries()) {
    const name = 'Plant' + i;
    h.insertQualifiedLead({ projectId, name, score: 95 - i });
    const url = 'https://plant' + i + '.example.com';
    h.pagesByUrl.set(url, { url, content: 'Our factory produces industrial pumps.', truncated: false });
  }
  const result = await h.dnaRefresh.runDue();
  assert.equal(result.checked, 3);
  assert.deepEqual(h.db.prepare('SELECT funding FROM dna_refresh_runs ORDER BY id').pluck().all(),
    ['workspace', 'project', 'agy']);
  assert.equal(getDnaRefreshUsage(h.db, getDnaSettings(h.db), DUBAI_23_00).today_refreshes, 1);
});

for (const [cap, ahead, funding] of [
  ['daily', 1, 'project'],
  ['monthly', 1, 'agy'],
  ['estimate', 1, 'project'],
  ['estimate', 3, 'project'],
] as const) {
  test(`DNA funding, batch 1, ${cap} cap, ${ahead} ahead of ${funding}`, async t => {
    const configs = new Map<number, AiConfig>();
    const h = createHarness(t, { aiConfig: id => configs.get(id) ?? null });
    configs.set(h.projectA, configuredAi);
    // Exercise the future payer through the fake generator only. P1 grants stay disabled.
    configs.set(h.projectB, bindConfig(configuredAi, {
      ...dispatchContext(h.db, h.projectB, 'dna'), funding,
    }));
    setDnaSettings(h.db, {
      dna_refresh_enabled: true, dna_batch: 1,
      dna_daily_max: cap === 'daily' ? 1 : 10,
      dna_monthly_token_cap: cap === 'monthly' ? 1000 : 1001,
    }, h.manager.name);
    const previous = h.insertQualifiedLead({ name: 'Previous' });
    seedCompletedRefresh(h.db, h.projectA, previous, new Date(DUBAI_23_00).toISOString(), { inputTokens: 1000 });
    h.insertQualifiedLead({ projectId: h.createProject('No route'), name: 'Unavailable', score: 100 });
    function changed(projectId: number, name: string, score: number) {
      const id = h.insertQualifiedLead({ projectId, name, score });
      const url = 'https://' + name.toLowerCase() + '.example.com';
      const content = 'We build industrial pumps for packaging lines. Our factory is in Germany. We supply automotive manufacturers.';
      const page = { url, content, truncated: false };
      saveSnapshot(h.db, projectId, id, [{ page, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());
      h.pagesByUrl.set(url, { ...page, content: content + ' We introduced a stainless cleanroom actuator series this week.' });
      return id;
    }
    for (let i = 0; i < ahead; i++) changed(h.projectA, 'Workspace' + i, 99 - i);
    const client = changed(h.projectB, 'Client', 85);
    if (cap !== 'estimate') assert.deepEqual(h.dnaRefresh.listDueLeads().map(r => r.id), [client]);
    const result = await h.dnaRefresh.runDue();
    assert.equal(result.checked, 1);
    assert.equal(h.aiCalls.length, 1);
    assert.deepEqual(h.db.prepare('SELECT funding,status FROM dna_refresh_runs WHERE project_id=? AND lead_id=?').get(h.projectB, client),
      { funding, status: 'CHANGED' });
    assert.equal(h.db.prepare("SELECT COUNT(*) FROM dna_refresh_runs WHERE status='SKIPPED'").pluck().get(),
      cap === 'estimate' ? ahead : 0);
    const usage = getDnaRefreshUsage(h.db, getDnaSettings(h.db), DUBAI_23_00);
    assert.equal(usage.today_refreshes, 1);
    assert.equal(usage.month_tokens, 1000);
  });
}

test('1. schema is idempotent, every new table has project_id and no rebuilt-table FKs, and project deletion removes rows cleanly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-del-'));
  const { app, db } = createApp({ dataDir: dir, runJobs: false });
  t.after(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Calling install twice is an idempotent no-op.
  installDnaRefreshSchema(db);
  installDnaRefreshSchema(db);

  const tables = ['company_page_snapshots', 'dna_refresh_runs', 'company_changes'];
  const forbiddenFkTargets = new Set(['call_logs', 'funnel_enrollments', 'signals', 'signal_queries']);
  for (const table of tables) {
    const cols = db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>;
    assert.ok(
      cols.some((c) => c.name === 'project_id'),
      `${table} must carry project_id`,
    );
    const fks = db.prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)').all(table) as Array<{
      parent: string;
    }>;
    for (const fk of fks) {
      assert.ok(!forbiddenFkTargets.has(fk.parent), `${table} must not FK to ${fk.parent}`);
    }
  }

  // Create admin and two projects through the app, seed all 3 new tables in both, delete Project 1.
  const agent = request.agent(app);
  const setup = await agent
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Delete Admin', username: 'del-admin', password: 'Disposable-dna-password-2026' });
  assert.equal(setup.status, 201, setup.text);
  const csrf = setup.body.csrf_token as string;
  const adminCall = (method: 'post' | 'delete', url: string, body?: object) =>
    agent[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf)
      .send(body ?? {});

  const p1Res = await adminCall('post', '/projects', { name: 'Doomed Project' });
  const p2Res = await adminCall('post', '/projects', { name: 'Kept Project' });
  assert.equal(p1Res.status, 201);
  assert.equal(p2Res.status, 201);
  const p1 = p1Res.body.id as number;
  const p2 = p2Res.body.id as number;

  const stamp = new Date(DUBAI_23_00).toISOString();
  for (const pid of [p1, p2]) {
    const leadId = Number(
      db
        .prepare(
          'INSERT INTO leads (project_id,name,name_key,website,created_at,updated_at) VALUES (?,?,?,?,?,?)',
        )
        .run(pid, 'Co ' + pid, 'co' + pid, `https://co${pid}.example.com`, stamp, stamp).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO company_page_snapshots (project_id,lead_id,url,category,sentence_hashes,content_hash,fetched_at)
       VALUES (?,?,?,'home','["abcdef0123456789"]','deadbeef',?)`,
    ).run(pid, leadId, `https://co${pid}.example.com`, stamp);
    const runId = Number(
      db
        .prepare(
          `INSERT INTO dna_refresh_runs (project_id,lead_id,trigger,band,status,started_at,finished_at,created_by)
           VALUES (?,?,'SCHEDULE','WEEKLY','CHANGED',?,?,?)`,
        )
        .run(pid, leadId, stamp, stamp, DNA_REFRESH_ACTOR).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO company_changes (project_id,lead_id,refresh_id,kind,text,quote,source_url,category,detected_at)
       VALUES (?,?,?,'PAGE','Added a new facility.','We added a new facility in Munich.','https://co.example.com','news',?)`,
    ).run(pid, leadId, runId, stamp);
  }

  const del = await adminCall('delete', `/projects/${p1}`, { confirm_name: 'Doomed Project' });
  assert.equal(del.status, 200, del.text);

  for (const table of tables) {
    const p1Count = (
      db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id=?`).get(p1) as { n: number }
    ).n;
    const p2Count = (
      db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id=?`).get(p2) as { n: number }
    ).n;
    assert.equal(p1Count, 0, `${table} rows for deleted project must be removed`);
    assert.equal(p2Count, 1, `${table} rows for kept project must survive`);
  }
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

test('2. owner decision defaults: disabled by default, 25/day, 2M tokens/month, 22-06 Dubai, no auto-requalify', async (t) => {
  const h = createHarness(t);
  const settings = getDnaSettings(h.db);
  assert.equal(settings.dna_refresh_enabled, false);
  assert.equal(settings.dna_daily_max, 25);
  assert.equal(settings.dna_monthly_token_cap, 2_000_000);
  assert.equal(settings.dna_window_start, 22);
  assert.equal(settings.dna_window_end, 6);
  assert.equal(DNA_REFRESH_DEFAULTS.dna_refresh_enabled, false);
  assert.equal(DNA_REFRESH_ASSUMPTIONS.autoRequalify, false);
  assert.equal(DNA_REFRESH_ASSUMPTIONS.timezone, 'Asia/Dubai');

  const leadId = h.insertQualifiedLead({ name: 'Acme', score: 90 });
  h.pagesByUrl.set('https://acme.example.com', {
    url: 'https://acme.example.com',
    content: 'Acme builds precision ceramic bearings for aerospace customers worldwide.',
    truncated: false,
  });

  // Disabled by default -> runDue must do nothing even inside Dubai off-peak window.
  const tick = await h.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(tick.checked, 0);
  assert.equal(tick.paused, 'disabled');
  const runs = (h.db.prepare('SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE lead_id=?').get(leadId) as { n: number }).n;
  assert.equal(runs, 0);
  assert.equal(h.aiCalls.length, 0);
});

test('DNA refresh reports workspace readiness with no active projects', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-empty-dna-'));
  const { db, secrets, dnaRefresh } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    delete process.env.IMT_FUNDING_MODE;
    delete process.env.IMT_AI_SUSPENDED;
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  setDnaSettings(db, { dna_refresh_enabled: true }, 'Manager');
  assert.equal(dnaRefresh.getSettingsStatus().pause_reason, 'no ai provider');
  db.prepare("INSERT INTO settings(key,value) VALUES('api_key',?)").run(secrets.encrypt('test-key'));
  assert.equal(dnaRefresh.getSettingsStatus().paused, false);
  assert.deepEqual(await dnaRefresh.runDue(DUBAI_23_00), { checked: 0, paused: '' });
  process.env.IMT_AI_SUSPENDED = '1';
  assert.equal(dnaRefresh.getSettingsStatus().pause_reason, 'no ai provider');
  delete process.env.IMT_AI_SUSPENDED;
  process.env.IMT_FUNDING_MODE = 'strict';
  assert.equal(dnaRefresh.getSettingsStatus().pause_reason, 'no ai provider');
});

test('3. due selection: cadence by score band, exclusions, ordering and batch limit', (t) => {
  const h = createHarness(t);
  setDnaSettings(h.db, { dna_refresh_enabled: true, dna_batch: 3 }, h.manager.name);

  // Eligible weekly (90): due at 8 days, not at 6 days.
  const lead90Due = h.insertQualifiedLead({ name: 'HighDue', score: 90 });
  seedCompletedRefresh(h.db, h.projectA, lead90Due, new Date(DUBAI_23_00 - 8 * DAY_MS).toISOString());

  const lead90Fresh = h.insertQualifiedLead({ name: 'HighFresh', score: 90 });
  seedCompletedRefresh(h.db, h.projectA, lead90Fresh, new Date(DUBAI_23_00 - 6 * DAY_MS).toISOString());

  // Eligible weekly (90) waited longer (12 days) -> must sort ahead of 8-day HighDue.
  const lead90Older = h.insertQualifiedLead({ name: 'HighOlder', score: 90 });
  seedCompletedRefresh(h.db, h.projectA, lead90Older, new Date(DUBAI_23_00 - 12 * DAY_MS).toISOString());

  // Eligible monthly (65): due at 31 days, not at 29 days.
  const lead65Due = h.insertQualifiedLead({ name: 'MidDue', score: 65 });
  seedCompletedRefresh(h.db, h.projectA, lead65Due, new Date(DUBAI_23_00 - 31 * DAY_MS).toISOString());

  const lead65Fresh = h.insertQualifiedLead({ name: 'MidFresh', score: 65 });
  seedCompletedRefresh(h.db, h.projectA, lead65Fresh, new Date(DUBAI_23_00 - 29 * DAY_MS).toISOString());

  // Never due: score 40, score null, archived, no website, stale revision, stale training, no run, settled stages, unpublished project.
  h.insertQualifiedLead({ name: 'Low40', score: 40 });
  h.insertQualifiedLead({ name: 'NullScore', score: null, noRun: true });
  h.insertQualifiedLead({ name: 'ArchivedCo', score: 95, archivedAt: new Date(DUBAI_23_00).toISOString() });
  h.insertQualifiedLead({ name: 'NoSiteCo', score: 95, website: '' });
  h.insertQualifiedLead({ name: 'StaleRevCo', score: 95, staleRevision: true });
  h.insertQualifiedLead({ name: 'StaleTrainCo', score: 95, staleTraining: true });
  h.insertQualifiedLead({ name: 'NoRunCo', score: 95, noRun: true });
  h.insertQualifiedLead({ name: 'NotAFitCo', score: 95, stage: 'NOT_A_FIT' });
  h.insertQualifiedLead({ name: 'LostCo', score: 95, stage: 'LOST' });
  h.insertQualifiedLead({ name: 'WonCo', score: 95, stage: 'WON' });
  const unpubProject = h.createProject('Unpublished', false);
  h.insertQualifiedLead({ projectId: unpubProject, name: 'UnpubCo', score: 95, noRun: true });
  const editedUnpubProject = h.createProject('EditedUnpublished', true);
  h.insertQualifiedLead({ projectId: editedUnpubProject, name: 'EditedUnpubCo', score: 95 });
  h.db.prepare('UPDATE projects SET revision = 2 WHERE id = ?').run(editedUnpubProject);

  // Active stage QUALIFIED is eligible.
  const lead95Never = h.insertQualifiedLead({ name: 'TopNever', score: 95, stage: 'QUALIFIED' });

  // Batch limit = 3 -> TopNever (95), HighOlder (90, 12d), HighDue (90, 8d).
  const batch3 = h.dnaRefresh.listDueLeads(DUBAI_23_00);
  assert.deepEqual(
    batch3.map((r) => ({ id: r.id, band: r.band })),
    [
      { id: lead95Never, band: 'WEEKLY' },
      { id: lead90Older, band: 'WEEKLY' },
      { id: lead90Due, band: 'WEEKLY' },
    ],
  );

  // Raising batch to 10 includes lead65Due (MONTHLY) and nothing else.
  setDnaSettings(h.db, { dna_batch: 10 }, h.manager.name);
  const allDue = h.dnaRefresh.listDueLeads(DUBAI_23_00);
  assert.deepEqual(
    allDue.map((r) => ({ id: r.id, band: r.band })),
    [
      { id: lead95Never, band: 'WEEKLY' },
      { id: lead90Older, band: 'WEEKLY' },
      { id: lead90Due, band: 'WEEKLY' },
      { id: lead65Due, band: 'MONTHLY' },
    ],
  );
});

test('4. baseline run stores snapshots with zero change notes and zero AI calls; saveSnapshot seeds baseline', async (t) => {
  const h = createHarness(t);
  setDnaSettings(h.db, { dna_refresh_enabled: true }, h.manager.name);

  const lead1 = h.insertQualifiedLead({ name: 'BaselineCo', score: 90 });
  const homeUrl = 'https://baselineco.example.com';
  const aboutUrl = 'https://baselineco.example.com/about';
  h.pagesByUrl.set(homeUrl, {
    url: homeUrl,
    content: 'BaselineCo produces precision industrial turbines for European energy providers.',
    truncated: false,
    links: [aboutUrl],
  });
  h.pagesByUrl.set(aboutUrl, {
    url: aboutUrl,
    content: 'Founded in Stuttgart, our engineering staff designs high-efficiency rotor assemblies.',
    truncated: false,
  });

  await h.dnaRefresh.runDue(DUBAI_23_00);

  const run = h.db
    .prepare('SELECT * FROM dna_refresh_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
    .get(h.projectA, lead1) as { status: string; pages_read: number; input_tokens: number; output_tokens: number };
  assert.equal(run.status, 'BASELINE');
  assert.equal(run.pages_read, 2);
  assert.equal(run.input_tokens, 0);
  assert.equal(run.output_tokens, 0);
  assert.equal(h.aiCalls.length, 0);

  const snaps = h.db
    .prepare('SELECT url, category FROM company_page_snapshots WHERE project_id=? AND lead_id=? ORDER BY url')
    .all(h.projectA, lead1) as Array<{ url: string; category: string }>;
  assert.equal(snaps.length, 2);

  const changes = h.db
    .prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=? AND lead_id=?')
    .get(h.projectA, lead1) as { n: number };
  assert.equal(changes.n, 0);

  // Direct saveSnapshot helper (for qualification baseline integration) prevents a BASELINE run.
  const lead2 = h.insertQualifiedLead({ name: 'PreSeeded', score: 85 });
  const preUrl = 'https://preseeded.example.com';
  const prePage: WebsitePage = {
    url: preUrl,
    content: 'PreSeeded manufactures medical imaging lenses for clinical laboratories worldwide.',
    truncated: false,
  };
  h.pagesByUrl.set(preUrl, prePage);
  saveSnapshot(
    h.db,
    h.projectA,
    lead2,
    [{ page: prePage, category: 'home' }],
    new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString(),
  );

  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    lead2,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  const run2 = h.db
    .prepare('SELECT status FROM dna_refresh_runs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
    .get(h.projectA, lead2) as { status: string };
  assert.equal(run2.status, 'NO_CHANGE');
  assert.equal(h.aiCalls.length, 0);
});

test('scheduled refresh records and withdraws a mailto link even without a text change', async (t) => {
  const h = createHarness(t);
  const url = 'https://steady-workshop.de';
  const id = h.insertQualifiedLead({ name: 'Steady workshop', website: url, score: 90 });
  const content = 'We manufacture modular laboratory centrifuges for pharmaceutical research teams.';
  const email = 'team@steady-workshop.de';
  const contact = url + '/contact';
  h.pagesByUrl.set(url, { url, content, links: [contact], truncated: false });
  const refresh = (html: string, ms: number) => {
    // Snapshot deduplication may skip the contact page with identical plain text.
    h.pagesByUrl.set(contact, { url: contact, content, html, truncated: false });
    return h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), id, DNA_REFRESH_ACTOR, 'SCHEDULE', ms);
  };
  const proof = h.db.prepare(`SELECT email FROM lead_website_emails
    WHERE project_id=? AND lead_id=? AND not_seen_at IS NULL`).pluck();
  assert.equal((await refresh(content + '<a href="mailto:' + email + '">Contact</a>', DUBAI_23_00)).status, 'BASELINE');
  assert.equal(proof.get(h.projectA, id), email);
  assert.equal((await refresh(content, DUBAI_23_00 + DAY_MS)).status, 'NO_CHANGE');
  assert.equal(proof.get(h.projectA, id), undefined);
  assert.equal(h.aiCalls.length, 0);
});

test('5. no change updates fetched_at and spends zero AI calls and zero tokens', async (t) => {
  const h = createHarness(t);
  const leadId = h.insertQualifiedLead({ name: 'SteadyCo', score: 90 });
  const url = 'https://steadyco.example.com';
  const page: WebsitePage = {
    url,
    content: 'SteadyCo manufactures modular laboratory centrifuges for pharmaceutical research teams.',
    truncated: false,
  };
  h.pagesByUrl.set(url, page);

  const earlier = new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString();
  saveSnapshot(h.db, h.projectA, leadId, [{ page, category: 'home' }], earlier);

  const res = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res.status, 'NO_CHANGE');
  assert.equal(h.aiCalls.length, 0);

  const snap = h.db
    .prepare('SELECT fetched_at FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
    .get(h.projectA, leadId) as { fetched_at: string };
  assert.equal(snap.fetched_at, new Date(DUBAI_23_00).toISOString());
});

test('6. changed page verifies quotes, drops invented ids, falls back on low word overlap, strips emails/phones from prompt and notes', async (t) => {
  const promptsSeen: unknown[] = [];
  const h = createHarness(t, {
    generate: async (_config, _system, input, options) => {
      promptsSeen.push(input);
      options?.onUsage?.({ input_tokens: 450, output_tokens: 120 });
      const candidates = (input as { candidates: Array<{ id: string; text: string }> }).candidates;
      return {
        notes: [
          {
            id: candidates[0].id,
            text: 'Opened a new dental imaging clinic in Abu Dhabi for evening patients.',
          },
          {
            id: 'C999', // invented id -> must be dropped
            text: 'Acquired a rival manufacturer in Berlin.',
          },
          {
            id: candidates[1].id,
            text: 'Completely unrelated hallucinated sentence about space rockets and satellites.', // < 60% overlap -> fallback to quote
          },
        ],
        material: false,
      };
    },
  });

  const leadId = h.insertQualifiedLead({
    name: 'NovaMed',
    score: 90,
    contactName: 'Secret Person',
    contactEmail: 'secret-contact@novamed.example.com',
    contactPhone: '+971 50 999 8888',
  });
  const homeUrl = 'https://novamed.example.com';
  const newsUrl = 'https://novamed.example.com/news';
  const oldHome: WebsitePage = {
    url: homeUrl,
    content: [
      'NovaMed provides outpatient diagnostics across Dubai.',
      'Our laboratories operate six days a week with certified technicians.',
      'Patients receive digital reports within twenty four hours.',
    ].join(' '),
    truncated: false,
    links: [newsUrl],
  };
  const oldNews: WebsitePage = {
    url: newsUrl,
    content: 'NovaMed launched its Dubai Healthcare City branch in January.',
    truncated: false,
  };
  saveSnapshot(
    h.db,
    h.projectA,
    leadId,
    [
      { page: oldHome, category: 'home' },
      { page: oldNews, category: 'news' },
    ],
    new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString(),
  );

  const newSentence1 = 'NovaMed opened a new dental imaging clinic in Abu Dhabi for evening patients.';
  const newSentence2 = 'We added a Tuesday evening walk-in physiotherapy session without online booking.';
  const emailSentence = 'Reach our coordinator directly at booking@novamed.example.com for appointments.';
  const phoneSentence = 'Call our new reception desk on +971 50 123 4567 every weekday morning.';

  h.pagesByUrl.set(homeUrl, oldHome);
  h.pagesByUrl.set(newsUrl, {
    url: newsUrl,
    content: [
      'NovaMed launched its Dubai Healthcare City branch in January.',
      newSentence1,
      newSentence2,
      emailSentence,
      phoneSentence,
      '© 2026 NovaMed. All rights reserved.',
    ].join(' '),
    truncated: false,
  });

  const result = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(result.status, 'CHANGED');
  assert.equal(promptsSeen.length, 1);

  const serializedPrompt = JSON.stringify(promptsSeen[0]);
  assert.ok(!serializedPrompt.includes('booking@novamed.example.com'), 'email candidate must not reach model');
  assert.ok(!serializedPrompt.includes('123 4567'), 'phone candidate must not reach model');
  assert.ok(!serializedPrompt.includes('secret-contact@novamed.example.com'), 'lead contact email must not reach model');
  assert.ok(!serializedPrompt.includes('999 8888'), 'lead contact phone must not reach model');
  assert.ok(!serializedPrompt.includes('Secret Person'), 'lead contact name must not reach model');

  const changes = h.db
    .prepare('SELECT kind, text, quote, source_url, category FROM company_changes WHERE project_id=? AND lead_id=? ORDER BY id ASC')
    .all(h.projectA, leadId) as Array<{
    kind: string;
    text: string;
    quote: string;
    source_url: string;
    category: string;
  }>;

  // 2 kept (1 valid summary, 1 low-overlap fallback to candidate quote), invented id C999 dropped.
  assert.equal(changes.length, 2);
  assert.equal(changes[0].kind, 'PAGE');
  assert.equal(changes[0].text, 'Opened a new dental imaging clinic in Abu Dhabi for evening patients.');
  assert.equal(changes[0].quote, newSentence1);
  assert.equal(changes[0].source_url, newsUrl);
  assert.equal(changes[0].category, 'news');

  assert.equal(changes[1].kind, 'PAGE');
  assert.equal(changes[1].text, newSentence2);
  assert.equal(changes[1].quote, newSentence2);
});

test('7. invalid model output falls back deterministically to quotes and finishes CHANGED', async (t) => {
  const h = createHarness(t, {
    generate: async (_config, _system, _input, options) => {
      options?.onUsage?.({ input_tokens: 200, output_tokens: 40 });
      return 'not-valid-structure';
    },
  });
  const leadId = h.insertQualifiedLead({ name: 'FallbackCo', score: 90 });
  const url = 'https://fallbackco.example.com';
  const oldPage: WebsitePage = {
    url,
    content: [
      'FallbackCo builds hydraulic valves for marine vessels.',
      'Our plant runs automated CNC machining lines.',
      'We serve shipyards across Northern Europe.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00 - 9 * DAY_MS).toISOString());

  const added = 'FallbackCo launched a dedicated subsea actuator repair division in Rotterdam.';
  h.pagesByUrl.set(url, {
    url,
    content: oldPage.content + ' ' + added,
    truncated: false,
  });

  const res = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res.status, 'CHANGED');
  const changes = h.db
    .prepare('SELECT text, quote FROM company_changes WHERE project_id=? AND lead_id=?')
    .all(h.projectA, leadId) as Array<{ text: string; quote: string }>;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].quote, added);
  assert.equal(changes[0].text, added);
});

test('8. redesign (>60% new home sentences) writes one REDESIGN note and makes zero AI calls', async (t) => {
  const h = createHarness(t);
  const leadId = h.insertQualifiedLead({ name: 'RebuiltCo', score: 90 });
  const url = 'https://rebuiltco.example.com';
  const oldHome: WebsitePage = {
    url,
    content: [
      'RebuiltCo supplied traditional copper wiring harnesses for legacy tractors.',
      'Our workshop opened in 1995 in Bavaria with twelve technicians.',
      'Customers ordered spare looms via printed catalogues every autumn.',
      'We maintained regional warehouse stock for agricultural dealers.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldHome, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());

  // 4 of 5 sentences are brand new (80% > 60%).
  h.pagesByUrl.set(url, {
    url,
    content: [
      'RebuiltCo supplied traditional copper wiring harnesses for legacy tractors.',
      'Today we engineer high-voltage battery enclosures for electric commercial vans.',
      'Our automated laser welding facility meets ISO automotive quality standards.',
      'Engineering teams collaborate remotely through digital twin simulation models.',
      'New thermal management modules ship directly to tier-one assembly plants.',
    ].join(' '),
    truncated: false,
  });

  const res = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res.status, 'CHANGED');
  assert.equal(h.aiCalls.length, 0);

  const changes = h.db
    .prepare('SELECT kind, text, quote FROM company_changes WHERE project_id=? AND lead_id=?')
    .all(h.projectA, leadId) as Array<{ kind: string; text: string; quote: string }>;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'REDESIGN');
  assert.equal(changes[0].text, "The website was rebuilt, so this company's pages read differently now.");
  assert.equal(changes[0].quote, '');
});

test('9. notes capped at 3, candidates capped at 12, model input never exceeds dna_note_input_chars', async (t) => {
  const captured: {
    input: { candidates: Array<{ id: string; text: string }> } | null;
    length: number;
  } = { input: null, length: 0 };
  const h = createHarness(t, {
    generate: async (_config, _system, input, options) => {
      const typed = input as { candidates: Array<{ id: string; text: string }> };
      captured.input = typed;
      captured.length = JSON.stringify(input).length;
      options?.onUsage?.({ input_tokens: 500, output_tokens: 150 });
      return {
        notes: typed.candidates.slice(0, 5).map((c) => ({ id: c.id, text: c.text.slice(0, 140) })),
        material: false,
      };
    },
  });
  setDnaSettings(h.db, { dna_note_input_chars: 2000 }, h.manager.name);

  const leadId = h.insertQualifiedLead({ name: 'ManyChanges', score: 90 });
  const homeUrl = 'https://manychanges.example.com';
  const newsUrl = 'https://manychanges.example.com/news';
  const oldHome: WebsitePage = {
    url: homeUrl,
    content: 'ManyChanges builds precision optical sensors for semiconductor factories across Europe.',
    truncated: false,
    links: [newsUrl],
  };
  const oldNews: WebsitePage = {
    url: newsUrl,
    content: 'ManyChanges celebrated twenty years of precision manufacturing last quarter.',
    truncated: false,
  };
  saveSnapshot(
    h.db,
    h.projectA,
    leadId,
    [
      { page: oldHome, category: 'home' },
      { page: oldNews, category: 'news' },
    ],
    new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString(),
  );

  // 20 long new sentences (~220 chars each -> >4400 chars total, exceeding 2000 char budget and 12 cap).
  const twentySentences = Array.from({ length: 20 }, (_, i) =>
    `Announcement number ${i + 1}: ManyChanges expanded industrial manufacturing line ${i + 1} with automated metrology systems, cleanroom assembly stations, and regional engineering support for demanding customers.`,
  );
  h.pagesByUrl.set(homeUrl, oldHome);
  h.pagesByUrl.set(newsUrl, {
    url: newsUrl,
    content: [oldNews.content, ...twentySentences].join(' '),
    truncated: false,
  });

  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );

  assert.ok(captured.input !== null);
  assert.ok(captured.input.candidates.length <= 12, 'at most 12 candidates sent to model');
  assert.ok(
    captured.length <= 2000,
    `input length ${captured.length} must not exceed dna_note_input_chars (2000)`,
  );

  const stored = h.db
    .prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=? AND lead_id=?')
    .get(h.projectA, leadId) as { n: number };
  assert.equal(stored.n, 3, 'notes must be capped at 3');
});

test('10. page text is never stored in snapshots or runs, and unchanged sentences never enter any table', async (t) => {
  const h = createHarness(t);
  const leadId = h.insertQualifiedLead({ name: 'HashOnlyCo', score: 90 });
  const url = 'https://hashonlyco.example.com';
  const unchangedSentence = 'HashOnlyCo fabricates titanium heat exchangers in Nuremberg for chemical processors.';
  const secondSentence = 'Our metallurgical laboratory inspects every weld seam with ultrasonic probes.';
  h.pagesByUrl.set(url, {
    url,
    content: `${unchangedSentence} ${secondSentence}`,
    truncated: false,
  });

  // Baseline run -> scan every text column of all 3 new tables.
  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );

  for (const table of ['company_page_snapshots', 'dna_refresh_runs', 'company_changes']) {
    const rows = h.db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    const dump = JSON.stringify(rows);
    assert.ok(!dump.includes(unchangedSentence), `${table} must not store fixture page sentences`);
    assert.ok(!dump.includes(secondSentence), `${table} must not store fixture page sentences`);
  }

  // Even after a changed run, snapshots and runs still hold zero page sentences, and unchanged sentences stay absent everywhere.
  const addedSentence = 'HashOnlyCo commissioned a new vacuum brazing furnace for cryogenic valves.';
  h.pagesByUrl.set(url, {
    url,
    content: `${unchangedSentence} ${secondSentence} ${addedSentence}`,
    truncated: false,
  });
  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00 + DAY_MS,
  );

  for (const table of ['company_page_snapshots', 'dna_refresh_runs']) {
    const dump = JSON.stringify(h.db.prepare(`SELECT * FROM ${table}`).all());
    assert.ok(!dump.includes(unchangedSentence));
    assert.ok(!dump.includes(addedSentence));
  }
  const changesDump = JSON.stringify(h.db.prepare('SELECT * FROM company_changes').all());
  assert.ok(!changesDump.includes(unchangedSentence), 'unchanged page text must never be stored');
});

test('11. safe retrieval: reads only company site (never off-site or profile sites), respects robots.txt, rejects missing website', async (t) => {
  const fetchedUrls: string[] = [];
  const h = createHarness(t, {
    fetchPage: async (url) => {
      fetchedUrls.push(url);
      if (url === 'https://safeco.example.com') {
        return {
          url,
          content: 'SafeCo manufactures industrial filtration membranes for municipal water utilities.',
          truncated: false,
          links: [
            'https://safeco.example.com/about',
            'https://safeco.example.com/private-news',
            'https://other-domain.example.net/about',
            'https://safeco.example.com/redirect-offsite',
          ],
        };
      }
      if (url === 'https://safeco.example.com/about') {
        return {
          url,
          content: 'SafeCo employs eighty engineers at its Zurich production center.',
          truncated: false,
        };
      }
      if (url === 'https://safeco.example.com/redirect-offsite') {
        return {
          url: 'https://thirdparty.example.org/landing',
          content: 'This redirected to an external site and must be discarded.',
          truncated: false,
        };
      }
      throw new Error('Unexpected fetch: ' + url);
    },
    fetchText: async (url) => {
      if (url === 'https://safeco.example.com/robots.txt') {
        return 'User-agent: *\nDisallow: /private-news\n';
      }
      throw new Error('Not found');
    },
  });

  const leadId = h.insertQualifiedLead({ name: 'SafeCo', website: 'https://safeco.example.com', score: 90 });
  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );

  assert.ok(fetchedUrls.includes('https://safeco.example.com'));
  assert.ok(fetchedUrls.includes('https://safeco.example.com/about'));
  assert.ok(!fetchedUrls.includes('https://other-domain.example.net/about'), 'must never fetch other hosts');
  assert.ok(!fetchedUrls.includes('https://safeco.example.com/private-news'), 'must respect robots.txt');

  const snapUrls = (
    h.db
      .prepare('SELECT url FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
      .all(h.projectA, leadId) as Array<{ url: string }>
  ).map((r) => r.url);
  assert.ok(!snapUrls.some((u) => u.includes('thirdparty.example.org')), 'off-site redirect must not be stored');

  // Profile site (LinkedIn) must never be fetched.
  const profileLead = h.insertQualifiedLead({
    name: 'LinkedInOnly',
    website: 'https://www.linkedin.com/company/example',
    score: 90,
  });
  const profileRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    profileLead,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(profileRes.status, 'FAILED');
  assert.ok(!fetchedUrls.some((u) => u.includes('linkedin.com')));

  // Missing website: not due and manual route answers 409.
  const noSiteLead = h.insertQualifiedLead({ name: 'NoSite', website: '', score: 90 });
  assert.ok(!h.dnaRefresh.listDueLeads(DUBAI_23_00).some((r) => r.id === noSiteLead));
  const manualNoSite = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${noSiteLead}/dna/refresh`);
  assert.equal(manualNoSite.status, 409);
});

test('12. caps: daily count and monthly token cap pause once per day, resume on raise and next UTC day/month, count DNA refresh qualification runs only', async (t) => {
  const h = createHarness(t, {
    generate: async (_config, _system, input, options) => {
      options?.onUsage?.({ input_tokens: 400, output_tokens: 100 }); // 500 tokens per changed run
      const c = (input as { candidates: Array<{ id: string; text: string }> }).candidates[0];
      return { notes: c ? [{ id: c.id, text: c.text.slice(0, 150) }] : [], material: false };
    },
  });
  setDnaSettings(
    h.db,
    { dna_refresh_enabled: true, dna_daily_max: 2, dna_monthly_token_cap: 1200, dna_batch: 5 },
    h.manager.name,
  );

  const leads = ['CapOne', 'CapTwo', 'CapThree', 'CapFour'].map((name, idx) => {
    const id = h.insertQualifiedLead({ name, score: 95 - idx });
    const url = `https://${name.toLowerCase()}.example.com`;
    const oldPage: WebsitePage = {
      url,
      content: [
        `${name} builds precision pneumatic actuators for packaging lines.`,
        `${name} operates ISO certified assembly facilities in Germany.`,
        `${name} ships replacement valves to European factories.`,
      ].join(' '),
      truncated: false,
    };
    saveSnapshot(h.db, h.projectA, id, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());
    h.pagesByUrl.set(url, {
      url,
      content: oldPage.content + ` ${name} introduced a stainless cleanroom actuator series this week.`,
      truncated: false,
    });
    return id;
  });

  // Tick 1: runs 2 companies (hits dna_daily_max = 2), stops before 3rd.
  const tick1 = await h.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(tick1.checked, 2);
  assert.equal(tick1.paused, 'daily limit');

  const countAudit = (detail: string) =>
    (
      h.db
        .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='dna.refresh_paused' AND detail=?")
        .get(detail) as { n: number }
    ).n;
  const countProjNotif = () =>
    (
      h.db
        .prepare(
          "SELECT COUNT(*) AS n FROM project_notifications WHERE project_id=? AND account_id=? AND kind='dna_refresh_paused'",
        )
        .get(h.projectA, h.manager.id) as { n: number }
    ).n;

  assert.equal(countAudit('daily limit'), 1);
  assert.equal(countProjNotif(), 1);

  // Tick 2 same UTC day: does nothing and writes NO second audit or notification.
  const tick2 = await h.dnaRefresh.runDue(DUBAI_23_00 + 10 * 60_000);
  assert.equal(tick2.checked, 0);
  assert.equal(tick2.paused, 'daily limit');
  assert.equal(countAudit('daily limit'), 1);
  assert.equal(countProjNotif(), 1);

  // Add a human qualification run (large tokens -> must NOT count) and a 'DNA refresh' run (250 tokens -> MUST count).
  // Total monthly tokens spent so far: 2 * 500 = 1000 + 250 = 1250 >= 1200 cap!
  h.db
    .prepare(
      `INSERT INTO qualification_runs (
         project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
         provider,model,created_at,created_by,input_tokens,output_tokens
       ) VALUES (?,?,1,1,'{}','[]','gemini','gemini-2.5-flash',?,?,900000,900000)`,
    )
    .run(h.projectA, leads[0], new Date(DUBAI_23_00).toISOString(), h.manager.name);
  h.db
    .prepare(
      `INSERT INTO qualification_runs (
         project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
         provider,model,created_at,created_by,input_tokens,output_tokens
       ) VALUES (?,?,1,1,'{}','[]','gemini','gemini-2.5-flash',?,?,200,50)`,
    )
    .run(h.projectA, leads[0], new Date(DUBAI_23_00).toISOString(), DNA_REFRESH_ACTOR);

  // Raise daily limit -> now hits monthly token cap (1250 >= 1200).
  setDnaSettings(h.db, { dna_daily_max: 10 }, h.manager.name);
  const tick3 = await h.dnaRefresh.runDue(DUBAI_23_00 + 20 * 60_000);
  assert.equal(tick3.checked, 0);
  assert.equal(tick3.paused, 'monthly token cap');
  assert.equal(countAudit('monthly token cap'), 1);

  // Second tick same day at monthly cap -> no duplicate audit.
  const tick4 = await h.dnaRefresh.runDue(DUBAI_23_00 + 30 * 60_000);
  assert.equal(tick4.checked, 0);
  assert.equal(countAudit('monthly token cap'), 1);

  // Raise monthly token cap above 1250 (human 1.8M tokens still excluded!) -> resumes immediately!
  setDnaSettings(h.db, { dna_monthly_token_cap: 5000 }, h.manager.name);
  const tick5 = await h.dnaRefresh.runDue(DUBAI_23_00 + 40 * 60_000);
  assert.equal(tick5.checked, 2);
  assert.equal(tick5.paused, '');

  // Next UTC day resets daily count; next UTC month resets monthly token count.
  setDnaSettings(h.db, { dna_daily_max: 10, dna_monthly_token_cap: 100, dna_batch: 1 }, h.manager.name);
  const leadNextMonth = h.insertQualifiedLead({ name: 'NextMonthCo', score: 99 });
  h.pagesByUrl.set('https://nextmonthco.example.com', {
    url: 'https://nextmonthco.example.com',
    content: 'NextMonthCo supplies laboratory glassware for universities.',
    truncated: false,
  });
  // Still December -> blocked by monthly token cap (2250 >= 100).
  const blockedDec = await h.dnaRefresh.runDue(DUBAI_23_00 + 50 * 60_000);
  assert.equal(blockedDec.checked, 0);
  assert.equal(blockedDec.paused, 'monthly token cap');

  // Jan 1 2027 19:00 UTC (23:00 Dubai) -> new UTC day & month -> resets and runs!
  const janDubai23 = Date.parse('2027-01-01T19:00:00.000Z');
  const tickJan = await h.dnaRefresh.runDue(janDubai23);
  assert.equal(tickJan.checked, 1);
  assert.equal(
    (
      h.db
        .prepare("SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE lead_id=? AND status='BASELINE'")
        .get(leadNextMonth) as { n: number }
    ).n,
    1,
  );
});

test('13. Dubai off-peak window: scheduled skipped at 14:00 and 06:00, runs at 23:00 and 05:00; manual runs at 14:00', async (t) => {
  assert.equal(isWithinDubaiWindow(DUBAI_14_00, 22, 6), false);
  assert.equal(isWithinDubaiWindow(DUBAI_23_00, 22, 6), true);
  assert.equal(isWithinDubaiWindow(DUBAI_05_00, 22, 6), true);
  assert.equal(isWithinDubaiWindow(DUBAI_06_00, 22, 6), false);
  assert.equal(isWithinDubaiWindow(DUBAI_14_00, 10, 10), true); // equal = always open

  const h = createHarness(t);
  setDnaSettings(h.db, { dna_refresh_enabled: true }, h.manager.name);
  const lead1 = h.insertQualifiedLead({ name: 'WindowCo1', score: 90 });
  const lead2 = h.insertQualifiedLead({ name: 'WindowCo2', score: 88 });
  h.pagesByUrl.set('https://windowco1.example.com', {
    url: 'https://windowco1.example.com',
    content: 'WindowCo1 engineers custom laser optics for metrology equipment.',
    truncated: false,
  });
  h.pagesByUrl.set('https://windowco2.example.com', {
    url: 'https://windowco2.example.com',
    content: 'WindowCo2 engineers custom laser optics for surgical instruments.',
    truncated: false,
  });

  // Scheduled at 14:00 Dubai -> skipped.
  const afternoon = await h.dnaRefresh.runDue(DUBAI_14_00);
  assert.equal(afternoon.checked, 0);
  assert.equal(afternoon.paused, 'outside window');

  // Manual at 14:00 Dubai -> runs!
  h.setNow(DUBAI_14_00);
  const manualRes = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${lead1}/dna/refresh`);
  assert.equal(manualRes.status, 202, manualRes.text);
  await h.dnaRefresh.waitForBackground();
  const lead1Run = h.db
    .prepare('SELECT status, trigger FROM dna_refresh_runs WHERE lead_id=?')
    .get(lead1) as { status: string; trigger: string };
  assert.equal(lead1Run.status, 'BASELINE');
  assert.equal(lead1Run.trigger, 'MANUAL');

  // Scheduled at 23:00 Dubai -> runs lead2!
  const night = await h.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(night.checked, 1);
  const lead2Run = h.db
    .prepare('SELECT status, trigger FROM dna_refresh_runs WHERE lead_id=?')
    .get(lead2) as { status: string; trigger: string };
  assert.equal(lead2Run.status, 'BASELINE');
  assert.equal(lead2Run.trigger, 'SCHEDULE');
});

test('14. owner decision: material change suggests requalification to owner and NEVER queues or runs automatic requalification', async (t) => {
  const h = createHarness(t, {
    generate: async (_config, _system, input, options) => {
      options?.onUsage?.({ input_tokens: 350, output_tokens: 90 });
      const c = (input as { candidates: Array<{ id: string; text: string }> }).candidates[0];
      return {
        notes: [{ id: c.id, text: 'Shifted focus from regional distribution to building in-house turbines.' }],
        material: true,
      };
    },
  });

  const leadId = h.insertQualifiedLead({
    name: 'MaterialCo',
    score: 88,
    assignedTo: h.bda1.id,
    stage: 'QUALIFIED',
  });
  const url = 'https://materialco.example.com';
  const oldPage: WebsitePage = {
    url,
    content: [
      'MaterialCo distributes industrial valves across regional service centers.',
      'Our logistics warehouse supports overnight spare parts delivery.',
      'We partner with European engineering brands.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());

  h.pagesByUrl.set(url, {
    url,
    content:
      oldPage.content +
      ' MaterialCo shifted focus from regional distribution to building in-house turbines for offshore energy.',
    truncated: false,
  });

  const beforeRuns = (
    h.db.prepare('SELECT COUNT(*) AS n FROM qualification_runs WHERE lead_id=?').get(leadId) as { n: number }
  ).n;
  const beforeJobs = (
    h.db.prepare('SELECT COUNT(*) AS n FROM qualification_jobs WHERE project_id=?').get(h.projectA) as { n: number }
  ).n;
  const beforeLead = h.db
    .prepare('SELECT score, status, latest_run_id, revision FROM leads WHERE id=?')
    .get(leadId) as Record<string, unknown>;

  const res = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res.status, 'CHANGED');
  assert.equal(res.material, true);
  assert.equal(res.requalify_suggested, true);

  // Zero automatic qualification runs or jobs!
  const afterRuns = (
    h.db.prepare('SELECT COUNT(*) AS n FROM qualification_runs WHERE lead_id=?').get(leadId) as { n: number }
  ).n;
  const afterJobs = (
    h.db.prepare('SELECT COUNT(*) AS n FROM qualification_jobs WHERE project_id=?').get(h.projectA) as { n: number }
  ).n;
  assert.equal(afterRuns, beforeRuns, 'must NEVER run automatic requalification');
  assert.equal(afterJobs, beforeJobs, 'must NEVER queue an automatic qualification job');
  assert.deepEqual(
    h.db.prepare('SELECT score, status, latest_run_id, revision FROM leads WHERE id=?').get(leadId),
    beforeLead,
    'lead score/status/run/revision must stay untouched',
  );

  // Owner (bda1) receives requalify_suggested notification, not bda2 or sales1.
  const sugNotifs = h.db
    .prepare("SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='requalify_suggested'")
    .all(h.projectA, leadId) as Array<{ account_id: number; title: string }>;
  assert.deepEqual(
    sugNotifs.map((n) => n.account_id),
    [h.bda1.id],
  );
  assert.ok(sugNotifs[0].title.includes('MaterialCo'));

  // Lead changes view reports requalify_suggested = true.
  const viewBefore = await h.asUser(h.bda1).get(`/projects/${h.projectA}/leads/${leadId}/dna/changes`);
  assert.equal(viewBefore.status, 200);
  assert.equal(viewBefore.body.requalify_suggested, true);

  // Once an authorised person explicitly runs a new qualification later, requalify_suggested clears.
  h.db
    .prepare(
      `INSERT INTO qualification_runs (
         project_id,lead_id,training_version,lead_revision,result_json,evidence_json,
         provider,model,created_at,created_by
       ) VALUES (?,?,1,1,'{"decision":"QUALIFIED"}','[]','gemini','gemini-2.5-flash',?,?)`,
    )
    .run(h.projectA, leadId, new Date(DUBAI_23_00 + 60_000).toISOString(), h.bda1.name);

  const viewAfter = await h.asUser(h.bda1).get(`/projects/${h.projectA}/leads/${leadId}/dna/changes`);
  assert.equal(viewAfter.status, 200);
  assert.equal(viewAfter.body.requalify_suggested, false);

  // Losing the owner must never turn a personal prompt into a project-wide prompt.
  h.db.prepare('UPDATE leads SET assigned_to=NULL WHERE project_id=? AND id=?').run(h.projectA, leadId);
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00).toISOString());
  const unowned = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA), leadId, DNA_REFRESH_ACTOR, 'SCHEDULE', DUBAI_23_00 + 8 * DAY_MS,
  );
  assert.equal(unowned.material, true);
  const prompts = h.db.prepare(
    "SELECT account_id FROM notifications WHERE project_id=? AND lead_id=? AND kind='requalify_suggested'",
  ).all(h.projectA, leadId);
  assert.deepEqual(prompts, [{ account_id: h.bda1.id }]);
});

test('15. manual route: Manager/BDA 202, Sales 403, non-member 404, cross-project 404, 6h cooldown 409, no AI key 409, concurrent 409', async (t) => {
  let releaseSlowFetch: () => void = () => {};
  const slowGate = new Promise<void>((resolve) => {
    releaseSlowFetch = resolve;
  });

  const h = createHarness(t, {
    fetchPage: async (url) => {
      if (url.includes('slowco')) await slowGate;
      return {
        url,
        content: 'ManualCo builds industrial robotics cells for automotive factories.',
        truncated: false,
      };
    },
  });

  const leadA = h.insertQualifiedLead({ name: 'ManualA', score: 85 });
  const leadA2 = h.insertQualifiedLead({ name: 'ManualBda', score: 85 });
  const slowLead = h.insertQualifiedLead({ name: 'SlowCo', score: 85 });
  const leadB = h.insertQualifiedLead({ projectId: h.projectB, name: 'OtherProjLead', score: 85 });

  // Sales -> 403 (blocked by salesGuard before reading project).
  const salesRes = await h.asUser(h.sales1).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(salesRes.status, 403);

  // Non-member BDA -> 404.
  const nonMemberRes = await h.asUser(h.bda2).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(nonMemberRes.status, 404);

  // Lead from another project -> 404.
  const crossProjRes = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${leadB}/dna/refresh`);
  assert.equal(crossProjRes.status, 404);

  // No AI key -> 409.
  const savedKey = h.db.prepare("SELECT value FROM settings WHERE key='api_key'").pluck().get();
  h.db.exec("DELETE FROM settings WHERE key='api_key'");
  const noKeyRes = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(noKeyRes.status, 409);
  assert.equal(noKeyRes.body.error, 'Configure an AI provider in Settings first.');
  h.db.prepare("INSERT INTO settings(key,value) VALUES('api_key',?)").run(savedKey);

  // Manager -> 202.
  const mgrRes = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(mgrRes.status, 202, mgrRes.text);
  assert.equal(typeof mgrRes.body.run_id, 'number');
  await h.dnaRefresh.waitForBackground();

  // Second press within 6 hours -> 409.
  h.setNow(DUBAI_23_00 + 2 * HOUR_MS);
  const cooldownRes = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(cooldownRes.status, 409);
  assert.equal(cooldownRes.body.error, 'Refreshed less than 6 hours ago.');

  // After 6 hours -> allowed again (202).
  h.setNow(DUBAI_23_00 + 7 * HOUR_MS);
  const afterCooldown = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${leadA}/dna/refresh`);
  assert.equal(afterCooldown.status, 202);
  await h.dnaRefresh.waitForBackground();

  // Assigned BDA -> 202.
  const bdaRes = await h.asUser(h.bda1).post(`/projects/${h.projectA}/leads/${leadA2}/dna/refresh`);
  assert.equal(bdaRes.status, 202, bdaRes.text);
  await h.dnaRefresh.waitForBackground();

  // Two concurrent presses -> first 202 (one RUNNING row), second 409.
  const first = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${slowLead}/dna/refresh`);
  assert.equal(first.status, 202);
  const second = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${slowLead}/dna/refresh`);
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'A refresh is already running for this company.');
  const runningCount = (
    h.db
      .prepare("SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE lead_id=? AND status='RUNNING'")
      .get(slowLead) as { n: number }
  ).n;
  assert.equal(runningCount, 1);

  releaseSlowFetch();
  await h.dnaRefresh.waitForBackground();
});

test('16. crash safety: mid-run exception finishes FAILED without raw error text; stale RUNNING (>30 min) recovers to FAILED', async (t) => {
  const h = createHarness(t, {
    generate: async () => {
      throw new Error('SECRET_PROVIDER_TOKEN_LEAK upstream 502 raw body');
    },
  });
  setDnaSettings(h.db, { dna_refresh_enabled: true }, h.manager.name);

  const leadId = h.insertQualifiedLead({ name: 'CrashCo', score: 90 });
  const url = 'https://crashco.example.com';
  const oldPage: WebsitePage = {
    url,
    content: [
      'CrashCo makes industrial cooling towers for data centers.',
      'Our facilities operate in Austria and Switzerland.',
      'We deliver modular chillers year round.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());
  h.pagesByUrl.set(url, {
    url,
    content: oldPage.content + ' CrashCo opened an adiabatic cooling test lab in Vienna.',
    truncated: false,
  });

  const res = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res.status, 'FAILED');
  const failedRow = h.db
    .prepare('SELECT status, skip_reason, finished_at FROM dna_refresh_runs WHERE lead_id=? ORDER BY id DESC LIMIT 1')
    .get(leadId) as { status: string; skip_reason: string; finished_at: string | null };
  assert.equal(failedRow.status, 'FAILED');
  assert.ok(failedRow.finished_at !== null);
  assert.ok(!failedRow.skip_reason.includes('SECRET_PROVIDER_TOKEN_LEAK'), 'never store raw provider errors');

  // Insert a stale RUNNING row older than 30 minutes -> recoverStaleRuns marks FAILED and lead becomes due again.
  const staleLead = h.insertQualifiedLead({ name: 'StuckCo', score: 92 });
  h.db
    .prepare(
      `INSERT INTO dna_refresh_runs (project_id,lead_id,trigger,band,status,started_at,created_by)
       VALUES (?,?,'SCHEDULE','WEEKLY','RUNNING',?,?)`,
    )
    .run(h.projectA, staleLead, new Date(DUBAI_23_00 - 45 * 60_000).toISOString(), DNA_REFRESH_ACTOR);

  assert.ok(!h.dnaRefresh.listDueLeads(DUBAI_23_00).some((r) => r.id === staleLead));
  const recovered = h.dnaRefresh.recoverStaleRuns(DUBAI_23_00);
  assert.equal(recovered, 1);
  assert.ok(h.dnaRefresh.listDueLeads(DUBAI_23_00).some((r) => r.id === staleLead));
});

test('17. read routes: members (including Sales) get 200, non-members get 404, mine=1 scopes to caller ownership, members see project notes on mine=0', async (t) => {
  const h = createHarness(t);
  const ownedByBda1 = h.insertQualifiedLead({ name: 'Bda1Co', score: 90, assignedTo: h.bda1.id });
  const ownedBySales1 = h.insertQualifiedLead({ name: 'Sales1Co', score: 70 });
  const unassigned = h.insertQualifiedLead({ name: 'UnassignedCo', score: 80 });
  const otherProjLead = h.insertQualifiedLead({ projectId: h.projectB, name: 'Bda2Co', score: 90, assignedTo: h.bda2.id });

  const recentStamp = new Date(DUBAI_23_00 - 2 * DAY_MS).toISOString();
  const oldStamp = new Date(DUBAI_23_00 - 20 * DAY_MS).toISOString();

  // Hand off Sales1Co to sales1.
  h.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id,lead_id,note,source,owner_id,given_by_id,given_by,given_at)
       VALUES (?,?,'Interested buyer','NOTE',?,?,?,?)`,
    )
    .run(h.projectA, ownedBySales1, h.sales1.id, h.bda1.id, h.bda1.name, recentStamp);

  const addChange = (projectId: number, leadId: number, text: string, detectedAt: string) => {
    dbInsertChange(h.db, projectId, leadId, text, detectedAt);
  };
  addChange(h.projectA, ownedByBda1, 'Bda1Co added new service.', recentStamp);
  addChange(h.projectA, ownedBySales1, 'Sales1Co expanded to Abu Dhabi.', recentStamp);
  addChange(h.projectA, unassigned, 'UnassignedCo launched product.', recentStamp);
  addChange(h.projectA, ownedByBda1, 'Older change outside 7d window.', oldStamp);
  addChange(h.projectB, otherProjLead, 'Project B private change.', recentStamp);

  // Lead changes route: Manager, assigned BDA, assigned Sales -> 200; non-member -> 404; cross-project -> 404.
  for (const member of [h.manager, h.bda1, h.sales1]) {
    const res = await h.asUser(member).get(`/projects/${h.projectA}/leads/${ownedByBda1}/dna/changes`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.changes.length, 2);
    assert.equal(res.body.band, 'WEEKLY');
  }
  assert.equal((await h.asUser(h.bda2).get(`/projects/${h.projectA}/leads/${ownedByBda1}/dna/changes`)).status, 404);
  assert.equal((await h.asUser(h.sales2).get(`/projects/${h.projectA}/leads/${ownedByBda1}/dna/changes`)).status, 404);
  assert.equal((await h.asUser(h.manager).get(`/projects/${h.projectA}/leads/${otherProjLead}/dna/changes`)).status, 404);

  // Project changes route: members see project notes on mine=0 (last 7 days -> 3 items, not 20d old one).
  const projAll = await h.asUser(h.bda1).get(`/projects/${h.projectA}/changes?days=7&mine=0`);
  assert.equal(projAll.status, 200, projAll.text);
  assert.equal(projAll.body.changes.length, 3);

  // Non-member BDA cannot read another project's notes through mine=0 (404).
  const nonMemberProj = await h.asUser(h.bda2).get(`/projects/${h.projectA}/changes?days=7&mine=0`);
  assert.equal(nonMemberProj.status, 404);

  // mine=1 for bda1 returns only Bda1Co.
  const bda1Mine = await h.asUser(h.bda1).get(`/projects/${h.projectA}/changes?days=7&mine=1`);
  assert.equal(bda1Mine.status, 200);
  assert.deepEqual(
    bda1Mine.body.changes.map((c: { company_name: string }) => c.company_name),
    ['Bda1Co'],
  );

  // mine=1 for sales1 returns only Sales1Co (via sales_handoffs.owner_id).
  const sales1Mine = await h.asUser(h.sales1).get(`/projects/${h.projectA}/changes?days=7&mine=1`);
  assert.equal(sales1Mine.status, 200);
  assert.deepEqual(
    sales1Mine.body.changes.map((c: { company_name: string }) => c.company_name),
    ['Sales1Co'],
  );

  // Invalid days (out of 1-30) -> 400.
  assert.equal((await h.asUser(h.manager).get(`/projects/${h.projectA}/changes?days=99`)).status, 400);
});

test('18. settings routes: Manager read/write, BDA/Sales 403, strict validation, usage reporting', async (t) => {
  const h = createHarness(t);
  const leadId = h.insertQualifiedLead({ name: 'UsageCo', score: 90 });
  seedCompletedRefresh(h.db, h.projectA, leadId, new Date(DUBAI_23_00).toISOString(), {
    status: 'CHANGED',
    inputTokens: 1200,
    outputTokens: 300,
  });

  // BDA & Sales -> 403 on GET and PUT.
  for (const nonAdmin of [h.bda1, h.sales1]) {
    assert.equal((await h.asUser(nonAdmin).get('/settings/dna-refresh')).status, 403);
    assert.equal((await h.asUser(nonAdmin).put('/settings/dna-refresh', { dna_daily_max: 10 })).status, 403);
  }

  // Manager GET shows defaults and month tokens used.
  const getRes = await h.asUser(h.manager).get('/settings/dna-refresh');
  assert.equal(getRes.status, 200, getRes.text);
  assert.equal(getRes.body.settings.dna_refresh_enabled, false);
  assert.equal(getRes.body.usage.month_tokens, 1500);
  assert.equal(getRes.body.usage.today_refreshes, 1);
  assert.equal(getRes.body.paused, true);
  assert.equal(getRes.body.pause_reason, 'disabled');

  // Unknown key -> 400.
  assert.equal((await h.asUser(h.manager).put('/settings/dna-refresh', { bogus_key: 1 })).status, 400);
  // Out of range -> 400.
  assert.equal((await h.asUser(h.manager).put('/settings/dna-refresh', { dna_daily_max: 9999 })).status, 400);
  assert.equal((await h.asUser(h.manager).put('/settings/dna-refresh', { dna_window_start: 25 })).status, 400);
  // weekly_min < monthly_min -> 400.
  assert.equal(
    (
      await h.asUser(h.manager).put('/settings/dna-refresh', {
        dna_weekly_min_score: 40,
        dna_monthly_min_score: 60,
      })
    ).status,
    400,
  );

  // Valid update -> 200.
  const putRes = await h.asUser(h.manager).put('/settings/dna-refresh', {
    dna_refresh_enabled: true,
    dna_daily_max: 30,
    dna_monthly_token_cap: 3_000_000,
  });
  assert.equal(putRes.status, 200, putRes.text);
  assert.equal(putRes.body.settings.dna_refresh_enabled, true);
  assert.equal(putRes.body.settings.dna_daily_max, 30);
  assert.equal(putRes.body.settings.dna_monthly_token_cap, 3_000_000);
});

test('19. notifications: changed company notifies project members once per run with only company name and note', async (t) => {
  const h = createHarness(t, {
    generate: async (_config, _system, input, options) => {
      options?.onUsage?.({ input_tokens: 200, output_tokens: 60 });
      const candidates = (input as { candidates: Array<{ id: string; text: string }> }).candidates;
      return {
        notes: candidates.slice(0, 2).map((c) => ({ id: c.id, text: c.text.slice(0, 150) })),
        material: false,
      };
    },
  });

  const leadId = h.insertQualifiedLead({ name: 'NotifCo', score: 90 });
  const url = 'https://notifco.example.com';
  const oldPage: WebsitePage = {
    url,
    content: [
      'NotifCo manufactures ceramic substrates for power electronics.',
      'Our plant is located near Dresden in Germany.',
      'We deliver prototypes within two weeks.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadId, [{ page: oldPage, category: 'home' }], new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString());

  const firstNew = 'NotifCo added a Tuesday evening consultation clinic without online booking.';
  const secondNew = 'NotifCo opened a second cleanroom sintering furnace for thick-film wafers.';
  h.pagesByUrl.set(url, {
    url,
    content: [oldPage.content, firstNew, secondNew].join(' '),
    truncated: false,
  });

  await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadId,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );

  // Project A members (manager, bda1, sales1) notified once each; non-members (bda2, sales2) NOT notified.
  const rows = h.db
    .prepare("SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='change' ORDER BY account_id")
    .all(h.projectA, leadId) as Array<{ account_id: number; title: string }>;
  assert.deepEqual(
    rows.map((r) => r.account_id),
    [h.manager.id, h.bda1.id, h.sales1.id].sort((a, b) => a - b),
  );
  for (const row of rows) {
    assert.equal(row.title, `NotifCo: ${firstNew}`);
  }
});

test('20. robots policy runs via publicRequest transport when fetchText is undefined, fails closed on errors, applies redirected rules, and blocks private/loopback URLs', async (t) => {
  const robotsRequested: string[] = [];
  const fetchedPages: string[] = [];
  let crossHostRedirect: boolean | undefined;
  const h = createHarness(t, {
    // fetchText intentionally omitted; robotsRequest exercises the publicRequest transport path offline.
    robotsRequest: async (url, options) => {
      robotsRequested.push(url);
      assert.equal(typeof options?.allowUrl, 'function', 'robotsRequest must receive allowUrl guard');
      if (url === 'https://robotco.example.com/robots.txt') {
        assert.equal(options?.allowUrl?.(new URL('https://www.robotco.example.com/robots.txt')), true);
        // RFC 9309: a robots.txt redirect is followed even to another host. Safe public addresses only.
        assert.equal(options?.allowUrl?.(new URL('https://cdn.example.net/robots.txt')), true);
        assert.equal(options?.allowUrl?.(new URL('https://www.linkedin.com/robots.txt')), false);
        assert.equal(options?.allowUrl?.(new URL('http://127.0.0.1/robots.txt')), false);
        return { status: 200, text: 'User-agent: *\nDisallow: /secret\n' };
      }
      if (url === 'https://failclosed.example.com/robots.txt') {
        return { status: 503, text: 'Service unavailable' };
      }
      if (url === 'https://robotsredirect.example.com/robots.txt') {
        crossHostRedirect = options?.allowUrl?.(new URL('https://other-host.example.org/robots.txt'));
        // The rules found there apply to this host.
        return { status: 200, text: 'User-agent: *\nDisallow: /\n' };
      }
      throw new Error('Unexpected robots request: ' + url);
    },
    fetchPage: async (url) => {
      fetchedPages.push(url);
      if (url === 'https://robotco.example.com') {
        return {
          url,
          content: 'RobotCo manufactures articulated welding arms for European shipbuilders.',
          truncated: false,
          links: [
            'https://robotco.example.com/about',
            'https://robotco.example.com/secret/pricing',
          ],
        };
      }
      if (url === 'https://robotco.example.com/about') {
        return {
          url,
          content: 'RobotCo engineering teams operate from Graz and Munich.',
          truncated: false,
        };
      }
      throw new Error('Unexpected page fetch: ' + url);
    },
  });

  const robotLead = h.insertQualifiedLead({
    name: 'RobotCo',
    website: 'https://robotco.example.com',
    score: 90,
  });
  const okRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    robotLead,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(okRes.status, 'BASELINE');
  assert.ok(robotsRequested.includes('https://robotco.example.com/robots.txt'));
  assert.ok(fetchedPages.includes('https://robotco.example.com'));
  assert.ok(fetchedPages.includes('https://robotco.example.com/about'));
  assert.ok(
    !fetchedPages.some((u) => u.includes('/secret')),
    'robots-disallowed path must not be fetched when fetchText is undefined',
  );

  // 503 on robots.txt -> fail closed (zero page fetches).
  const failClosedLead = h.insertQualifiedLead({
    name: 'FailClosedCo',
    website: 'https://failclosed.example.com',
    score: 90,
  });
  const failRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    failClosedLead,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(failRes.status, 'FAILED');
  assert.ok(!fetchedPages.some((u) => u.includes('failclosed.example.com')));

  // Cross-host redirect on robots.txt -> the rules found there apply (here: zero page fetches).
  const robotsRedirLead = h.insertQualifiedLead({
    name: 'RobotsRedirCo',
    website: 'https://robotsredirect.example.com',
    score: 90,
  });
  const redirRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    robotsRedirLead,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(redirRes.status, 'FAILED');
  assert.equal(crossHostRedirect, true, 'a cross-host robots.txt redirect is followed');
  assert.ok(!fetchedPages.some((u) => u.includes('robotsredirect.example.com')));

  // Loopback / private address -> blocked before robots or page fetch.
  const loopbackLead = h.insertQualifiedLead({
    name: 'LoopbackCo',
    website: 'http://127.0.0.1/internal',
    score: 90,
  });
  const loopbackRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    loopbackLead,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(loopbackRes.status, 'FAILED');
  assert.ok(!robotsRequested.some((u) => u.includes('127.0.0.1')));
  assert.ok(!fetchedPages.some((u) => u.includes('127.0.0.1')));
});

test('21. pre-DNS redirect guard (allowUrl) blocks cross-host, profile-site, robots-disallowed, and private redirects on every hop', async (t) => {
  const blockedHops: string[] = [];
  const reachedTargets: string[] = [];

  const redirectChains: Record<string, string[]> = {
    'https://hopco1.example.com/ok-chain': ['https://www.hopco1.example.com/about'],
    'https://hopco1.example.com/to-crosshost': [
      'https://www.hopco1.example.com/mid',
      'https://evil.example.org/landing',
    ],
    'https://hopco1.example.com/to-profile': ['https://www.linkedin.com/company/hopco1'],
    'https://hopco2.example.com/to-disallowed': ['https://www.hopco2.example.com/private/roadmap'],
    'https://hopco2.example.com/to-loopback': ['http://127.0.0.1/secret'],
  };

  const h = createHarness(t, {
    robotsRequest: async (url) => {
      assert.match(url, /^https:\/\/(www\.)?hopco[12]\.example\.com\/robots\.txt$/);
      return { status: 200, text: 'User-agent: *\nDisallow: /private/\n' };
    },
    fetchPage: async (url, options) => {
      assert.equal(typeof options?.allowUrl, 'function', 'fetchPage must receive pre-DNS allowUrl guard');
      const allowUrl = options!.allowUrl!;

      if (url === 'https://hopco1.example.com') {
        reachedTargets.push(url);
        return {
          url,
          content: 'HopCo1 designs high-speed optical sorters for recycling plants across Europe.',
          truncated: false,
          links: [
            'https://hopco1.example.com/ok-chain',
            'https://hopco1.example.com/to-crosshost',
            'https://hopco1.example.com/to-profile',
          ],
        };
      }

      if (url === 'https://hopco2.example.com') {
        reachedTargets.push(url);
        return {
          url,
          content: 'HopCo2 builds automated conveyor diverters for parcel sorting centers.',
          truncated: false,
          links: [
            'https://hopco2.example.com/to-disallowed',
            'https://hopco2.example.com/to-loopback',
            'https://hopco2.example.com/stub-ignores-guard',
          ],
        };
      }

      // Defense-in-depth case: stub ignores allowUrl and returns a disallowed final URL.
      if (url === 'https://hopco2.example.com/stub-ignores-guard') {
        return {
          url: 'https://hopco2.example.com/private/leaked',
          content: 'Disallowed page returned by misbehaving stub must still be rejected.',
          truncated: false,
        };
      }

      const chain = redirectChains[url];
      if (!chain) throw new Error('Unexpected URL: ' + url);

      let finalUrl = url;
      for (const hop of chain) {
        if (!(await allowUrl(new URL(hop)))) {
          blockedHops.push(hop);
          throw new Error('Blocked redirect hop before DNS: ' + hop);
        }
        finalUrl = hop;
      }
      reachedTargets.push(finalUrl);
      return {
        url: finalUrl,
        content: 'HopCo1 engineering team builds modular sorting chambers in Stuttgart.',
        truncated: false,
      };
    },
  });

  const lead1 = h.insertQualifiedLead({
    name: 'HopCo1',
    website: 'https://hopco1.example.com',
    score: 90,
  });
  const lead2 = h.insertQualifiedLead({
    name: 'HopCo2',
    website: 'https://hopco2.example.com',
    score: 90,
  });

  const res1 = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    lead1,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res1.status, 'BASELINE');

  const res2 = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    lead2,
    DNA_REFRESH_ACTOR,
    'SCHEDULE',
    DUBAI_23_00,
  );
  assert.equal(res2.status, 'BASELINE');

  // Every bad hop must be blocked pre-DNS via allowUrl.
  assert.ok(blockedHops.includes('https://evil.example.org/landing'), 'cross-host hop must be blocked');
  assert.ok(blockedHops.includes('https://www.linkedin.com/company/hopco1'), 'profile-site hop must be blocked');
  assert.ok(
    blockedHops.includes('https://www.hopco2.example.com/private/roadmap'),
    'robots-disallowed hop must be blocked',
  );
  assert.ok(blockedHops.includes('http://127.0.0.1/secret'), 'loopback hop must be blocked');

  // Same-host allowed hop succeeded; none of the blocked targets were reached or stored.
  assert.ok(reachedTargets.includes('https://www.hopco1.example.com/about'));
  assert.ok(!reachedTargets.includes('https://evil.example.org/landing'));
  assert.ok(!reachedTargets.includes('https://www.linkedin.com/company/hopco1'));
  assert.ok(!reachedTargets.includes('https://www.hopco2.example.com/private/roadmap'));
  assert.ok(!reachedTargets.includes('http://127.0.0.1/secret'));

  const snapUrls1 = (
    h.db
      .prepare('SELECT url FROM company_page_snapshots WHERE project_id=? AND lead_id=? ORDER BY url')
      .all(h.projectA, lead1) as Array<{ url: string }>
  ).map((r) => r.url);
  assert.deepEqual(snapUrls1, ['https://hopco1.example.com', 'https://www.hopco1.example.com/about']);

  const snapUrls2 = (
    h.db
      .prepare('SELECT url FROM company_page_snapshots WHERE project_id=? AND lead_id=? ORDER BY url')
      .all(h.projectA, lead2) as Array<{ url: string }>
  ).map((r) => r.url);
  assert.deepEqual(snapUrls2, ['https://hopco2.example.com']);
});

test('22. atomic daily cap reservation across concurrent refreshes and mid-flight recheck when dna_daily_max is lowered', async (t) => {
  const gates = new Map<string, { promise: Promise<void>; release: () => void }>();
  const makeGate = (key: string) => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    gates.set(key, { promise, release });
    return { promise, release };
  };
  const fetched: string[] = [];

  const h = createHarness(t, {
    fetchPage: async (url) => {
      fetched.push(url);
      for (const [key, gate] of gates.entries()) {
        if (url.includes(key)) await gate.promise;
      }
      return {
        url,
        content: 'DailyCapCo produces automated precision grinding spindles for aerospace shops.',
        truncated: false,
      };
    },
  });

  // Part A: daily_max = 1 -> concurrent manual refresh and runDue see in-flight RUNNING reservation.
  setDnaSettings(h.db, { dna_refresh_enabled: true, dna_daily_max: 1 }, h.manager.name);
  const lead1 = h.insertQualifiedLead({ name: 'DailyOne', score: 92 });
  const lead2 = h.insertQualifiedLead({ name: 'DailyTwo', score: 91 });
  const gate1 = makeGate('dailyone');

  const r1 = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${lead1}/dna/refresh`);
  assert.equal(r1.status, 202);

  // While lead1 is RUNNING, lead2 manual refresh is refused 409 and runDue pauses at daily limit.
  const r2 = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${lead2}/dna/refresh`);
  assert.equal(r2.status, 409);
  assert.equal(r2.body.error, 'Daily refresh limit reached.');

  const dueWhileRunning = await h.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(dueWhileRunning.checked, 0);
  assert.equal(dueWhileRunning.paused, 'daily limit');
  assert.ok(!fetched.some((u) => u.includes('dailytwo')), 'blocked refresh must never fetch');

  gate1.release();
  await h.dnaRefresh.waitForBackground();

  // Part B: next UTC day -> start 2 concurrent runs when daily_max = 5, lower daily_max to 1 mid-flight.
  const day2 = DUBAI_23_00 + DAY_MS;
  h.setNow(day2);
  setDnaSettings(h.db, { dna_daily_max: 5 }, h.manager.name);
  const lead3 = h.insertQualifiedLead({ name: 'MidDailyA', score: 90 });
  const lead4 = h.insertQualifiedLead({ name: 'MidDailyB', score: 89 });
  const gate3 = makeGate('middailya');
  const gate4 = makeGate('middailyb');

  const p3 = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), lead3, h.manager.name, 'MANUAL', day2);
  const p4 = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), lead4, h.manager.name, 'MANUAL', day2);

  // Lower daily_max to 1 while both are RUNNING in fetchPage.
  const putLow = await h.asUser(h.manager).put('/settings/dna-refresh', { dna_daily_max: 1 });
  assert.equal(putLow.status, 200);

  // Release lead3 first -> sees lead4 RUNNING (otherTodayRefreshes = 1 >= 1) -> SKIPPED.
  gate3.release();
  const res3 = await p3;
  assert.equal(res3.status, 'SKIPPED');
  assert.equal(res3.skip_reason, 'Daily refresh limit reached.');

  // Release lead4 next -> lead3 is now SKIPPED (otherTodayRefreshes = 0 < 1) -> completes BASELINE.
  gate4.release();
  const res4 = await p4;
  assert.equal(res4.status, 'BASELINE');

  const day2Start = new Date(day2).toISOString().slice(0, 10) + 'T00:00:00.000Z';
  const nonSkippedDay2 = (
    h.db
      .prepare("SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE started_at >= ? AND status <> 'SKIPPED'")
      .get(day2Start) as { n: number }
  ).n;
  assert.equal(nonSkippedDay2, 1, 'lowered daily_max must be respected across in-flight runs');
});

test('23. atomic monthly token reservation across concurrent refreshes and mid-flight recheck on settings changes', async (t) => {
  let aiCallCount = 0;
  let releaseFirstAi!: () => void;
  const firstAiGate = new Promise<void>((resolve) => {
    releaseFirstAi = resolve;
  });
  let signalEnteredFirstAi!: () => void;
  const enteredFirstAi = new Promise<void>((resolve) => {
    signalEnteredFirstAi = resolve;
  });

  const fetchGates = new Map<string, { promise: Promise<void>; release: () => void }>();
  const makeFetchGate = (key: string) => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    fetchGates.set(key, { promise, release });
    return { promise, release };
  };

  const h = createHarness(t, {
    fetchPage: async (url) => {
      for (const [key, gate] of fetchGates.entries()) {
        if (url.includes(key)) await gate.promise;
      }
      const page = h.pagesByUrl.get(url);
      if (!page) throw new Error('Missing fixture: ' + url);
      return page;
    },
    generate: async (_config, _system, input, options) => {
      aiCallCount++;
      const typed = input as { company: string; candidates: Array<{ id: string; text: string }> };
      if (typed.company === 'TokCo1') {
        signalEnteredFirstAi();
        await firstAiGate;
      }
      options?.onUsage?.({ input_tokens: 380, output_tokens: 120 });
      return {
        notes: typed.candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 150) })),
        material: false,
      };
    },
  });

  const seedChangedLead = (name: string, score: number) => {
    const id = h.insertQualifiedLead({ name, score });
    const url = `https://${name.toLowerCase()}.example.com`;
    const oldPage: WebsitePage = {
      url,
      content: [
        `${name} builds precision ultrasonic sensors for factory automation.`,
        `${name} operates ISO certified assembly lines in Stuttgart.`,
        `${name} supplies regional integrators across Europe.`,
      ].join(' '),
      truncated: false,
    };
    saveSnapshot(
      h.db,
      h.projectA,
      id,
      [{ page: oldPage, category: 'home' }],
      new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString(),
    );
    h.pagesByUrl.set(url, {
      url,
      content: oldPage.content + ` ${name} launched a titanium cleanroom sensor line this month.`,
      truncated: false,
    });
    return id;
  };

  // Part A: cap = 650 allows ONE concurrent AI call (~420 estimated tokens), NOT two.
  setDnaSettings(h.db, { dna_daily_max: 10, dna_monthly_token_cap: 650 }, h.manager.name);
  const tok1 = seedChangedLead('TokCo1', 95);
  const tok2 = seedChangedLead('TokCo2', 94);

  const p1 = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), tok1, h.manager.name, 'MANUAL', DUBAI_23_00);
  await enteredFirstAi;

  // While TokCo1 is inside generate, its RUNNING row holds reserved_tokens > 0 and usage reflects it.
  const runningRow = h.db
    .prepare("SELECT reserved_tokens FROM dna_refresh_runs WHERE lead_id=? AND status='RUNNING'")
    .get(tok1) as { reserved_tokens: number };
  assert.ok(runningRow.reserved_tokens > 0, 'in-flight AI run must reserve tokens atomically');
  const statusMid = await h.asUser(h.manager).get('/settings/dna-refresh');
  assert.equal(statusMid.status, 200);
  assert.ok(statusMid.body.usage.month_tokens >= runningRow.reserved_tokens);

  // Concurrent TokCo2 sees TokCo1's reserved_tokens and skips WITHOUT calling AI.
  const res2 = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    tok2,
    h.manager.name,
    'MANUAL',
    DUBAI_23_00,
  );
  assert.equal(res2.status, 'SKIPPED');
  assert.equal(res2.skip_reason, 'Monthly refresh token limit reached.');
  assert.equal(aiCallCount, 1, 'second concurrent run must not call AI once tokens are reserved');

  releaseFirstAi();
  const res1 = await p1;
  assert.equal(res1.status, 'CHANGED');
  assert.equal(aiCallCount, 1);
  const doneRow1 = h.db
    .prepare('SELECT reserved_tokens, input_tokens, output_tokens FROM dna_refresh_runs WHERE id=?')
    .get(res1.run_id) as { reserved_tokens: number; input_tokens: number; output_tokens: number };
  assert.equal(doneRow1.reserved_tokens, 0, 'reserved_tokens must clear on completion');
  assert.equal(doneRow1.input_tokens + doneRow1.output_tokens, 500);

  // Part B: mid-flight lowering of dna_monthly_token_cap stops AI call after fetch await.
  setDnaSettings(h.db, { dna_monthly_token_cap: 5000 }, h.manager.name);
  const tok3 = seedChangedLead('LowerCapCo', 93);
  const gate3 = makeFetchGate('lowercapco');
  const p3 = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), tok3, h.manager.name, 'MANUAL', DUBAI_23_00);
  setDnaSettings(h.db, { dna_monthly_token_cap: 500 }, h.manager.name);
  gate3.release();
  const res3 = await p3;
  assert.equal(res3.status, 'SKIPPED');
  assert.equal(res3.skip_reason, 'Monthly refresh token limit reached.');
  assert.equal(aiCallCount, 1);

  // Part C: mid-flight disabling dna_refresh_enabled stops runDue after fetch await.
  setDnaSettings(
    h.db,
    { dna_refresh_enabled: true, dna_monthly_token_cap: 50_000, dna_batch: 1 },
    h.manager.name,
  );
  const tok4 = seedChangedLead('DisableMidCo', 99);
  const gate4 = makeFetchGate('disablemidco');
  const duePromise = h.dnaRefresh.runDue(DUBAI_23_00);
  setDnaSettings(h.db, { dna_refresh_enabled: false }, h.manager.name);
  gate4.release();
  const dueRes = await duePromise;
  assert.equal(dueRes.checked, 0);
  assert.equal(dueRes.paused, 'disabled');
  assert.equal(aiCallCount, 1);
  const tok4Changes = (
    h.db.prepare('SELECT COUNT(*) AS n FROM company_changes WHERE lead_id=?').get(tok4) as { n: number }
  ).n;
  assert.equal(tok4Changes, 0);
});

test('24. unchanged lead website and project verified after awaits; stale results discarded without notes, snapshots, or notifications', async (t) => {
  const fetchGates = new Map<string, { promise: Promise<void>; release: () => void; entered: Promise<void> }>();
  const makeFetchGate = (key: string) => {
    let release!: () => void;
    let signalEntered!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      signalEntered = resolve;
    });
    fetchGates.set(key, { promise, release, entered });
    return {
      promise,
      release,
      entered,
      signal: () => signalEntered(),
    };
  };
  const fetchSignals = new Map<string, () => void>();
  const registerFetchGate = (key: string) => {
    const g = makeFetchGate(key);
    fetchSignals.set(key, g.signal);
    return g;
  };

  const aiGates = new Map<string, { promise: Promise<void>; release: () => void; entered: Promise<void>; signal: () => void }>();
  const registerAiGate = (company: string) => {
    let release!: () => void;
    let signal!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const entry = { promise, release, entered, signal };
    aiGates.set(company, entry);
    return entry;
  };

  let aiCalls = 0;
  const h = createHarness(t, {
    fetchPage: async (url) => {
      for (const [key, gate] of fetchGates.entries()) {
        if (url.includes(key)) {
          fetchSignals.get(key)?.();
          await gate.promise;
        }
      }
      const page = h.pagesByUrl.get(url);
      if (!page) throw new Error('Missing fixture: ' + url);
      return page;
    },
    generate: async (_config, _system, input, options) => {
      aiCalls++;
      const typed = input as { company: string; candidates: Array<{ id: string; text: string }> };
      const gate = aiGates.get(typed.company);
      if (gate) {
        gate.signal();
        await gate.promise;
      }
      options?.onUsage?.({ input_tokens: 320, output_tokens: 80 });
      return {
        notes: typed.candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 150) })),
        material: true,
      };
    },
  });

  const earlier = new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString();
  const seedChanged = (projectId: number, name: string, assignedTo?: number) => {
    const id = h.insertQualifiedLead({ projectId, name, score: 90, assignedTo: assignedTo ?? null });
    const url = `https://${name.toLowerCase()}.example.com`;
    const oldPage: WebsitePage = {
      url,
      content: [
        `${name} builds precision pneumatic manifolds for cleanroom laboratories.`,
        `${name} operates engineering offices in Basel and Zurich.`,
        `${name} serves pharmaceutical equipment builders across Europe.`,
      ].join(' '),
      truncated: false,
    };
    saveSnapshot(h.db, projectId, id, [{ page: oldPage, category: 'home' }], earlier);
    h.pagesByUrl.set(url, {
      url,
      content: oldPage.content + ` ${name} opened a new sterile valve manufacturing plant in Munich.`,
      truncated: false,
    });
    return id;
  };

  // Case A: website changed while awaiting fetchPage -> discards results before AI, zero snapshots/notes/notifications.
  const leadA = seedChanged(h.projectA, 'StaleFetchCo', h.bda1.id);
  const fetchGateA = registerFetchGate('stalefetchco');
  const pA = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), leadA, h.manager.name, 'MANUAL', DUBAI_23_00);
  await fetchGateA.entered;
  h.db.prepare('UPDATE leads SET website=? WHERE id=?').run('https://renamed-a.example.com', leadA);
  fetchGateA.release();
  const resA = await pA;
  assert.equal(resA.status, 'SKIPPED');
  assert.equal(aiCalls, 0);
  assert.equal(
    (h.db.prepare('SELECT fetched_at FROM company_page_snapshots WHERE lead_id=?').get(leadA) as { fetched_at: string })
      .fetched_at,
    earlier,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM company_changes WHERE lead_id=?').get(leadA) as { n: number }).n,
    0,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE lead_id=?').get(leadA) as { n: number }).n,
    0,
  );

  // Case B: website changed while awaiting AI generate -> discards notes/snapshots/notifications, keeps token accounting.
  const leadB = seedChanged(h.projectA, 'StaleAiCo', h.bda1.id);
  const aiGateB = registerAiGate('StaleAiCo');
  const pB = h.dnaRefresh.refreshOne(getProject(h.db, h.projectA), leadB, h.manager.name, 'MANUAL', DUBAI_23_00);
  await aiGateB.entered;
  h.db.prepare('UPDATE leads SET website=? WHERE id=?').run('https://renamed-b.example.com', leadB);
  aiGateB.release();
  const resB = await pB;
  assert.equal(resB.status, 'SKIPPED');
  assert.equal(resB.notes_saved, 0);
  assert.equal(resB.material, false);
  assert.equal(resB.requalify_suggested, false);
  assert.equal(resB.input_tokens, 320);
  assert.equal(resB.output_tokens, 80);
  assert.equal(
    (h.db.prepare('SELECT fetched_at FROM company_page_snapshots WHERE lead_id=?').get(leadB) as { fetched_at: string })
      .fetched_at,
    earlier,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM company_changes WHERE lead_id=?').get(leadB) as { n: number }).n,
    0,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE lead_id=?').get(leadB) as { n: number }).n,
    0,
  );
  const runB = h.db
    .prepare('SELECT status, reserved_tokens, input_tokens, output_tokens FROM dna_refresh_runs WHERE id=?')
    .get(resB.run_id) as { status: string; reserved_tokens: number; input_tokens: number; output_tokens: number };
  assert.equal(runB.status, 'SKIPPED');
  assert.equal(runB.reserved_tokens, 0);
  assert.equal(runB.input_tokens, 320);
  assert.equal(runB.output_tokens, 80);

  // Case C: lead deleted during fetch await and project deleted during AI await -> exits cleanly with zero orphan rows.
  const tempProj = h.createProject('Disposable Project', true);
  const leadC1 = seedChanged(tempProj, 'VanishFetchCo');
  const leadC2 = seedChanged(tempProj, 'VanishProjCo');

  const fetchGateC1 = registerFetchGate('vanishfetchco');
  const pC1 = h.dnaRefresh.refreshOne(getProject(h.db, tempProj), leadC1, h.manager.name, 'MANUAL', DUBAI_23_00);
  await fetchGateC1.entered;
  h.db.transaction(() => {
    h.db.prepare('UPDATE leads SET latest_run_id=NULL WHERE id=?').run(leadC1);
    h.db.prepare('DELETE FROM qualification_runs WHERE lead_id=?').run(leadC1);
    h.db.prepare('DELETE FROM leads WHERE id=?').run(leadC1);
  })();
  fetchGateC1.release();
  const resC1 = await pC1;
  assert.equal(resC1.status, 'SKIPPED');
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM company_changes WHERE lead_id=?').get(leadC1) as { n: number }).n,
    0,
  );

  const aiGateC2 = registerAiGate('VanishProjCo');
  const pC2 = h.dnaRefresh.refreshOne(getProject(h.db, tempProj), leadC2, h.manager.name, 'MANUAL', DUBAI_23_00);
  await aiGateC2.entered;
  h.db.transaction(() => {
    h.db.prepare('UPDATE leads SET latest_run_id=NULL WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM company_changes WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM company_page_snapshots WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM dna_refresh_runs WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM qualification_runs WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM leads WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM training_versions WHERE project_id=?').run(tempProj);
    h.db.prepare('DELETE FROM projects WHERE id=?').run(tempProj);
  })();
  aiGateC2.release();
  const resC2 = await pC2;
  assert.equal(resC2.status, 'SKIPPED');
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM company_page_snapshots WHERE project_id=?').get(tempProj) as { n: number })
      .n,
    0,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=?').get(tempProj) as { n: number }).n,
    0,
  );
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE project_id=?').get(tempProj) as { n: number }).n,
    0,
  );
  assert.deepEqual(h.db.pragma('foreign_key_check'), []);
});

function dbInsertChange(db: DB, projectId: number, leadId: number, text: string, detectedAt: string) {
  db.prepare(
    `INSERT INTO company_changes (project_id,lead_id,refresh_id,kind,text,quote,source_url,category,detected_at)
     VALUES (?,?,NULL,'PAGE',?,'Quote sentence from site.','https://example.com/news','news',?)`,
  ).run(projectId, leadId, text, detectedAt);
}

async function setupFullApp(
  t: TestContext,
  opts: {
    runJobs?: boolean;
    generate?: Generate;
    fetchWebsite?: typeof fetchWebsite;
    fetchText?: (url: string) => Promise<string>;
    robotsRequest?: RobotsRequestFn;
    clock?: () => number;
    dnaRefreshIntervalMs?: number;
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-app-'));
  const instance = createApp({
    dataDir: dir,
    runJobs: opts.runJobs ?? false,
    generate: opts.generate,
    fetchWebsite: opts.fetchWebsite,
    fetchText: opts.fetchText,
    robotsRequest: opts.robotsRequest,
    clock: opts.clock,
    dnaRefreshIntervalMs: opts.dnaRefreshIntervalMs,
  });
  t.after(() => {
    instance.dnaRefresh.stop();
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'App Manager',
      username: 'app-mgr',
      password: 'Disposable-app-manager-2026!',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const adminHeaders = {
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': adminCsrf,
  };

  async function createUser(
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const password = 'Disposable-app-user-2026!';
    const created = await adminAgent
      .post('/api/users')
      .set(adminHeaders)
      .send({ username, name, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assignRes = await adminAgent
        .put(`/api/users/${id}/projects`)
        .set(adminHeaders)
        .send({ project_ids: projectIds });
      assert.equal(assignRes.status, 200, assignRes.text);
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      name,
      agent,
      headers: {
        'X-Requested-With': 'Innovista',
        'X-CSRF-Token': login.body.csrf_token as string,
      },
    };
  }

  async function createPublishedProject(name: string) {
    const created = await adminAgent
      .post('/api/projects')
      .set(adminHeaders)
      .send({ name, description: 'Industrial precision engineering' });
    assert.equal(created.status, 201, created.text);
    const projectId = created.body.id as number;
    const stamp = new Date(DUBAI_23_00 - 30 * DAY_MS).toISOString();
    instance.db
      .prepare(
        `INSERT INTO sources (project_id,kind,title,content,sha256,created_at)
         VALUES (?,'note','Qualification guide','Target industrial manufacturers with engineering teams.','guide-hash',?)`,
      )
      .run(projectId, stamp);
    instance.db
      .prepare(
        `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
         VALUES (?,1,1,?,?,?)`,
      )
      .run(
        projectId,
        JSON.stringify({
          project: { name, description: 'Industrial precision engineering', website: '' },
          sources: [],
          rubric: {
            summary: 'Target industrial manufacturers.',
            criteria: ['Manufactures industrial equipment'],
            exclusions: ['Is a pure retailer'],
            questions: [],
          },
        }),
        stamp,
        'App Manager',
      );
    instance.db
      .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
      .run(projectId);
    return projectId;
  }

  return {
    ...instance,
    dir,
    adminAgent,
    adminId: setup.body.user.id as number,
    adminHeaders,
    createUser,
    createPublishedProject,
  };
}

test('25. createApp integration (runJobs: false): startup schema, default-disabled safe skips, meteredGenerate AI usage, no auto-requalify', async (t) => {
  const currentNow = DUBAI_23_00;
  let fetchCount = 0;
  let aiCount = 0;
  const sitePages = new Map<string, WebsitePage>();

  const ws = await setupFullApp(t, {
    runJobs: false,
    clock: () => currentNow,
    fetchText: async () => 'User-agent: *\nDisallow: /private\n',
    fetchWebsite: async (url) => {
      fetchCount++;
      const page = sitePages.get(url);
      if (!page) throw new Error('Missing offline page: ' + url);
      return page;
    },
    generate: async (_config, _system, input, options) => {
      aiCount++;
      assert.equal(_config.model, 'reader');
      options?.onUsage?.({ input_tokens: 410, output_tokens: 110 });
      const candidates = (input as { candidates?: Array<{ id: string; text: string }> }).candidates ?? [];
      return {
        notes: candidates.slice(0, 1).map((c) => ({
          id: c.id,
          text: 'Opened a new turbine engineering center in Abu Dhabi.',
        })),
        material: true,
      };
    },
  });

  await ws.adminAgent.put('/api/settings/ai-tasks').set(ws.adminHeaders).send({
    revision: 1,
    tasks: { screening: 'quick', qualification: 'judge', writing: 'writer', dna: 'reader', assistant: 'dialogue' },
  }).expect(200);
  // Startup schema installed automatically without manual installDnaRefreshSchema().
  for (const table of ['company_page_snapshots', 'dna_refresh_runs', 'company_changes']) {
    const exists = ws.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(table);
    assert.ok(exists, `${table} must be installed on startup`);
  }
  assert.equal(ws.dnaRefresh.isTimerActive(), false, 'timer must not start when runJobs is false');

  // Default settings via API: disabled, 25/day, 2M tokens/month, 22-06 Dubai.
  const initialSettings = await ws.adminAgent
    .get('/api/settings/dna-refresh')
    .set('X-Requested-With', 'Innovista');
  assert.equal(initialSettings.status, 200, initialSettings.text);
  assert.equal(initialSettings.body.settings.dna_refresh_enabled, false);
  assert.equal(initialSettings.body.settings.dna_daily_max, 25);
  assert.equal(initialSettings.body.settings.dna_monthly_token_cap, 2_000_000);
  assert.equal(initialSettings.body.settings.dna_window_start, 22);
  assert.equal(initialSettings.body.settings.dna_window_end, 6);
  assert.equal(initialSettings.body.paused, true);
  assert.equal(initialSettings.body.pause_reason, 'disabled');

  const projectId = await ws.createPublishedProject('Integrated Alpha');
  const bda = await ws.createUser('int-bda', 'Integrated BDA', 'researcher', [projectId]);
  const leadRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads`)
    .set(ws.adminHeaders)
    .send({ name: 'TurbineCo', website: 'https://turbineco.example.com' });
  assert.equal(leadRes.status, 201, leadRes.text);
  const leadId = leadRes.body.id as number;

  const oldStamp = new Date(DUBAI_23_00 - 15 * DAY_MS).toISOString();
  const runId = Number(
    ws.db
      .prepare(
        `INSERT INTO qualification_runs
           (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by,input_tokens,output_tokens)
         VALUES (?,?,1,1,'{"decision":"QUALIFIED"}','[]','gemini','gemini-2.5-flash',?,?,120,40)`,
      )
      .run(projectId, leadId, oldStamp, 'App Manager').lastInsertRowid,
  );
  ws.db
    .prepare(
      `UPDATE leads SET status='QUALIFIED', score=90, latest_run_id=?, training_version=1, qualified_revision=revision, assigned_to=?
       WHERE id=? AND project_id=?`,
    )
    .run(runId, bda.id, leadId, projectId);

  const oldHome: WebsitePage = {
    url: 'https://turbineco.example.com',
    content: [
      'TurbineCo manufactures steam blades for European power utilities.',
      'Our factory operates five precision forging presses in Essen.',
      'Customers rely on annual rotor inspection contracts.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(ws.db, projectId, leadId, [{ page: oldHome, category: 'home' }], oldStamp);
  sitePages.set('https://turbineco.example.com', {
    url: 'https://turbineco.example.com',
    content:
      oldHome.content +
      ' TurbineCo opened a new turbine engineering center in Abu Dhabi for Middle East utilities.',
    truncated: false,
  });

  // Safe skip 1: disabled by default -> zero fetches, zero AI calls.
  const disabledTick = await ws.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(disabledTick.checked, 0);
  assert.equal(disabledTick.paused, 'disabled');
  assert.equal(fetchCount, 0);
  assert.equal(aiCount, 0);

  // Enable via PUT /api/settings/dna-refresh.
  const enableRes = await ws.adminAgent
    .put('/api/settings/dna-refresh')
    .set(ws.adminHeaders)
    .send({ dna_refresh_enabled: true });
  assert.equal(enableRes.status, 200, enableRes.text);
  assert.equal(enableRes.body.settings.dna_refresh_enabled, true);

  // Safe skip 2: outside Dubai window (14:00 Dubai) -> zero fetches, zero AI calls.
  const windowTick = await ws.dnaRefresh.runDue(DUBAI_14_00);
  assert.equal(windowTick.checked, 0);
  assert.equal(windowTick.paused, 'outside window');
  assert.equal(fetchCount, 0);
  assert.equal(aiCount, 0);

  // Inside Dubai window (23:00 Dubai) -> runs, meters AI usage, suggests requalify without running/queuing it.
  const activeTick = await ws.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(activeTick.checked, 1);
  assert.equal(activeTick.paused, '');
  assert.equal(fetchCount, 1);
  assert.equal(aiCount, 1);

  // Verify real meteredGenerate recorded ai_usage_events row under feature='dna' with project_id & lead_id.
  const usageRows = ws.db
    .prepare(
      "SELECT feature, project_id, lead_id, input_tokens, output_tokens, actor FROM ai_usage_events WHERE feature='dna' AND project_id=? AND lead_id=?",
    )
    .all(projectId, leadId) as Array<{
    feature: string;
    project_id: number;
    lead_id: number;
    input_tokens: number;
    output_tokens: number;
    actor: string;
  }>;
  assert.equal(usageRows.length, 1);
  assert.deepEqual(usageRows[0], {
    feature: 'dna',
    project_id: projectId,
    lead_id: leadId,
    input_tokens: 410,
    output_tokens: 110,
    actor: DNA_REFRESH_ACTOR,
  });

  // Owner decision: zero automatic qualification runs or jobs; only suggestion + notification to owner.
  const qualRuns = (
    ws.db.prepare('SELECT COUNT(*) AS n FROM qualification_runs WHERE lead_id=?').get(leadId) as { n: number }
  ).n;
  const qualJobs = (
    ws.db.prepare('SELECT COUNT(*) AS n FROM qualification_jobs WHERE project_id=?').get(projectId) as { n: number }
  ).n;
  assert.equal(qualRuns, 1, 'must NEVER run automatic requalification');
  assert.equal(qualJobs, 0, 'must NEVER queue automatic qualification jobs');

  const leadChanges = await bda.agent
    .get(`/api/projects/${projectId}/leads/${leadId}/dna/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(leadChanges.status, 200, leadChanges.text);
  assert.equal(leadChanges.body.changes.length, 1);
  assert.equal(leadChanges.body.requalify_suggested, true);
});

test('26. createApp integration: ordinary DNA read (POST .../dna) and qualification (POST .../qualify) save baseline snapshots', async (t) => {
  let currentNow = DUBAI_23_00;
  let refreshAiCalls = 0;

  const sitePages = new Map<string, WebsitePage>([
    [
      'https://dnareadco.example/',
      {
        url: 'https://dnareadco.example/',
        title: 'DnaReadCo',
        content: [
          'DnaReadCo builds robotic palletizers for beverage bottling lines across Europe.',
          'Our assembly center in Stuttgart tests every gantry cell before shipment.',
          'We serve enterprise food producers with spare parts support.',
        ].join(' '),
        truncated: false,
        links: ['https://dnareadco.example/about'],
      },
    ],
    [
      'https://dnareadco.example/about',
      {
        url: 'https://dnareadco.example/about',
        title: 'About DnaReadCo',
        content: 'DnaReadCo employs ninety mechanical engineers focused on high-speed packaging.',
        truncated: false,
      },
    ],
    [
      'https://qualbaseco.example.com/',
      {
        url: 'https://qualbaseco.example.com/',
        title: 'QualBaseCo',
        content: [
          'QualBaseCo manufactures precision vacuum pumps for semiconductor cleanrooms.',
          'Our Munich plant runs automated leak inspection lines around the clock.',
          'Engineering teams customize flange geometries for wafer fabs.',
        ].join(' '),
        truncated: false,
      },
    ],
  ]);

  const ws = await setupFullApp(t, {
    runJobs: false,
    clock: () => currentNow,
    fetchText: async () => 'User-agent: *\nAllow: /\n',
    fetchWebsite: async (url) => {
      const normalized = url.endsWith('/') || url.includes('/about') ? url : url + '/';
      const page = sitePages.get(url) ?? sitePages.get(normalized);
      if (!page) throw new Error('Missing fixture: ' + url);
      return page;
    },
    generate: async (_config, system, input, options) => {
      options?.onUsage?.({ input_tokens: 300, output_tokens: 90 });
      if (system.includes('summarizing website changes')) {
        refreshAiCalls++;
        const candidates = (input as { candidates: Array<{ id: string; text: string }> }).candidates;
        return {
          notes: candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 150) })),
          material: false,
        };
      }
      if (system.includes('candidate official website domains')) return { domains: [] };
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      const qualInput = input as {
        approved_training?: { rubric: { criteria: string[]; exclusions: string[] } };
        evidence?: Array<{ id: string; kind: string }>;
      };
      if (qualInput.approved_training) {
        const siteId = qualInput.evidence?.find((e) => e.kind === 'website')?.id ?? 'E2';
        return {
          decision: 'QUALIFIED',
          score: 100,
          confidence: 90,
          summary: 'Qualifies as an industrial equipment manufacturer.',
          criteria: qualInput.approved_training.rubric.criteria.map((criterion) => ({
            criterion,
            outcome: 'MATCH',
            evidence: 'Confirmed by company website.',
            source_ids: [siteId],
          })),
          exclusions: qualInput.approved_training.rubric.exclusions.map((criterion) => ({
            criterion,
            outcome: 'NO_MATCH',
            evidence: 'Not a pure retailer.',
            source_ids: [siteId],
          })),
          gaps: [],
          next_steps: [],
        };
      }
      const dnaInput = input as { questions?: Array<{ key: string }>; sources?: string };
      const questions = dnaInput.questions ?? [];
      const sourcesStr = dnaInput.sources ?? '';
      const m = /<source id="(\d+)"[^>]*>([\s\S]*?)<\/source>/.exec(sourcesStr);
      const sid = m ? Number(m[1]) : 1;
      const snippet = m ? m[2].trim().slice(0, 60) : '';
      return {
        answers: questions.map((q) => ({
          key: q.key,
          answer: `Summary: ${snippet}`,
          found: Boolean(sid && snippet.length >= 10),
          evidence: sid && snippet.length >= 10 ? [{ source_id: sid, quote: snippet }] : [],
        })),
      };
    },
  });

  const projectId = await ws.createPublishedProject('Snapshot Baseline Project');

  // Part A: Ordinary DNA read (POST .../dna) saves sentence-hash snapshots for crawled pages.
  const dnaLeadRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads`)
    .set(ws.adminHeaders)
    .send({
      name: 'DnaReadCo',
      website: 'https://dnareadco.example/',
      country: 'Germany',
      city: 'Stuttgart',
      industry: 'Automation',
      employee_count: '90',
    });
  assert.equal(dnaLeadRes.status, 201, dnaLeadRes.text);
  const dnaLeadId = dnaLeadRes.body.id as number;

  const runDnaRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${dnaLeadId}/dna`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(runDnaRes.status, 200, runDnaRes.text);

  const dnaSnaps = ws.db
    .prepare('SELECT url, category, sentence_hashes FROM company_page_snapshots WHERE project_id=? AND lead_id=? ORDER BY url')
    .all(projectId, dnaLeadId) as Array<{ url: string; category: string; sentence_hashes: string }>;
  assert.equal(dnaSnaps.length, 2, 'ordinary DNA read must snapshot both home and /about pages');
  assert.ok(!JSON.stringify(dnaSnaps).includes('robotic palletizers'), 'snapshots must store hashes only, never page text');

  // Subsequent manual refresh on unchanged site finishes NO_CHANGE (not BASELINE) with zero refresh AI calls.
  const refreshDnaLead = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${dnaLeadId}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(refreshDnaLead.status, 202, refreshDnaLead.text);
  await ws.dnaRefresh.waitForBackground();
  const dnaRefreshRow = ws.db
    .prepare('SELECT status, input_tokens, output_tokens FROM dna_refresh_runs WHERE id=?')
    .get(refreshDnaLead.body.run_id) as { status: string; input_tokens: number; output_tokens: number };
  assert.equal(dnaRefreshRow.status, 'NO_CHANGE');
  assert.equal(refreshAiCalls, 0);

  // Part B: Ordinary qualification (POST .../qualify) saves baseline snapshots inside its transaction.
  const qualLeadRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads`)
    .set(ws.adminHeaders)
    .send({
      name: 'QualBaseCo',
      website: 'https://qualbaseco.example.com/',
      country: 'Germany',
      city: 'Munich',
      industry: 'Vacuum Systems',
      employee_count: '120',
      contact_name: 'Lukas Meyer',
      contact_role: 'CTO',
      contact_email: 'lukas@qualbaseco.example.com',
      contact_phone: '+49 89 5550100',
    });
  assert.equal(qualLeadRes.status, 201, qualLeadRes.text);
  const qualLeadId = qualLeadRes.body.id as number;

  const qualRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${qualLeadId}/qualify`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(qualRes.status, 200, qualRes.text);

  const qualSnaps = ws.db
    .prepare('SELECT url, sentence_hashes FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
    .all(projectId, qualLeadId) as Array<{ url: string; sentence_hashes: string }>;
  assert.equal(qualSnaps.length, 1, 'qualifyLead must store baseline snapshot');
  assert.ok(!JSON.stringify(qualSnaps).includes('vacuum pumps'), 'snapshots must store hashes only');

  // Unchanged refresh -> NO_CHANGE, 0 refresh AI calls.
  const qualUnchanged = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${qualLeadId}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(qualUnchanged.status, 202, qualUnchanged.text);
  await ws.dnaRefresh.waitForBackground();
  assert.equal(
    (
      ws.db
        .prepare('SELECT status FROM dna_refresh_runs WHERE id=?')
        .get(qualUnchanged.body.run_id) as { status: string }
    ).status,
    'NO_CHANGE',
  );
  assert.equal(refreshAiCalls, 0);

  // After site changes and cooldown passes, manual refresh detects PAGE change and records manual actor in ai_usage_events.
  const addedSentence = 'QualBaseCo launched a magnetic levitation turbopump line for EUV lithography tools.';
  sitePages.set('https://qualbaseco.example.com/', {
    url: 'https://qualbaseco.example.com/',
    title: 'QualBaseCo',
    content: sitePages.get('https://qualbaseco.example.com/')!.content + ' ' + addedSentence,
    truncated: false,
  });
  currentNow = DUBAI_23_00 + 7 * HOUR_MS;
  const qualChanged = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${qualLeadId}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(qualChanged.status, 202, qualChanged.text);
  await ws.dnaRefresh.waitForBackground();
  assert.equal(refreshAiCalls, 1);

  const manualUsage = ws.db
    .prepare(
      "SELECT actor, input_tokens, output_tokens FROM ai_usage_events WHERE feature='dna' AND project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1",
    )
    .get(projectId, qualLeadId) as { actor: string; input_tokens: number; output_tokens: number };
  assert.deepEqual(manualUsage, { actor: 'App Manager', input_tokens: 300, output_tokens: 90 });
});

test('27. createApp integration: auth, CSRF, View-As read-only, settings, role scope (Manager/BDA/Sales/non-member) and no-AI safe skip', async (t) => {
  const ws = await setupFullApp(t, {
    runJobs: false,
    clock: () => DUBAI_23_00,
    fetchText: async () => 'User-agent: *\nAllow: /\n',
    fetchWebsite: async (url) => ({
      url,
      content: 'RoleScopeCo builds precision servo drives for packaging equipment across Europe.',
      truncated: false,
    }),
    generate: async (_config, _system, input, options) => {
      options?.onUsage?.({ input_tokens: 150, output_tokens: 50 });
      const candidates = (input as { candidates?: Array<{ id: string; text: string }> }).candidates ?? [];
      return { notes: candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 140) })), material: false };
    },
  });

  const projA = await ws.createPublishedProject('Role Scope A');
  const projB = await ws.createPublishedProject('Role Scope B');
  const bdaMember = await ws.createUser('rs-bda1', 'BDA Member', 'researcher', [projA]);
  const bdaOutside = await ws.createUser('rs-bda2', 'BDA Outside', 'researcher', [projB]);
  const salesMember = await ws.createUser('rs-sales1', 'Sales Member', 'sales', [projA]);
  const salesOutside = await ws.createUser('rs-sales2', 'Sales Outside', 'sales', [projB]);

  const lead1Res = await ws.adminAgent
    .post(`/api/projects/${projA}/leads`)
    .set(ws.adminHeaders)
    .send({ name: 'BdaOwnedCo', website: 'https://bdaowned.example.com' });
  const lead2Res = await ws.adminAgent
    .post(`/api/projects/${projA}/leads`)
    .set(ws.adminHeaders)
    .send({ name: 'SalesOwnedCo', website: 'https://salesowned.example.com' });
  const lead1 = lead1Res.body.id as number;
  const lead2 = lead2Res.body.id as number;

  const recent = new Date(DUBAI_23_00 - DAY_MS).toISOString();
  ws.db.prepare('UPDATE leads SET assigned_to=? WHERE id=?').run(bdaMember.id, lead1);
  ws.db
    .prepare(
      `INSERT INTO sales_handoffs (project_id,lead_id,note,source,owner_id,given_by_id,given_by,given_at)
       VALUES (?,?,'Warm buyer','NOTE',?,?,?,?)`,
    )
    .run(projA, lead2, salesMember.id, bdaMember.id, bdaMember.name, recent);
  dbInsertChange(ws.db, projA, lead1, 'BdaOwnedCo opened a new showroom.', recent);
  dbInsertChange(ws.db, projA, lead2, 'SalesOwnedCo launched an enterprise plan.', recent);

  // 1. Unauthenticated requests -> 401.
  const anon = request(ws.app);
  assert.equal((await anon.get('/api/settings/dna-refresh')).status, 401);
  assert.equal((await anon.get(`/api/projects/${projA}/changes`)).status, 401);
  assert.equal((await anon.get(`/api/projects/${projA}/leads/${lead1}/dna/changes`)).status, 401);
  assert.equal(
    (await anon.post(`/api/projects/${projA}/leads/${lead1}/dna/refresh`).set('X-Requested-With', 'Innovista')).status,
    401,
  );

  // 2. Missing CSRF token on writes -> 403.
  assert.equal(
    (
      await ws.adminAgent
        .put('/api/settings/dna-refresh')
        .set('X-Requested-With', 'Innovista')
        .send({ dna_daily_max: 20 })
    ).status,
    403,
  );
  assert.equal(
    (
      await ws.adminAgent
        .post(`/api/projects/${projA}/leads/${lead1}/dna/refresh`)
        .set('X-Requested-With', 'Innovista')
        .send({})
    ).status,
    403,
  );

  // 3. Settings: Manager 200 + strict validation 400; BDA & Sales 403.
  assert.equal(
    (
      await ws.adminAgent
        .put('/api/settings/dna-refresh')
        .set(ws.adminHeaders)
        .send({ unknown_setting: 1 })
    ).status,
    400,
  );
  assert.equal(
    (
      await ws.adminAgent
        .put('/api/settings/dna-refresh')
        .set(ws.adminHeaders)
        .send({ dna_weekly_min_score: 45, dna_monthly_min_score: 60 })
    ).status,
    400,
  );
  for (const nonAdmin of [bdaMember, salesMember]) {
    assert.equal(
      (await nonAdmin.agent.get('/api/settings/dna-refresh').set('X-Requested-With', 'Innovista')).status,
      403,
    );
    assert.equal(
      (await nonAdmin.agent.put('/api/settings/dna-refresh').set(nonAdmin.headers).send({ dna_daily_max: 10 })).status,
      403,
    );
  }

  // 4. Role scope on project routes:
  // Assigned BDA: 200 on changes (mine=1 scoped to own lead), 202 on manual refresh.
  const bdaMine = await bdaMember.agent
    .get(`/api/projects/${projA}/changes?days=7&mine=1`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(bdaMine.status, 200, bdaMine.text);
  assert.deepEqual(
    bdaMine.body.changes.map((c: { company_name: string }) => c.company_name),
    ['BdaOwnedCo'],
  );
  const bdaRefresh = await bdaMember.agent
    .post(`/api/projects/${projA}/leads/${lead1}/dna/refresh`)
    .set(bdaMember.headers)
    .send({});
  assert.equal(bdaRefresh.status, 202, bdaRefresh.text);
  await ws.dnaRefresh.waitForBackground();

  // Non-member BDA: 404 on every project-scoped route (no ID probing).
  assert.equal(
    (await bdaOutside.agent.get(`/api/projects/${projA}/leads/${lead1}/dna/changes`).set('X-Requested-With', 'Innovista')).status,
    404,
  );
  assert.equal(
    (await bdaOutside.agent.get(`/api/projects/${projA}/changes`).set('X-Requested-With', 'Innovista')).status,
    404,
  );
  assert.equal(
    (await bdaOutside.agent.post(`/api/projects/${projA}/leads/${lead1}/dna/refresh`).set(bdaOutside.headers).send({})).status,
    404,
  );

  // Sales: 200 on assigned project reads (mine=1 scoped to Sales handoff), 403 on POST refresh (even on unassigned project!), 404 on unassigned project reads.
  const salesLeadChanges = await salesMember.agent
    .get(`/api/projects/${projA}/leads/${lead2}/dna/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(salesLeadChanges.status, 200, salesLeadChanges.text);
  const salesMine = await salesMember.agent
    .get(`/api/projects/${projA}/changes?days=7&mine=1`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(salesMine.status, 200, salesMine.text);
  assert.deepEqual(
    salesMine.body.changes.map((c: { company_name: string }) => c.company_name),
    ['SalesOwnedCo'],
  );
  assert.equal(
    (await salesMember.agent.post(`/api/projects/${projA}/leads/${lead2}/dna/refresh`).set(salesMember.headers).send({})).status,
    403,
  );
  assert.equal(
    (await salesOutside.agent.post(`/api/projects/${projA}/leads/${lead2}/dna/refresh`).set(salesOutside.headers).send({})).status,
    403,
    'salesGuard must refuse Sales POST refresh with 403 before project lookup',
  );
  assert.equal(
    (await salesOutside.agent.get(`/api/projects/${projA}/leads/${lead2}/dna/changes`).set('X-Requested-With', 'Innovista')).status,
    404,
  );
  assert.equal(
    (await salesOutside.agent.get(`/api/projects/${projA}/changes`).set('X-Requested-With', 'Innovista')).status,
    404,
  );

  // 5. Manager View-As mode: blocks writes (403) while allowing reads (200).
  const startViewAs = await ws.adminAgent
    .post('/api/admin/view-as')
    .set(ws.adminHeaders)
    .send({ account_id: bdaMember.id });
  assert.equal(startViewAs.status, 200, startViewAs.text);
  assert.equal(
    (await ws.adminAgent.get('/api/settings/dna-refresh').set('X-Requested-With', 'Innovista')).status,
    200,
  );
  assert.equal(
    (await ws.adminAgent.put('/api/settings/dna-refresh').set(ws.adminHeaders).send({ dna_daily_max: 15 })).status,
    403,
  );
  assert.equal(
    (await ws.adminAgent.post(`/api/projects/${projA}/leads/${lead2}/dna/refresh`).set(ws.adminHeaders).send({})).status,
    403,
  );
  const endViewAs = await ws.adminAgent.delete('/api/admin/view-as').set(ws.adminHeaders);
  assert.equal(endViewAs.status, 200, endViewAs.text);

  // 6. Real createApp without AI key / stub generator -> safe skip on runDue and 409 on manual refresh.
  const noAi = await setupFullApp(t, { runJobs: false, clock: () => DUBAI_23_00 });
  const noAiProj = await noAi.createPublishedProject('No AI Project');
  const noAiLeadRes = await noAi.adminAgent
    .post(`/api/projects/${noAiProj}/leads`)
    .set(noAi.adminHeaders)
    .send({ name: 'NoAiCo', website: 'https://noaico.example.com' });
  const noAiLeadId = noAiLeadRes.body.id as number;

  const noAiManual = await noAi.adminAgent
    .post(`/api/projects/${noAiProj}/leads/${noAiLeadId}/dna/refresh`)
    .set(noAi.adminHeaders)
    .send({});
  assert.equal(noAiManual.status, 409, noAiManual.text);
  assert.equal(noAiManual.body.error, 'Configure an AI provider in Settings first.');

  const enableNoAi = await noAi.adminAgent
    .put('/api/settings/dna-refresh')
    .set(noAi.adminHeaders)
    .send({ dna_refresh_enabled: true });
  assert.equal(enableNoAi.status, 200, enableNoAi.text);
  assert.equal(enableNoAi.body.paused, true);
  assert.equal(enableNoAi.body.pause_reason, 'no ai provider');

  const noAiTick = await noAi.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(noAiTick.checked, 0);
  assert.equal(noAiTick.paused, 'no ai provider');
});

test('28. createApp integration: timer lifecycle (runJobs false vs true, unref, boot stale recovery, disabled safe ticks, stop & DB-close cleanup)', async (t) => {
  // 1. runJobs: false -> timer is NOT started.
  const offDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-timer-off-'));
  const offApp = createApp({ dataDir: offDir, runJobs: false, dnaRefreshIntervalMs: 25 });
  t.after(() => {
    offApp.dnaRefresh.stop();
    if (offApp.db.open) offApp.db.close();
    fs.rmSync(offDir, { recursive: true, force: true });
  });
  assert.equal(offApp.dnaRefresh.isTimerActive(), false, 'runJobs:false must not start timer');

  // 2. Seed a stale RUNNING row before boot, then boot createApp with runJobs: true.
  const onDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-timer-on-'));
  const seeded = openDatabase(onDir);
  const bootTime = DUBAI_23_00;
  const oldStamp = new Date(bootTime - 45 * 60_000).toISOString();
  const seedProj = Number(
    seeded.db
      .prepare(
        `INSERT INTO projects (name,description,website,revision,trained_revision,active_version,created_at,updated_at)
         VALUES ('Boot Proj','','',1,1,1,?,?)`,
      )
      .run(oldStamp, oldStamp).lastInsertRowid,
  );
  seeded.db
    .prepare(
      `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
       VALUES (?,1,1,'{"rubric":{"summary":"S","criteria":["A"],"exclusions":[],"questions":[]}}',?,?)`,
    )
    .run(seedProj, oldStamp, 'Boot Admin');
  const seedLead = Number(
    seeded.db
      .prepare(
        `INSERT INTO leads (project_id,name,name_key,website,website_key,status,score,revision,qualified_revision,training_version,created_at,updated_at)
         VALUES (?,'StaleBootCo','stalebootco','https://staleboot.example.com','staleboot.example.com','QUALIFIED',90,1,1,1,?,?)`,
      )
      .run(seedProj, oldStamp, oldStamp).lastInsertRowid,
  );
  const staleRunId = Number(
    seeded.db
      .prepare(
        `INSERT INTO dna_refresh_runs (project_id,lead_id,trigger,band,status,started_at,created_by)
         VALUES (?,?,'SCHEDULE','WEEKLY','RUNNING',?,?)`,
      )
      .run(seedProj, seedLead, oldStamp, DNA_REFRESH_ACTOR).lastInsertRowid,
  );
  seeded.db.close();

  let fetchCalls = 0;
  let aiCalls = 0;
  const onApp = createApp({
    dataDir: onDir,
    runJobs: true,
    dnaRefreshIntervalMs: 25,
    clock: () => bootTime,
    fetchWebsite: async () => {
      fetchCalls++;
      throw new Error('Must not fetch while disabled');
    },
    generate: async () => {
      aiCalls++;
      return { notes: [], material: false };
    },
  });
  t.after(() => {
    onApp.dnaRefresh.stop();
    if (onApp.db.open) onApp.db.close();
    fs.rmSync(onDir, { recursive: true, force: true });
  });

  // Boot with runJobs: true starts timer, unrefs it, and recovers stale RUNNING row.
  assert.equal(onApp.dnaRefresh.isTimerActive(), true, 'runJobs:true must start timer');
  const recovered = onApp.db
    .prepare('SELECT status, skip_reason, finished_at FROM dna_refresh_runs WHERE id=?')
    .get(staleRunId) as { status: string; skip_reason: string; finished_at: string | null };
  assert.equal(recovered.status, 'FAILED');
  assert.ok(recovered.finished_at !== null);

  // Calling resume() again is idempotent and returns the same unref'd timer handle.
  const handle1 = onApp.dnaRefresh.resume();
  const handle2 = onApp.dnaRefresh.resume();
  assert.ok(handle1 !== null);
  assert.equal(handle1, handle2, 'resume() must be idempotent');
  assert.equal((handle1 as NodeJS.Timeout).hasRef(), false, 'timer must be unrefd');

  // Let several timer intervals fire while refresh is disabled by default -> zero live work.
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(fetchCalls, 0, 'disabled refresh must never fetch on timer tick');
  assert.equal(aiCalls, 0, 'disabled refresh must never call AI on timer tick');

  // Closing the DB clears the timer automatically on the next tick.
  onApp.db.close();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(onApp.dnaRefresh.isTimerActive(), false, 'timer must stop once db.open is false');

  // Explicit stop() also clears an active timer while db is open.
  const stopDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-dna-timer-stop-'));
  const stopApp = createApp({ dataDir: stopDir, runJobs: true, dnaRefreshIntervalMs: 25 });
  t.after(() => {
    stopApp.dnaRefresh.stop();
    if (stopApp.db.open) stopApp.db.close();
    fs.rmSync(stopDir, { recursive: true, force: true });
  });
  assert.equal(stopApp.dnaRefresh.isTimerActive(), true);
  stopApp.dnaRefresh.stop();
  assert.equal(stopApp.dnaRefresh.isTimerActive(), false);
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test('29. createApp integration: fetch guards (robotsRequest + pre-DNS allowUrl) enforced end-to-end on manual API refresh', async (t) => {
  const robotsChecked: string[] = [];
  const blockedHops: string[] = [];
  const fetchedPages: string[] = [];

  const ws = await setupFullApp(t, {
    runJobs: false,
    clock: () => DUBAI_23_00,
    robotsRequest: async (url, options) => {
      robotsChecked.push(url);
      assert.equal(typeof options?.allowUrl, 'function', 'robotsRequest must receive allowUrl');
      assert.equal(options?.allowUrl?.(new URL('http://10.0.0.1/robots.txt')), false);
      return { status: 200, text: 'User-agent: *\nDisallow: /internal/\n' };
    },
    fetchWebsite: async (url, options) => {
      assert.equal(typeof options?.allowUrl, 'function', 'fetchWebsite must receive pre-DNS allowUrl');
      const allowUrl = options!.allowUrl!;
      if (url === 'https://guardco.example.com') {
        fetchedPages.push(url);
        return {
          url,
          content: 'GuardCo builds industrial air scrubbers for semiconductor factories.',
          truncated: false,
          links: [
            'https://guardco.example.com/about',
            'https://guardco.example.com/internal/prices',
            'https://guardco.example.com/hop-offsite',
            'https://guardco.example.com/hop-profile',
          ],
        };
      }
      if (url === 'https://guardco.example.com/about') {
        fetchedPages.push(url);
        return {
          url,
          content: 'GuardCo engineering teams operate from Munich and Graz.',
          truncated: false,
        };
      }
      if (url === 'https://guardco.example.com/hop-offsite') {
        const next = new URL('https://attacker.example.net/steal');
        if (!(await allowUrl(next))) {
          blockedHops.push(next.href);
          throw new Error('Blocked cross-host redirect');
        }
      }
      if (url === 'https://guardco.example.com/hop-profile') {
        const next = new URL('https://www.linkedin.com/company/guardco');
        if (!(await allowUrl(next))) {
          blockedHops.push(next.href);
          throw new Error('Blocked profile redirect');
        }
      }
      throw new Error('Unexpected fetch: ' + url);
    },
    generate: async (_config, _system, _input, options) => {
      options?.onUsage?.({ input_tokens: 100, output_tokens: 40 });
      return { notes: [], material: false };
    },
  });

  const projectId = await ws.createPublishedProject('Guard Integration');
  const leadRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads`)
    .set(ws.adminHeaders)
    .send({ name: 'GuardCo', website: 'https://guardco.example.com' });
  assert.equal(leadRes.status, 201, leadRes.text);
  const leadId = leadRes.body.id as number;

  const refreshRes = await ws.adminAgent
    .post(`/api/projects/${projectId}/leads/${leadId}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(refreshRes.status, 202, refreshRes.text);
  await ws.dnaRefresh.waitForBackground();

  assert.deepEqual(robotsChecked, ['https://guardco.example.com/robots.txt']);
  assert.ok(fetchedPages.includes('https://guardco.example.com'));
  assert.ok(fetchedPages.includes('https://guardco.example.com/about'));
  assert.ok(!fetchedPages.some((u) => u.includes('/internal/')), 'robots-disallowed path must not be fetched');
  assert.ok(blockedHops.includes('https://attacker.example.net/steal'), 'cross-host redirect must be blocked');
  assert.ok(blockedHops.includes('https://www.linkedin.com/company/guardco'), 'profile redirect must be blocked');

  const snapUrls = (
    ws.db
      .prepare('SELECT url FROM company_page_snapshots WHERE project_id=? AND lead_id=? ORDER BY url')
      .all(projectId, leadId) as Array<{ url: string }>
  ).map((r) => r.url);
  assert.deepEqual(snapUrls, ['https://guardco.example.com', 'https://guardco.example.com/about']);
});

test('30. archived project skips eligibility, scheduled runDue and manual refresh, then resumes cleanly after restore', async (t) => {
  let currentNow = DUBAI_23_00;
  const fetchedUrls: string[] = [];
  const aiCompanies: string[] = [];
  const sitePages = new Map<string, WebsitePage>();

  const ws = await setupFullApp(t, {
    runJobs: false,
    clock: () => currentNow,
    fetchText: async () => 'User-agent: *\nAllow: /\n',
    fetchWebsite: async (url) => {
      fetchedUrls.push(url);
      const page = sitePages.get(url);
      if (!page) throw new Error('Missing fixture page: ' + url);
      return page;
    },
    generate: async (_config, _system, input, options) => {
      const typed = input as { company: string; candidates: Array<{ id: string; text: string }> };
      aiCompanies.push(typed.company);
      options?.onUsage?.({ input_tokens: 240, output_tokens: 70 });
      return {
        notes: typed.candidates.slice(0, 1).map((c) => ({
          id: c.id,
          text: c.text.slice(0, 160),
        })),
        material: false,
      };
    },
  });

  const projArchive = await ws.createPublishedProject('Archive DNA Project');
  const projActive = await ws.createPublishedProject('Active DNA Project');
  const bdaMember = await ws.createUser('arch-dna-bda1', 'Archive BDA', 'researcher', [projArchive]);
  const bdaOutside = await ws.createUser('arch-dna-bda2', 'Outside BDA', 'researcher', [projActive]);
  const salesMember = await ws.createUser('arch-dna-sales1', 'Archive Sales', 'sales', [projArchive]);

  const seedEligibleLead = async (
    projectId: number,
    name: string,
    url: string,
    score: number,
    assignedTo: number | null,
  ) => {
    const created = await ws.adminAgent
      .post(`/api/projects/${projectId}/leads`)
      .set(ws.adminHeaders)
      .send({ name, website: url });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;
    const oldStamp = new Date(DUBAI_23_00 - 15 * DAY_MS).toISOString();
    const qRunId = Number(
      ws.db
        .prepare(
          `INSERT INTO qualification_runs
             (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by,input_tokens,output_tokens)
           VALUES (?,?,1,1,'{"decision":"QUALIFIED"}','[]','gemini','gemini-2.5-flash',?,?,100,40)`,
        )
        .run(projectId, leadId, oldStamp, 'App Manager').lastInsertRowid,
    );
    ws.db
      .prepare(
        `UPDATE leads SET status='QUALIFIED', score=?, latest_run_id=?, training_version=1, qualified_revision=revision, assigned_to=?
         WHERE id=? AND project_id=?`,
      )
      .run(score, qRunId, assignedTo, leadId, projectId);

    const basePage: WebsitePage = {
      url,
      content: [
        `${name} builds industrial heat exchangers for chemical plants in Europe.`,
        `${name} operates testing laboratories in Hamburg and Antwerp.`,
        `${name} provides preventive maintenance contracts for process operators.`,
      ].join(' '),
      truncated: false,
    };
    saveSnapshot(ws.db, projectId, leadId, [{ page: basePage, category: 'home' }], oldStamp);
    sitePages.set(url, {
      url,
      content:
        basePage.content +
        ` ${name} opened a new manufacturing workshop in Rotterdam for modular assemblies.`,
      truncated: false,
    });
    return { leadId, basePage };
  };

  const { leadId: leadArchive, basePage: archiveBasePage } = await seedEligibleLead(
    projArchive,
    'ArchiveCo',
    'https://archiveco.example.com',
    90,
    bdaMember.id,
  );
  const { leadId: leadActive } = await seedEligibleLead(
    projActive,
    'ActiveCo',
    'https://activeco.example.com',
    85,
    bdaOutside.id,
  );

  const histAt = new Date(DUBAI_23_00 - 2 * DAY_MS).toISOString();
  dbInsertChange(ws.db, projArchive, leadArchive, 'ArchiveCo expanded into Benelux.', histAt);

  const enableRes = await ws.adminAgent
    .put('/api/settings/dna-refresh')
    .set(ws.adminHeaders)
    .send({ dna_refresh_enabled: true });
  assert.equal(enableRes.status, 200, enableRes.text);

  // Before archive: both projects' leads are eligible and ArchiveCo has a scheduled next_due_at.
  assert.deepEqual(
    ws.dnaRefresh.listDueLeads(DUBAI_23_00).map((r) => r.id),
    [leadArchive, leadActive],
  );
  const beforeArchiveChanges = await ws.adminAgent
    .get(`/api/projects/${projArchive}/leads/${leadArchive}/dna/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(beforeArchiveChanges.status, 200, beforeArchiveChanges.text);
  assert.ok(beforeArchiveChanges.body.next_due_at !== null, 'active project lead must have next_due_at');
  assert.equal(beforeArchiveChanges.body.changes.length, 1);

  // Archive projArchive.
  const archiveRes = await ws.adminAgent
    .post(`/api/projects/${projArchive}/archive`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(archiveRes.status, 200, archiveRes.text);

  // Eligibility: archived project lead excluded from listDueLeads and next_due_at is null (read-only 200).
  assert.deepEqual(
    ws.dnaRefresh.listDueLeads(DUBAI_23_00).map((r) => r.id),
    [leadActive],
  );
  const archivedLeadChanges = await ws.adminAgent
    .get(`/api/projects/${projArchive}/leads/${leadArchive}/dna/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(archivedLeadChanges.status, 200, archivedLeadChanges.text);
  assert.equal(archivedLeadChanges.body.next_due_at, null, 'archived project lead must not be due');
  assert.equal(archivedLeadChanges.body.changes.length, 1, 'stored change history stays readable');

  const archivedProjChanges = await ws.adminAgent
    .get(`/api/projects/${projArchive}/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(archivedProjChanges.status, 200, archivedProjChanges.text);
  assert.equal(archivedProjChanges.body.changes.length, 1);

  // Manual refresh refused for Manager and assigned BDA (409), 404 for outsider BDA, 403 for Sales.
  const mgrArchived = await ws.adminAgent
    .post(`/api/projects/${projArchive}/leads/${leadArchive}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(mgrArchived.status, 409, mgrArchived.text);
  assert.equal(mgrArchived.body.error, 'This project is archived. Restore it first.');

  const bdaArchived = await bdaMember.agent
    .post(`/api/projects/${projArchive}/leads/${leadArchive}/dna/refresh`)
    .set(bdaMember.headers)
    .send({});
  assert.equal(bdaArchived.status, 409, bdaArchived.text);
  assert.equal(bdaArchived.body.error, 'This project is archived. Restore it first.');

  const outsideArchived = await bdaOutside.agent
    .post(`/api/projects/${projArchive}/leads/${leadArchive}/dna/refresh`)
    .set(bdaOutside.headers)
    .send({});
  assert.equal(outsideArchived.status, 404, outsideArchived.text);

  const salesArchived = await salesMember.agent
    .post(`/api/projects/${projArchive}/leads/${leadArchive}/dna/refresh`)
    .set(salesMember.headers)
    .send({});
  assert.equal(salesArchived.status, 403, salesArchived.text);

  // Direct refreshOne also refuses archived projects with 409 and creates zero run rows.
  await assert.rejects(
    () =>
      ws.dnaRefresh.refreshOne(
        getProject(ws.db, projArchive),
        leadArchive,
        'App Manager',
        'MANUAL',
        DUBAI_23_00,
      ),
    (err: unknown) =>
      err instanceof HttpError &&
      err.status === 409 &&
      err.message === 'This project is archived. Restore it first.',
  );

  // Scheduled runDue runs only the active project, never the archived project.
  const tickWhileArchived = await ws.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(tickWhileArchived.checked, 1);
  assert.equal(tickWhileArchived.paused, '');
  assert.deepEqual(fetchedUrls, ['https://activeco.example.com']);
  assert.deepEqual(aiCompanies, ['ActiveCo']);
  assert.equal(
    (
      ws.db
        .prepare('SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE project_id=?')
        .get(projArchive) as { n: number }
    ).n,
    0,
  );

  // Restore projArchive: eligibility, scheduled refresh, and manual refresh all resume cleanly.
  const restoreRes = await ws.adminAgent
    .post(`/api/projects/${projArchive}/restore`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(restoreRes.status, 200, restoreRes.text);

  assert.deepEqual(
    ws.dnaRefresh.listDueLeads(DUBAI_23_00).map((r) => r.id),
    [leadArchive],
  );
  const restoredChanges = await ws.adminAgent
    .get(`/api/projects/${projArchive}/leads/${leadArchive}/dna/changes`)
    .set('X-Requested-With', 'Innovista');
  assert.equal(restoredChanges.status, 200, restoredChanges.text);
  assert.ok(restoredChanges.body.next_due_at !== null, 'restored project lead must be eligible again');

  const tickAfterRestore = await ws.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(tickAfterRestore.checked, 1);
  assert.equal(tickAfterRestore.paused, '');
  assert.deepEqual(fetchedUrls, ['https://activeco.example.com', 'https://archiveco.example.com']);
  assert.deepEqual(aiCompanies, ['ActiveCo', 'ArchiveCo']);

  // After cooldown passes, manual refresh on the restored project succeeds (202 -> CHANGED).
  currentNow = DUBAI_23_00 + 7 * HOUR_MS;
  sitePages.set('https://archiveco.example.com', {
    url: 'https://archiveco.example.com',
    content:
      archiveBasePage.content +
      ' ArchiveCo opened a new manufacturing workshop in Rotterdam for modular assemblies.' +
      ' ArchiveCo launched a high-pressure titanium plate exchanger series for offshore rigs.',
    truncated: false,
  });
  const manualAfterRestore = await ws.adminAgent
    .post(`/api/projects/${projArchive}/leads/${leadArchive}/dna/refresh`)
    .set(ws.adminHeaders)
    .send({});
  assert.equal(manualAfterRestore.status, 202, manualAfterRestore.text);
  await ws.dnaRefresh.waitForBackground();

  const manualRun = ws.db
    .prepare('SELECT status FROM dna_refresh_runs WHERE id=?')
    .get(manualAfterRestore.body.run_id) as { status: string };
  assert.equal(manualRun.status, 'CHANGED');

  // Standalone route guard (without createApp archive middleware) enforces the same 409/404/403 split.
  const h = createHarness(t);
  const hLead = h.insertQualifiedLead({
    projectId: h.projectA,
    name: 'StandaloneArchCo',
    website: 'https://standalonearch.example.com',
  });
  h.db
    .prepare('UPDATE projects SET archived_at=?, archived_by=? WHERE id=?')
    .run(new Date(DUBAI_23_00).toISOString(), h.manager.name, h.projectA);

  const hMgr = await h.asUser(h.manager).post(`/projects/${h.projectA}/leads/${hLead}/dna/refresh`);
  assert.equal(hMgr.status, 409, hMgr.text);
  assert.equal(hMgr.body.error, 'This project is archived. Restore it first.');

  const hBda = await h.asUser(h.bda1).post(`/projects/${h.projectA}/leads/${hLead}/dna/refresh`);
  assert.equal(hBda.status, 409, hBda.text);
  assert.equal(hBda.body.error, 'This project is archived. Restore it first.');

  const hOutside = await h.asUser(h.bda2).post(`/projects/${h.projectA}/leads/${hLead}/dna/refresh`);
  assert.equal(hOutside.status, 404, hOutside.text);

  const hSales = await h.asUser(h.sales1).post(`/projects/${h.projectA}/leads/${hLead}/dna/refresh`);
  assert.equal(hSales.status, 403, hSales.text);
});

test('31. archiving a project mid-fetch, mid-AI or mid-batch skips cleanly without writes, then resumes after restore', async (t) => {
  const fetchedUrls: string[] = [];
  let onFetch: ((url: string) => void) | null = null;
  let onAi: (() => void) | null = null;
  let aiCallCount = 0;

  const h = createHarness(t, {
    fetchText: async () => 'User-agent: *\nAllow: /\n',
    fetchPage: async (url) => {
      fetchedUrls.push(url);
      onFetch?.(url);
      const page = h.pagesByUrl.get(url);
      if (!page) throw new Error('Missing fixture: ' + url);
      return page;
    },
    generate: async (_config, _system, input, options) => {
      aiCallCount++;
      options?.onUsage?.({ input_tokens: 200, output_tokens: 60 });
      onAi?.();
      const typed = input as { candidates: Array<{ id: string; text: string }> };
      return {
        notes: typed.candidates.slice(0, 1).map((c) => ({ id: c.id, text: c.text.slice(0, 150) })),
        material: true,
      };
    },
  });

  const earlier = new Date(DUBAI_23_00 - 10 * DAY_MS).toISOString();
  const archiveStamp = new Date(DUBAI_23_00).toISOString();
  const archiveProject = (projectId: number) => {
    h.db
      .prepare('UPDATE projects SET archived_at=?, archived_by=? WHERE id=?')
      .run(archiveStamp, h.manager.name, projectId);
  };
  const restoreProject = (projectId: number) => {
    h.db.prepare("UPDATE projects SET archived_at=NULL, archived_by='' WHERE id=?").run(projectId);
  };

  const leadA = h.insertQualifiedLead({
    projectId: h.projectA,
    name: 'InFlightCo',
    website: 'https://inflightco.example.com',
    score: 90,
    assignedTo: h.bda1.id,
  });
  const basePage: WebsitePage = {
    url: 'https://inflightco.example.com',
    content: [
      'InFlightCo manufactures precision pneumatic valves for cleanroom laboratories.',
      'InFlightCo operates engineering offices in Basel and Zurich.',
      'InFlightCo serves pharmaceutical equipment builders across Europe.',
    ].join(' '),
    truncated: false,
  };
  saveSnapshot(h.db, h.projectA, leadA, [{ page: basePage, category: 'home' }], earlier);
  h.pagesByUrl.set('https://inflightco.example.com', {
    url: 'https://inflightco.example.com',
    content:
      basePage.content +
      ' InFlightCo opened an automated cleanroom assembly hall in Munich for biopharma valves.',
    truncated: false,
  });

  // 1. Archive mid-fetch -> SKIPPED with 'Project was archived.', zero AI, zero writes.
  onFetch = (url) => {
    if (url === 'https://inflightco.example.com') archiveProject(h.projectA);
  };
  const midFetchRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadA,
    h.manager.name,
    'MANUAL',
    DUBAI_23_00,
  );
  onFetch = null;

  assert.equal(midFetchRes.status, 'SKIPPED');
  assert.equal(midFetchRes.skip_reason, 'Project was archived.');
  assert.equal(aiCallCount, 0);
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=?')
        .get(h.projectA) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM notifications WHERE project_id=?')
        .get(h.projectA) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT fetched_at FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
        .get(h.projectA, leadA) as { fetched_at: string }
    ).fetched_at,
    earlier,
  );

  // 2. Restore and archive mid-AI -> immediate retry works (no cooldown/lock), skips commit cleanly.
  restoreProject(h.projectA);
  onAi = () => {
    archiveProject(h.projectA);
  };
  const midAiRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadA,
    h.manager.name,
    'MANUAL',
    DUBAI_23_00,
  );
  onAi = null;

  assert.equal(midAiRes.status, 'SKIPPED');
  assert.equal(midAiRes.skip_reason, 'Project was archived.');
  assert.equal(midAiRes.input_tokens, 200);
  assert.equal(midAiRes.output_tokens, 60);
  assert.equal(aiCallCount, 1);

  const midAiRow = h.db
    .prepare('SELECT status, skip_reason, reserved_tokens, input_tokens, output_tokens FROM dna_refresh_runs WHERE id=?')
    .get(midAiRes.run_id) as {
    status: string;
    skip_reason: string;
    reserved_tokens: number;
    input_tokens: number;
    output_tokens: number;
  };
  assert.deepEqual(midAiRow, {
    status: 'SKIPPED',
    skip_reason: 'Project was archived.',
    reserved_tokens: 0,
    input_tokens: 200,
    output_tokens: 60,
  });
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=?')
        .get(h.projectA) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM notifications WHERE project_id=?')
        .get(h.projectA) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT fetched_at FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
        .get(h.projectA, leadA) as { fetched_at: string }
    ).fetched_at,
    earlier,
  );

  // 3. Restore again -> immediate manual refresh now completes and writes change + snapshot.
  restoreProject(h.projectA);
  const afterRestoreRes = await h.dnaRefresh.refreshOne(
    getProject(h.db, h.projectA),
    leadA,
    h.manager.name,
    'MANUAL',
    DUBAI_23_00,
  );
  assert.equal(afterRestoreRes.status, 'CHANGED');
  assert.equal(afterRestoreRes.notes_saved, 1);
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM company_changes WHERE project_id=? AND lead_id=?')
        .get(h.projectA, leadA) as { n: number }
    ).n,
    1,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT fetched_at FROM company_page_snapshots WHERE project_id=? AND lead_id=?')
        .get(h.projectA, leadA) as { fetched_at: string }
    ).fetched_at,
    archiveStamp,
  );

  // 4. Mid-batch archive during runDue: projectD archived while projectC runs -> skipped with zero
  // fetches, zero runs and zero pause notifications (even when daily cap is reached), then runs after restore.
  const projectC = h.createProject('Batch Active C', true);
  const projectD = h.createProject('Batch Archived D', true);
  const leadC = h.insertQualifiedLead({
    projectId: projectC,
    name: 'BatchActiveCo',
    website: 'https://batchactive.example.com',
    score: 95,
  });
  const leadD = h.insertQualifiedLead({
    projectId: projectD,
    name: 'BatchArchivedCo',
    website: 'https://batcharchived.example.com',
    score: 85,
  });
  h.pagesByUrl.set('https://batchactive.example.com', {
    url: 'https://batchactive.example.com',
    content: 'BatchActiveCo builds hydraulic actuators for marine steering systems.',
    truncated: false,
  });
  h.pagesByUrl.set('https://batcharchived.example.com', {
    url: 'https://batcharchived.example.com',
    content: 'BatchArchivedCo builds rotary compressors for food processing plants.',
    truncated: false,
  });

  // 1 completed run already exists today (afterRestoreRes); dna_daily_max=2 means projectC fills the cap.
  setDnaSettings(h.db, { dna_refresh_enabled: true, dna_daily_max: 2 }, h.manager.name);
  fetchedUrls.length = 0;
  onFetch = (url) => {
    if (url === 'https://batchactive.example.com') {
      archiveProject(projectD);
    }
  };
  const batchRes = await h.dnaRefresh.runDue(DUBAI_23_00);
  onFetch = null;

  assert.equal(batchRes.checked, 1);
  assert.equal(batchRes.paused, '');
  assert.deepEqual(fetchedUrls, ['https://batchactive.example.com']);
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE project_id=?')
        .get(projectD) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM notifications WHERE project_id=?')
        .get(projectD) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      h.db
        .prepare('SELECT COUNT(*) AS n FROM dna_refresh_runs WHERE project_id=? AND lead_id=?')
        .get(projectC, leadC) as { n: number }
    ).n,
    1,
  );

  // Restore projectD and lift daily cap -> scheduled runDue now picks up leadD cleanly.
  restoreProject(projectD);
  setDnaSettings(h.db, { dna_daily_max: 10 }, h.manager.name);
  const restoredBatchRes = await h.dnaRefresh.runDue(DUBAI_23_00);
  assert.equal(restoredBatchRes.checked, 1);
  assert.equal(restoredBatchRes.paused, '');
  assert.deepEqual(fetchedUrls, [
    'https://batchactive.example.com',
    'https://batcharchived.example.com',
  ]);
  assert.equal(
    (
      h.db
        .prepare('SELECT status FROM dna_refresh_runs WHERE project_id=? AND lead_id=?')
        .get(projectD, leadD) as { status: string }
    ).status,
    'BASELINE',
  );
});
