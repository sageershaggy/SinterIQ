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

  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
    clock: () => nowMs,
    sendWebhook: async (url, payload) => {
      webhooks.push({ url, payload });
    },
  });

  const makeSession = (agent: ReturnType<typeof request.agent>, csrf: string) => {
    return (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const call = agent[method]('/api' + url)
        .set('Host', host)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? call : call.send(body);
    };
  };

  const adminAgent = request.agent(instance.app);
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
  const admin = makeSession(adminAgent, setup.body.csrf_token);

  const pRes = await admin('post', '/projects', { name: 'Alert Project' });
  assert.equal(pRes.status, 201, pRes.text);
  const project = pRes.body as Project;

  async function addUser(name: string, username: string, role: 'researcher' | 'sales') {
    const res = await admin('post', '/users', {
      name,
      username,
      password: 'Disposable-member-pass-2026',
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    await admin('put', `/users/${id}/projects`, { project_ids: [project.id] });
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
    // Clear the lead-creation notification so assertions measure only reminder notifications.
    instance.db.prepare("DELETE FROM notifications WHERE lead_id=? AND kind='created'").run(lead.id);
    return lead;
  }

  return {
    ...instance,
    project,
    admin,
    bda,
    salesA,
    salesB,
    webhooks,
    setNow: (iso: string) => {
      nowMs = Date.parse(iso);
    },
    addLead,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('alert settings default to bell ON and webhook OFF for all six new events, and Manager can toggle them', async () => {
  const f = await createFixture();
  try {
    const getRes = await f.admin('get', `/projects/${f.project.id}/alerts`);
    assert.equal(getRes.status, 200, getRes.text);
    const settings = getRes.body as ProjectAlertSettings;

    // Bell defaults ON
    assert.equal(settings.bell_handoff_waiting, true);
    assert.equal(settings.bell_deal_won, true);
    assert.equal(settings.bell_deal_lost, true);
    assert.equal(settings.bell_mailbox_paused, true);
    assert.equal(settings.bell_call_starting, true);
    assert.equal(settings.bell_callback_due, true);

    // Webhook defaults OFF
    assert.equal(settings.on_handoff_waiting, false);
    assert.equal(settings.on_deal_won, false);
    assert.equal(settings.on_deal_lost, false);
    assert.equal(settings.on_mailbox_paused, false);
    assert.equal(settings.on_call_starting, false);
    assert.equal(settings.on_callback_due, false);

    // Manager can toggle bell settings even without a webhook URL
    const saveBellOnly = await f.admin('put', `/projects/${f.project.id}/alerts`, {
      bell_deal_lost: false,
      bell_callback_due: false,
    });
    assert.equal(saveBellOnly.status, 200, saveBellOnly.text);
    assert.equal(saveBellOnly.body.bell_deal_lost, false);
    assert.equal(saveBellOnly.body.bell_callback_due, false);
    assert.equal(saveBellOnly.body.bell_deal_won, true);

    // Non-Manager cannot read or change alert settings
    assert.equal((await f.bda.req('get', `/projects/${f.project.id}/alerts`)).status, 403);
    assert.equal((await f.salesA.req('get', `/projects/${f.project.id}/alerts`)).status, 403);
  } finally {
    f.dispose();
  }
});

test('handoff waiting > 2 working hours respects working hours, alerts bell once, and webhook only when enabled', async () => {
  // Start Monday 09:00 Dubai = 05:00Z
  const f = await createFixture('2026-12-14T05:00:00.000Z');
  try {
    const lead = await f.addLead('Slow Handoff Co');
    // Hand off at Monday 09:00 Dubai (05:00Z)
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at, updated_at)
         VALUES (?, ?, 'Ready for sales', 'CALL', ?, 'Farah BDA', '2026-12-14T05:00:00.000Z', '2026-12-14T05:00:00.000Z')`,
      )
      .run(f.project.id, lead.id, f.bda.id);

    // Enable webhook with on_handoff_waiting OFF (default)
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Secret',
      enabled: true,
    });

    // At 10:30 Dubai (06:30Z) -> 90 working min -> not yet
    f.setNow('2026-12-14T06:30:00.000Z');
    await f.reminders.tick();
    assert.equal((await f.salesA.req('get', '/notifications')).body.items.length, 0);
    assert.equal(f.webhooks.length, 0);

    // At 11:05 Dubai (07:05Z) -> 125 working min (> 2 working hours) -> bell fires, webhook off
    f.setNow('2026-12-14T07:05:00.000Z');
    await f.reminders.tick();
    const salesNotifs = (await f.salesA.req('get', '/notifications')).body.items as Array<{
      title: string;
      lead_id: number;
    }>;
    assert.equal(salesNotifs.length, 1);
    assert.match(salesNotifs[0].title, /Slow Handoff Co/i);
    assert.equal(f.webhooks.length, 0);

    // Second tick must NOT send a duplicate bell notification
    await f.reminders.tick();
    const rows = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?')
      .all(f.salesA.id, lead.id);
    assert.equal(rows.length, 1, 'handoff waiting bell alert must be sent once');

    // Weekend hand-off check: Friday 17:30 Dubai (13:30Z) to Sunday 12:00 Dubai (08:00Z) = only 30 working min
    const lead2 = await f.addLead('Weekend Handoff Co');
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at, updated_at)
         VALUES (?, ?, 'Friday late', 'CALL', ?, 'Farah BDA', '2026-12-18T13:30:00.000Z', '2026-12-18T13:30:00.000Z')`,
      )
      .run(f.project.id, lead2.id, f.bda.id);

    // Enable webhook for handoff_waiting now
    await f.admin('put', `/projects/${f.project.id}/alerts`, { on_handoff_waiting: true });

    f.setNow('2026-12-20T08:00:00.000Z'); // Sunday 12:00 Dubai
    await f.reminders.tick();
    const lead2Notifs = f.db
      .prepare('SELECT * FROM notifications WHERE lead_id=?')
      .all(lead2.id);
    assert.equal(lead2Notifs.length, 0, 'weekend hours must not count as working hours');

    // Monday 10:35 Dubai (06:35Z) -> 30m Fri + 95m Mon = 125 working min -> fires both bell and webhook once
    f.setNow('2026-12-21T06:35:00.000Z');
    await f.reminders.tick();
    assert.ok(
      f.webhooks.some((w) => w.payload.event === 'handoff_waiting' && w.payload.lead_id === lead2.id),
    );
    const countBefore = f.webhooks.filter((w) => w.payload.lead_id === lead2.id).length;
    await f.reminders.tick();
    assert.equal(
      f.webhooks.filter((w) => w.payload.lead_id === lead2.id).length,
      countBefore,
      'webhook alert must be sent once',
    );
  } finally {
    f.dispose();
  }
});

test('deal Won and deal Lost alert bell and webhook once', async () => {
  const f = await createFixture();
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Deals',
      enabled: true,
      on_deal_won: true,
      on_deal_lost: true,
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

    await f.reminders.tick();
    await f.reminders.tick();

    const wonWebhooks = f.webhooks.filter((w) => w.payload.event === 'deal_won');
    const lostWebhooks = f.webhooks.filter((w) => w.payload.event === 'deal_lost');
    assert.equal(wonWebhooks.length, 1);
    assert.equal(wonWebhooks[0].payload.lead_id, wonLead.id);
    assert.equal(lostWebhooks.length, 1);
    assert.equal(lostWebhooks[0].payload.lead_id, lostLead.id);

    const adminNotifs = (await f.admin('get', '/notifications')).body.items as Array<{
      lead_id: number;
      title: string;
    }>;
    assert.ok(adminNotifs.some((n) => n.lead_id === wonLead.id && /won/i.test(n.title)));
    assert.ok(adminNotifs.some((n) => n.lead_id === lostLead.id && /lost/i.test(n.title)));
    const wonRows = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=1 AND lead_id=?')
      .all(wonLead.id);
    assert.equal(wonRows.length, 1, 'deal Won bell alert must be sent once');
  } finally {
    f.dispose();
  }
});

test('mailbox paused automatically alerts bell and webhook once; manual pause does not', async () => {
  const f = await createFixture();
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Mailbox',
      enabled: true,
      on_mailbox_paused: true,
    });

    const brandId = (f.db.prepare('SELECT id FROM brands ORDER BY id LIMIT 1').get() as { id: number }).id;
    const stamp = '2026-12-14T07:05:00.000Z';

    // Auto-paused mailbox
    f.db
      .prepare(
        `INSERT INTO mailboxes (project_id, brand_id, active, from_name, from_email, paused_at, pause_reason, pause_detail, created_at, created_by)
         VALUES (?, ?, 1, 'Auto Box', 'auto@alerts.example.com', ?, 'BOUNCE_RATE', '3 bounces in 50 emails (6.0%)', ?, 'Manager Alerts')`,
      )
      .run(f.project.id, brandId, stamp, stamp);

    // Manually paused mailbox (must NOT trigger automatic-pause alert)
    f.db
      .prepare(
        `INSERT INTO mailboxes (project_id, brand_id, active, from_name, from_email, paused_at, pause_reason, pause_detail, created_at, created_by)
         VALUES (?, ?, 1, 'Manual Box', 'manual@alerts.example.com', ?, 'MANUAL', '', ?, 'Manager Alerts')`,
      )
      .run(f.project.id, brandId, stamp, stamp);

    await f.reminders.tick();
    await f.reminders.tick();

    const pausedHooks = f.webhooks.filter((w) => w.payload.event === 'mailbox_paused');
    assert.equal(pausedHooks.length, 1);
    assert.match(pausedHooks[0].payload.text, /auto@alerts\.example\.com/);

    const projNotifs = f.db
      .prepare("SELECT * FROM project_notifications WHERE account_id=1 AND kind='mailbox_paused'")
      .all();
    assert.equal(projNotifs.length, 1, 'mailbox paused project notification must be sent once');
  } finally {
    f.dispose();
  }
});

test('booked call starting in 15 minutes notifies ONLY the call owner, once, and webhook omits contact PII', async () => {
  const f = await createFixture('2026-12-14T07:00:00.000Z');
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Calls',
      enabled: true,
      on_call_starting: true,
    });

    const leadSoon = await f.addLead('Soon Call Co');
    const leadLater = await f.addLead('Later Call Co');
    const stamp = '2026-12-14T06:00:00.000Z';

    // Scheduled in 10 minutes (07:10Z) owned by salesA
    f.db
      .prepare(
        `INSERT INTO sales_calls (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at)
         VALUES (?, ?, '2026-12-14T07:10:00.000Z', 'VIDEO', ?, 'SCHEDULED', ?, 'Omar Sales', ?)`,
      )
      .run(f.project.id, leadSoon.id, f.salesA.id, f.salesA.id, stamp);

    // Scheduled in 45 minutes (07:45Z) — too early
    f.db
      .prepare(
        `INSERT INTO sales_calls (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at)
         VALUES (?, ?, '2026-12-14T07:45:00.000Z', 'PHONE', ?, 'SCHEDULED', ?, 'Omar Sales', ?)`,
      )
      .run(f.project.id, leadLater.id, f.salesA.id, f.salesA.id, stamp);

    await f.reminders.tick();
    await f.reminders.tick();

    // Only salesA (call owner) gets bell notification
    const ownerNotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?')
      .all(f.salesA.id, leadSoon.id);
    assert.equal(ownerNotifs.length, 1, 'call owner must get exactly one bell alert');

    const otherNotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id!=? AND lead_id=?')
      .all(f.salesA.id, leadSoon.id);
    assert.equal(otherNotifs.length, 0, 'non-owners must NOT receive call-starting bell alert');

    // Too-early call did not fire
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE lead_id=?').all(leadLater.id).length,
      0,
    );

    // Webhook fired once and has no contact email or phone
    const callHooks = f.webhooks.filter((w) => w.payload.event === 'call_starting');
    assert.equal(callHooks.length, 1);
    const serialized = JSON.stringify(callHooks[0].payload);
    assert.ok(!serialized.includes('private@company.example.com'));
    assert.ok(!serialized.includes('+971501234567'));
  } finally {
    f.dispose();
  }
});

test('BDA callback due now respects working hours, notifies owner once, and fires webhook when enabled', async () => {
  // 02:00 Dubai (22:00Z Sunday) = outside working hours
  const f = await createFixture('2026-12-13T22:00:00.000Z');
  try {
    await f.admin('put', `/projects/${f.project.id}/alerts`, {
      webhook_url: 'https://hooks.slack.com/services/T1/B1/Callbacks',
      enabled: true,
      on_callback_due: true,
    });

    const lead = await f.addLead('Callback Works', f.bda.id);
    f.db
      .prepare(
        `INSERT INTO call_logs (project_id, lead_id, outcome, notes, next_action_at, created_by_id, created_by, created_at)
         VALUES (?, ?, 'CALLBACK', 'Call back Monday', '2026-12-14', ?, 'Farah BDA', '2026-12-11T08:00:00.000Z')`,
      )
      .run(f.project.id, lead.id, f.bda.id);

    // Outside working hours (Monday 02:00 Dubai = 2026-12-13T22:00:00Z) -> must not fire yet
    await f.reminders.tick();
    assert.equal(
      f.db.prepare('SELECT * FROM notifications WHERE lead_id=?').all(lead.id).length,
      0,
      'callback due must wait for working hours',
    );
    assert.equal(f.webhooks.length, 0);

    // Inside working hours (Monday 09:05 Dubai = 2026-12-14T05:05:00Z) -> fires once
    f.setNow('2026-12-14T05:05:00.000Z');
    await f.reminders.tick();
    await f.reminders.tick();

    const ownerNotifs = f.db
      .prepare('SELECT * FROM notifications WHERE account_id=? AND lead_id=?')
      .all(f.bda.id, lead.id);
    assert.equal(ownerNotifs.length, 1, 'BDA owner must get callback due bell alert once');

    const cbHooks = f.webhooks.filter((w) => w.payload.event === 'callback_due');
    assert.equal(cbHooks.length, 1);
    assert.equal(cbHooks[0].payload.lead_id, lead.id);
  } finally {
    f.dispose();
  }
});
