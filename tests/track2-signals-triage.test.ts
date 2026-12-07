import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { createSignal } from '../server/signals';
import type { Project } from '../shared/types';
import type { UpworkJobMetadata } from '../shared/upwork';

const password = 'Disposable-track2-triage-2026';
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

async function fixture(t: TestContext, opts: { publishTraining?: boolean; aiKey?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-triage-'));
  const app = createApp({
    dataDir,
    runJobs: false,
    generate: async () => ({
      company_name: '',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'We need help integrating our CRM.',
      posted_at: '2026-12-07',
    }),
  });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  if (opts.aiKey !== false) {
    // Seed an AI provider key so qualificationJobs.aiReady() returns true
    app.db
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_provider', 'openai')")
      .run();
    app.db
      .prepare(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('ai_api_key', 'test-dummy-key')",
      )
      .run();
  }

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Triage Admin',
    username: 'triage-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const created = await admin('post', '/projects').send({ name: 'Triage Project' });
  assert.equal(created.status, 201);
  const project = created.body as Project;

  if (opts.publishTraining !== false) {
    app.db
      .prepare(
        `INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by)
         VALUES (?,1,?,?,?,?)`,
      )
      .run(
        project.id,
        project.revision,
        JSON.stringify({
          project,
          sources: [],
          rubric: {
            summary: 'CRM projects',
            criteria: ['Needs CRM integration'],
            exclusions: [],
            questions: [],
            categories: [{ name: 'CRM integration', description: 'CRM' }],
          },
        }),
        new Date().toISOString(),
        'Triage Admin',
      );
    app.db
      .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
      .run(project.id);
  }

  // Re-read project row for direct createSignal helper
  const freshProject = app.db
    .prepare('SELECT * FROM projects WHERE id=?')
    .get(project.id) as Project;

  return { ...app, admin, project: freshProject };
}

test('PATCH /signals/:id/company unblocks accept, refuses non-NEW signals, and validates URLs', async (t) => {
  const f = await fixture(t);
  const base = `/projects/${f.project.id}/signals`;

  // Signal with no company_name extracted
  const saved = await f.admin('post', base).send({
    url: 'https://news.ycombinator.com/item?id=9001',
    title: 'Looking for CRM help',
    text: 'We need help integrating our CRM.',
  });
  assert.equal(saved.status, 201);
  const sigId = saved.body.signal.id as number;
  assert.equal(saved.body.signal.company_name, '');

  // Accept fails 409 because company_name is blank
  assert.equal((await f.admin('post', `${base}/${sigId}/accept`)).status, 409);

  // Invalid and private/localhost URLs -> 400
  for (const badSite of [
    'ftp://kestrel.example',
    'http://127.0.0.1:8080',
    'http://localhost/admin',
    'https://secret.internal',
    'https://intranet',
  ]) {
    const res = await f.admin('patch', `${base}/${sigId}/company`).send({
      company_name: 'Kestrel Robotics',
      company_website: badSite,
    });
    assert.equal(res.status, 400, `Expected 400 for ${badSite}, got ${res.status}: ${res.text}`);
  }

  // Valid PATCH sets company_name and company_website
  const edited = await f.admin('patch', `${base}/${sigId}/company`).send({
    company_name: 'Kestrel Robotics',
    company_website: 'https://kestrel.example',
  });
  assert.equal(edited.status, 200, edited.text);
  assert.equal(edited.body.signal.company_name, 'Kestrel Robotics');
  assert.equal(edited.body.signal.company_website, 'https://kestrel.example');

  // Now accept succeeds and creates lead
  const accepted = await f.admin('post', `${base}/${sigId}/accept`);
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.body.created, true);
  assert.equal(accepted.body.signal.status, 'ACCEPTED');

  // Editing an ACCEPTED signal is refused with 409
  assert.equal(
    (
      await f.admin('patch', `${base}/${sigId}/company`).send({
        company_name: 'Changed Name',
      })
    ).status,
    409,
  );

  // Dismissed signal also refused with 409
  const s2 = await f.admin('post', base).send({
    url: 'https://news.ycombinator.com/item?id=9002',
    title: 'Another post',
    text: 'We need help integrating our CRM.',
  });
  assert.equal((await f.admin('post', `${base}/${s2.body.signal.id}/dismiss`)).status, 200);
  assert.equal(
    (
      await f.admin('patch', `${base}/${s2.body.signal.id}/company`).send({
        company_name: 'Some Co',
      })
    ).status,
    409,
  );
});

test('POST /signals/bulk supports dismiss, accept, and accept_and_qualify with partial success on job conflicts', async (t) => {
  const f = await fixture(t, { publishTraining: true, aiKey: true });
  const base = `/projects/${f.project.id}/signals`;

  // Create 4 signals directly via createSignal so we control company names
  const s1 = createSignal(
    f.db,
    f.project,
    'Admin',
    {
      url: 'https://boards.greenhouse.io/alpha/jobs/1',
      title: 'Alpha Inc CRM role',
      text: 'Alpha Inc needs CRM integration.',
    },
    {
      company_name: 'Alpha Inc',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'Alpha Inc needs CRM integration.',
      posted_at: '2026-12-07',
    },
  ).signal;
  const s2 = createSignal(
    f.db,
    f.project,
    'Admin',
    {
      url: 'https://boards.greenhouse.io/beta/jobs/1',
      title: 'Mystery role',
      text: 'Someone needs CRM integration.',
    },
    {
      company_name: '',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'Someone needs CRM integration.',
      posted_at: '2026-12-07',
    },
  ).signal;
  const s3 = createSignal(
    f.db,
    f.project,
    'Admin',
    {
      url: 'https://boards.greenhouse.io/gamma/jobs/1',
      title: 'Gamma Labs CRM role',
      text: 'Gamma Labs needs CRM integration.',
    },
    {
      company_name: 'Gamma Labs',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'Gamma Labs needs CRM integration.',
      posted_at: '2026-12-07',
    },
  ).signal;
  const s4 = createSignal(
    f.db,
    f.project,
    'Admin',
    {
      url: 'https://boards.greenhouse.io/delta/jobs/1',
      title: 'Delta Systems CRM role',
      text: 'Delta Systems needs CRM integration.',
    },
    {
      company_name: 'Delta Systems',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'Delta Systems needs CRM integration.',
      posted_at: '2026-12-07',
    },
  ).signal;

  // Bulk accept s1 (valid) and s2 (missing company name -> skipped)
  const bulkAccept = await f.admin('post', `${base}/bulk`).send({
    ids: [s1.id, s2.id],
    action: 'accept',
  });
  assert.equal(bulkAccept.status, 200, bulkAccept.text);
  assert.equal(bulkAccept.body.succeeded, 1);
  assert.equal(bulkAccept.body.lead_ids.length, 1);
  assert.equal(bulkAccept.body.skipped.length, 1);
  assert.equal(bulkAccept.body.skipped[0].id, s2.id);

  // Bulk dismiss s1 (already accepted -> skipped) and s2 (NEW -> dismissed)
  const bulkDismiss = await f.admin('post', `${base}/bulk`).send({
    ids: [s1.id, s2.id],
    action: 'dismiss',
  });
  assert.equal(bulkDismiss.status, 200, bulkDismiss.text);
  assert.equal(bulkDismiss.body.succeeded, 1);
  assert.equal(bulkDismiss.body.skipped.length, 1);
  assert.equal(bulkDismiss.body.skipped[0].id, s1.id);

  // Bulk accept_and_qualify s3 -> starts a qualification job (job_id > 0)
  const bulkQualify1 = await f.admin('post', `${base}/bulk`).send({
    ids: [s3.id],
    action: 'accept_and_qualify',
  });
  assert.equal(bulkQualify1.status, 200, bulkQualify1.text);
  assert.equal(bulkQualify1.body.succeeded, 1);
  assert.ok(bulkQualify1.body.job_id > 0, `Expected job_id > 0, got ${bulkQualify1.body.job_id}`);
  assert.equal(bulkQualify1.body.qualify_warning, '');

  // While that job is still RUNNING, bulk accept_and_qualify s4 -> STILL accepts s4, returns job_id: null + qualify_warning
  const bulkQualify2 = await f.admin('post', `${base}/bulk`).send({
    ids: [s4.id],
    action: 'accept_and_qualify',
  });
  assert.equal(bulkQualify2.status, 200, bulkQualify2.text);
  assert.equal(bulkQualify2.body.succeeded, 1);
  assert.equal(bulkQualify2.body.lead_ids.length, 1);
  assert.equal(bulkQualify2.body.job_id, null);
  assert.ok(bulkQualify2.body.qualify_warning.length > 0, 'Expected non-empty qualify_warning');

  // Verify s4 is persisted as ACCEPTED in DB
  const s4Status = f.db.prepare('SELECT status FROM signals WHERE id=?').pluck().get(s4.id);
  assert.equal(s4Status, 'ACCEPTED');
});

test('GET /signals?sort=priority ranks high-winability Upwork signal ahead of low-winability newer one', async (t) => {
  const f = await fixture(t);
  const base = `/projects/${f.project.id}/signals`;

  const strongMeta: UpworkJobMetadata = {
    job_id: '~high',
    job_type: 'FIXED',
    budget: 3000,
    hourly_min: null,
    hourly_max: null,
    currency: 'USD',
    experience_level: 'EXPERT',
    duration: '1 to 3 months',
    skills: ['CRM'],
    proposals_count: 2,
    client_country: 'United States',
    client_payment_verified: true,
    client_total_spent: 25000,
    client_total_hires: 10,
    client_rating: 4.9,
  };
  const weakMeta: UpworkJobMetadata = {
    job_id: '~low',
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

  const high = createSignal(
    f.db,
    f.project,
    'Automated source',
    {
      source: 'upwork',
      url: 'https://www.upwork.com/jobs/~high',
      title: 'High winability CRM project',
      text: 'We need help integrating our CRM.',
      metadata: strongMeta,
    },
    {
      company_name: '',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'We need help integrating our CRM.',
      posted_at: new Date(Date.now() - 30 * 60_000).toISOString(),
    },
  ).signal;

  const low = createSignal(
    f.db,
    f.project,
    'Automated source',
    {
      source: 'upwork',
      url: 'https://www.upwork.com/jobs/~low',
      title: 'Low winability crowded task',
      text: 'We need help integrating our CRM.',
      metadata: weakMeta,
    },
    {
      company_name: '',
      company_website: '',
      matched_category: 'CRM integration',
      quote: 'We need help integrating our CRM.',
      posted_at: new Date(Date.now() - 48 * 3600_000).toISOString(),
    },
  ).signal;

  // Make `low` have a newer captured_at than `high`
  f.db
    .prepare('UPDATE signals SET captured_at=? WHERE id=?')
    .run('2026-12-07T08:00:00.000Z', high.id);
  f.db
    .prepare('UPDATE signals SET captured_at=? WHERE id=?')
    .run('2026-12-07T11:00:00.000Z', low.id);

  const newestRes = await f.admin('get', `${base}?sort=newest`);
  assert.equal(newestRes.status, 200);
  assert.equal(newestRes.body.signals[0].id, low.id);

  const priorityRes = await f.admin('get', `${base}?sort=priority`);
  assert.equal(priorityRes.status, 200);
  assert.equal(priorityRes.body.signals[0].id, high.id);
});

test('unassigned researcher gets 404 on PATCH /company and POST /bulk', async (t) => {
  const f = await fixture(t);
  const resUser = await f.admin('post', '/users').send({
    name: 'Unassigned',
    username: 'triage-unassigned',
    password,
    role: 'researcher',
  });
  assert.equal(resUser.status, 201);

  const agent = request.agent(f.app);
  const login = await call(agent, 'post', '/auth/login', '').send({
    username: 'triage-unassigned',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200);

  const base = `/projects/${f.project.id}/signals`;
  assert.equal(
    (
      await call(agent, 'patch', `${base}/1/company`, login.body.csrf_token).send({
        company_name: 'Nope',
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call(agent, 'post', `${base}/bulk`, login.body.csrf_token).send({
        ids: [1],
        action: 'dismiss',
      })
    ).status,
    404,
  );
});
