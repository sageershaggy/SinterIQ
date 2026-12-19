import { confirmedBatch, type TestMessage } from './qualification-mail';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import type { QualificationJobState } from '../shared/qualification-jobs';

test('a hanging lead does not stop the job', { timeout: 10_000 }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-batch-stall-'));
  const hangingHost = 'stalled-pumps.example';
  let hangingReads = 0;
  const messages: TestMessage[] = [];
  const { app, db, secrets, qualificationJobs } = createApp({
    sendMail: async (_config, message) => { messages.push(message); },
    dataDir,
    runJobs: false,
    researchDeadlineMs: 50,
    poolDeadlineMs: 200,
    fetchWebsite: async (url) => {
      if (new URL(url).hostname === hangingHost) {
        hangingReads++;
        return new Promise(() => {});
      }
      return {
        url,
        content: 'The company designs and manufactures industrial pumps.',
        truncated: false,
        links: [],
      };
    },
    webSearch: async () => [],
    generate: async (_config, system) => {
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: 'The company manufactures industrial pumps.',
        criteria: [
          {
            criterion: 'Manufactures pumps',
            outcome: 'MATCH',
            evidence: 'The company manufactures industrial pumps.',
            source_ids: ['E2'],
          },
        ],
        exclusions: [],
        gaps: [],
        next_steps: [],
      };
    },
  });
  try {
    const agent = request.agent(app);
    let csrf = '';
    const send = (method: 'get' | 'post' | 'put', url: string) =>
      agent[method]('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
    const setup = await send('post', '/auth/setup')
      .send({
        name: 'Batch Stall Admin',
        username: 'batch-stall-admin',
        password: 'Disposable-batch-stall-admin-2026',
      })
      .expect(201);
    csrf = setup.body.csrf_token;
    const project = await send('post', '/projects')
      .send({
        name: 'Pump Research',
        description: 'Research pump manufacturers',
        website: 'https://example.org',
      })
      .expect(201);
    const projectId = project.body.id as number;
    const base = '/projects/' + projectId;
    await send('post', base + '/sources')
      .send({
        revision: project.body.revision,
        title: 'Training brief',
        content: 'Target companies that design and manufacture industrial pumps.',
      })
      .expect(201);
    const current = await send('get', base).expect(200);
    await send('post', base + '/sources/website')
      .send({ revision: current.body.project.revision, url: 'https://example.org' })
      .expect(201);
    const withWebsite = await send('get', base).expect(200);
    const saved = await send('put', base + '/training/rubric')
      .send({
        revision: withWebsite.body.project.revision,
        rubric: {
          summary: 'Find industrial pump manufacturers.',
          criteria: ['Manufactures pumps'],
          exclusions: [],
          questions: [],
        },
      })
      .expect(200);
    await send('post', base + '/training/publish')
      .send({ revision: saved.body.revision })
      .expect(200);

    const leadIds: number[] = [];
    for (const [name, host] of [
      ['Alpha Pumps', 'alpha-pumps.example'],
      ['Stalled Pumps', hangingHost],
      ['Omega Pumps', 'omega-pumps.example'],
    ]) {
      const lead = await send('post', base + '/leads')
        .send({ name, website: 'https://' + host })
        .expect(201);
      leadIds.push(lead.body.id);
    }

    const started = await send('post', base + '/qualification-jobs')
      .send(await confirmedBatch({ db, secrets }, messages,
        (method, url, body) => body ? send(method, url).send(body) : send(method, url),
        projectId, leadIds.length, { scope: 'ids', lead_ids: leadIds }))
      .expect(201);
    const jobId = (started.body as QualificationJobState).job!.id;
    assert.equal(await qualificationJobs.drain(projectId), 'finished');

    const runs = db
      .prepare('SELECT lead_id FROM qualification_runs WHERE project_id=? ORDER BY lead_id')
      .all(projectId);
    assert.deepEqual(runs, [{ lead_id: leadIds[0] }, { lead_id: leadIds[2] }]);
    const items = db
      .prepare(
        'SELECT lead_id, status, attempts FROM qualification_job_items WHERE job_id=? ORDER BY id',
      )
      .all(jobId) as Array<{ lead_id: number; status: string; attempts: number }>;
    assert.deepEqual(
      items.map(({ lead_id, status }) => [lead_id, status]),
      [
        [leadIds[0], 'DONE'],
        [leadIds[1], 'FAILED'],
        [leadIds[2], 'DONE'],
      ],
    );
    assert.ok(hangingReads > 0, 'the stalled website was fetched');
    assert.ok(items[1].attempts <= 1, 'the stalled lead was retried at most once');
    const finished = await send('get', base + '/qualification-jobs/current').expect(200);
    const job = (finished.body as QualificationJobState).job!;
    assert.equal(job.status, 'DONE');
    assert.equal(job.done, 2);
    assert.equal(job.failed, 1);
  } finally {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
