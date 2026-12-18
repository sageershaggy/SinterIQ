import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';
import type { CheckOutcomeRow, CheckOutcomesReport } from '../shared/check-outcomes';

const adminPassword = 'Disposable-c3-outcomes-admin-2026!';
const memberPassword = 'Disposable-c3-outcomes-member-2026!';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-check-outcomes-'));
  const fixedNow = Date.UTC(2026, 6, 15, 12, 0, 0); // 2026-07-15T12:00:00Z
  const instance = createApp({
    dataDir: dir,
    generate: noAi,
    clock: () => fixedNow,
    runJobs: false,
  });

  const makeCall =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  const adminAgent = request.agent(instance.app);
  const setup = await makeCall(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Outcomes',
    username: 'c3-outcomes-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin: Caller = {
    id: setup.body.user.id as number,
    call: makeCall(adminAgent, setup.body.csrf_token as string),
  };

  const projectId = (await admin.call('post', '/projects', { name: 'Quality Report Project' })).body
    .id as number;

  // Seed training versions 1 and 2 so FK on qualification_runs is satisfied.
  const snap = JSON.stringify({
    project: { name: 'Quality Report Project', description: '', website: '' },
    rubric: { summary: '', criteria: [], exclusions: [], questions: [] },
    sources: [],
  });
  instance.db
    .prepare(
      `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
       VALUES (?, 1, 1, ?, '2026-01-01T00:00:00.000Z', 'Manager Outcomes'),
              (?, 2, 2, ?, '2026-04-01T00:00:00.000Z', 'Manager Outcomes')`,
    )
    .run(projectId, snap, projectId, snap);

  async function createUser(username: string, name: string, role: Role): Promise<Caller> {
    const res = await admin.call('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (role !== 'admin') {
      await admin.call('put', `/users/${id}/projects`, { project_ids: [projectId] });
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCall(agent, login.body.csrf_token as string) };
  }

  function seedCheckedCompany(opts: {
    name: string;
    createdAt: string;
    version: number;
    score: number;
    services?: string[];
    channel?: string;
    cameToUs?: boolean;
    qualifiedByPerson?: boolean;
    replied?: boolean;
    positiveReply?: boolean;
    callBooked?: boolean;
    won?: { monthly: number; currency: string };
  }): number {
    const serviceFit = JSON.stringify(
      (opts.services ?? []).map((category) => ({ category, fit: 'GOOD' })),
    );
    const leadId = Number(
      instance.db
        .prepare(
          `INSERT INTO leads (
             project_id, name, name_key, website, website_key, status, score, confidence,
             training_version, qualified_revision, service_fit, channel, created_via,
             came_to_us_at, created_at, updated_at
           ) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?)`,
        )
        .run(
          projectId,
          opts.name,
          opts.name.toLowerCase().replace(/[^a-z0-9]/g, ''),
          '',
          '',
          opts.score >= 50 ? 'QUALIFIED' : 'NOT_A_TARGET',
          opts.score,
          80,
          opts.version,
          serviceFit,
          opts.channel ?? 'Database',
          'import',
          opts.cameToUs ? opts.createdAt : null,
          opts.createdAt,
          opts.createdAt,
        ).lastInsertRowid,
    );
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs (
             project_id, lead_id, training_version, lead_revision,
             result_json, evidence_json, provider, model, created_at, created_by
           ) VALUES (?,?,?,1,?, '[]', 'fake', 'fake', ?, 'Manager Outcomes')`,
        )
        .run(
          projectId,
          leadId,
          opts.version,
          JSON.stringify({ decision: opts.score >= 50 ? 'QUALIFIED' : 'NOT_A_TARGET', score: opts.score }),
          opts.createdAt,
        ).lastInsertRowid,
    );
    instance.db.prepare('UPDATE leads SET latest_run_id=? WHERE id=?').run(runId, leadId);

    if (opts.qualifiedByPerson) {
      instance.db
        .prepare(
          `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'NEW','QUALIFIED',?,'Manager Outcomes',?,'person','')`,
        )
        .run(projectId, leadId, admin.id, opts.createdAt);
    }
    if (opts.replied || opts.positiveReply) {
      instance.db
        .prepare(
          `INSERT INTO incoming_messages (
             account_key, mailbox_project_id, project_id, lead_id, uid_validity, uid,
             internet_message_id, references_json,
             from_email, from_name, to_email, subject, body, received_at,
             reply_category, created_at
           ) VALUES ('test-inbox',?,?,?,'1',?,?, '[]', ?, 'Buyer', 'us@imt.example', 'Re: Hi', 'Interested', ?, ?, ?)`,
        )
        .run(
          projectId,
          projectId,
          leadId,
          leadId,
          `<msg-${leadId}@co.example>`,
          `buyer${leadId}@co.example`,
          opts.createdAt,
          opts.positiveReply ? 'INTERESTED' : 'QUESTION',
          opts.createdAt,
        );
    }
    if (opts.callBooked) {
      instance.db
        .prepare(
          `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'REPLIED','CALL_BOOKED',?,'Manager Outcomes',?,'person','')`,
        )
        .run(projectId, leadId, admin.id, opts.createdAt);
    }
    if (opts.won) {
      instance.db
        .prepare(
          `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'CALL_BOOKED','WON',?,'Manager Outcomes',?,'person','')`,
        )
        .run(projectId, leadId, admin.id, opts.createdAt);
      instance.db
        .prepare(
          `INSERT INTO deals (project_id,lead_id,outcome,plan,monthly_value,currency,created_by_id,created_by,created_at,updated_at)
           VALUES (?,?,'WON','Pro',?,?,?,'Manager Outcomes',?,?)`,
        )
        .run(projectId, leadId, opts.won.monthly, opts.won.currency, admin.id, opts.createdAt, opts.createdAt);
    }
    return leadId;
  }

  return {
    ...instance,
    dir,
    admin,
    projectId,
    createUser,
    seedCheckedCompany,
    cleanup() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('check outcomes report: Manager-only access, View as & archived project readable', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  const bda = await fx.createUser('co-bda', 'CO BDA', 'researcher');
  const sales = await fx.createUser('co-sales', 'CO Sales', 'sales');

  assert.equal((await bda.call('get', `/projects/${fx.projectId}/reports/check-outcomes`)).status, 403);
  assert.equal((await sales.call('get', `/projects/${fx.projectId}/reports/check-outcomes`)).status, 403);
  assert.equal((await fx.admin.call('get', '/projects/999999/reports/check-outcomes')).status, 404);

  const ok = await fx.admin.call('get', `/projects/${fx.projectId}/reports/check-outcomes`);
  assert.equal(ok.status, 200, ok.text);

  // View as allows read-only GET.
  await fx.admin.call('post', '/admin/view-as', { account_id: bda.id });
  assert.equal((await fx.admin.call('get', `/projects/${fx.projectId}/reports/check-outcomes`)).status, 200);
  await fx.admin.call('delete', '/admin/view-as');

  // Archived project still readable via GET.
  await fx.admin.call('post', `/projects/${fx.projectId}/archive`, {});
  assert.equal((await fx.admin.call('get', `/projects/${fx.projectId}/reports/check-outcomes`)).status, 200);
});

test('check outcomes report: breaks down by version, score band, service, source and month; separates too-new (<30d) and flags too-few (<10)', async (t) => {
  const fx = await createFixture();
  t.after(() => fx.cleanup());

  // Seed 10 mature companies (>= 30 days before 2026-07-15) in band 80-100, v2, SEO, Database, 2026-05.
  for (let i = 0; i < 10; i++) {
    fx.seedCheckedCompany({
      name: `High Fit Co ${i}`,
      createdAt: '2026-05-10T10:00:00.000Z',
      version: 2,
      score: 85,
      services: ['SEO'],
      channel: 'Database',
      qualifiedByPerson: i < 8,
      replied: i < 5,
      positiveReply: i < 3,
      callBooked: i < 2,
      won: i === 0 ? { monthly: 3000, currency: 'USD' } : i === 1 ? { monthly: 2000, currency: 'EUR' } : undefined,
    });
  }

  fx.db.prepare(`INSERT INTO opportunities(project_id,lead_id,name,stage,monthly_value,currency,created_at,updated_at,closed_at)
    SELECT project_id,id,'Extra','WON',750,'USD',created_at,updated_at,updated_at FROM leads
    WHERE project_id=? AND name IN ('High Fit Co 0','High Fit Co 2')`).run(fx.projectId);

  // Seed 2 mature companies in band 50-59, v1, Web Design, LinkedIn ad (came_to_us), 2026-04 -> sample < 10 ("too few to tell").
  for (let i = 0; i < 2; i++) {
    fx.seedCheckedCompany({
      name: `Mid Fit Co ${i}`,
      createdAt: '2026-04-05T10:00:00.000Z',
      version: 1,
      score: 55,
      services: ['Web Design'],
      channel: 'LinkedIn ad',
      cameToUs: true,
      qualifiedByPerson: i === 0,
    });
  }

  // Seed 3 "too new" companies (< 30 days before 2026-07-15, e.g. 2026-07-05) in band 80-100 -> MUST be counted in too_new, NOT checked!
  for (let i = 0; i < 3; i++) {
    fx.seedCheckedCompany({
      name: `Fresh Co ${i}`,
      createdAt: '2026-07-05T10:00:00.000Z',
      version: 2,
      score: 90,
      services: ['SEO'],
      channel: 'Database',
      qualifiedByPerson: true,
    });
  }

  const res = await fx.admin.call('get', `/projects/${fx.projectId}/reports/check-outcomes`);
  assert.equal(res.status, 200, res.text);
  const report = res.body as CheckOutcomesReport;

  // Overall summary: 12 mature checked, 3 too new.
  assert.equal(report.min_sample, 10);
  assert.equal(report.maturity_days, 30);
  assert.equal(report.summary.checked, 12);
  assert.equal(report.summary.too_new, 3);
  assert.equal(report.summary.too_few_to_tell, false);
  assert.equal(report.summary.qualified_by_person.count, 9);
  assert.equal(report.summary.replied.count, 5);
  assert.equal(report.summary.positive_reply.count, 3);
  assert.equal(report.summary.call_booked.count, 2);
  assert.equal(report.summary.won.count, 2);
  // Revenue kept separate per currency, never combined.
  assert.deepEqual(report.summary.revenue_won, [
    { currency: 'USD', amount: 4500 },
    { currency: 'EUR', amount: 2000 },
  ]);

  // Score band breakdown has all 4 standard bands.
  assert.deepEqual(
    report.by_score_band.map((r: CheckOutcomeRow) => r.key),
    ['0-49', '50-59', '60-79', '80-100'],
  );
  const band80 = report.by_score_band.find((r) => r.key === '80-100')!;
  assert.equal(band80.checked, 10);
  assert.equal(band80.too_new, 3);
  assert.equal(band80.too_few_to_tell, false);
  assert.equal(band80.qualified_by_person.count, 8);
  assert.equal(band80.qualified_by_person.rate, 80);
  assert.equal(band80.replied.count, 5);
  assert.equal(band80.replied.rate, 50);
  assert.equal(band80.positive_reply.count, 3);
  assert.equal(band80.positive_reply.rate, 30);
  assert.equal(band80.call_booked.count, 2);
  assert.equal(band80.won.count, 2);
  assert.equal(band80.won.rate, 20);

  const band50 = report.by_score_band.find((r) => r.key === '50-59')!;
  assert.equal(band50.checked, 2);
  assert.equal(band50.too_few_to_tell, true);
  assert.equal(band50.qualified_by_person.count, 1);
  assert.equal(band50.qualified_by_person.rate, 50);

  // Training version breakdown
  const v2 = report.by_training_version.find((r) => r.key === 'v2')!;
  assert.equal(v2.checked, 10);
  assert.equal(v2.too_new, 3);
  assert.equal(v2.too_few_to_tell, false);
  const v1 = report.by_training_version.find((r) => r.key === 'v1')!;
  assert.equal(v1.checked, 2);
  assert.equal(v1.too_few_to_tell, true);

  // Service breakdown
  const seo = report.by_service.find((r) => r.label === 'SEO')!;
  assert.equal(seo.checked, 10);
  assert.equal(seo.too_new, 3);
  assert.equal(seo.won.count, 2);

  // Source breakdown
  const dbSource = report.by_source.find((r) => r.label === 'Database')!;
  assert.equal(dbSource.checked, 10);
  const liSource = report.by_source.find((r) => r.label === 'LinkedIn ad')!;
  assert.equal(liSource.checked, 2);
  assert.equal(liSource.too_few_to_tell, true);

  // Month breakdown: 2026-07 has 0 mature + 3 too_new, 2026-05 has 10 mature, 2026-04 has 2 mature.
  const jul = report.by_month.find((r) => r.key === '2026-07')!;
  assert.equal(jul.checked, 0);
  assert.equal(jul.too_new, 3);
  assert.equal(jul.too_few_to_tell, true);
  assert.equal(jul.won.rate, null);
  const may = report.by_month.find((r) => r.key === '2026-05')!;
  assert.equal(may.checked, 10);
  assert.equal(may.too_few_to_tell, false);
});
