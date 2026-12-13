import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { now } from '../server/database';

test('qualification totals include repair calls, with project-scoped usage and nullable counts', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-usage-'));
  const criterion = 'Manufactures pumps';
  let reportUsage = true;
  let calls = 0;
  const { app, db } = createApp({
    dataDir,
    runJobs: false,
    fetchWebsite: async (url) => ({
      url,
      content: 'We manufacture pumps.',
      truncated: false,
      links: [],
    }),
    generate: async (_config, system, _input, options) => {
      calls++;
      if (reportUsage) options?.onUsage?.({ input_tokens: 1200, output_tokens: 300 });
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: 'The company manufactures pumps.',
        criteria: [
          {
            criterion,
            outcome: 'MATCH',
            evidence: 'We manufacture pumps.',
            source_ids: [reportUsage && !system.includes('Your previous answer') ? 'E99' : 'E2'],
          },
        ],
        exclusions: [],
        gaps: [],
        next_steps: [],
      };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({
      username: 'usage-admin',
      name: 'Usage Admin',
      password: 'Disposable-usage-admin-2026',
    })
    .expect(201);
  const post = (url: string) =>
    admin
      .post('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', setup.body.csrf_token);
  async function createProject(name: string) {
    const project = { name, description: 'Find pump makers', website: 'https://example.org' };
    const {
      body: { id, revision },
    } = await post('/projects').send(project).expect(201);
    db.prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,?,?,?,?)',
    ).run(
      id,
      revision,
      JSON.stringify({ project, rubric: { criteria: [criterion], exclusions: [] }, sources: [] }),
      now(),
      'fixture',
    );
    db.prepare('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=?').run(id);
    return id as number;
  }
  async function qualify(projectId: number) {
    const project = '/projects/' + projectId;
    const {
      body: { id },
    } = await post(project + '/leads')
      .send({
        name: 'Pump Works',
        website: 'https://pump.example.org',
        country: 'India',
        city: 'Pune',
        industry: 'Industrial pumps',
        employee_count: '50',
        contact_name: 'Test Contact',
        contact_role: 'Engineer',
        contact_email: 'contact@example.org',
        contact_phone: '+91 1234567890',
      })
      .expect(201);
    await post(project + '/leads/' + id + '/qualify')
      .send({})
      .expect(200);
    return id;
  }

  const metered = await createProject('Metered project');
  const unmetered = await createProject('Unmetered project');
  const meteredLead = await qualify(metered);
  assert.equal(calls, 2);
  reportUsage = false;
  const unmeteredLead = await qualify(unmetered);
  const savedUsage = db.prepare(
    'SELECT input_tokens,output_tokens FROM qualification_runs WHERE project_id=? AND lead_id=?',
  );
  assert.deepEqual(savedUsage.get(metered, meteredLead), {
    input_tokens: 2400,
    output_tokens: 600,
  });
  assert.deepEqual(savedUsage.get(unmetered, unmeteredLead), {
    input_tokens: null,
    output_tokens: null,
  });
  const usage = (agent: typeof admin, projectId: number, query = '?days=30') =>
    agent.get('/api/projects/' + projectId + '/usage' + query).set('X-Requested-With', 'Innovista');
  await usage(admin, metered).expect(200, {
    days: 30,
    runs: 1,
    input_tokens: 2400,
    output_tokens: 600,
    by_feature: [],
  });
  await usage(admin, unmetered, '').expect(200, {
    days: 30,
    runs: 1,
    input_tokens: 0,
    output_tokens: 0,
    by_feature: [],
  });

  const password = 'Disposable-usage-researcher-2026';
  const { body: researcher } = await post('/users')
    .send({
      name: 'Usage Researcher',
      username: 'usage-researcher',
      password,
      role: 'researcher',
    })
    .expect(201);
  const member = request.agent(app);
  await member
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'usage-researcher', password })
    .expect(200);
  await usage(member, metered).expect(404);
  await admin
    .put('/api/users/' + researcher.id + '/projects')
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', setup.body.csrf_token)
    .send({ project_ids: [metered] })
    .expect(200);
  await usage(member, metered).expect(200, {
    days: 30,
    runs: 1,
    input_tokens: 2400,
    output_tokens: 600,
    by_feature: [],
  });
  db.prepare('UPDATE qualification_runs SET created_at=? WHERE project_id=? AND lead_id=?').run(
    new Date(Date.now() - 2 * 86_400_000).toISOString(),
    metered,
    meteredLead,
  );
  await usage(member, metered, '?days=1').expect(200, {
    days: 1,
    runs: 0,
    input_tokens: 0,
    output_tokens: 0,
    by_feature: [],
  });
});
