import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { now } from '../server/database';
import { siteHealth, siteHealthMeasurements } from '../server/site-health';
import type { Evidence, Project, Qualification } from '../shared/types';

test('website health reports measured conditions and uses the newest copyright year', () => {
  const date = new Date('2026-12-06');
  const url = 'http://example.org/';
  const content = 'Copyright 2018–2022. © 2023 Example Company.';
  const health = siteHealthMeasurements(
    '<!-- <meta name="viewport"> --><a href="https://notlinkedin.com/c/example">Example</a>',
    url,
    3_000_001,
    4200,
  );
  assert.deepEqual(
    siteHealth({ url, content, truncated: false, health }, date).findings.map(({ id }) => id),
    ['no_https', 'no_viewport', 'old_copyright', 'heavy_page', 'slow', 'no_social'],
  );

  const secure = 'https://example.org/';
  const healthy = siteHealthMeasurements(
    '<meta content="width=device-width" NAME=viewport><a href="//www.linkedin.com/company/example/">Example</a>',
    secure,
    3_000_000,
    4000,
  );
  assert.deepEqual(
    siteHealth(
      {
        url: secure,
        content: 'Copyright 2018-2026. © 2023 Example Company.',
        truncated: false,
        health: healthy,
      },
      date,
    ).findings,
    [],
  );
  assert.equal(siteHealth(null).findings[0].id, 'no_website');
});

test('the administrator setting lets website checks support a criterion without treating them as company evidence', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-site-health-'));
  const criterion = 'Needs a better website';
  const category = 'Website development';
  const exclusion = 'Is a closed business';
  let evaluated: Evidence[] = [];
  let citeForExclusion = false;
  const { app, db } = createApp({
    dataDir: directory,
    runJobs: false,
    webSearch: async () => [],
    fetchWebsite: async () => {
      throw new Error('The test website could not be reached');
    },
    generate: async (_config, system, input) => {
      if (system.includes('candidate official website domains')) return { domains: [] };
      assert.match(system, /Evaluate this lead/);
      evaluated = (input as { evidence: Evidence[] }).evidence;
      assert.match(system, /any ONE listed example meets it/);
      assert.equal(
        system.includes('a site_health finding is direct evidence of the matching example'),
        evaluated.some(({ kind }) => kind === 'site_health'),
      );
      const source_ids = [evaluated.find(({ kind }) => kind === 'site_health')?.id ?? 'E1'];
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: criterion,
        criteria: [{ criterion, outcome: 'MATCH', evidence: criterion, source_ids }],
        exclusions: citeForExclusion
          ? [{ criterion: exclusion, outcome: 'MATCH', evidence: exclusion, source_ids }]
          : [],
        service_fit: [{ category, fit: 'GOOD', reason: criterion, source_ids }],
        opportunity: { summary: criterion, source_ids },
        outreach: { contact_name: 'Fixture Contact', contact_source_ids: source_ids },
        gaps: [],
        next_steps: [],
      };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const admin = request.agent(app);
  const setup = await admin
    .post('/api/auth/setup')
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Site QA', username: 'site-health-qa', password: 'Disposable-site-health-admin' })
    .expect(201);
  const adminHeaders = {
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': setup.body.csrf_token as string,
  };
  const password = 'Disposable-site-health-researcher';
  const username = 'site-health-researcher';
  const researcher = await admin
    .post('/api/users')
    .set(adminHeaders)
    .send({ name: 'Site Researcher', username, password, role: 'researcher' })
    .expect(201);
  const member = request.agent(app);
  const login = await member
    .post('/api/auth/login')
    .set('X-Requested-With', 'Innovista')
    .send({ username, password })
    .expect(200);
  const memberHeaders = {
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': login.body.csrf_token as string,
  };

  function publishFixture(project: Project, exclusions: string[]) {
    const version = (project.active_version ?? 0) + 1;
    db.prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,?,?,?,?,?)',
    ).run(
      project.id,
      version,
      project.revision,
      JSON.stringify({
        project,
        sources: [],
        rubric: { criteria: [criterion], exclusions, categories: [{ name: category }] },
      }),
      now(),
      'fixture',
    );
    db.prepare('UPDATE projects SET active_version=?,trained_revision=revision WHERE id=?').run(
      version,
      project.id,
    );
  }

  const createProject = async (name: string, enabled?: boolean) => {
    const response = await admin
      .post('/api/projects')
      .set(adminHeaders)
      .send({ name, ...(enabled === undefined ? {} : { weak_site_opportunity: enabled }) })
      .expect(201);
    return response.body as Project;
  };
  async function qualify(project: Project, host = 'acme') {
    const route = '/api/projects/' + project.id + '/leads';
    const lead = await admin
      .post(route)
      .set(adminHeaders)
      .send({
        name: 'Pump Service ' + host,
        website: 'https://' + host + '.example.org',
        country: 'India',
        city: 'Pune',
        industry: 'Pumps',
        employee_count: '50',
        contact_name: 'Fixture Contact',
        contact_role: 'Engineer',
        contact_email: 'fixture@example.org',
        contact_phone: '+91 1234567890',
      })
      .expect(201);
    const response = await admin
      .post(route + '/' + lead.body.id + '/qualify')
      .set(adminHeaders)
      .send({})
      .expect(200);
    return response.body.result as Qualification;
  }

  const disabled = await createProject('Website health disabled');
  assert.equal(disabled.weak_site_opportunity, false);
  const enabled = await createProject('Website health enabled', true);
  assert.equal(enabled.weak_site_opportunity, true);

  const settingsPath = '/api/projects/' + disabled.id;
  const settings = {
    revision: disabled.revision,
    name: disabled.name,
    weak_site_opportunity: true,
  };
  await member.put(settingsPath).set(memberHeaders).send(settings).expect(404);
  await admin
    .put('/api/users/' + researcher.body.id + '/projects')
    .set(adminHeaders)
    .send({ project_ids: [disabled.id] })
    .expect(200);
  await member.put(settingsPath).set(memberHeaders).send(settings).expect(403);

  await member.put(settingsPath).set(memberHeaders).send({
    revision: disabled.revision, name: disabled.name, first_email_allow_links: true,
  }).expect(403);

  publishFixture(disabled, []);
  const baseline = await qualify(disabled);
  assert.equal(
    evaluated.some(({ kind }) => kind === 'site_health'),
    false,
  );
  assert.ok(baseline.blockers?.some((message) => message.includes('could not be read')));

  publishFixture(enabled, []);
  const result = await qualify(enabled);
  assert.equal(result.decision, 'QUALIFIED');
  assert.equal(result.criteria[0].outcome, 'MATCH');
  assert.equal(result.service_fit?.[0].fit, 'GOOD');
  assert.equal(result.outreach.contact_name, '');
  assert.ok(result.gaps.some((message) => message.startsWith('No public website evidence')));
  assert.ok(
    evaluated.some(
      ({ kind, content }) => kind === 'site_health' && content.includes('could not be read'),
    ),
  );
  assert.ok(!result.blockers?.some((message) => message.includes('could not be read')));

  const updated = await admin.put(settingsPath).set(adminHeaders).send(settings).expect(200);
  assert.equal(updated.body.weak_site_opportunity, true);
  citeForExclusion = true;
  publishFixture(updated.body as Project, [exclusion]);
  const withExclusion = await qualify(updated.body as Project, 'second');
  assert.equal(withExclusion.exclusions[0].outcome, 'UNKNOWN');
  assert.match(withExclusion.blockers?.join(' ') ?? '', /Could not verify the exclusion/);
});
