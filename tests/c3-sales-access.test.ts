import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';

const ORIGIN = 'https://sales-c3.example.com';
const HOST = 'sales-c3.example.com';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

test('Sales receives 403 on every W2-B route (assignment rules, duplicates, website forms, check outcomes, inquiries)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-sales403-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false });
  try {
    const adminAgent = request.agent(instance.app);
    const setup = await adminAgent
      .post('/api/auth/setup')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ name: 'Manager', username: 'manager', password: 'StrongPassword!1234' });
    assert.equal(setup.status, 201);
    const admin = makeCaller(adminAgent, setup.body.csrf_token);

    const salesAcc = await admin('post', '/users', {
      name: 'Sales Rep',
      username: 'salesrep',
      password: 'StrongPassword!1234',
      role: 'sales',
    });
    assert.equal(salesAcc.status, 201);

    const salesAgent = request.agent(instance.app);
    const login = await salesAgent
      .post('/api/auth/login')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ username: 'salesrep', password: 'StrongPassword!1234' });
    assert.equal(login.status, 200);
    const sales = makeCaller(salesAgent, login.body.csrf_token);

    const proj = await admin('post', '/projects', { name: 'Assigned Project' });
    assert.equal(proj.status, 201);
    const projectId = proj.body.id as number;
    const grant = await admin('put', `/users/${salesAcc.body.id}/projects`, {
      project_ids: [projectId],
    });
    assert.equal(grant.status, 200, grant.text);

    const leadA = await admin('post', `/projects/${projectId}/leads`, { name: 'Alpha Co' });
    const leadB = await admin('post', `/projects/${projectId}/leads`, { name: 'Beta Co' });
    const rule = await admin('post', `/projects/${projectId}/assignment-rules`, {
      name: 'Rule 1',
      conditions: { country: 'Germany' },
      target_type: 'leave_unassigned',
    });
    assert.equal(rule.status, 201);

    const brand = await admin('post', '/brands', {
      name: 'Brand A',
      services: ['SEO'],
      colour: '#2f6f4e',
    });
    const camp = await admin('post', `/projects/${projectId}/campaigns`, {
      name: 'Camp A',
      channel: 'LinkedIn ad',
      brand_id: brand.body.id,
      service: 'SEO',
      lane: 'UAE SMEs',
      headline: 'Hi',
      intro: 'Intro',
      consent_text: 'I agree that Brand A may contact me about this inquiry. Opt out anytime.',
      privacy_url: 'https://brand.example/privacy',
      assign_to: null,
      daily_cap: 100,
    });
    const form = await admin('post', `/projects/${projectId}/website-forms`, {
      campaign_id: camp.body.id,
      name: 'Web Form',
      daily_cap: 100,
    });
    assert.equal(form.status, 201);

    const routes: Array<{ method: Method; path: string; body?: object }> = [
      // Assignment rules (8 routes)
      { method: 'get', path: `/projects/${projectId}/assignment-rules` },
      {
        method: 'post',
        path: `/projects/${projectId}/assignment-rules`,
        body: { name: 'X', conditions: {}, target_type: 'leave_unassigned' },
      },
      {
        method: 'put',
        path: `/projects/${projectId}/assignment-rules/${rule.body.id}`,
        body: { name: 'X', enabled: true, conditions: {}, target_type: 'leave_unassigned' },
      },
      { method: 'delete', path: `/projects/${projectId}/assignment-rules/${rule.body.id}` },
      {
        method: 'post',
        path: `/projects/${projectId}/assignment-rules/reorder`,
        body: { rule_ids: [rule.body.id] },
      },
      {
        method: 'get',
        path: `/projects/${projectId}/assignment-rules/test?lead_id=${leadA.body.id}`,
      },
      { method: 'get', path: `/projects/${projectId}/assignment-rules/preview` },
      {
        method: 'post',
        path: `/projects/${projectId}/assignment-rules/apply`,
        body: { confirm: true },
      },

      // Duplicates & merge (5 routes)
      { method: 'get', path: `/projects/${projectId}/duplicates` },
      {
        method: 'post',
        path: `/projects/${projectId}/duplicates/decision`,
        body: { lead_a_id: leadA.body.id, lead_b_id: leadB.body.id, decision: 'DIFFERENT' },
      },
      {
        method: 'get',
        path: `/projects/${projectId}/duplicates/merge-preview?keep_id=${leadA.body.id}&drop_id=${leadB.body.id}`,
      },
      {
        method: 'post',
        path: `/projects/${projectId}/duplicates/merge`,
        body: { keep_id: leadA.body.id, drop_id: leadB.body.id, confirm: true },
      },
      {
        method: 'get',
        path: `/projects/${projectId}/duplicates/cross-project?domain=alpha.example`,
      },

      // Website forms (5 routes)
      { method: 'get', path: `/projects/${projectId}/website-forms` },
      {
        method: 'post',
        path: `/projects/${projectId}/website-forms`,
        body: { campaign_id: camp.body.id, name: 'Blocked Form' },
      },
      {
        method: 'put',
        path: `/projects/${projectId}/website-forms/${form.body.id}`,
        body: { name: 'Blocked Edit', daily_cap: 50, allowed_origins: [], active: true },
      },
      { method: 'get', path: `/projects/${projectId}/website-forms/${form.body.id}/snippet` },
      { method: 'post', path: `/projects/${projectId}/website-forms/${form.body.id}/rotate`, body: {} },

      // Check outcomes report (1 route)
      { method: 'get', path: `/projects/${projectId}/reports/check-outcomes` },

      // Inquiries inbox & escalation (2 routes)
      { method: 'get', path: `/projects/${projectId}/inquiries` },
      { method: 'post', path: `/projects/${projectId}/inquiries/escalate`, body: {} },
    ];

    for (const r of routes) {
      const res = await sales(r.method, r.path, r.body);
      assert.equal(
        res.status,
        403,
        `Expected 403 for Sales on ${r.method.toUpperCase()} ${r.path}, got ${res.status}: ${res.text}`,
      );
    }
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
