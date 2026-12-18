import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { BEST_SEND_TIME_MIN_SAMPLE, buildSendTimeCells } from '../shared/email-reports';
import type { Generate } from '../server/ai';

const ORIGIN = 'https://c4-rep.example.com';
const HOST = 'c4-rep.example.com';

const noAi: Generate = async () => {
  throw new Error('Must not call AI');
};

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

test('sample-size rule: cells below 20 sends return too_few and null reply_rate; >= 20 returns reply_rate', () => {
  assert.equal(BEST_SEND_TIME_MIN_SAMPLE, 20);
  const { cells, top } = buildSendTimeCells([
    { weekday: 2, hour: 9, sent: 19, replies: 10 },
    { weekday: 2, hour: 10, sent: 20, replies: 5 },
    { weekday: 3, hour: 14, sent: 25, replies: 10 },
  ]);
  const tue9 = cells.find((c) => c.weekday === 2 && c.hour === 9)!;
  assert.equal(tue9.too_few, true);
  assert.equal(tue9.reply_rate, null);
  assert.equal(tue9.replies, null);
  assert.equal(tue9.label, 'too few');

  const tue10 = cells.find((c) => c.weekday === 2 && c.hour === 10)!;
  assert.equal(tue10.too_few, false);
  assert.equal(tue10.reply_rate, 0.25);
  assert.equal(tue10.replies, 5);

  // Only cells with >= 20 sends enter top slots, sorted by reply_rate DESC.
  assert.equal(top.length, 2);
  assert.equal(top[0].weekday, 3);
  assert.equal(top[0].hour, 14);
});

test('13 · one company outcome per latest touch, email performance report: by template revision, by sequence step, best send times in recipient timezone, role boundaries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-rep-'));
  const instance = createApp({ dataDir: dir, origin: ORIGIN, runJobs: false, generate: noAi });
  try {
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

    const proj = (await admin('post', '/projects', { name: 'Reports Project' })).body;
    const otherProj = (await admin('post', '/projects', { name: 'Other Project' })).body;

    async function addUser(name: string, username: string, role: 'researcher' | 'sales', projectIds: number[]) {
      const r = await admin('post', '/users', {
        name,
        username,
        password: 'StrongPassword!1234',
        role,
      });
      if (projectIds.length) {
        await admin('put', `/users/${r.body.id}/projects`, { project_ids: projectIds });
      }
      const ag = request.agent(instance.app);
      const login = await ag
        .post('/api/auth/login')
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .send({ username, password: 'StrongPassword!1234' });
      return { id: r.body.id as number, call: makeCaller(ag, login.body.csrf_token) };
    }
    const bda = await addUser('BDA Rep', 'bdarep', 'researcher', [proj.id]);
    const outsiderBda = await addUser('Outsider', 'outrep', 'researcher', [otherProj.id]);
    const sales = await addUser('Sales Rep', 'salesrep', 'sales', [proj.id]);

    // Sales -> 403; unassigned BDA -> 404; Manager & assigned BDA -> 200.
    assert.equal((await sales.call('get', `/projects/${proj.id}/reports/email-performance`)).status, 403);
    assert.equal((await outsiderBda.call('get', `/projects/${proj.id}/reports/email-performance`)).status, 404);

    // Create template rev 1 & rev 2.
    const tpl = (
      await admin('post', `/projects/${proj.id}/templates`, {
        name: 'Opener A',
        purpose: 'first_email',
        subject: 'Hi {{company}}',
        html: '<p>Hello {{company}}, short opener.</p>',
      })
    ).body;
    await admin('post', `/projects/${proj.id}/templates/${tpl.id}/approve`);
    await admin('put', `/projects/${proj.id}/templates/${tpl.id}`, {
      name: 'Opener A',
      purpose: 'first_email',
      subject: 'Better opener {{company}}',
      html: '<p>Hello {{company}}, improved opener.</p>',
    });

    // Create 21 leads in Germany (UTC+1) and send 20 emails on Tue 2026-12-15 08:00 UTC (= Tue 09:00 Germany)
    // using template rev 1 (10 sends) and rev 2 (10 sends), plus 1 send on Wed 08:00 UTC (= Wed 09:00 Germany, < 20 sends).
    const leadIds: number[] = [];
    for (let i = 0; i < 21; i++) {
      const l = (
        await admin('post', `/projects/${proj.id}/leads`, {
          name: `German Co ${i}`,
          country: 'Germany',
          contact_email: `contact-${i}@de.example`,
        })
      ).body;
      leadIds.push(l.id);
    }

    const tueSentAt = '2026-12-15T08:15:00.000Z'; // Tue 09:15 in Germany (UTC+1)
    const wedSentAt = '2026-12-16T08:15:00.000Z'; // Wed 09:15 in Germany (UTC+1)
    const replyAt = '2026-12-15T10:00:00.000Z';

    for (let i = 0; i < 20; i++) {
      const rev = i < 10 ? 1 : 2;
      instance.db
        .prepare(
          `INSERT INTO email_messages
            (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind,template_id,template_revision)
           VALUES (?,?,?,?,?,'SENT','','Manager',?,'outreach',?,?)`,
        )
        .run(proj.id, leadIds[i], `contact-${i}@de.example`, 'Subj', 'Body', tueSentAt, tpl.id, rev);
    }
    // 21st lead sent on Wed (only 1 send in that cell -> "too few").
    instance.db
      .prepare(
        `INSERT INTO email_messages
          (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind,template_id,template_revision)
         VALUES (?,?,?,?,?,'SENT','','Manager',?,'outreach',?,2)`,
      )
      .run(proj.id, leadIds[20], 'contact-20@de.example', 'Subj', 'Body', wedSentAt, tpl.id);

    // Lead 0 (rev 1): human positive reply (INTERESTED) + call booked + hand-off.
    instance.db
      .prepare(
        `INSERT INTO incoming_messages
          (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
           from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,reply_category,created_at)
         VALUES (?,'k','1',1,'<r0@de>','[]','contact-0@de.example','P0','out@ex','Re','Interested!',?,?,?,'INTERESTED',?)`,
      )
      .run(proj.id, replyAt, proj.id, leadIds[0], replyAt);
    instance.db
      .prepare(
        `INSERT INTO sales_calls (project_id,lead_id,scheduled_at,channel,caller_id,status,created_by_id,created_by,created_at)
         VALUES (?,?,'2026-12-18T10:00:00.000Z','phone',?,'SCHEDULED',?,'Manager',?)`,
      )
      .run(proj.id, leadIds[0], adminId, adminId, replyAt);
    instance.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id,lead_id,note,source,given_by_id,given_by,given_at,updated_at)
         VALUES (?,?,'Warm reply','REPLY',?,'Manager',?,?)`,
      )
      .run(proj.id, leadIds[0], adminId, replyAt, replyAt);

    // Lead 1 (rev 1): Out-of-office reply -> MUST NOT count as human reply!
    instance.db
      .prepare(
        `INSERT INTO incoming_messages
          (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
           from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,reply_category,created_at)
         VALUES (?,'k','1',2,'<r1@de>','[]','contact-1@de.example','P1','out@ex','OOO','Away',?,?,?,'OUT_OF_OFFICE',?)`,
      )
      .run(proj.id, replyAt, proj.id, leadIds[1], replyAt);

    // Lead 2 (rev 1): bounce.
    instance.db
      .prepare(
        `INSERT INTO email_bounces (recipient,project_id,lead_id,source,status_code,created_at)
         VALUES ('contact-2@de.example',?,?,'SMTP','550',?)`,
      )
      .run(proj.id, leadIds[2], replyAt);

    // Lead 3 (rev 1): unsubscribe.
    instance.db
      .prepare(
        `INSERT INTO email_suppressions (recipient,reason,created_at,source)
         VALUES ('contact-3@de.example','Opted out',?,'link')`,
      )
      .run(replyAt);

    // Lead 10, 11, 12 (rev 2): 3 human replies (1 QUESTION, 2 INTERESTED).
    for (const [idx, cat] of [
      [10, 'QUESTION'],
      [11, 'INTERESTED'],
      [12, 'INTERESTED'],
    ] as const) {
      instance.db
        .prepare(
          `INSERT INTO incoming_messages
            (mailbox_project_id,account_key,uid_validity,uid,internet_message_id,references_json,
             from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,reply_category,created_at)
           VALUES (?,'k','1',?,?,'[]',?,'P','out@ex','Re','Reply',?,?,?,?,?)`,
        )
        .run(proj.id, 10 + idx, `<r${idx}@de>`, `contact-${idx}@de.example`, replyAt, proj.id, leadIds[idx], cat, replyAt);
    }

    // Create a sequence with 2 email steps and seed deliveries + opens + reply on step 2.
    const funnel = (
      await admin('post', `/projects/${proj.id}/funnels`, {
        name: 'Report Funnel',
        steps: [
          { delay_days: 0, subject: 'Step 1 subj', body: 'Hello {{company}}, step one message.' },
          { delay_days: 2, subject: 'Step 2 subj', body: 'Hello {{company}}, step two follow-up.' },
        ],
      })
    ).body;
    const enrId = Number(
      instance.db
        .prepare(
          `INSERT INTO funnel_enrollments
            (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,created_at,updated_at)
           VALUES (?,?,?,'contact-10@de.example',1,1,?,'Manager','REPLIED',2,0,'2026-12-10T08:00:00.000Z',?)`,
        )
        .run(proj.id, funnel.id, leadIds[10], adminId, replyAt).lastInsertRowid,
    );
    const step0Ms = Date.parse('2026-12-11T08:00:00.000Z');
    const step1Ms = Date.parse('2026-12-14T08:00:00.000Z');
    instance.db
      .prepare(
        `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at)
         VALUES (?, ?, ?, 'contact-10@de.example', 'SENT', ?)`,
      )
      .run(`funnel:${enrId}:0`, proj.id, leadIds[10], step0Ms);
    instance.db
      .prepare(
        `INSERT INTO email_deliveries (delivery_key,project_id,lead_id,recipient,status,started_at)
         VALUES (?, ?, ?, 'contact-10@de.example', 'SENT', ?)`,
      )
      .run(`funnel:${enrId}:1`, proj.id, leadIds[10], step1Ms);
    instance.db
      .prepare(
        `INSERT INTO funnel_message_opens (token_hash,project_id,lead_id,enrollment_id,step,created_at,first_opened_at,open_count)
         VALUES ('tok-open-1',?,?,?,1,'2026-12-14T08:00:00.000Z','2026-12-14T09:00:00.000Z',2)`,
      )
      .run(proj.id, leadIds[10], enrId);

    // Fetch report as BDA (allowed!).
    const rep = await bda.call('get', `/projects/${proj.id}/reports/email-performance`);
    assert.equal(rep.status, 200, rep.text);

    // Check by_template_revision
    const rev1 = rep.body.by_template_revision.find(
      (r: { template_id: number; template_revision: number }) =>
        r.template_id === tpl.id && r.template_revision === 1,
    );
    assert.ok(rev1);
    assert.equal(rev1.sent, 10);
    assert.equal(rev1.human_replies, 1); // OOO on lead 1 excluded!
    assert.equal(rev1.positive_replies, 1);
    assert.equal(rev1.calls_booked, 1);
    assert.equal(rev1.handoffs, 1);
    assert.equal(rev1.bounces, 1);
    assert.equal(rev1.unsubscribes, 1);

    const rev2 = rep.body.by_template_revision.find(
      (r: { template_id: number; template_revision: number }) =>
        r.template_id === tpl.id && r.template_revision === 2,
    );
    assert.ok(rev2);
    assert.equal(rev2.sent, 11);
    assert.equal(rev2.human_replies, 3);
    assert.equal(rev2.positive_replies, 2);

    // Check by_sequence_step (reply on 2026-12-15 attributes to step 2 sent on Dec 14, NOT step 1 sent on Dec 11!).
    const step1Row = rep.body.by_sequence_step.find(
      (r: { funnel_id: number; step: number }) => r.funnel_id === funnel.id && r.step === 0,
    );
    const step2Row = rep.body.by_sequence_step.find(
      (r: { funnel_id: number; step: number }) => r.funnel_id === funnel.id && r.step === 1,
    );
    assert.equal(step1Row.sent, 1);
    assert.equal(step1Row.human_replies, 0);
    assert.equal(step2Row.sent, 1);
    assert.equal(step2Row.human_replies, 1);
    assert.equal(step2Row.opens, 1);

    // Check best_send_times in Germany timezone (UTC+1):
    // Tue 08:15 UTC -> Tue (weekday=2) hour 9 has 20 sends and 4 human replies (20% reply rate)!
    const tue9 = rep.body.best_send_times.find(
      (c: { weekday: number; hour: number }) => c.weekday === 2 && c.hour === 9,
    );
    assert.ok(tue9);
    assert.equal(tue9.sent, 20);
    assert.equal(tue9.too_few, false);
    assert.equal(tue9.replies, 4);
    assert.equal(tue9.reply_rate, 0.2);

    // Wed 08:15 UTC -> Wed (weekday=3) hour 9 has 1 send -> too_few!
    const wed9 = rep.body.best_send_times.find(
      (c: { weekday: number; hour: number }) => c.weekday === 3 && c.hour === 9,
    );
    assert.ok(wed9);
    assert.equal(wed9.sent, 1);
    assert.equal(wed9.too_few, true);
    assert.equal(wed9.reply_rate, null);
    assert.equal(wed9.label, 'too few');

    // One company outcome after a newer touch to a different recipient.
    instance.db
      .prepare(
        `INSERT INTO email_messages
      (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,kind,template_id,template_revision)
      VALUES (?,?,'second@de.example','Subj','Body','SENT','','Team','2026-12-15T09:00:00.000Z','outreach',?,2)`,
      )
      .run(proj.id, leadIds[0], tpl.id);
    const again = await admin('get', `/projects/${proj.id}/reports/email-performance`).expect(200);
    const rows = again.body.by_template_revision;
    assert.equal(
      rows.reduce((n: number, r: { calls_booked: number }) => n + r.calls_booked, 0),
      1,
    );
    assert.equal(
      rows.find((r: { template_revision: number }) => r.template_revision === 2).handoffs,
      1,
    );

    instance.db
      .prepare(
        `UPDATE email_messages SET created_at='2026-07-06T15:30:00.000Z',recipient_zone='Europe/Berlin' WHERE project_id=? AND to_email='second@de.example'`,
      )
      .run(proj.id);
    const summer = await admin('get', `/projects/${proj.id}/reports/email-performance`).expect(200);
    assert.ok(
      summer.body.best_send_times.some(
        (cell: { weekday: number; hour: number; sent: number }) =>
          cell.weekday === 1 && cell.hour === 17 && cell.sent === 1,
      ),
    );
    // View as can still read the report.
    await admin('post', '/admin/view-as', { account_id: bda.id });
    assert.equal((await admin('get', `/projects/${proj.id}/reports/email-performance`)).status, 200);
    await admin('delete', '/admin/view-as');
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('14 · German working hours and defaults follow daylight saving', async () => {
  const { defaultSendLaterSlot, validateSendLaterTime } = await import('../shared/send-later');
  const now = Date.parse('2026-03-27T08:00Z');
  assert.equal(defaultSendLaterSlot(now, 'Germany').iso, '2026-03-30T07:00:00.000Z');
  assert.equal(validateSendLaterTime(Date.parse('2026-06-15T16:30Z'), now, 'Germany').ok, false);
});
