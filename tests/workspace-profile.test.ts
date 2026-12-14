import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { getAuditSettings } from '../server/audit-routes';
import { installWorkspaceProfileSchema, workspaceFooter } from '../server/workspace-profile-schema';

test('workspace profile, access, logo, owner settings and audit redaction', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-profile-'));
  const { app, db } = createApp({ dataDir, runJobs: false });
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  installWorkspaceProfileSchema(db);
  assert.equal(db.prepare('SELECT count(*) FROM workspace_profile').pluck().get(), 1);
  assert.deepEqual(workspaceFooter(db, ''), []);
  const route = '/api/workspace';
  const headers = { 'X-Requested-With': 'Innovista' };
  await request(app)
    .get(route + '/public')
    .expect(200, { product_name: 'IMT', has_logo: false });
  await request(app).get(route).expect(401);
  const agent = request.agent(app);
  const password = 'Disposable-QA-Workspace-2026';
  const setup = await agent
    .post('/api/auth/setup')
    .set(headers)
    .send({ name: 'Test Manager', username: 'manager', password })
    .expect(201);
  const csrf = { ...headers, 'X-CSRF-Token': setup.body.csrf_token };
  await agent.put(route).set(headers).send({ company_name: 'No CSRF' }).expect(403);
  for (const role of ['researcher', 'sales']) {
    await agent
      .post('/api/users')
      .set(csrf)
      .send({ username: role, name: 'Test ' + role, role, password })
      .expect(201);
    const member = request.agent(app);
    const login = await member
      .post('/api/auth/login')
      .set(headers)
      .send({ username: role, password })
      .expect(200);
    const token = { ...headers, 'X-CSRF-Token': login.body.csrf_token };
    await member.get(route).expect(200);
    await member.get(route + '/settings').expect(403);
    for (const suffix of ['', '/logo', '/settings/audit_weekly_cap'])
      await member
        .put(route + suffix)
        .set(token)
        .send({})
        .expect(403);
  }
  for (const data of [
    { stage_labels: { BAD: 'X' } },
    { stage_labels: { NEW: 'won' } },
    { stage_labels: { NEW: 'X'.repeat(31) } },
    { company_name: 'bad\nname' },
    { footer_address: 'x'.repeat(301) },
    { time_zone: 'Mars/Base' },
    { api_key: 'bad' },
  ])
    await agent.put(route).set(csrf).send(data).expect(400);
  await agent
    .put(route)
    .set(csrf)
    .send({
      company_name: 'Sample Studio',
      product_name: 'Sample Desk',
      stage_labels: { NEW: 'Fresh' },
      footer_address: '12 Beach Road',
      footer_note: '<test>',
      time_zone: 'Europe/Paris',
    })
    .expect(200);
  assert.deepEqual(workspaceFooter(db, ''), ['Sample Studio', '12 Beach Road', '<test>']);
  assert.deepEqual(workspaceFooter(db, '45 Main Street'), []);
  assert.equal((await agent.get(route)).body.stage_labels.NEW, 'Fresh');
  for (const key of ['api_key', 'provider', 'constructor'])
    await agent
      .put(route + '/settings/' + key)
      .set(csrf)
      .send({ value: 1 })
      .expect(404);
  await agent
    .put(route + '/settings/audit_weekly_cap')
    .set(csrf)
    .send({ value: 101 })
    .expect(400);
  await agent
    .put(route + '/settings/audit_weekly_cap')
    .set(csrf)
    .send({ value: 5 })
    .expect(200);
  assert.equal(getAuditSettings(db).weekly_cap, 5);
  assert.equal(getAuditSettings(db).time_zone, 'Europe/Paris');
  const upload = (buf: Buffer) =>
    agent
      .put(route + '/logo')
      .set(csrf)
      .attach('logo', buf, 'logo.png');
  await upload(Buffer.from('<svg/>')).expect(400);
  await upload(Buffer.alloc(201 * 1024)).expect(413);
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==',
    'base64',
  );
  await upload(png).expect(200);
  await agent
    .get(route + '/logo')
    .expect('X-Content-Type-Options', 'nosniff')
    .expect('Content-Type', 'image/png')
    .expect(200);
  await request(app)
    .get(route + '/public')
    .expect(200, { product_name: 'Sample Desk', has_logo: true });
  const events = db
    .prepare("SELECT detail FROM audit_events WHERE action LIKE 'workspace.%'")
    .all();
  assert.ok(events.length >= 3);
  assert.doesNotMatch(JSON.stringify(events), /Sample Studio|Sample Desk|Beach Road|Fresh/);
});
