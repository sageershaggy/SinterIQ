import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { AlertWebhookPayload, ProjectAlertSettings } from '../shared/alerts';
import type { Lead, Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

async function createFixture(initialNowIso = '2026-12-14T07:05:00.000Z') {
  // 2026-12-14 is Monday; 07:05Z = 11:05 Asia/Dubai (UTC+4), inside Mon-Fri 09:00-18:00
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c1-alerts-'));
  const host = 'alerts.example.com';
  const webhooks: Array<{ url: string; payload: AlertWebhookPayload }> = [];
  let nowMs = Date.parse(initialNowIso);
  let failWebhook = false;

  const makeOptions = (): Parameters<typeof createApp>[0] => ({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    clock: () => nowMs,
    sendWebhook: async (url, payload) => {
      if (failWebhook) throw new Error('Simulated webhook outage');
      webhooks.push({ url, payload });
    },
  });

  let instance = createApp(makeOptions());

  const makeSession = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
  };

  let adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', host)
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager Alerts',
      username: 'manager-alerts',
      password: 'Disposable-alerts-pass-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  let admin = makeSession(adminAgent, setup.body.csrf_token);

  const pRes = await admin('post', '/projects', { name: 'Alert Project' });
  assert.equal(pRes.status, 201, pRes.text);
  const project = pRes.body as Project;

  async function addUser(name: string, username: string, role: 'researcher' | 'sales' | 'admin', assign = true) {
    const res = await admin('post', '/users', {
      name,
      username,
      password: 'Disposable-member-pass-2026',
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (assign && role !== 'admin') {
      await admin('put', `/users/${id}/projects`, { project_ids: [project.id] });
    }
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'Disposable-member-pass-2026' });
    assert.equal(login.status, 200, login.text);
    return { id, req: makeSession(agent, login.body.csrf_token) };
  }

  const bda = await addUser('Farah BDA', 'farah-bda', 'researcher');
  const salesA = await addUser('Omar Sales', 'omar-sales', 'sales');
  const salesB = await addUser('Layla Sales', 'layla-sales', 'sales');

  async function addLead(name: string, assignedTo: number | null = bda.id) {
    const res = await admin('post', `/projects/${project.id}/leads`, {
      name,
      website: `https://${name.toLowerCase().replace(/[^a-z0-9]/g, '')}.example.com`,
      contact_name: 'Private Contact',
      contact_email: 'private@company.example.com',
      contact_phone: '+971501234567',
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    const stamp = new Date(nowMs).toISOString();
    instance.db
      .prepare("UPDATE leads SET assigned_to=?, assigned_at=?, status='QUALIFIED', score=85 WHERE id=?")
      .run(assignedTo, stamp, lead.id);
    instance.db
      .prepare(
        "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'NEW', 'QUALIFIED', 1, 'Manager Alerts', ?, 'person', '')",
      )
      .run(project.id, lead.id, stamp);
    instance.db.prepare("DELETE FROM notifications WHERE lead_id=? AND kind='created'").run(lead.id);
    return lead;
  }

  return {
    get db() {
      return instance.db;
    },
    get app() {
      return instance.app;
    },
    get reminders() {
      return instance.reminders;
    },
    get admin() {
      return admin;
    },
    project,
    bda,
    salesA,
    salesB,
    webhooks,
    setNow: (iso: string) => {
      nowMs = Date.parse(iso);
    },
    setFailWebhook: (fail: boolean) => {
      failWebhook = fail;
    },
    addUser,
    addLead,
    async restart() {
      instance.db.close();
      instance = createApp(makeOptions());
      adminAgent = request.agent(instance.app);
      const login = await adminAgent
        .post('/api/auth/login')
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .send({ username: 'manager-alerts', password: 'Disposable-alerts-pass-2026' });
      assert.equal(login.status, 200, login.text);
      admin = makeSession(adminAgent, login.body.csrf_token);
    },
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('alert settings default to bell ON and webhook OFF; owner-only events never enable webhooks', async () => {
  const f = await createFixture();
  try {
    const getRes = await f.admin('get', `/projects/${f.project.id}/alerts`);
    assert.equal(getRes.status, 200, getRes.text);
    const settings = getRes.body as ProjectAlertSettings;

    assert.equal(settings.bell_handoff_waiting, true);
    assert.equal(settings.bell_deal_won, true);
    assert.equal(settings.bell_deal_lost, true);
    assert.equal(settings.bell_mailbox_paused, true);
    assert.equal(settings.bell_call_starting, true);
    assert.equal(settings.bell_callback_due, true);

    assert.equal(settings.on_handoff_waiting, false);
    assert.equal(settings.on_deal_won, false);
    assert.equal(settings.on_deal_lost, false);
    assert.equal(settings.on_mailbox_paused, false);
    assert.equal(settings.on_call_starting, false);
    assert.equal(settings.on_callback_due, false);

    // Even if a client sends on_call_starting/on_callback_due=true, server keeps them false
    const saveRes = await f.admin('put', `/projects/${f.project.id}/alerts`, {
      bell_deal_lost: false,
      on_call_starting: true,
      on_callback_due: true,
    });
    assert.equal(saveRes.status, 200, saveRes.text);
    assert.equal(saveRes.body.bell_deal_lost, false);
    assert.equal(saveRes.body.on_call_starting, false);
    assert.equal(saveRes.body.on_callback_due, false);

    assert.equal((await f.bda.req('get', `/projects/${f.project.id}/alerts`)).status, 403);
    assert.equal((await f.salesA.req('get', `/projects/${f.project.id}/alerts`)).status, 403);
  } finally {
    f.dispose();
  }
});

test('handoff waiting goes to Managers + project Sales bell (not BDA), respects working hours, retries failed webhooks without repeating bell', async () => {
  // Monday 09:00 Dubai = 05:00Z
  const f = await createFixture('2026-12-14T05:00:00.000Z');
  try {
    const lead = await f.addLead('Slow Handoff Co');
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at, updated_at)
         VALUES (?, ?, 'Ready for sales', 'CALL', ?, 'Farah BDA', '2026-12-14T05:00:00.000Z', '2026-12-14T05:00:00.000Z')`,
      )
      .run(f.project.id, lead.id, f.bda.id);

    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Handoff',
      enabled: true,
      on_handoff_waiting: true,
    });

    // At 10:30 Dubai (06:30Z) -> 90 working min -> not yet
    f.setNow('2026-12-14T06:30:00.000Z');
    await f.reminders.tick();
    assert.equal(f.db.prepare('SELECT * FROM notifications WHERE lead_id=?').all(lead.id).length, 0);
    assert.equal(f.webhooks.length, 0);

    // At 11:05 Dubai (07:05Z) -> 125 working min; simulate webhook failure on first tick!
    f.setNow('2026-12-14T07:05:00.000Z');
    f.setFailWebhook(true);
    await f.reminders.tick();

    // Bell delivered to Manager and project Sales, NOT to BDA
    const managerNotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=1 AND lead_id=?')
      .all(lead.id);
    const salesANotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?')
      .all(f.salesA.id, lead.id);
    const bdaNotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?')
      .all(f.bda.id, lead.id);
    assert.equal(managerNotifs.length, 1);
    assert.equal(salesANotifs.length, 1);
    assert.equal(bdaNotifs.length, 0, 'BDA must not receive handoff_waiting bell alert');

    // Webhook recorded FAILED in alert_deliveries
    const failedRow = f.db
      .prepare("SELECT webhook_status, webhook_attempts FROM alert_deliveries WHERE event='handoff_waiting' AND recipient_key LIKE 'webhook:%'")
      .get() as { webhook_status: string; webhook_attempts: number };
    assert.equal(failedRow.webhook_status, 'FAILED');
    assert.equal(failedRow.webhook_attempts, 1);
    assert.equal(f.webhooks.length, 0);

    // Webhook recovers on next tick -> webhook succeeds, bell does NOT repeat
    f.setFailWebhook(false);
    await f.reminders.tick();
    assert.equal(f.webhooks.length, 1);
    assert.equal(f.webhooks[0].payload.event, 'handoff_waiting');
    const serialized = JSON.stringify(f.webhooks[0].payload);
    assert.ok(!serialized.includes('private@company.example.com'));
    assert.ok(!serialized.includes('+971501234567'));
    assert.ok(!serialized.includes('Private Contact'));

    // Restart app and double-tick -> neither bell nor webhook repeats
    await f.restart();
    await f.reminders.tick();
    await f.reminders.tick();
    assert.equal(f.webhooks.length, 1, 'webhook must not repeat after restart');
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id=1 AND lead_id=?').all(lead.id).length,
      1,
      'bell must not repeat after restart or webhook retry',
    );
  } finally {
    f.dispose();
  }
});

test('deal Won, deal Lost, and mailbox paused go to Manager bell only (not BDA/Sales) + webhook if ticked', async () => {
  const f = await createFixture();
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Deals',
      enabled: true,
      on_deal_won: true,
      on_deal_lost: true,
      on_mailbox_paused: true,
    });

    const wonLead = await f.addLead('Apex Turbines');
    const lostLead = await f.addLead('Boreal Parts');
    const stamp = '2026-12-14T07:05:00.000Z';

    f.db
      .prepare(
        `INSERT INTO deals (project_id, lead_id, outcome, plan, monthly_value, currency, lost_reason, created_by_id, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, 'WON', 'Growth', 2500, 'USD', '', ?, 'Omar Sales', ?, 'Omar Sales', ?)`,
      )
      .run(f.project.id, wonLead.id, f.salesA.id, stamp, stamp);
    f.db
      .prepare(
        `INSERT INTO deals (project_id, lead_id, outcome, plan, monthly_value, currency, lost_reason, created_by_id, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, 'LOST', '', NULL, 'USD', 'Budget freeze', ?, 'Omar Sales', ?, 'Omar Sales', ?)`,
      )
      .run(f.project.id, lostLead.id, f.salesA.id, stamp, stamp);

    const brandId = (f.db.prepare('SELECT id FROM brands ORDER BY id LIMIT 1').get() as { id: number }).id;
    f.db
      .prepare(
        `INSERT INTO mailboxes (project_id, brand_id, active, from_name, from_email, paused_at, pause_reason, pause_detail, created_at, created_by)
         VALUES (?, ?, 1, 'Auto Box', 'auto@alerts.example.com', ?, 'BOUNCE_RATE', '3 bounces in 50 emails (6.0%)', ?, 'Manager Alerts')`,
      )
      .run(f.project.id, brandId, stamp, stamp);
    f.db
      .prepare(
        `INSERT INTO mailboxes (project_id, brand_id, active, from_name, from_email, paused_at, pause_reason, pause_detail, created_at, created_by)
         VALUES (?, ?, 1, 'Manual Box', 'manual@alerts.example.com', ?, 'MANUAL', '', ?, 'Manager Alerts')`,
      )
      .run(f.project.id, brandId, stamp, stamp);

    await f.reminders.tick();
    await f.reminders.tick();

    // Manager got bell for won, lost, mailbox_paused
    assert.equal(f.db.prepare('SELECT * FROM notifications WHERE account_id=1 AND lead_id=?').all(wonLead.id).length, 1);
    assert.equal(f.db.prepare('SELECT * FROM notifications WHERE account_id=1 AND lead_id=?').all(lostLead.id).length, 1);
    assert.equal(
      f.db.prepare("SELECT * FROM project_notifications WHERE account_id=1 AND kind='mailbox_paused'").all().length,
      1,
    );

    // BDA and Sales did NOT get bell for deal_won, deal_lost, or mailbox_paused
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id IN (?,?) AND lead_id IN (?,?)').all(
        f.bda.id,
        f.salesA.id,
        wonLead.id,
        lostLead.id,
      ).length,
      0,
    );
    assert.equal(
      f.db
        .prepare("SELECT * FROM project_notifications WHERE account_id IN (?,?) AND kind='mailbox_paused'")
        .all(f.bda.id, f.salesA.id).length,
      0,
    );

    // Webhooks fired once each with zero contact PII
    assert.equal(f.webhooks.filter((w) => w.payload.event === 'deal_won').length, 1);
    assert.equal(f.webhooks.filter((w) => w.payload.event === 'deal_lost').length, 1);
    assert.equal(f.webhooks.filter((w) => w.payload.event === 'mailbox_paused').length, 1);
    const allPayloads = JSON.stringify(f.webhooks);
    assert.ok(!allPayloads.includes('private@company.example.com'));
    assert.ok(!allPayloads.includes('+971501234567'));
  } finally {
    f.dispose();
  }
});

test('call booked < 15 minutes ahead alerts owner immediately at booking, never hits webhook, and does not duplicate on tick', async () => {
  // Monday 10:00 Dubai = 06:00Z
  const f = await createFixture('2026-12-14T06:00:00.000Z');
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Calls',
      enabled: true,
      on_handoff_waiting: true,
    });

    const lead = await f.addLead('Immediate Call Co');
    f.db
      .prepare(
        "INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason) VALUES (?, ?, 'QUALIFIED', 'REPLIED', 1, 'Manager Alerts', '2026-12-14T05:50:00.000Z', 'person', '')",
      )
      .run(f.project.id, lead.id);
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, owner_id, given_by_id, given_by, given_at, taken_at, updated_at)
         VALUES (?, ?, 'Call soon', 'CALL', ?, ?, 'Farah BDA', '2026-12-14T05:55:00.000Z', '2026-12-14T05:56:00.000Z', '2026-12-14T05:56:00.000Z')`,
      )
      .run(f.project.id, lead.id, f.salesA.id, f.bda.id);

    // Book a call 10 minutes ahead (10:10 Dubai = 06:10Z)
    const booked = await f.salesA.req('post', `/projects/${f.project.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-12-14T10:10:00+04:00',
      channel: 'VIDEO',
    });
    assert.equal(booked.status, 201, booked.text);

    // Alert fired IMMEDIATELY at booking (before tick!) for owner ONLY
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?').all(f.salesA.id, lead.id).length,
      1,
      'call booked < 15 minutes ahead must alert owner immediately at booking',
    );
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id!=? AND lead_id=?').all(f.salesA.id, lead.id).length,
      0,
    );

    // Running tick() afterwards must NOT duplicate the bell and must NEVER fire a webhook
    await f.reminders.tick();
    await f.reminders.tick();
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?').all(f.salesA.id, lead.id).length,
      1,
    );
    assert.equal(
      f.webhooks.filter((w) => w.payload.event === 'call_starting').length,
      0,
      'owner-only call_starting must NEVER go to webhook',
    );
  } finally {
    f.dispose();
  }
});

test('BDA callback alerts at 09:00 in working hours on due date, owner bell only (never webhook), and skips archived projects and removed members', async () => {
  // Set working hours to 08:00-18:00 Asia/Dubai so 08:30 is IN working hours but BEFORE 09:00
  const f = await createFixture('2026-12-14T04:30:00.000Z'); // Monday 08:30 Dubai
  try {
    await f.admin('put', '/settings/working-hours', {
      time_zone: 'Asia/Dubai',
      days: [1, 2, 3, 4, 5],
      start: '08:00',
      end: '18:00',
      answer_within_minutes: 120,
    });
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Callbacks',
      enabled: true,
    });

    const lead = await f.addLead('Nine AM Callback Co', f.bda.id);
    f.db
      .prepare(
        `INSERT INTO call_logs (project_id, lead_id, outcome, notes, next_action_at, created_by_id, created_by, created_at)
         VALUES (?, ?, 'CALLBACK', 'Call Monday', '2026-12-14', ?, 'Farah BDA', '2026-12-11T08:00:00.000Z')`,
      )
      .run(f.project.id, lead.id, f.bda.id);

    // At 08:30 Dubai (04:30Z): inside working hours, but BEFORE 09:00 on 2026-12-14 -> must NOT fire
    await f.reminders.tick();
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE lead_id=?').all(lead.id).length,
      0,
      'callback due must wait until 09:00 on due date',
    );

    // At 09:00 Dubai (05:00Z): fires once to owner's bell ONLY, never webhook
    f.setNow('2026-12-14T05:00:00.000Z');
    await f.reminders.tick();
    await f.reminders.tick();

    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?').all(f.bda.id, lead.id).length,
      1,
    );
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id!=? AND lead_id=?').all(f.bda.id, lead.id).length,
      0,
    );
    assert.equal(
      f.webhooks.filter((w) => w.payload.event === 'callback_due').length,
      0,
      'owner-only callback_due must NEVER go to webhook',
    );

    // Removed member must be skipped
    const goneBda = await f.addUser('Gone BDA', 'gone-bda', 'researcher');
    const leadGone = await f.addLead('Removed Owner Co', goneBda.id);
    f.db
      .prepare(
        `INSERT INTO call_logs (project_id, lead_id, outcome, notes, next_action_at, created_by_id, created_by, created_at)
         VALUES (?, ?, 'CALLBACK', 'Call Monday', '2026-12-14', ?, 'Gone BDA', '2026-12-11T08:00:00.000Z')`,
      )
      .run(f.project.id, leadGone.id, goneBda.id);
    f.db
      .prepare("UPDATE accounts SET active=0, removed_at='2026-12-14T04:00:00.000Z' WHERE id=?")
      .run(goneBda.id);
    await f.reminders.tick();
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?').all(goneBda.id, leadGone.id).length,
      0,
      'removed account must never receive alerts',
    );

    // Archived project must be skipped completely
    const archLead = await f.addLead('Archived Deal Co');
    f.db
      .prepare(
        `INSERT INTO deals (project_id, lead_id, outcome, plan, monthly_value, currency, lost_reason, created_by_id, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, 'WON', 'Pro', 1000, 'USD', '', ?, 'Omar Sales', '2026-12-14T05:00:00.000Z', 'Omar Sales', '2026-12-14T05:00:00.000Z')`,
      )
      .run(f.project.id, archLead.id, f.salesA.id);
    await f.admin('put', `/projects/${f.project.id}/alerts`, { on_deal_won: true });
    assert.equal((await f.admin('post', `/projects/${f.project.id}/archive`, {})).status, 200);
    await f.reminders.tick();
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE lead_id=?').all(archLead.id).length,
      0,
      'archived project must not trigger bell alerts',
    );
    assert.equal(
      f.webhooks.filter((w) => w.payload.lead_id === archLead.id).length,
      0,
      'archived project must not trigger webhooks',
    );
  } finally {
    f.dispose();
  }
});
