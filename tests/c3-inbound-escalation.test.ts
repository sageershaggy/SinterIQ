import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { now, openDatabase } from '../server/database';
import { escalateOverdueInquiries } from '../server/inbound-escalation';
import { markQualified } from '../server/stages';

const ORIGIN = 'https://inquiries.example.com';
const HOST = 'inquiries.example.com';
const CONSENT =
  'I agree that Innovista Digital may contact me about this inquiry. I can opt out at any time.';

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

async function setupFixture(initialNowMs = Date.parse('2026-06-12T15:00:00.000Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c3-inquiries-'));
  let clockMs = initialNowMs;
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    clock: () => clockMs,
  });

  // Configure deterministic Mon-Fri 09:00-17:00 UTC working hours.
  instance.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sales_working_hours', ?)")
    .run(JSON.stringify({ start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5], time_zone: 'UTC' }));

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager One',
      username: 'mgr1',
      password: 'StrongPassword!1234',
    });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);
  const adminId = setup.body.user.id as number;

  const createUser = async (name: string, username: string, role: 'admin' | 'researcher' | 'sales') => {
    const created = await admin('post', '/users', {
      name,
      username,
      password: 'StrongPassword!1234',
      role,
    });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'StrongPassword!1234' });
    assert.equal(login.status, 200, login.text);
    return { id: created.body.id as number, caller: makeCaller(agent, login.body.csrf_token) };
  };

  const mgr2 = await createUser('Manager Two', 'mgr2', 'admin');
  const bda = await createUser('Bda Alice', 'bda_alice', 'researcher');
  const otherBda = await createUser('Bda Outside', 'bda_out', 'researcher');
  const sales = await createUser('Sales Sam', 'sales_sam', 'sales');

  const projRes = await admin('post', '/projects', { name: 'Inbound Project' });
  assert.equal(projRes.status, 201, projRes.text);
  const projectId = projRes.body.id as number;

  for (const uid of [bda.id, sales.id]) {
    const mem = await admin('put', `/users/${uid}/projects`, { project_ids: [projectId] });
    assert.equal(mem.status, 200, mem.text);
  }

  // Publish training version 1 on project so markQualified works cleanly.
  const stamp = now();
  instance.db
    .prepare(
      `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
       VALUES (?, 1, 1, '{}', ?, 'Manager One')`,
    )
    .run(projectId, stamp);
  instance.db
    .prepare('UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?')
    .run(projectId);

  const qualifyLeadForTest = (leadId: number) => {
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
           VALUES (?, ?, 1, 1, '{"decision":"QUALIFIED","score":85}', '[]', 'fake', 'fake-1', ?, 'Manager One')`,
        )
        .run(projectId, leadId, new Date(clockMs).toISOString()).lastInsertRowid,
    );
    instance.db
      .prepare(
        "UPDATE leads SET latest_run_id=?, training_version=1, qualified_revision=revision, status='QUALIFIED', score=85 WHERE id=?",
      )
      .run(runId, leadId);
    checkedCompany(instance.db,projectId,leadId);
    markQualified(instance.db, {
      projectId,
      leadId,
      user: { id: adminId, name: 'Manager One' },
    });
  };

  const brandRes = await admin('post', '/brands', {
    name: 'Inbound Test Brand',
    services: ['AI Automation'],
    colour: '#2f6f4e',
  });
  assert.equal(brandRes.status, 201, brandRes.text);
  const brandId = brandRes.body.id as number;

  const campRes = await admin('post', `/projects/${projectId}/campaigns`, {
    name: 'LinkedIn Inbound',
    channel: 'LinkedIn ad',
    brand_id: brandId,
    service: 'AI Automation',
    lane: 'UAE SMEs',
    headline: 'Request a review',
    intro: 'Tell us what you need.',
    consent_text: CONSENT,
    privacy_url: 'https://innovista.example/privacy',
    assign_to: null,
    daily_cap: 200,
  });
  assert.equal(campRes.status, 201, campRes.text);
  const campaignId = campRes.body.id as number;

  const startRes = await admin('post', `/projects/${projectId}/campaigns/${campaignId}/status`, {
    status: 'LIVE',
  });
  assert.equal(startRes.status, 200, startRes.text);
  const linkRes = await admin('get', `/projects/${projectId}/campaigns/${campaignId}/link`);
  assert.equal(linkRes.status, 200, linkRes.text);
  const campaignToken = String(linkRes.body.url).split('/c/')[1];

  const wfRes = await admin('post', `/projects/${projectId}/website-forms`, {
    campaign_id: campaignId,
    name: 'Site Contact Form',
    daily_cap: 200,
  });
  assert.equal(wfRes.status, 201, wfRes.text);
  const snipRes = await admin('get', `/projects/${projectId}/website-forms/${wfRes.body.id}/snippet`);
  assert.equal(snipRes.status, 200, snipRes.text);
  const wfSignedToken = String(snipRes.body.url).split('/f/')[1];

  const postHostedForm = async (
    fields: Record<string, string>,
    ip = '198.51.100.10',
  ) => {
    const getRes = await request(instance.app)
      .get(`/c/${campaignToken}`)
      .set('Host', HOST)
      .set('X-Forwarded-For', ip);
    assert.equal(getRes.status, 200, getRes.text);
    const match = /name="t" value="([^"]+)"/.exec(getRes.text);
    assert.ok(match, 'time token must be present');
    clockMs += 3_000;
    const body = new URLSearchParams({
      consent: 'yes',
      homepage: '',
      t: match[1],
      ...fields,
    }).toString();
    return request(instance.app)
      .post(`/c/${campaignToken}`)
      .set('Host', HOST)
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(body);
  };

  const postWebsiteForm = (fields: Record<string, string>) =>
    request(instance.app)
      .post(`/f/${wfSignedToken}`)
      .set('Host', HOST)
      .set('Origin', 'https://customer.example')
      .set('Accept', 'application/json')
      .set('Content-Type', 'application/json')
      .send({ consent: 'yes', homepage: '', ...fields });

  const dispose = () => {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    app: instance.app,
    db: instance.db,
    dir,
    admin,
    adminId,
    mgr2,
    bda,
    otherBda,
    sales,
    projectId,
    campaignId,
    campaignToken,
    wfSignedToken,
    postHostedForm,
    postWebsiteForm,
    qualifyLeadForTest,
    getClock: () => clockMs,
    setClock: (ms: number) => {
      clockMs = ms;
    },
    advanceMs: (ms: number) => {
      clockMs += ms;
    },
    dispose,
  };
}

test('repeat contact: notifies assigned BDA directly even inside campaign throttle window, and marks company', async () => {
  const fx = await setupFixture();
  try {
    // Prime campaign-level throttle with a different new company submission first.
    const prime = await fx.postHostedForm({
      company: 'Throttle Primer Co',
      email: 'primer@throttle.example',
      ask: 'Initial prime',
    });
    assert.equal(prime.status, 200);

    // Create an existing company owned by BDA Alice.
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Repeat Owner Corp',
      website: 'https://repeat-owner.example',
      contact_email: 'owner@repeat-owner.example',
      assign_to: fx.bda.id,
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;
    assert.equal(created.body.contacted_again, false);
    assert.equal(created.body.contacted_again_at, null);

    // Same company submits website form (inside the 1-hour campaign throttle window).
    const dupRes = await fx.postWebsiteForm({
      company: 'Repeat Owner Corp',
      email: 'buyer2@repeat-owner.example',
      message: 'Following up via website',
    });
    assert.equal(dupRes.status, 200, dupRes.text);

    // BDA Alice must get a direct 'contacted_again' notification (and Managers should not).
    const notifs = fx.db
      .prepare(
        "SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='contacted_again'",
      )
      .all(fx.projectId, leadId) as Array<{ account_id: number; title: string }>;
    assert.deepEqual(
      notifs.map((n) => n.account_id),
      [fx.bda.id],
    );
    assert.ok(notifs[0].title.includes('Contacted us again'));

    // Marker is visible on GET /leads/:leadId AND GET /leads.
    const detail = await fx.bda.caller('get', `/projects/${fx.projectId}/leads/${leadId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.contacted_again, true);
    assert.ok(detail.body.contacted_again_at);

    const list = await fx.bda.caller('get', `/projects/${fx.projectId}/leads`);
    assert.equal(list.status, 200);
    const row = (list.body.leads as Array<{ id: number; contacted_again: boolean }>).find(
      (l) => l.id === leadId,
    );
    assert.equal(row?.contacted_again, true);
  } finally {
    fx.dispose();
  }
});

test('repeat contact: unowned company notifies all active Managers directly', async () => {
  const fx = await setupFixture();
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Unowned Repeat Co',
      contact_email: 'info@unowned-repeat.example',
    });
    assert.equal(created.status, 201);
    const leadId = created.body.id as number;

    const dup = await fx.postHostedForm({
      company: 'Unowned Repeat Co',
      email: 'second@unowned-repeat.example',
      ask: 'Checking in again',
    });
    assert.equal(dup.status, 200);

    const recipients = (
      fx.db
        .prepare(
          "SELECT account_id FROM notifications WHERE project_id=? AND lead_id=? AND kind='contacted_again' ORDER BY account_id",
        )
        .all(fx.projectId, leadId) as Array<{ account_id: number }>
    ).map((r) => r.account_id);
    assert.deepEqual(recipients, [fx.adminId, fx.mgr2.id].sort((a, b) => a - b));
  } finally {
    fx.dispose();
  }
});

test('repeat contact: handed-over company notifies the Sales owner directly and Sales sees marker', async () => {
  const fx = await setupFixture();
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Handed Over Repeat Co',
      contact_email: 'ceo@handedover.example',
      assign_to: fx.bda.id,
    });
    assert.equal(created.status, 201);
    const leadId = created.body.id as number;

    // Qualify and hand over to Sales Sam.
    fx.qualifyLeadForTest(leadId);
    const handoff = await fx.admin('post', `/projects/${fx.projectId}/leads/${leadId}/handoff`, {
      note: 'Ready for a Sales call',
      from_stage: 'QUALIFIED',
      from: null,
      to: fx.sales.id,
    });
    assert.equal(handoff.status, 201, handoff.text);

    // Company writes again via website form.
    const dup = await fx.postWebsiteForm({
      company: 'Handed Over Repeat Co',
      email: 'ceo@handedover.example',
      message: 'Ready to book this week',
    });
    assert.equal(dup.status, 200);

    // Direct notification goes to Sales Sam (NOT BDA Alice or Managers).
    const recipients = (
      fx.db
        .prepare(
          "SELECT account_id FROM notifications WHERE project_id=? AND lead_id=? AND kind='contacted_again'",
        )
        .all(fx.projectId, leadId) as Array<{ account_id: number }>
    ).map((r) => r.account_id);
    assert.deepEqual(recipients, [fx.sales.id]);

    // Sales sees notification in /api/notifications and sees contacted_again on GET /leads/:leadId.
    const notifFeed = await fx.sales.caller('get', '/notifications');
    assert.equal(notifFeed.status, 200);
    assert.ok(
      (notifFeed.body.items as Array<{ kind: string; lead_id: number }>).some(
        (i) => i.kind === 'contacted_again' && i.lead_id === leadId,
      ),
    );
    const salesLead = await fx.sales.caller('get', `/projects/${fx.projectId}/leads/${leadId}`);
    assert.equal(salesLead.status, 200);
    assert.equal(salesLead.body.contacted_again, true);
  } finally {
    fx.dispose();
  }
});

test('repeat contact: archived company stays archived and notifies Managers directly', async () => {
  const fx = await setupFixture();
  try {
    const created = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Archived Repeat Co',
      contact_email: 'old@archived-repeat.example',
      assign_to: fx.bda.id,
    });
    assert.equal(created.status, 201);
    const leadId = created.body.id as number;

    const arch = await fx.admin('post', `/projects/${fx.projectId}/leads/${leadId}/archive`, {
      reason: 'COMPANY_CLOSED',
    });
    assert.equal(arch.status, 200);

    const beforeRow = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(leadId);

    const dup = await fx.postHostedForm({
      company: 'Archived Repeat Co',
      email: 'new@archived-repeat.example',
      ask: 'We reopened and need help',
    });
    assert.equal(dup.status, 200);

    // Archived company row remains completely untouched (still archived).
    const afterRow = fx.db.prepare('SELECT * FROM leads WHERE id=?').get(leadId);
    assert.deepEqual(afterRow, beforeRow);

    // Managers receive direct 'contacted_again' notice mentioning archived company.
    const notifs = fx.db
      .prepare(
        "SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='contacted_again' ORDER BY account_id",
      )
      .all(fx.projectId, leadId) as Array<{ account_id: number; title: string }>;
    assert.deepEqual(
      notifs.map((n) => n.account_id),
      [fx.adminId, fx.mgr2.id].sort((a, b) => a - b),
    );
    assert.ok(notifs[0].title.toLowerCase().includes('archived'));

    // Marker is still visible on GET /leads/:leadId.
    const detail = await fx.admin('get', `/projects/${fx.projectId}/leads/${leadId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.contacted_again, true);
  } finally {
    fx.dispose();
  }
});

test('inbound escalation: escalates to Managers once after 4 working hours (durable across restarts) and respects owner action', async () => {
  // Start Friday 2026-06-12 at 15:00 UTC (2 working hours left in Friday 09:00-17:00).
  const fx = await setupFixture(Date.parse('2026-06-12T15:00:00.000Z'));
  try {
    // 1. Overdue inquiry (no owner action).
    const r1 = await fx.postWebsiteForm({
      company: 'Waiting Four Hours Co',
      email: 'wait@fourhours.example',
      message: 'Please call us back',
    });
    assert.equal(r1.status, 200);
    const waitingId = (
      fx.db.prepare('SELECT id FROM leads WHERE name=?').get('Waiting Four Hours Co') as { id: number }
    ).id;

    // 2. Inquiry that receives owner action (qualified before 4 working hours).
    const r2 = await fx.postWebsiteForm({
      company: 'Acted On Co',
      email: 'acted@company.example',
      message: 'Quick question',
    });
    assert.equal(r2.status, 200);
    const actedId = (
      fx.db.prepare('SELECT id FROM leads WHERE name=?').get('Acted On Co') as { id: number }
    ).id;
    fx.qualifyLeadForTest(actedId);

    // Advance to Monday 2026-06-15 10:59 UTC: 2h Friday + 1h59m Monday = 3h59m (< 4 working hours).
    fx.setClock(Date.parse('2026-06-15T10:59:00.000Z'));
    const beforeFour = escalateOverdueInquiries(fx.db, {
      projectId: fx.projectId,
      clock: fx.getClock,
    });
    assert.equal(beforeFour.escalated, 0);

    // Advance to Monday 2026-06-15 11:00 UTC: exactly 4 working hours (240 working minutes).
    fx.setClock(Date.parse('2026-06-15T11:00:00.000Z'));
    const escRes = await fx.admin('post', `/projects/${fx.projectId}/inquiries/escalate`, {});
    assert.equal(escRes.status, 200, escRes.text);
    assert.equal(escRes.body.escalated, 1);
    assert.deepEqual(escRes.body.lead_ids, [waitingId]);

    // Both active Managers received exactly one 'inbound_overdue' notification; BDA/Sales did not.
    const escNotifs = fx.db
      .prepare(
        "SELECT account_id FROM notifications WHERE project_id=? AND lead_id=? AND kind='inbound_overdue' ORDER BY account_id",
      )
      .all(fx.projectId, waitingId) as Array<{ account_id: number }>;
    assert.deepEqual(
      escNotifs.map((n) => n.account_id),
      [fx.adminId, fx.mgr2.id].sort((a, b) => a - b),
    );

    // Durable row stored in inbound_escalations.
    const escRow = fx.db
      .prepare('SELECT * FROM inbound_escalations WHERE project_id=? AND lead_id=?')
      .get(fx.projectId, waitingId) as { working_minutes: number; notified_count: number };
    assert.ok(escRow);
    assert.equal(escRow.working_minutes, 240);
    assert.equal(escRow.notified_count, 2);

    // Running again does NOT send a second notification.
    const secondRun = await fx.admin('post', `/projects/${fx.projectId}/inquiries/escalate`, {});
    assert.equal(secondRun.status, 200);
    assert.equal(secondRun.body.escalated, 0);

    // Durable across database reopen (simulating server restart).
    fx.db.close();
    const reopened = openDatabase(fx.dir);
    try {
      const afterRestart = escalateOverdueInquiries(reopened.db, {
        projectId: fx.projectId,
        clock: () => Date.parse('2026-06-15T15:00:00.000Z'),
      });
      assert.equal(afterRestart.escalated, 0);
      const totalNotifs = (
        reopened.db
          .prepare(
            "SELECT COUNT(*) n FROM notifications WHERE project_id=? AND lead_id=? AND kind='inbound_overdue'",
          )
          .get(fx.projectId, waitingId) as { n: number }
      ).n;
      assert.equal(totalNotifs, 2);
    } finally {
      reopened.db.close();
    }
  } finally {
    fx.dispose();
  }
});

test('inquiries inbox: groups New, Waiting for a check, Overdue, Contacted us again + access control', async () => {
  // Monday 09:00 UTC
  const fx = await setupFixture(Date.parse('2026-06-15T09:00:00.000Z'));
  try {
    // 1. Overdue company: arrives at 09:00 UTC.
    await fx.postWebsiteForm({
      company: 'Overdue Inquiry Co',
      email: 'overdue@co.example',
      message: 'Need pricing',
    });
    const overdueId = (
      fx.db.prepare('SELECT id FROM leads WHERE name=?').get('Overdue Inquiry Co') as { id: number }
    ).id;

    // Advance to Monday 13:30 UTC (4h30m working time later).
    fx.setClock(Date.parse('2026-06-15T13:30:00.000Z'));

    // 2. New company: unassigned, just arrived at 13:30 UTC (< 4h).
    await fx.postWebsiteForm({
      company: 'Fresh Unassigned Co',
      email: 'fresh@co.example',
      message: 'Hello',
    });
    const freshId = (
      fx.db.prepare('SELECT id FROM leads WHERE name=?').get('Fresh Unassigned Co') as { id: number }
    ).id;

    // 3. Waiting for a check: assigned to BDA Alice, arrived at 13:30 UTC (< 4h).
    const waitingRes = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Waiting Check Co',
      contact_email: 'check@co.example',
      assign_to: fx.bda.id,
      intake: { channel: 'inquiry', way: 'phone', ask: 'Called in for quote' },
    });
    assert.equal(waitingRes.status, 201, waitingRes.text);
    const waitingCheckId = waitingRes.body.id as number;
    // Set came_to_us_at to current test clock (13:30 UTC) so working_minutes is 0.
    fx.db
      .prepare('UPDATE leads SET came_to_us_at=? WHERE id=?')
      .run('2026-06-15T13:30:00.000Z', waitingCheckId);
    fx.db
      .prepare('UPDATE lead_comments SET created_at=? WHERE lead_id=?')
      .run('2026-06-15T13:30:00.000Z', waitingCheckId);

    // 4. Contacted us again: duplicate submission on an existing qualified company.
    const repeatCreate = await fx.admin('post', `/projects/${fx.projectId}/leads`, {
      name: 'Wrote Again Co',
      contact_email: 'again@co.example',
      assign_to: fx.bda.id,
    });
    assert.equal(repeatCreate.status, 201);
    const repeatId = repeatCreate.body.id as number;
    fx.qualifyLeadForTest(repeatId);
    await fx.postWebsiteForm({
      company: 'Wrote Again Co',
      email: 'again@co.example',
      message: 'Second inquiry',
    });

    // Check inbox groups as Manager and as assigned BDA.
    const inboxRes = await fx.bda.caller('get', `/projects/${fx.projectId}/inquiries`);
    assert.equal(inboxRes.status, 200, inboxRes.text);
    assert.deepEqual(
      inboxRes.body.groups.new.map((i: { lead_id: number }) => i.lead_id),
      [freshId],
    );
    assert.deepEqual(
      inboxRes.body.groups.waiting_for_check.map((i: { lead_id: number }) => i.lead_id),
      [waitingCheckId],
    );
    assert.deepEqual(
      inboxRes.body.groups.overdue.map((i: { lead_id: number }) => i.lead_id),
      [overdueId],
    );
    assert.deepEqual(
      inboxRes.body.groups.contacted_again.map((i: { lead_id: number }) => i.lead_id),
      [repeatId],
    );
    assert.deepEqual(inboxRes.body.counts, {
      new: 1,
      waiting_for_check: 1,
      overdue: 1,
      contacted_again: 1,
    });

    // Qualified gate: contact email is locked on New/Overdue, visible on Qualified repeat company.
    assert.equal(inboxRes.body.groups.new[0].contact_locked, true);
    assert.equal(inboxRes.body.groups.new[0].contact_email, '');
    assert.equal(inboxRes.body.groups.contacted_again[0].contact_locked, false);
    assert.equal(inboxRes.body.groups.contacted_again[0].contact_email, 'again@co.example');

    // Role / View as / Archive checks.
    assert.equal(
      (await fx.otherBda.caller('get', `/projects/${fx.projectId}/inquiries`)).status,
      404,
    );
    assert.equal(
      (await fx.bda.caller('post', `/projects/${fx.projectId}/inquiries/escalate`, {})).status,
      403,
    );
    assert.equal(
      (await fx.sales.caller('get', `/projects/${fx.projectId}/inquiries`)).status,
      403,
    );
    assert.equal(
      (await fx.sales.caller('post', `/projects/${fx.projectId}/inquiries/escalate`, {})).status,
      403,
    );

    // View as is read-only: GET 200, POST 403.
    const viewAsStart = await fx.admin('post', '/admin/view-as', { account_id: fx.bda.id });
    assert.equal(viewAsStart.status, 200);
    assert.equal(
      (await fx.admin('get', `/projects/${fx.projectId}/inquiries`)).status,
      200,
    );
    assert.equal(
      (await fx.admin('post', `/projects/${fx.projectId}/inquiries/escalate`, {})).status,
      403,
    );
    await fx.admin('delete', '/admin/view-as');

    // Archived project: GET 200, POST 409, background sweep skips archived project.
    const archProj = await fx.admin('post', `/projects/${fx.projectId}/archive`, {});
    assert.equal(archProj.status, 200);
    assert.equal(
      (await fx.admin('get', `/projects/${fx.projectId}/inquiries`)).status,
      200,
    );
    assert.equal(
      (await fx.admin('post', `/projects/${fx.projectId}/inquiries/escalate`, {})).status,
      409,
    );
    const archivedSweep = escalateOverdueInquiries(fx.db, {
      projectId: fx.projectId,
      clock: fx.getClock,
    });
    assert.equal(archivedSweep.escalated, 0);
  } finally {
    fx.dispose();
  }
});
