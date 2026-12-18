import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Project } from '../shared/types';

const password = 'Disposable-track2-chrome-2026';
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

test('GET /leads/check-duplicate finds duplicates by domain or name, respects project scope, and Chrome lead save tracks usage', async (t: TestContext) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track2-chrome-'));
  const app = createApp({ dataDir, runJobs: false });
  t.after(() => {
    app.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const agent = request.agent(app.app);
  const setup = await call(agent, 'post', '/auth/setup', '').send({
    name: 'Chrome Admin',
    username: 'chrome-admin',
    password,
  });
  assert.equal(setup.status, 201);
  const admin = (method: Parameters<typeof call>[1], url: string) =>
    call(agent, method, url, setup.body.csrf_token);

  const p1 = (await admin('post', '/projects').send({ name: 'Target Accounts' })).body as Project;
  const p2 = (await admin('post', '/projects').send({ name: 'Other Project' })).body as Project;

  // Fresh company -> duplicate: false
  const fresh = await admin(
    'get',
    `/projects/${p1.id}/leads/check-duplicate?name=Kestrel%20Labs&website=https://kestrel.example`,
  );
  assert.equal(fresh.status, 200, fresh.text);
  assert.deepEqual(fresh.body, { duplicate: false, lead: null, other_projects: [] });

  // Save as Lead with Chrome capture header -> 201 and increments usage saved count
  const created = await admin('post', `/projects/${p1.id}/leads`)
    .set('X-Innovista-Capture', 'chrome')
    .send({
      name: 'Kestrel Labs',
      website: 'https://kestrel.example',
    });
  assert.equal(created.status, 201, created.text);
  const leadId = created.body.id as number;

  // Check duplicate by name
  const dupByName = await admin(
    'get',
    `/projects/${p1.id}/leads/check-duplicate?name=Kestrel%20Labs`,
  );
  assert.equal(dupByName.status, 200, dupByName.text);
  assert.equal(dupByName.body.duplicate, true);
  assert.equal(dupByName.body.lead.id, leadId);
  assert.equal(dupByName.body.lead.name, 'Kestrel Labs');

  // Check duplicate by website domain (even with different name)
  const dupBySite = await admin(
    'get',
    `/projects/${p1.id}/leads/check-duplicate?name=Different%20Name&website=https://www.kestrel.example/about`,
  );
  assert.equal(dupBySite.status, 200, dupBySite.text);
  assert.equal(dupBySite.body.duplicate, true);
  assert.equal(dupBySite.body.lead.id, leadId);

  // Saving the same company again with Chrome header -> 409 and increments duplicate count
  const dupSave = await admin('post', `/projects/${p1.id}/leads`)
    .set('X-Innovista-Capture', 'chrome')
    .send({
      name: 'Kestrel Labs',
      website: 'https://kestrel.example',
    });
  assert.equal(dupSave.status, 409);

  // Verify extension usage endpoint reports saved=1, duplicate=1 for p1
  const usage = await admin('get', `/admin/extension/usage?days=30&project_id=${p1.id}`);
  assert.equal(usage.status, 200, usage.text);
  assert.equal(usage.body.rows.length, 1);
  assert.equal(usage.body.rows[0].saved, 1);
  assert.equal(usage.body.rows[0].duplicate, 1);

  // Unassigned researcher gets 404 on check-duplicate for p2
  const resUser = await admin('post', '/users').send({
    name: 'Researcher',
    username: 'chrome-res',
    password,
    role: 'researcher',
  });
  assert.equal(resUser.status, 201);
  await admin('put', `/users/${resUser.body.id}/projects`).send({ project_ids: [p1.id] });

  const researcher = request.agent(app.app);
  const login = await call(researcher, 'post', '/auth/login', '').send({
    username: 'chrome-res',
    password,
    portal: 'guest',
  });
  assert.equal(login.status, 200);
  assert.equal(
    (
      await call(
        researcher,
        'get',
        `/projects/${p2.id}/leads/check-duplicate?name=Kestrel%20Labs`,
        login.body.csrf_token,
      )
    ).status,
    404,
  );
});
