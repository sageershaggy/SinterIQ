import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { defaultSendLaterSlot, validateSendLaterTime } from '../shared/send-later';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';

const ORIGIN = 'https://c4-later.example.com';
const HOST = 'c4-later.example.com';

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

test('defaultSendLaterSlot picks next working day 09:00 in recipient timezone and skips weekends', () => {
  // Friday 2026-12-18 11:00 UTC; Germany is UTC+1 -> next working day is Monday 2026-12-21 09:00 UTC+1 = 08:00 UTC.
  const friUtc = Date.parse('2026-12-18T11:00:00.000Z');
  const slot = defaultSendLaterSlot(friUtc, 'Germany');
  assert.equal(slot.local_date, '2026-12-21');
  assert.equal(slot.local_time, '09:00');
  assert.equal(slot.iso, '2026-12-21T08:00:00.000Z');

  // Outside working hours (Sunday or 22:00 local) rejected by validateSendLaterTime.
  const sun = validateSendLaterTime(Date.parse('2026-12-20T09:00:00.000Z'), friUtc, 'Germany');
  assert.equal(sun.ok, false);
  const lateNight = validateSendLaterTime(Date.parse('2026-12-21T21:00:00.000Z'), friUtc, 'Germany');
  assert.equal(lateNight.ok, false);
  const valid = validateSendLaterTime(slot.scheduled_for, friUtc, 'Germany');
  assert.equal(valid.ok, true);
});

async function createFixture(initialNowMs = Date.parse('2026-12-16T08:00:00.000Z')) {
  let nowMs = initialNowMs;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-later-'));
  const sent: Parameters<Send>[1][] = [];
  const fakeAi: Generate = async () => ({
    subject: 'Quick note for {{company}}',
    html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
    notes: 'Short draft',
  });
  const instance = createApp({
    dataDir: dir,
    origin: ORIGIN,
    runJobs: false,
    clock: () => nowMs,
    generate: fakeAi,
    sendMail: async (_cfg, msg) => {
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
  const adminId = setup.body.user.id as number;

  instance.db
    .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('provider','openai_compatible'),('model','fake'),('api_key',?)")
    .run(instance.secrets.encrypt('sk-fake-key'));

  const proj = (await admin('post', '/projects', { name: 'Outbox Project' })).body;
  const bdaRes = await admin('post', '/users', {
    name: 'BDA Sender',
    username: 'bdasend',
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
    .send({ username: 'bdasend', password: 'StrongPassword!1234' });
  const bda = makeCaller(bdaAgent, bdaLogin.body.csrf_token);

  const salesRes = await admin('post', '/users', {
    name: 'Sales User',
    username: 'salesu',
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
    .send({ username: 'salesu', password: 'StrongPassword!1234' });
  const sales = makeCaller(salesAgent, salesLogin.body.csrf_token);

  const brands = (await admin('get', '/brands')).body as Array<{ id: number; name: string }>;
  const brand1 = brands[0];
  const brand2 = brands[1];

  // Configure mailbox for brand1.
  const mb = await admin('put', `/projects/${proj.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'outreach@example.com',
    password: 'fake-password',
    from_email: 'outreach@example.com',
    from_name: 'Outreach Team',
    signature: 'Best',
    copy_to: 'copy@example.com',
  });
  assert.equal(mb.status, 200, mb.text);
  const mailboxId = (
    instance.db.prepare('SELECT id FROM mailboxes WHERE project_id=? ORDER BY id LIMIT 1').get(proj.id) as {
      id: number;
    }
  ).id;

  let seq = 0;
  async function createQualifiedLead(name: string, country = 'Germany') {
    seq++;
    const email = `alex-${seq}@company.example`;
    const lead = (
      await admin('post', `/projects/${proj.id}/leads`, {
        name,
        country,
        contact_name: 'Alex Weber',
        contact_email: email,
      })
    ).body;
    instance.db.prepare('UPDATE leads SET brand_id=? WHERE id=?').run(brand1.id, lead.id);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'NEW','QUALIFIED',NULL,'Test',?,'person','')`,
      )
      .run(proj.id, lead.id, new Date(nowMs).toISOString());
    return { ...lead, contact_email: email };
  }

  return {
    ...instance,
    dir,
    admin,
    adminId,
    bda,
    bdaId,
    sales,
    proj,
    brand1,
    brand2,
    mailboxId,
    sent,
    getNow: () => nowMs,
    setNow: (ms: number) => {
      nowMs = ms;
    },
    createQualifiedLead,
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('send later: schedule, edit, reschedule, cancel, send on tick, AI draft approval gate, roles & View as', async () => {
  const fx = await createFixture();
  try {
    const lead = await fx.createQualifiedLead('Alpine Motors');
    const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');

    // Sales gets 403 on schedule & outbox.
    assert.equal(
      (
        await fx.sales('post', `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`, {
          to: lead.contact_email,
          subject: 'Hello',
          html: '<p>Short note for Alpine Motors.</p>',
          scheduled_for: slot.iso,
        })
      ).status,
      403,
    );
    assert.equal((await fx.sales('get', `/projects/${fx.proj.id}/outbox`)).status, 403);

    // Batch AI draft creates an unapproved AI draft -> cannot be scheduled until opened & approved!
    const batch = await fx.bda('post', `/projects/${fx.proj.id}/email/draft-ai/batch`, {
      lead_ids: [lead.id],
      angle: 'intro',
    });
    assert.equal(batch.status, 200, batch.text);

    const draftCheck = await fx.bda('get', `/projects/${fx.proj.id}/leads/${lead.id}/email/draft`);
    assert.equal(draftCheck.status, 200);
    assert.equal(draftCheck.body.ai_unapproved, true);

    const blockedSchedule = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: slot.iso,
      },
    );
    assert.equal(blockedSchedule.status, 409, blockedSchedule.text);
    assert.match(blockedSchedule.body.error, /approve/i);

    // Person opens & approves the AI draft.
    const approved = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/draft/approve`,
    );
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.ai_unapproved, false);

    // Scheduling outside working hours (Sunday) is rejected -> 400.
    const badTime = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: '2026-12-20T09:00:00.000Z',
        ai_origin: true,
        ai_approved: true,
      },
    );
    assert.equal(badTime.status, 400, badTime.text);

    // Scheduling with ai_origin=true and ai_approved=false is rejected -> 409.
    const unapprovedFlag = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: slot.iso,
        ai_origin: true,
        ai_approved: false,
      },
    );
    assert.equal(unapprovedFlag.status, 409, unapprovedFlag.text);

    // Schedule succeeds once approved!
    const scheduled = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
      {
        to: lead.contact_email,
        subject: 'Quick note for {{company}}',
        html: '<p>Hello {{contact_first_name|there}}, quick question for {{company}}.</p>',
        scheduled_for: slot.iso,
        ai_origin: true,
        ai_approved: true,
        clear_draft: true,
      },
    );
    assert.equal(scheduled.status, 201, scheduled.text);
    const schedId = scheduled.body.id as number;

    // Shows in Outbox.
    const outbox = await fx.bda('get', `/projects/${fx.proj.id}/outbox`);
    assert.equal(outbox.status, 200);
    assert.equal(outbox.body.items.length, 1);
    assert.equal(outbox.body.items[0].id, schedId);

    // Edit & reschedule.
    const newTimeIso = '2026-12-17T10:00:00.000Z'; // Thu 11:00 Germany
    const edited = await fx.bda('put', `/projects/${fx.proj.id}/outbox/${schedId}`, {
      subject: 'Edited note for {{company}}',
      html: '<p>Hello {{contact_first_name|there}}, edited question for {{company}}.</p>',
      scheduled_for: newTimeIso,
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.subject, 'Edited note for {{company}}');
    assert.equal(edited.body.scheduled_iso, newTimeIso);

    // View as cannot cancel or edit -> 403.
    await fx.admin('post', '/admin/view-as', { account_id: fx.bdaId });
    assert.equal(
      (await fx.admin('post', `/projects/${fx.proj.id}/outbox/${schedId}/cancel`)).status,
      403,
    );
    await fx.admin('delete', '/admin/view-as');

    // Before due time, tick sends nothing.
    await fx.sendLater.tick(Date.parse('2026-12-17T09:59:00.000Z'));
    assert.equal(fx.sent.length, 0);

    // At due time, tick sends the email!
    fx.setNow(Date.parse(newTimeIso));
    await fx.sendLater.tick(Date.parse(newTimeIso));
    assert.equal(fx.sent.length, 1);
    assert.equal(fx.sent[0].subject, 'Edited note for Alpine Motors');

    // Outbox shows status SENT when queried with status=SENT.
    const sentOutbox = await fx.bda('get', `/projects/${fx.proj.id}/outbox?status=SENT`);
    assert.equal(sentOutbox.body.items.length, 1);
    assert.ok(sentOutbox.body.items[0].sent_message_id);

    // Test Cancel flow on a second lead.
    const lead2 = await fx.createQualifiedLead('Bavaria Gears');
    const slot2 = defaultSendLaterSlot(fx.getNow(), 'Germany');
    const s2 = await fx.bda('post', `/projects/${fx.proj.id}/leads/${lead2.id}/email/schedule`, {
      to: lead2.contact_email,
      subject: 'Question for {{company}}',
      html: '<p>Hello {{company}}, short question.</p>',
      scheduled_for: slot2.iso,
    });
    assert.equal(s2.status, 201, s2.text);
    const cancelled = await fx.bda(
      'post',
      `/projects/${fx.proj.id}/outbox/${s2.body.id}/cancel`,
      { restore_draft: true },
    );
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.status, 'CANCELLED');

    fx.setNow(slot2.scheduled_for + 60_000);
    await fx.sendLater.tick(fx.getNow());
    assert.equal(fx.sent.length, 1); // Cancelled email never sends.
  } finally {
    fx.dispose();
  }
});

test('send later re-checks every gate at send time and turns blocked sends into drafts with bell notices', async () => {
  const cases: Array<{
    name: string;
    sabotage: (fx: Awaited<ReturnType<typeof createFixture>>, lead: { id: number; contact_email: string }) => void;
    reasonPattern: RegExp;
  }> = [
    {
      name: 'company reverted to NOT_A_FIT',
      sabotage: (fx, lead) => {
        fx.db
          .prepare(
            `INSERT INTO lead_status_events
              (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
             VALUES (?,?,'QUALIFIED','NOT_A_FIT',NULL,'Manager',?,'person','Not relevant')`,
          )
          .run(fx.proj.id, lead.id, new Date(fx.getNow()).toISOString());
      },
      reasonPattern: /not a fit/i,
    },
    {
      name: 'company brand changed to one without a mailbox',
      sabotage: (fx, lead) => {
        fx.db.prepare('UPDATE leads SET brand_id=? WHERE id=?').run(fx.brand2.id, lead.id);
      },
      reasonPattern: /brand/i,
    },
    {
      name: 'mailbox paused before send time',
      sabotage: (fx) => {
        fx.db
          .prepare("UPDATE mailboxes SET paused_at=?, pause_reason='Bounce limit' WHERE id=?")
          .run(new Date(fx.getNow()).toISOString(), fx.mailboxId);
      },
      reasonPattern: /mailbox|paused|ready/i,
    },
    {
      name: 'recipient opted out / suppressed before send time',
      sabotage: (fx, lead) => {
        fx.db
          .prepare("INSERT INTO email_suppressions (recipient,reason,created_at,source) VALUES (?,'Opted out',?,'link')")
          .run(lead.contact_email.toLowerCase(), new Date(fx.getNow()).toISOString());
      },
      reasonPattern: /opted out/i,
    },
    {
      name: 'daily mailbox limit reached before send time',
      sabotage: (fx) => {
        fx.db.prepare('UPDATE mailboxes SET daily_cap=1 WHERE id=?').run(fx.mailboxId);
        const other = fx.db
          .prepare(
            "INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,'Cap Fill','capfill',?,?)",
          )
          .run(fx.proj.id, new Date(fx.getNow()).toISOString(), new Date(fx.getNow()).toISOString()).lastInsertRowid;
        fx.db
          .prepare(
            "INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id) VALUES ('cap-fill-1',?,?,'other@x.example','SENT',?,?)",
          )
          .run(fx.proj.id, other, fx.getNow() + 86_400_000, fx.mailboxId);
      },
      reasonPattern: /limit|cap|ready/i,
    },
    {
      name: 'recipient email removed from company before send time',
      sabotage: (fx, lead) => {
        fx.db.prepare("UPDATE leads SET contact_email='' WHERE id=?").run(lead.id);
      },
      reasonPattern: /recipient|contact/i,
    },
    {
      name: 'company archived before send time',
      sabotage: (fx, lead) => {
        fx.db
          .prepare("UPDATE leads SET archived_at=?, archived_reason='Closed' WHERE id=?")
          .run(new Date(fx.getNow()).toISOString(), lead.id);
      },
      reasonPattern: /archived/i,
    },
  ];

  for (const tc of cases) {
    const fx = await createFixture();
    try {
      const lead = await fx.createQualifiedLead(`Gate Co ${tc.name}`);
      const slot = defaultSendLaterSlot(fx.getNow(), 'Germany');
      const sched = await fx.bda(
        'post',
        `/projects/${fx.proj.id}/leads/${lead.id}/email/schedule`,
        {
          to: lead.contact_email,
          subject: 'Check gates for {{company}}',
          html: '<p>Hello {{company}}, brief question.</p>',
          scheduled_for: slot.iso,
          clear_draft: true,
        },
      );
      assert.equal(sched.status, 201, `${tc.name}: ${sched.text}`);

      tc.sabotage(fx, lead);

      fx.setNow(slot.scheduled_for);
      await fx.sendLater.tick(slot.scheduled_for);

      // Nothing was sent!
      assert.equal(fx.sent.length, 0, `${tc.name}: must not send`);

      // Scheduled email marked BLOCKED with reason.
      const row = fx.db
        .prepare('SELECT status, blocked_reason FROM scheduled_emails WHERE id=?')
        .get(sched.body.id) as { status: string; blocked_reason: string };
      assert.equal(row.status, 'BLOCKED', tc.name);
      assert.match(row.blocked_reason, tc.reasonPattern, `${tc.name}: got "${row.blocked_reason}"`);

      // Converted back into a draft for the sender with the reason.
      const draftRow = fx.db
        .prepare('SELECT document_json FROM email_drafts WHERE project_id=? AND lead_id=? AND account_id=?')
        .get(fx.proj.id, lead.id, fx.bdaId) as { document_json: string } | undefined;
      assert.ok(draftRow, `${tc.name}: expected draft to be created`);
      const doc = JSON.parse(draftRow.document_json) as { subject: string; blocked_reason?: string };
      assert.equal(doc.subject, 'Check gates for {{company}}');
      assert.match(doc.blocked_reason || '', tc.reasonPattern);

      // Sender received a bell notification.
      const notif = fx.db
        .prepare('SELECT title FROM notifications WHERE account_id=? AND project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
        .get(fx.bdaId, fx.proj.id, lead.id) as { title: string } | undefined;
      assert.ok(notif, `${tc.name}: expected bell notification`);
      assert.match(notif.title, /could not be sent|scheduled email/i);
    } finally {
      fx.dispose();
    }
  }
});
