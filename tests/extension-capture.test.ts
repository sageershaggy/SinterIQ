import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';

test('Chrome capture saves through a project session and records metadata-only usage', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-extension-capture-'));
  const quote = 'Example needs help integrating our CRM.';
  const { app, db } = createApp({
    dataDir: directory,
    runJobs: false,
    generate: async () => ({ company_name: 'Example', quote }),
  });
  t.after(() => {
    db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const admin = request.agent(app);
  const member = request.agent(app);
  const client = request(app);
  const password = 'Disposable-capture-password';
  const setup = await admin.post('/api/auth/setup').set('X-Requested-With', 'Innovista').send({
    username: 'capture-admin',
    name: 'Admin',
    password,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminHeaders = { 'X-Requested-With': 'Innovista', 'X-CSRF-Token': setup.body.csrf_token };
  const account = await admin.post('/api/users').set(adminHeaders).send({
    username: 'capture-member',
    name: 'Member',
    password,
    role: 'researcher',
  });
  assert.equal(account.status, 201, account.text);
  const login = await member.post('/api/auth/login').set('X-Requested-With', 'Innovista').send({
    username: 'capture-member',
    password,
  });
  assert.equal(login.status, 200, login.text);
  const visible = await admin.post('/api/projects').set(adminHeaders).send({ name: 'Visible' });
  const hidden = await admin.post('/api/projects').set(adminHeaders).send({ name: 'Hidden' });
  assert.equal(visible.status, 201, visible.text);
  assert.equal(hidden.status, 201, hidden.text);
  const assigned = await admin
    .put(`/api/users/${account.body.id}/projects`)
    .set(adminHeaders)
    .send({ project_ids: [visible.body.id] });
  assert.equal(assigned.status, 200, assigned.text);
  const headers = {
    'X-Requested-With': 'Innovista',
    'X-CSRF-Token': login.body.csrf_token,
    'X-Innovista-Capture': 'chrome',
  };
  const route = `/api/projects/${visible.body.id}/signals`;
  const post = { url: 'https://example.com/jobs/123', title: 'Integration Engineer', text: quote };
  assert.equal((await client.post(route).set(headers).send(post)).status, 401);
  assert.equal(
    (
      await member
        .post(route)
        .set({ ...headers, 'X-CSRF-Token': '' })
        .send(post)
    ).status,
    403,
  );
  assert.equal(
    (await member.post(route).set(headers).set('Origin', 'https://other.example').send(post))
      .status,
    403,
  );
  assert.equal(
    (await member.post(`/api/projects/${hidden.body.id}/signals`).set(headers).send(post)).status,
    404,
  );
  const created = await member.post(route).set(headers).send(post);
  assert.equal(created.status, 201, created.text);
  const repeat = await member.post(route).set(headers).send(post);
  assert.equal(repeat.status, 200, repeat.text);
  assert.equal(repeat.body.duplicate, true);
  const accepted = await member.post(route + '/' + created.body.signal.id + '/accept').set(headers);
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal((await member.get('/api/account/extension')).status, 200);
  assert.equal((await client.get('/api/account/extension')).status, 401);
  assert.equal((await member.get('/api/admin/extension/usage')).status, 403);
  const summary = await admin.get('/api/admin/extension/usage?days=7');
  assert.equal(summary.status, 200, summary.text);
  assert.equal(summary.text.includes(post.url), false);
  assert.equal(summary.text.includes(post.text), false);
  assert.deepEqual(
    summary.body.rows.map(
      ({ project_id, saved, duplicate, refused, accepted, qualified }: Record<string, number>) => [
        project_id,
        saved,
        duplicate,
        refused,
        accepted,
        qualified,
      ],
    ),
    [
      [null, 0, 0, 1, 0, 0],
      [visible.body.id, 1, 1, 0, 1, 0],
    ],
  );
  const specific = await admin.get(`/api/admin/extension/usage?project_id=${visible.body.id}`);
  assert.equal(specific.body.rows.length, 1);
});
