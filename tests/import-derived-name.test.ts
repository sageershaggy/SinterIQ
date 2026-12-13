import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { ImportPreview } from '../shared/lead-import';

const site = 'https://kestrel-pumps.ae';
const company = 'Kestrel Pumps Trading LLC';
const evidence = 'Kestrel Pumps Trading LLC supplies industrial equipment.';
const csv = 'Company Name,Email\n,ahmed@kestrel-pumps.ae\n,ahmed@gmail.com\n';

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-derived-'));
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    fetchWebsite: async (url) => {
      assert.equal(url.replace(/\/$/, ''), site);
      return { url, content: evidence, truncated: false, links: [] };
    },
    webSearch: async () => [],
    generate: async (_config, system) => {
      assert.match(system, /extract company facts/);
      return { fields: [{ field: 'name', value: company, evidence }], notes: [] };
    },
  });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = request.agent(app);
  const setup = await agent.post('/api/auth/setup').set('X-Requested-With', 'Innovista').send({
    name: 'Import Administrator',
    username: 'import-admin',
    password: 'A-long-import-password-2026',
  });
  assert.equal(setup.status, 201);
  const project = await agent.post('/api/projects')
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', setup.body.csrf_token)
    .send({ name: 'Derived names' })
    .expect(201);
  const projectId = project.body.id;
  const post = (route: string) =>
    agent
      .post('/api/projects/' + projectId + '/leads' + route)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', setup.body.csrf_token);
  return { db, post, projectId };
}

test('previews a company name from a business email domain and refuses free mail', async (t) => {
  const { post } = await fixture(t);
  const response = await post('/import/preview').attach('file', Buffer.from(csv), 'leads.csv');
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const preview: ImportPreview = response.body;
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].lead.name, 'Kestrel Pumps');
  assert.equal(preview.rows[0].derived_name, true);
  assert.equal(
    preview.problems[0].reason,
    'No company name, and a personal email address cannot name one',
  );
});

test('research can replace a derived import name with the company name on its verified site', async (t) => {
  const { db, post, projectId } = await fixture(t);
  const imported = await post('/import/rows').send({
    list_name: 'Derived Name Test',
    leads: [{ name: '', contact_email: 'ahmed@kestrel-pumps.ae' }],
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  const id = imported.body.created_ids[0];
  const history = () =>
    db
      .prepare(
        "SELECT origin,new_value FROM lead_field_history WHERE project_id=? AND lead_id=? AND field='name' ORDER BY id",
      )
      .all(projectId, id);
  assert.deepEqual(history(), [{ origin: 'import', new_value: 'Kestrel Pumps' }]);
  const result = await post('/' + id + '/research').send({});
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(db.prepare('SELECT name FROM leads WHERE project_id=? AND id=?').get(projectId, id), {
    name: company,
  });
  assert.deepEqual(history(), [
    { origin: 'import', new_value: 'Kestrel Pumps' },
    { origin: 'research', new_value: company },
  ]);
  const repeated = await post('/import').attach('file', Buffer.from(csv), 'leads.csv');
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  assert.equal(repeated.body.created, 0);
});
