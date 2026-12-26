import { confirmAddress, reviewedWorker } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { applyUnsubscribe } from '../server/outreach';
import { recordBounce } from '../server/bounces';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';

const ORIGIN = 'https://c4-seq.example.com';
const HOST = 'c4-seq.example.com';
const DAY_MS = 86_400_000;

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

async function createFixture(before?: () => void) {
  let nowMs = Date.parse('2026-12-16T08:00:00.000Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-seq-'));
  const sent: Parameters<Send>[1][] = [];
  const noAi: Generate = async () => {
    throw new Error('Must not call AI');
  };
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    clock: () => nowMs,
    generate: noAi,
    sendMail: async (_cfg, msg) => {
      before?.();
      msg.beforeSend?.();
      sent.push(msg);
    },
  });

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ name: 'Manager', username: 'mgr', password: 'StrongPassword!1234' });
  assert.equal(setup.status, 201);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);

  const proj = (await admin('post', '/projects', { name: 'Seq Project' })).body;
  // Set published training version 1 so leads are eligible for funnel enrollment.
  const stamp = new Date(nowMs).toISOString();
  instance.db
    .prepare(
      `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
       VALUES (?, 1, 1, '{"project":{"name":"Seq Project","description":"","website":""},"rubric":{"summary":"S","criteria":["C"],"exclusions":[],"questions":[]},"sources":[]}', ?, 'Manager')`,
    )
    .run(proj.id, stamp);
  instance.db
    .prepare('UPDATE projects SET active_version=1, trained_revision=1, revision=1 WHERE id=?')
    .run(proj.id);

  const bdaRes = await admin('post', '/users', {
    name: 'BDA Seq',
    username: 'bdaseq',
    password: 'StrongPassword!1234',
    role: 'researcher',
  });
  const bdaId = bdaRes.body.id as number;
  await admin('put', `/users/${bdaId}/projects`, { project_ids: [proj.id] });
  const bdaAgent = request.agent(instance.app);
  const bdaLogin = await bdaAgent
    .post('/api/auth/login')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'bdaseq', password: 'StrongPassword!1234' });
  const bda = makeCaller(bdaAgent, bdaLogin.body.csrf_token);

  const salesRes = await admin('post', '/users', {
    name: 'Sales Seq',
    username: 'salesseq',
    password: 'StrongPassword!1234',
    role: 'sales',
  });
  await admin('put', `/users/${salesRes.body.id}/projects`, { project_ids: [proj.id] });
  const salesAgent = request.agent(instance.app);
  const salesLogin = await salesAgent
    .post('/api/auth/login')
    .set('Host', HOST)
    .set('Origin', ORIGIN)
    .set('X-Requested-With', 'Innovista')
    .send({ username: 'salesseq', password: 'StrongPassword!1234' });
  const sales = makeCaller(salesAgent, salesLogin.body.csrf_token);

  await admin('put', `/projects/${proj.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'seq@example.com',
    password: 'fake-password',
    from_email: 'seq@example.com',
    from_name: 'Seq Team',
    signature: 'Best',
    copy_to: 'copy@example.com',
  });

  let seq = 0;
  async function addEligibleLead(name: string) {
    seq++;
    const email = `person-${seq}@seq.example`;
    const lead = (
      await admin('post', `/projects/${proj.id}/leads`, {
        name,
        country: 'Germany',
        contact_name: `Person ${seq}`,
        contact_email: email,
      })
    ).body;
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
           VALUES (?,?,1,1,'{"decision":"QUALIFIED","score":90,"confidence":90,"summary":"Good","criteria":[],"exclusions":[],"gaps":[],"next_steps":[],"outreach":{"contact_name":"","contact_role":"","contact_source_ids":[],"why_qualified":"Good fit","call_script":"Call"}}','[]','fake','fake',?,'Manager')`,
        )
        .run(proj.id, lead.id, stamp).lastInsertRowid,
    );
    instance.db
      .prepare(
        "UPDATE leads SET status='QUALIFIED', score=90, latest_run_id=?, training_version=1, qualified_revision=1, assigned_to=? WHERE id=?",
      )
      .run(runId, bdaId, lead.id);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW','QUALIFIED',NULL,'Manager',?,'person','')`,
      )
      .run(proj.id, lead.id, stamp);
    confirmAddress(instance.db, proj.id, lead.id);
    return { ...lead, contact_email: email };
  }

  return {
    ...instance,
    funnels: reviewedWorker(instance.db, admin, instance.funnels),
    dir,
    admin,
    bda,
    bdaId,
    sales,
    proj,
    sent,
    getNow: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    addEligibleLead,
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('per-company sequence pause (until date and indefinitely), resume early, unaffected sibling companies, and opt-out/bounce still stop paused company', async () => {
  const fx = await createFixture();
  try {
    const leadA = await fx.addEligibleLead('Alpha Pumps');
    const leadB = await fx.addEligibleLead('Beta Pumps');
    const leadC = await fx.addEligibleLead('Gamma Pumps');

    const created = await fx.admin('post', `/projects/${fx.proj.id}/funnels`, {
      name: 'Two Step Sequence',
      skip_weekends: false,
      steps: [
        { delay_days: 0, subject: 'Hi {{company}}', body: 'Hello {{company}}, quick plain question.' },
        { delay_days: 2, subject: 'Second note {{company}}', body: 'Following up with {{company}}.' },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const funnel = created.body;
    await fx.admin('patch', `/projects/${fx.proj.id}/funnels/${funnel.id}`, {
      status: 'ACTIVE',
      revision: funnel.revision,
    });

    const enrolled = await fx.bda('post', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [leadA.id, leadB.id, leadC.id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);

    const listRes = await fx.bda('get', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments`);
    const enrA = listRes.body.enrollments.find((e: { lead_id: number }) => e.lead_id === leadA.id);
    const enrB = listRes.body.enrollments.find((e: { lead_id: number }) => e.lead_id === leadB.id);
    const enrC = listRes.body.enrollments.find((e: { lead_id: number }) => e.lead_id === leadC.id);

    // Pause Alpha until 5 days later; pause Gamma indefinitely. Leave Beta unpaused.
    const untilIso = new Date(fx.getNow() + 5 * DAY_MS).toISOString();
    const pauseA = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrA.id}/pause`,
      { until: untilIso, reason: 'Waiting for trade show' },
    );
    assert.equal(pauseA.status, 200, pauseA.text);
    assert.equal(pauseA.body.paused, true);

    const pauseC = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrC.id}/pause`,
      { until: null, reason: 'On hold indefinitely' },
    );
    assert.equal(pauseC.status, 200, pauseC.text);
    assert.equal(pauseC.body.paused, true);
    assert.equal(pauseC.body.paused_until, null);

    // Sales gets 403 on pause/resume.
    assert.equal(
      (
        await fx.sales(
          'post',
          `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrB.id}/pause`,
          { until: null },
        )
      ).status,
      403,
    );

    // View as gets 403 on pause/resume.
    await fx.admin('post', '/admin/view-as', { account_id: fx.bdaId });
    assert.equal(
      (
        await fx.admin(
          'post',
          `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrA.id}/resume`,
        )
      ).status,
      403,
    );
    await fx.admin('delete', '/admin/view-as');

    // Tick now: ONLY Beta sends! Alpha and Gamma stay paused.
    await fx.funnels.tick(fx.getNow() + 1000);
    await fx.funnels.tick(fx.getNow() + 70_000);
    assert.equal(fx.sent.length, 1);
    assert.equal(fx.sent[0].to, leadB.contact_email);

    // Early resume Alpha -> Alpha sends on next tick (well before the 5-day pause date).
    const resumedA = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrA.id}/resume`,
    );
    assert.equal(resumedA.status, 200, resumedA.text);
    assert.equal(resumedA.body.paused, false);

    fx.setNow(fx.getNow() + 140_000);
    await fx.funnels.tick(fx.getNow());
    assert.equal(fx.sent.length, 2);
    assert.equal(fx.sent[1].to, leadA.contact_email);

    // While Gamma is paused indefinitely, unsubscribe still stops Gamma permanently!
    applyUnsubscribe(fx.db, {
      recipient: leadC.contact_email,
      reason: 'Recipient opted out',
      source: 'link',
      projectId: fx.proj.id,
      leadId: leadC.id,
    });
    const gammaRow = fx.db
      .prepare('SELECT status, stop_cause FROM funnel_enrollments WHERE id=?')
      .get(enrC.id) as { status: string; stop_cause: string };
    assert.equal(gammaRow.status, 'UNSUBSCRIBED');
    assert.equal(gammaRow.stop_cause, 'OPTED_OUT');

    // Also verify auto-resume at paused_until date AND hard bounce stopping a paused enrollment.
    const leadD = await fx.addEligibleLead('Delta Pumps');
    const leadE = await fx.addEligibleLead('Echo Pumps');
    await fx.bda('post', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [leadD.id, leadE.id],
    });
    const list2 = await fx.bda('get', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments`);
    const enrD = list2.body.enrollments.find((e: { lead_id: number }) => e.lead_id === leadD.id);
    const enrE = list2.body.enrollments.find((e: { lead_id: number }) => e.lead_id === leadE.id);

    const deltaUntil = fx.getNow() + 3 * DAY_MS;
    await fx.bda('post', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrD.id}/pause`, {
      until: new Date(deltaUntil).toISOString(),
    });
    await fx.bda('post', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments/${enrE.id}/pause`, {
      until: null,
    });

    // Hard bounce stops paused Echo permanently.
    recordBounce(
      fx.db,
      { recipient: leadE.contact_email, projectId: fx.proj.id, leadId: leadE.id, source: 'SMTP', status: '550' },
      fx.getNow(),
    );
    const echoRow = fx.db
      .prepare('SELECT status, stop_cause FROM funnel_enrollments WHERE id=?')
      .get(enrE.id) as { status: string; stop_cause: string };
    assert.equal(echoRow.status, 'STOPPED');
    assert.equal(echoRow.stop_cause, 'BOUNCED');

    // Advance past Delta's paused_until -> auto-resumes and sends!
    fx.setNow(deltaUntil + 120_000);
    await fx.funnels.tick(fx.getNow());
    assert.ok(fx.sent.some((m) => m.to === leadD.contact_email));
    assert.ok(!fx.sent.some((m) => m.to === leadE.contact_email));
  } finally {
    fx.dispose();
  }
});

test('sequence simple branches: if no reply after N days -> email / call task / general task / stop', async () => {
  const fx = await createFixture();
  try {
    const lead = await fx.addEligibleLead('Branch Works');

    // Validation: stop step cannot precede another step -> 400.
    const badStop = await fx.admin('post', `/projects/${fx.proj.id}/funnels`, {
      name: 'Invalid Stop Order',
      steps: [
        { delay_days: 0, subject: 'Hi {{company}}', body: 'Hello {{company}}, short opener.' },
        { channel: 'stop', delay_days: 2, condition: 'if_no_reply', note: 'Stop early' },
        { channel: 'task', delay_days: 2, condition: 'if_no_reply', title: 'Too late' },
      ],
    });
    assert.equal(badStop.status, 400, badStop.text);

    // Valid 4-step branching sequence: email -> call task -> general task -> stop.
    const created = await fx.admin('post', `/projects/${fx.proj.id}/funnels`, {
      name: 'Branching Sequence',
      skip_weekends: false,
      steps: [
        {
          channel: 'email',
          delay_days: 0,
          subject: 'Opener for {{company}}',
          body: 'Hello {{company}}, quick plain-text question for your team.',
        },
        {
          channel: 'call',
          condition: 'if_no_reply',
          delay_days: 2,
          title: 'Call decision maker',
          note: 'Mention opener',
        },
        {
          channel: 'task',
          condition: 'if_no_reply',
          delay_days: 3,
          title: 'Check LinkedIn update for company',
          note: 'Verify if hiring',
        },
        {
          channel: 'stop',
          condition: 'if_no_reply',
          delay_days: 4,
          note: 'No reply after 9 days — stopping sequence.',
        },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const funnel = created.body;
    await fx.admin('patch', `/projects/${fx.proj.id}/funnels/${funnel.id}`, {
      status: 'ACTIVE',
      revision: funnel.revision,
    });
    await fx.bda('post', `/projects/${fx.proj.id}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });

    // Step 1: email sends now.
    await fx.funnels.tick(fx.getNow() + 1000);
    assert.equal(fx.sent.length, 1);

    // Step 2 (+2 days): creates call task in sequence_tasks.
    fx.setNow(fx.getNow() + 2 * DAY_MS + 60_000);
    await fx.funnels.tick(fx.getNow());
    const callTasks = fx.db
      .prepare('SELECT title, kind FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .all(fx.proj.id, lead.id) as Array<{ title: string; kind: string }>;
    assert.equal(callTasks.length, 1);
    assert.equal(callTasks[0].title, 'Call decision maker');
    assert.equal(callTasks[0].kind, 'CALL');

    // Step 3 (+3 days): creates general task in tasks table owned by lead's BDA!
    fx.setNow(fx.getNow() + 3 * DAY_MS + 60_000);
    await fx.funnels.tick(fx.getNow());
    const generalTasks = fx.db
      .prepare('SELECT title, owner_id FROM tasks WHERE project_id=? AND lead_id=?')
      .all(fx.proj.id, lead.id) as Array<{ title: string; owner_id: number }>;
    assert.equal(generalTasks.length, 1);
    assert.equal(generalTasks[0].title, 'Check LinkedIn update for company');
    assert.equal(generalTasks[0].owner_id, fx.bdaId);

    assert.equal(
      fx.db
        .prepare('SELECT lead_id FROM sequence_step_tasks WHERE project_id=? AND step=2')
        .pluck()
        .get(fx.proj.id),
      lead.id,
    );
    fx.db
      .prepare(
        'UPDATE funnel_enrollments SET next_step=2,next_send_at=? WHERE project_id=? AND lead_id=?',
      )
      .run(fx.getNow(), fx.proj.id, lead.id);
    await fx.funnels.tick();
    assert.equal(
      fx.db
        .prepare('SELECT COUNT(*) FROM tasks WHERE project_id=? AND lead_id=?')
        .pluck()
        .get(fx.proj.id, lead.id),
      1,
    );

    // Step 4 (+4 days): stops the sequence cleanly with NO_REPLY_STOP!
    fx.setNow(fx.getNow() + 4 * DAY_MS + 60_000);
    await fx.funnels.tick(fx.getNow());
    const enr = fx.db
      .prepare('SELECT status, stop_cause, reason FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(fx.proj.id, lead.id) as { status: string; stop_cause: string; reason: string };
    assert.equal(enr.status, 'STOPPED');
    assert.equal(enr.stop_cause, 'NO_REPLY_STOP');
    assert.match(enr.reason, /stopping sequence/i);
  } finally {
    fx.dispose();
  }
});

async function branchFixture(fx: Awaited<ReturnType<typeof createFixture>>) {
  const lead = await fx.addEligibleLead('Branch Motors');
  const base = `/projects/${fx.proj.id}`;
  const created = await fx
    .admin('post', base + '/funnels', {
      name: 'Reply check',
      stop_on_reply: false,
      skip_weekends: false,
      steps: [
        {
          channel: 'email',
          delay_days: 0,
          subject: 'Opening note',
          body: 'Would you like more details about our service?',
        },
        {
          channel: 'email',
          delay_days: 2,
          subject: 'Second note',
          condition: 'if_no_reply',
          body: 'Can I send you any further information?',
        },
      ],
    })
    .expect(201);
  const url = base + '/funnels/' + created.body.id;
  await fx.admin('patch', url, { status: 'ACTIVE', revision: created.body.revision }).expect(200);
  return { lead, base, url, funnel_id: created.body.id };
}

test('7 · an explicit no-reply step stops even with stop-on-reply off', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { url, lead } = await branchFixture(fx);
  await fx.bda('post', url + '/enrollments', { lead_ids: [lead.id] }).expect(201);
  await fx.funnels.tick(fx.getNow() + 1000);
  assert.equal(fx.sent.length, 1);
  const stamp = new Date(fx.getNow() + 3000).toISOString();
  fx.db
    .prepare(
      `INSERT INTO incoming_messages
 (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,reply_category,created_at)
 VALUES (?,'a','1',1,'<a@test>','[]',?,'Sender','team@example.org','Re','Yes',?,?,?,'QUESTION',?)`,
    )
    .run(fx.proj.id, lead.contact_email, stamp, fx.proj.id, lead.id, stamp);
  fx.setNow(fx.getNow() + 4 * DAY_MS);
  await fx.funnels.tick();
  assert.equal(fx.sent.length, 1);
  assert.equal(
    fx.db
      .prepare('SELECT stop_cause FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(fx.proj.id, lead.id),
    'REPLIED',
  );
});

test('10 · follow-ups must follow the scheduled opener on create and edit', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { lead, base, funnel_id } = await branchFixture(fx);
  const url = base + '/leads/' + lead.id + '/email/schedule';
  const doc = {
    funnel_id,
    to: lead.contact_email,
    subject: 'First note',
    html: '<p>Would you like a short overview?</p>',
    scheduled_for: fx.getNow() + 2 * DAY_MS,
  };
  const invalid = [new Date(fx.getNow() + DAY_MS).toISOString()];
  await fx.bda('post', url, { ...doc, followups: invalid }).expect(400);
  const scheduled = await fx.bda('post', url, doc).expect(201);
  await fx.bda('put', base + '/outbox/' + scheduled.body.id, { followups: invalid }).expect(400);
});

test('12 · a sequence keeps the selected approved template revision through delivery', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const lead = await fx.addEligibleLead('Attribution Motors');
  const base = `/projects/${fx.proj.id}`;
  const template = await fx
    .admin('post', base + '/templates', {
      name: 'Intro',
      subject: 'Intro note',
      html: '<p>Would a quick introduction be useful?</p>',
    })
    .expect(201);
  const steps = [
    {
      delay_days: 0,
      subject: template.body.subject,
      html: template.body.html,
      template_id: template.body.id,
      template_revision: 1,
    },
  ];
  await fx.admin('post', base + '/funnels', { name: 'Intro sequence', steps }).expect(404);
  await fx.admin('post', base + '/templates/' + template.body.id + '/approve').expect(200);
  const created = await fx
    .admin('post', base + '/funnels', { name: 'Intro sequence', steps })
    .expect(201);
  const url = base + '/funnels/' + created.body.id;
  await fx.admin('patch', url, { status: 'ACTIVE', revision: created.body.revision }).expect(200);
  await fx.bda('post', url + '/enrollments', { lead_ids: [lead.id] }).expect(201);
  await fx.funnels.tick(fx.getNow() + 1000);
  assert.deepEqual(
    fx.db
      .prepare(
        "SELECT template_id,template_revision FROM email_messages WHERE project_id=? AND lead_id=? AND status='SENT'",
      )
      .get(fx.proj.id, lead.id),
    { template_id: template.body.id, template_revision: 1 },
  );
});

test('sequence rechecks the archive gate during delivery', async (t) => {
  const fx = await createFixture(() => {
    fx.db.prepare("UPDATE projects SET archived_at='now' WHERE id=?").run(fx.proj.id);
  });
  t.after(fx.dispose);
  const { url, lead } = await branchFixture(fx);
  await fx.bda('post', url + '/enrollments', { lead_ids: [lead.id] }).expect(201);
  await fx.funnels.tick(fx.getNow() + 1000);
  assert.equal(fx.sent.length, 0);
  assert.equal(fx.db.prepare('SELECT status FROM email_deliveries').pluck().get(), 'BLOCKED');
});

test('locked enrollment hides the address in search, list, pause, resume and company detail', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { url, base, lead } = await branchFixture(fx);
  const path = url + '/enrollments';
  await fx.bda('post', path, { lead_ids: [lead.id] }).expect(201);
  fx.db
    .prepare(
      `INSERT INTO lead_status_events
    (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
    VALUES (?,?,'QUALIFIED','ASSIGNED',NULL,'Manager',?,'person','Review')`,
    )
    .run(fx.proj.id, lead.id, new Date(fx.getNow()).toISOString());
  const row = (await fx.bda('get', path)).body.enrollments[0];
  const item = path + '/' + row.id;
  for (const value of [
    row,
    (await fx.bda('post', item + '/pause', { until: null, reason: 'Waiting' })).body,
    (await fx.bda('post', item + '/resume', {})).body,
    (await fx.bda('get', base + '/leads/' + lead.id)).body.campaigns[0],
  ]) {
    assert.equal(value.recipient, '');
    assert.equal(value.contact_locked, true);
  }
  assert.equal(
    (await fx.bda('get', path + '?search=' + encodeURIComponent(lead.contact_email))).body.total,
    0,
  );
});

test('archived projects keep expired pauses and block stale sends without dispatch', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { url, lead } = await branchFixture(fx);
  const other = await fx.addEligibleLead('Other Motors');
  await fx.bda('post', url + '/enrollments', { lead_ids: [lead.id, other.id] }).expect(201);
  fx.db
    .prepare(
      "UPDATE funnel_enrollments SET paused_at='then',paused_until=1 WHERE project_id=? AND lead_id=?",
    )
    .run(fx.proj.id, lead.id);
  fx.db
    .prepare(
      "UPDATE funnel_enrollments SET status='SENDING',updated_at='' WHERE project_id=? AND lead_id=?",
    )
    .run(fx.proj.id, other.id);
  fx.db.prepare("UPDATE projects SET archived_at='now' WHERE id=?").run(fx.proj.id);
  const rows = () =>
    fx.db
      .prepare('SELECT * FROM funnel_enrollments WHERE project_id=? ORDER BY id')
      .all(fx.proj.id) as { status: string; reason: string; updated_at: string }[];
  const before = rows();
  await fx.funnels.tick();
  assert.deepEqual(rows(), [
    before[0],
    {
      ...before[1],
      status: 'BLOCKED',
      reason: 'Delivery interrupted; check the mailbox before contacting again.',
      updated_at: new Date(fx.getNow()).toISOString(),
    },
  ]);
  assert.equal(fx.sent.length, 0);
});

test('sequence waits for another inbox in its project to recover', async (t) => {
  let failDuringSend = true;
  const fx = await createFixture(() => {
    if (failDuringSend) sync('failed');
  });
  t.after(fx.dispose);
  const { url, lead } = await branchFixture(fx);
  await fx.bda('post', url + '/enrollments', { lead_ids: [lead.id] }).expect(201);
  fx.db
    .prepare(
      `INSERT INTO mailboxes(project_id,brand_id,imap_enabled,imap_last_error,created_at,created_by)
    SELECT project_id,brand_id,1,'failed','','test' FROM mailboxes WHERE project_id=? LIMIT 1`,
    )
    .run(fx.proj.id);
  const sync = (error: string) =>
    fx.db
      .prepare('UPDATE mailboxes SET imap_last_error=? WHERE project_id=? AND imap_enabled=1')
      .run(error, fx.proj.id);
  await fx.funnels.tick(fx.getNow() + 1000);
  assert.equal(fx.db.prepare('SELECT COUNT(*) FROM email_deliveries').pluck().get(), 0);
  sync('');
  await fx.funnels.tick(fx.getNow() + 70000);
  assert.equal(fx.sent.length, 0);
  assert.equal(
    fx.db
      .prepare('SELECT status FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .pluck()
      .get(fx.proj.id, lead.id),
    'QUEUED',
  );
  failDuringSend = false;
  sync('');
  await fx.funnels.tick(fx.getNow() + 140000);
  assert.equal(fx.sent.length, 1);
});

test('QA 9 - Sales hand-off ends an indefinite pause', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { url, base, lead } = await branchFixture(fx);
  const path = url + '/enrollments';
  await fx.bda('post', path, { lead_ids: [lead.id] }).expect(201);
  const read = async () => (await fx.bda('get', path)).body.enrollments[0];
  const item = path + '/' + (await read()).id;
  await fx.bda('post', item + '/pause', { reason: 'Waiting' }).expect(200);
  await fx
    .admin('post', base + '/leads/' + lead.id + '/handoff', {
      note: 'Discuss possible repairs',
      from_stage: 'QUALIFIED',
      from: null,
      to: null,
    })
    .expect(201);
  const row = await read();
  assert.equal(row.status, 'INTERESTED');
  assert.equal(row.paused, false);
  assert.equal(row.paused_at, null);
  await fx.bda('post', item + '/resume', {}).expect(409);
});

test('QA 10 - sequence pause rejects impossible calendar days', async (t) => {
  const fx = await createFixture();
  t.after(fx.dispose);
  const { url, lead } = await branchFixture(fx);
  const path = url + '/enrollments';
  await fx.bda('post', path, { lead_ids: [lead.id] }).expect(201);
  const item = path + '/' + (await fx.bda('get', path)).body.enrollments[0].id;
  for (const until of ['2027-02-30', '2027-02-29T08:00:00Z'])
    await fx.bda('post', item + '/pause', { until }).expect(400);
  await fx.bda('post', item + '/pause', { until: '2028-02-29' }).expect(200);
});
