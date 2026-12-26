import { readyForMail, reviewedWorker, previewMessage } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { funnelSchema } from '../server/funnels';
import type { Generate } from '../server/ai';
import type { Send, SmtpConfig } from '../server/email';
import type { Enrollment, Funnel } from '../shared/funnels';
import type { Lead, Project } from '../shared/types';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const emailStep = (delay_days: number, subject: string, body?: string) => ({
  delay_days,
  send_time: '',
  subject,
  body: body ?? 'Hello {{contact_first_name|there}}, quick question about {{company}}.',
});

const callStep = (delay_days: number, title: string, note = '', send_time = '') => ({
  delay_days,
  send_time,
  channel: 'call' as const,
  title,
  note,
});

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-rhythm-'));
}

async function fixture(options?: {
  clock?: () => number;
  generate?: Generate;
  sendMail?: Send;
}) {
  const dir = tempDir();
  const messages: Parameters<Send>[1][] = [];
  const configs: SmtpConfig[] = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://mail.example.com',
    clock: options?.clock,
    generate: options?.generate,
    sendMail:
      options?.sendMail ||
      (async (config, message) => {
        message.beforeSend?.();
        configs.push(config);
        messages.push(message);
      }),
  });
  const { app, db, funnels } = instance;

  async function makeAgent(username: string, password: string) {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(res.status, 200, res.text);
    const csrf = res.body.csrf_token as string;
    const req = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'mail.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };
    return { id: res.body.user.id as number, name: res.body.user.name as string, req };
  }

  const adminAgent = request.agent(app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', 'mail.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager Admin',
      username: 'rhythm-admin',
      password: 'Disposable-rhythm-admin-2026!',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const admin = {
    id: setup.body.user.id as number,
    name: setup.body.user.name as string,
    req: (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
      const r = adminAgent[method]('/api' + url)
        .set('Host', 'mail.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', adminCsrf);
      return body === undefined ? r : r.send(body);
    },
  };

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const password = `Disposable-${username}-2026!`;
    const created = await admin.req('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    if (projectIds.length) {
      const granted = await admin.req('put', `/users/${created.body.id}/projects`, {
        project_ids: projectIds,
      });
      assert.equal(granted.status, 200, granted.text);
    }
    return makeAgent(username, password);
  }

  async function createProject(name: string) {
    const res = await admin.req('post', '/projects', {
      name,
      description: 'Industrial digital services',
      website: 'https://innovista.example',
    });
    assert.equal(res.status, 201, res.text);
    const project = res.body as Project;
    const trainedAt = new Date().toISOString();
    db.prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_by,created_at) VALUES (?,1,?,?,?,?)',
    ).run(
      project.id,
      project.revision,
      JSON.stringify({
        rubric: {
          summary: 'Industrial B2B buyers',
          categories: [{ name: 'Web Refresh', description: 'Modern websites' }],
          criteria: ['B2B industrial company'],
        },
      }),
      admin.name,
      trainedAt,
    );
    db.prepare(
      'UPDATE projects SET active_version=1, trained_revision=revision WHERE id=?',
    ).run(project.id);
    return project;
  }

  const project = await createProject('Rhythm Main');
  const otherProject = await createProject('Rhythm Other');
  const base = `/projects/${project.id}`;
  const brandsRes = await admin.req('get', '/brands');
  assert.equal(brandsRes.status, 200, brandsRes.text);
  const brands = brandsRes.body as Array<{ id: number }>;

  async function configureMailbox(
    projectId = project.id,
    opts?: { from_email?: string; copy_to?: string; owner_id?: number | null },
  ) {
    const email = opts?.from_email ?? 'bda@example.com';
    const res = await admin.req('post', `/projects/${projectId}/mailboxes`, {
      brand_id: brands[0].id,
      owner_id: opts?.owner_id ?? null,
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: email,
      password: 'secret-smtp-password',
      from_name: 'Innovista BDA',
      from_email: email,
      reply_to: email,
      copy_to: opts?.copy_to ?? 'archive@example.com',
      signature: 'Innovista BDA\nOffice 12, Dubai Media City, Dubai',
    });
    assert.equal(res.status, 201, res.text);
    return res.body as { id: number; from_email: string };
  }

  let leadSeq = 0;
  async function createLead(
    opts?: {
      projectId?: number;
      name?: string;
      email?: string;
      phone?: string;
      country?: string;
      contact_name?: string;
      qualified?: boolean;
      call_script?: string;
      assigned_to?: number | null;
      stage?: string;
    },
  ) {
    leadSeq++;
    const pid = opts?.projectId ?? project.id;
    const created = await admin.req('post', `/projects/${pid}/leads`, {
      name: opts?.name ?? `Apex Pumps ${leadSeq} Ltd`,
      website: `https://apexpumps-${leadSeq}.example`,
      country: opts?.country ?? 'United Kingdom',
      city: 'London',
      industry: 'Manufacturing',
      contact_name: opts?.contact_name ?? 'Dana Smith',
      contact_role: 'Operations Director',
      contact_email: opts?.email ?? 'dana@apexpumps.example',
      contact_phone: opts?.phone ?? '+44 20 7946 0101',
    });
    assert.equal(created.status, 201, created.text);
    const lead = created.body as Lead;
    if (opts?.assigned_to !== undefined && opts.assigned_to !== null) {
      const assigned = await admin.req('put', `/projects/${pid}/leads/${lead.id}/assignment`, {
        account_id: opts.assigned_to,
      });
      assert.equal(assigned.status, 200, assigned.text);
    }
    if (opts?.qualified !== false) {
      readyForMail(db, pid, lead.id);
      const stamp = new Date().toISOString();
      const resultJson = JSON.stringify({
        verdict: 'QUALIFIED',
        score: 85,
        opportunity: { summary: 'Strong web refresh fit' },
        outreach: {
          why_qualified: 'Outdated industrial site with growth plans',
          call_script:
            opts?.call_script ?? 'Hi Dana, quick note about the site refresh we emailed over.',
        },
        service_fit: [{ category: 'Web Refresh', fit: 'GOOD', reason: 'Old site', source_ids: [] }],
      });
      const rev = (
        db.prepare('SELECT revision FROM leads WHERE id=? AND project_id=?').get(lead.id, pid) as {
          revision: number;
        }
      ).revision;
      const runInfo = db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_by,created_at)
           VALUES (?,?,1,?,?,'[]','test','test-model',?,?)`,
        )
        .run(pid, lead.id, rev, resultJson, admin.name, stamp);
      db.prepare(
        `UPDATE leads SET status='QUALIFIED', latest_run_id=?, training_version=1, qualified_revision=? WHERE id=? AND project_id=?`,
      ).run(Number(runInfo.lastInsertRowid), rev, lead.id, pid);
      const targetStage = opts?.stage ?? 'QUALIFIED';
      if (targetStage !== 'NEW') {
        db.prepare(
          `INSERT INTO lead_status_events
            (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
           VALUES (?,?,'NEW',?,?,?,?,'person','')`,
        ).run(pid, lead.id, targetStage, admin.id, admin.name, stamp);
      }
    }
    return db
      .prepare('SELECT * FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, pid) as Lead;
  }

  async function createFunnel(
    steps: object[],
    opts?: { projectId?: number; name?: string; skip_weekends?: boolean; activate?: boolean },
  ) {
    const pid = opts?.projectId ?? project.id;
    const res = await admin.req('post', `/projects/${pid}/funnels`, {
      name: opts?.name ?? 'Contact Rhythm Sequence',
      audience: 'Qualified manufacturing leads',
      skip_weekends: opts?.skip_weekends ?? true,
      steps,
    });
    assert.equal(res.status, 201, res.text);
    const funnel = res.body as Funnel;
    if (opts?.activate) {
      const act = await admin.req('patch', `/projects/${pid}/funnels/${funnel.id}`, {
        status: 'ACTIVE',
        revision: funnel.revision,
      });
      assert.equal(act.status, 200, act.text);
      return act.body as Funnel;
    }
    return funnel;
  }

  async function queue(funnelId: number, projectId = project.id) {
    const res = await admin.req('get', `/projects/${projectId}/funnels/${funnelId}/enrollments`);
    assert.equal(res.status, 200, res.text);
    return res.body.enrollments as Enrollment[];
  }

  return {
    app,
    db,
    funnels: reviewedWorker(db, admin.req, funnels),
    messages,
    configs,
    admin,
    project,
    otherProject,
    base,
    createUser,
    configureMailbox,
    createLead,
    createFunnel,
    queue,
    dispose() {
      db.close();
      assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// 1. Schema validation
test('1. schema accepts 4 steps, rejects 5, requires email step 1, validates call/email branches, keeps legacy funnels valid', async () => {
  // 4 steps pass (mixed email & call)
  const fourSteps = funnelSchema.safeParse({
    name: 'Four step rhythm',
    steps: [
      emailStep(0, 'Day 1 intro'),
      callStep(1, 'Day 2 discovery call', 'Ask about website timelines'),
      emailStep(2, 'Day 4 follow-up'),
      emailStep(4, 'Day 8 check-in'),
    ],
  });
  assert.equal(fourSteps.success, true, fourSteps.success ? '' : fourSteps.error.message);

  // 5 steps fail
  const fiveSteps = funnelSchema.safeParse({
    name: 'Too many steps',
    steps: [
      emailStep(0, 'Step 1'),
      callStep(1, 'Step 2 call'),
      emailStep(2, 'Step 3'),
      emailStep(3, 'Step 4'),
      emailStep(4, 'Step 5'),
    ],
  });
  assert.equal(fiveSteps.success, false);

  // Step 1 as a call fails with exact message
  const callFirst = funnelSchema.safeParse({
    name: 'Call first',
    steps: [callStep(0, 'Cold call first'), emailStep(1, 'Follow-up email')],
  });
  assert.equal(callFirst.success, false);
  assert.match(
    callFirst.error.issues.map((i) => i.message).join(' '),
    /The first step must be an email\./,
  );

  // Call step with subject or any email field fails with exact message
  for (const forbidden of [
    { subject: 'Oops subject' },
    { body: 'Oops body that is definitely longer than twenty chars.' },
    { html: '<p>Oops html</p>' },
    { blocks: [{ type: 'text', text: 'Oops block' }] },
    { to: 'someone@example.com' },
    { attachment_ids: [1] },
    { subject_b: 'Variant B subject' },
    { body_b: 'Variant B body text' },
    { html_b: '<p>Variant B html</p>' },
  ]) {
    const withEmailField = funnelSchema.safeParse({
      name: 'Invalid call step',
      steps: [emailStep(0, 'Day 1 email'), { ...callStep(1, 'Day 2 call'), ...forbidden }],
    });
    assert.equal(withEmailField.success, false, JSON.stringify(forbidden));
    assert.match(
      withEmailField.error.issues.map((i) => i.message).join(' '),
      /A call step has no message\./,
      JSON.stringify(forbidden),
    );
  }

  // Call step with short title (<3 chars) fails
  const shortTitle = funnelSchema.safeParse({
    name: 'Short call title',
    steps: [emailStep(0, 'Day 1 email'), callStep(1, 'Hi')],
  });
  assert.equal(shortTitle.success, false);

  // Email step with no message still fails
  const emptyEmail = funnelSchema.safeParse({
    name: 'Empty email',
    steps: [emailStep(0, 'Subject only', 'short')],
  });
  assert.equal(emptyEmail.success, false);
  assert.match(
    emptyEmail.error.issues.map((i) => i.message).join(' '),
    /Write the message, or design it with blocks\./,
  );

  // Legacy funnel with no channel field still validates & stored call step keeps only the 5 fields
  const legacy = funnelSchema.safeParse({
    name: 'Legacy funnel',
    steps: [
      {
        delay_days: 0,
        send_time: '',
        subject: 'Legacy step 1',
        body: 'This is a legacy email step without a channel property.',
      },
    ],
  });
  assert.equal(legacy.success, true);

  const f = await fixture();
  try {
    const created = await f.createFunnel([
      emailStep(0, 'Day 1 intro'),
      callStep(1, 'Day 2 call', 'Mention the audit', '09:00'),
    ]);
    assert.deepEqual(created.steps[1], {
      delay_days: 1,
      send_time: '09:00',
      channel: 'call',
      title: 'Day 2 call',
      note: 'Mention the audit',
    });
  } finally {
    f.dispose();
  }
});

// 2. Rhythm default timing & weekend rollover
test('2. rhythm default timing schedules Day 1, next day 09:00 call, then two days later, and rolls Friday to Monday', async () => {
  // All times are in the UK recipient's local time (British Summer Time in June).
  const monday10 = Date.parse('2026-06-01T10:00:00+01:00');
  const tuesday09 = Date.parse('2026-06-02T09:00:00+01:00');
  const thursday09 = Date.parse('2026-06-04T09:00:00+01:00');
  const friday10 = Date.parse('2026-06-05T10:00:00+01:00');
  const nextMonday09 = Date.parse('2026-06-08T09:00:00+01:00');
  const wednesday09 = Date.parse('2026-06-10T09:00:00+01:00');

  let nowMs = monday10;
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const funnel = await f.createFunnel(
      [
        emailStep(0, 'Day 1 intro'),
        callStep(1, 'Day 2 call', 'Warm opener'),
        emailStep(2, 'Day 4 follow-up'),
      ],
      { skip_weekends: true, activate: true },
    );

    // Enrolled Monday 10:00
    const monLead = await f.createLead({
      name: 'Monday Co',
      email: 'mon@apexpumps.example',
      country: 'United Kingdom',
    });
    const enrMon = await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [monLead.id],
    });
    assert.equal(enrMon.status, 201, enrMon.text);
    let [rowMon] = await f.queue(funnel.id);
    assert.equal(rowMon.next_send_at, monday10);

    // Day 1 email sends at Monday 10:00 -> Day 2 call scheduled for Tuesday 09:00
    await f.funnels.tick(monday10);
    assert.equal(f.messages.length, 1);
    [rowMon] = await f.queue(funnel.id);
    assert.equal(rowMon.next_step, 1);
    assert.equal(rowMon.next_send_at, tuesday09);

    // Day 2 call fires at Tuesday 09:00 -> Day 4 email scheduled two days later (Thursday 09:00)
    nowMs = tuesday09;
    await f.funnels.tick(tuesday09);
    [rowMon] = await f.queue(funnel.id);
    assert.equal(rowMon.next_step, 2);
    assert.equal(rowMon.next_send_at, thursday09);

    // Day 4 email sends at Thursday 09:00 -> enrollment completes
    nowMs = thursday09;
    await f.funnels.tick(thursday09);
    [rowMon] = await f.queue(funnel.id);
    assert.equal(rowMon.status, 'COMPLETED');
    assert.equal(f.messages.length, 2);

    // Friday Day 1 -> call moves to Monday 09:00 (skip weekends)
    nowMs = friday10;
    const friLead = await f.createLead({
      name: 'Friday Co',
      email: 'fri@apexpumps.example',
      country: 'United Kingdom',
    });
    const enrFri = await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [friLead.id],
    });
    assert.equal(enrFri.status, 201, enrFri.text);
    await f.funnels.tick(friday10);
    const rows = await f.queue(funnel.id);
    const friRow = rows.find((r) => r.lead_id === friLead.id)!;
    assert.equal(friRow.next_step, 1);
    assert.equal(friRow.next_send_at, nextMonday09);

    nowMs = nextMonday09;
    await f.funnels.tick(nextMonday09);
    const friAfterCall = (await f.queue(funnel.id)).find((r) => r.lead_id === friLead.id)!;
    assert.equal(friAfterCall.next_step, 2);
    assert.equal(friAfterCall.next_send_at, wednesday09);
  } finally {
    f.dispose();
  }
});

// 3. Worker creates exactly one call task, advances enrollment, writes no email_deliveries, idempotent
test('3. worker creates one sequence_tasks row for due call step, advances enrollment, sends no email, idempotent on double tick', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const bda = await f.createUser('BDA One', 'bda-one', 'researcher', [f.project.id]);
    const lead = await f.createLead({ assigned_to: bda.id });
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 phone call', 'Check interest', '09:00')],
      { activate: true },
    );
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    await f.funnels.tick(nowMs);
    assert.equal(f.messages.length, 1);
    const deliveriesAfterStep0 = (
      f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }
    ).n;
    assert.equal(deliveriesAfterStep0, 1);

    // Advance to due time of call step
    const [enrolled] = await f.queue(funnel.id);
    nowMs = enrolled.next_send_at;
    await f.funnels.tick(nowMs);
    // Run tick a second time immediately
    await f.funnels.tick(nowMs);

    const tasks = f.db
      .prepare('SELECT * FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .all(f.project.id, lead.id) as Array<{
      enrollment_id: number;
      step: number;
      kind: string;
      title: string;
      note: string;
      assignee_id: number;
      status: string;
      due_at: number;
    }>;
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].enrollment_id, enrolled.id);
    assert.equal(tasks[0].step, 1);
    assert.equal(tasks[0].kind, 'CALL');
    assert.equal(tasks[0].title, 'Day 2 phone call');
    assert.equal(tasks[0].note, 'Check interest');
    assert.equal(tasks[0].assignee_id, bda.id);
    assert.equal(tasks[0].status, 'OPEN');
    assert.equal(tasks[0].due_at, nowMs);

    // Enrollment advanced to COMPLETED (last step was step 1)
    const [after] = await f.queue(funnel.id);
    assert.equal(after.next_step, 2);
    assert.equal(after.status, 'COMPLETED');

    // No additional email_deliveries row or outbound email
    assert.equal(f.messages.length, 1);
    const deliveriesAfterCall = (
      f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }
    ).n;
    assert.equal(deliveriesAfterCall, 1);
  } finally {
    f.dispose();
  }
});

// 4. Call step does not consume the per-minute slot
test('4. call step does not consume the per-minute slot so a due email sends in the same tick', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 call', '', '09:00'), emailStep(2, 'Day 4')],
      { activate: true },
    );
    const leadA = await f.createLead({ name: 'Alpha Co', email: 'a@apexpumps.example' });
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [leadA.id],
    });
    // Send Lead A's Day 1 email
    await f.funnels.tick(nowMs);
    assert.equal(f.messages.length, 1);

    // Move clock to when Lead A's Day 2 call is due, and enroll Lead B so Lead B's Day 1 email is due at the SAME timestamp
    const [enrA] = await f.queue(funnel.id);
    nowMs = enrA.next_send_at;
    const leadB = await f.createLead({ name: 'Beta Co', email: 'b@apexpumps.example' });
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [leadB.id],
    });

    // Single tick must BOTH create Lead A's call task AND send Lead B's email
    await f.funnels.tick(nowMs);
    const tasksA = f.db
      .prepare('SELECT * FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .all(f.project.id, leadA.id);
    assert.equal(tasksA.length, 1);
    assert.equal(f.messages.length, 2);
    assert.equal(f.messages[1].to, 'b@apexpumps.example');
  } finally {
    f.dispose();
  }
});

// 5. Reply before call stops enrollment (no task), and reply after task hides existing task
test('5. reply stops enrollment with no task created, and reply after call task hides it from the tasks list', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 call', '', '09:00'), emailStep(2, 'Day 4')],
      { activate: true },
    );
    const leadBefore = await f.createLead({ name: 'Early Replier', email: 'early@apexpumps.example' });
    const leadAfter = await f.createLead({ name: 'Later Replier', email: 'later@apexpumps.example' });
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [leadBefore.id, leadAfter.id],
    });

    // Send Day 1 emails to both leads (1 minute apart)
    await f.funnels.tick(nowMs);
    nowMs += 60_000;
    await f.funnels.tick(nowMs);
    assert.equal(f.messages.length, 2);

    // Reply arrives for leadBefore BEFORE its Day 2 call is due
    const evBefore = await f.admin.req('post', `${f.base}/leads/${leadBefore.id}/outreach-events`, {
      outcome: 'REPLIED',
      notes: 'Lead replied asking for a proposal.',
    });
    assert.equal(evBefore.status, 201, evBefore.text);

    // Move to Day 2 call due time
    const rows = await f.queue(funnel.id);
    const dueTime = Math.max(...rows.map((r) => r.next_send_at));
    nowMs = dueTime;
    await f.funnels.tick(nowMs);

    // No task created for leadBefore; 1 task created for leadAfter
    const earlyTasks = f.db
      .prepare('SELECT * FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .all(f.project.id, leadBefore.id);
    assert.equal(earlyTasks.length, 0);

    const listBeforeReply = await f.admin.req('get', `${f.base}/tasks?assignee=all&status=open`);
    assert.equal(listBeforeReply.status, 200, listBeforeReply.text);
    assert.equal(listBeforeReply.body.items.length, 1);
    assert.equal(listBeforeReply.body.items[0].lead_id, leadAfter.id);

    // Now a reply arrives for leadAfter -> existing task disappears from GET /tasks
    const evAfter = await f.admin.req('post', `${f.base}/leads/${leadAfter.id}/outreach-events`, {
      outcome: 'REPLIED',
      notes: 'Lead replied after call task was created.',
    });
    assert.equal(evAfter.status, 201, evAfter.text);

    const listAfterReply = await f.admin.req('get', `${f.base}/tasks?assignee=all&status=open`);
    assert.equal(listAfterReply.status, 200, listAfterReply.text);
    assert.equal(listAfterReply.body.items.length, 0);
  } finally {
    f.dispose();
  }
});

// 6. Qualification changes (lead revision bumped) or stage gate locked blocks enrollment with no task
test('6. lead revision bump or locked stage prevents call task creation and blocks enrollment with standard reason', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 call', '', '09:00'), emailStep(2, 'Day 4')],
      { activate: true },
    );
    const revLead = await f.createLead({ name: 'Changed Co', email: 'changed@apexpumps.example' });
    const gateLead = await f.createLead({ name: 'Locked Co', email: 'locked@apexpumps.example' });
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [revLead.id, gateLead.id],
    });
    await f.funnels.tick(nowMs);
    nowMs += 60_000;
    await f.funnels.tick(nowMs);

    // Bump revLead revision (simulating lead/qualification edit after enrollment)
    f.db
      .prepare('UPDATE leads SET revision=revision+1, qualified_revision=revision+1 WHERE id=? AND project_id=?')
      .run(revLead.id, f.project.id);

    // Lock gateLead back to NOT_A_FIT (or NEW)
    f.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'QUALIFIED','NEW',?,?,?,'person','')`,
      )
      .run(f.project.id, gateLead.id, f.admin.id, f.admin.name, new Date().toISOString());

    const rows = await f.queue(funnel.id);
    nowMs = Math.max(...rows.map((r) => r.next_send_at));
    await f.funnels.tick(nowMs);

    // Zero call tasks created
    const taskCount = (
      f.db.prepare('SELECT COUNT(*) n FROM sequence_tasks WHERE project_id=?').get(f.project.id) as {
        n: number;
      }
    ).n;
    assert.equal(taskCount, 0);

    const after = await f.queue(funnel.id);
    const revEnr = after.find((r) => r.lead_id === revLead.id)!;
    assert.equal(revEnr.status, 'BLOCKED');
    assert.match(revEnr.reason, /Lead, recipient or training changed after enrollment/);

    const gateEnr = after.find((r) => r.lead_id === gateLead.id)!;
    assert.equal(gateEnr.status, 'BLOCKED');
    assert.match(gateEnr.reason, /Check and qualify this company first\./);
  } finally {
    f.dispose();
  }
});

// 7. recordCall closes open tasks and leaves call_logs append-only/intact
test('7. recordCall closes open sequence tasks for the lead and preserves append-only call_logs', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const lead = await f.createLead();
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 call', 'Ask about Q3', '09:00'), emailStep(2, 'Day 4')],
      { activate: true },
    );
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    await f.funnels.tick(nowMs);
    const [enr] = await f.queue(funnel.id);
    nowMs = enr.next_send_at;
    await f.funnels.tick(nowMs);

    const openBefore = await f.admin.req('get', `${f.base}/tasks?assignee=all&status=open`);
    assert.equal(openBefore.status, 200, openBefore.text);
    assert.equal(openBefore.body.items.length, 1);

    // Log call via existing call-status route
    const logged = await f.admin.req('post', `${f.base}/leads/${lead.id}/call-status`, {
      outcome: 'NO_ANSWER',
      notes: 'Rang four times, left a short voicemail.',
    });
    assert.equal(logged.status, 201, logged.text);

    const callLogs1 = f.db
      .prepare('SELECT id, outcome, notes FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id')
      .all(f.project.id, lead.id) as Array<{ id: number; outcome: string; notes: string }>;
    assert.equal(callLogs1.length, 1);
    assert.equal(callLogs1[0].outcome, 'NO_ANSWER');

    const taskRow = f.db
      .prepare('SELECT status, call_log_id, done_at FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .get(f.project.id, lead.id) as { status: string; call_log_id: number | null; done_at: string | null };
    assert.equal(taskRow.status, 'DONE');
    assert.equal(taskRow.call_log_id, callLogs1[0].id);
    assert.ok(taskRow.done_at);

    // Logging a second call appends to call_logs and does not alter the already-DONE task
    const logged2 = await f.admin.req('post', `${f.base}/leads/${lead.id}/call-status`, {
      outcome: 'CONNECTED',
      notes: 'Connected on callback and booked review.',
    });
    assert.equal(logged2.status, 201, logged2.text);
    const callLogs2 = f.db
      .prepare('SELECT id, outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id')
      .all(f.project.id, lead.id) as Array<{ id: number; outcome: string }>;
    assert.equal(callLogs2.length, 2);
    const taskAfter2 = f.db
      .prepare('SELECT status, call_log_id FROM sequence_tasks WHERE project_id=? AND lead_id=?')
      .get(f.project.id, lead.id) as { status: string; call_log_id: number | null };
    assert.equal(taskAfter2.call_log_id, callLogs1[0].id);

    const openAfter = await f.admin.req('get', `${f.base}/tasks?assignee=all&status=open`);
    assert.equal(openAfter.body.items.length, 0);
  } finally {
    f.dispose();
  }
});

// 8. counts(): email, call, email & no delivery_key prefix collision
test('8. counts() marks sent after step 0, followed_up only after step 2 email (not call), and avoids funnel:1 vs funnel:12 collision', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const lead = await f.createLead();
    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1 intro'), callStep(1, 'Day 2 call', '', '09:00'), emailStep(2, 'Day 4 follow-up')],
      { activate: true },
    );
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });

    const getCounts = async (funnelId: number) => {
      const list = await f.admin.req('get', `${f.base}/funnels`);
      assert.equal(list.status, 200);
      return (list.body.funnels as Funnel[]).find((item) => item.id === funnelId)!.counts!;
    };

    // After step 0 email
    await f.funnels.tick(nowMs);
    let c = await getCounts(funnel.id);
    assert.equal(c.sent, 1);
    assert.equal(c.followed_up, 0);

    // After step 1 call task -> followed_up MUST still be 0
    let [enr] = await f.queue(funnel.id);
    nowMs = enr.next_send_at;
    await f.funnels.tick(nowMs);
    c = await getCounts(funnel.id);
    assert.equal(c.sent, 1);
    assert.equal(c.followed_up, 0);

    // After step 2 email -> followed_up becomes 1
    [enr] = await f.queue(funnel.id);
    nowMs = enr.next_send_at;
    await f.funnels.tick(nowMs);
    c = await getCounts(funnel.id);
    assert.equal(c.sent, 1);
    assert.equal(c.followed_up, 1);

    // Prefix collision check: enrollment id 1 vs id 12
    const fCol1 = await f.createFunnel([emailStep(0, 'Col 1')], { name: 'Col 1' });
    const fCol12 = await f.createFunnel([emailStep(0, 'Col 12')], { name: 'Col 12' });
    const lCol1 = await f.createLead({ name: 'Col1 Co', email: 'c1@apexpumps.example' });
    const lCol12 = await f.createLead({ name: 'Col12 Co', email: 'c12@apexpumps.example' });
    const stamp = new Date().toISOString();
    // Insert enrollment id 10 (no deliveries) and id 102 (with SENT delivery 'funnel:102:0')
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments
          (id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,created_at,updated_at)
         VALUES (10,?,?,?,'c1@apexpumps.example',1,1,1,'Admin','QUEUED',0,?,?,?)`,
      )
      .run(f.project.id, fCol1.id, lCol1.id, nowMs + 86_400_000, stamp, stamp);
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments
          (id,project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,created_at,updated_at)
         VALUES (102,?,?,?,'c12@apexpumps.example',1,1,1,'Admin','COMPLETED',1,?,?,?)`,
      )
      .run(f.project.id, fCol12.id, lCol12.id, nowMs, stamp, stamp);
    f.db
      .prepare(
        `INSERT INTO email_deliveries
          (project_id,lead_id,delivery_key,recipient,status,started_at)
         VALUES (?,?,'funnel:102:0','c12@apexpumps.example','SENT',?)`,
      )
      .run(f.project.id, lCol12.id, nowMs);

    // Also test id 1 vs id 12 explicitly by adding delivery 'funnel:12:0' and ensuring funnel with id 1 does not match if id 1 had 0 sends
    const c10 = await getCounts(fCol1.id);
    const c102 = await getCounts(fCol12.id);
    assert.equal(c10.sent, 0);
    assert.equal(c102.sent, 1);
  } finally {
    f.dispose();
  }
});

// 9. progress() reports a sequence waiting at step 3 in the fourth slot
test('9. progress() reports a 4-step sequence waiting at step 3 in the fourth slot', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const lead = await f.createLead();
    const funnel = await f.createFunnel(
      [
        emailStep(0, 'Step 1'),
        callStep(1, 'Step 2 call', '', '09:00'),
        emailStep(2, 'Step 3'),
        emailStep(4, 'Step 4'),
      ],
      { activate: true },
    );
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead.id],
    });
    // Advance step 0 (email), step 1 (call), step 2 (email) -> waiting at step 3
    for (let i = 0; i < 3; i++) {
      const [enr] = await f.queue(funnel.id);
      nowMs = Math.max(nowMs, enr.next_send_at);
      await f.funnels.tick(nowMs);
    }
    const list = await f.admin.req('get', `${f.base}/funnels`);
    assert.equal(list.status, 200);
    const report = (list.body.funnels as Funnel[]).find((item) => item.id === funnel.id)!;
    assert.deepEqual(report.progress!.waiting, [0, 0, 0, 1]);
  } finally {
    f.dispose();
  }
});

// 10. Tasks route, skip route, and contact-plan access control
test('10. tasks, skip, and contact-plan enforce role/project scoping and return expected task & plan payloads', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    await f.configureMailbox();
    const bda1 = await f.createUser('BDA One', 'bda1', 'researcher', [f.project.id]);
    const bda2 = await f.createUser('BDA Two', 'bda2', 'researcher', [f.project.id]);
    const sales = await f.createUser('Sales Rep', 'sales1', 'sales', [f.project.id]);
    const outsider = await f.createUser('Outsider BDA', 'outsider1', 'researcher', [f.otherProject.id]);

    const lead1 = await f.createLead({
      name: 'First Pump Co',
      email: 'one@apexpumps.example',
      phone: '+44 20 1111 1111',
      contact_name: 'Alice One',
      call_script: 'Hi Alice, following up on our Day 1 email.',
      assigned_to: bda1.id,
    });
    const lead2 = await f.createLead({
      name: 'Second Pump Co',
      email: 'two@apexpumps.example',
      phone: '+44 20 2222 2222',
      contact_name: 'Bob Two',
      call_script: 'Hi Bob, quick check on your pump fleet.',
      assigned_to: bda2.id,
    });

    // Before enrollment: contact-plan returns null enrollment and default rhythm steps
    const prePlan = await sales.req('get', `${f.base}/leads/${lead1.id}/contact-plan`);
    assert.equal(prePlan.status, 200, prePlan.text);
    assert.equal(prePlan.body.enrollment_id, null);
    assert.equal(prePlan.body.steps.length, 3);
    assert.equal(prePlan.body.steps[0].label, 'Day 1: Email');
    assert.equal(prePlan.body.steps[1].label, 'Day 2: Call');
    assert.equal(prePlan.body.steps[2].label, 'Day 4: Email');

    const funnel = await f.createFunnel(
      [emailStep(0, 'Day 1'), callStep(1, 'Day 2 call', 'Mention audit', '09:00'), emailStep(2, 'Day 4')],
      { activate: true },
    );
    await f.admin.req('post', `${f.base}/funnels/${funnel.id}/enrollments`, {
      lead_ids: [lead1.id, lead2.id],
    });
    // Send both Day 1 emails
    await f.funnels.tick(nowMs);
    nowMs += 60_000;
    await f.funnels.tick(nowMs);
    // Trigger both Day 2 calls
    const rows = await f.queue(funnel.id);
    nowMs = Math.max(...rows.map((r) => r.next_send_at));
    await f.funnels.tick(nowMs);

    // Researcher sees only their own task
    const bda1List = await bda1.req('get', `${f.base}/tasks?assignee=me&status=open`);
    assert.equal(bda1List.status, 200, bda1List.text);
    assert.equal(bda1List.body.items.length, 1);
    const t1 = bda1List.body.items[0];
    assert.equal(t1.lead_id, lead1.id);
    assert.equal(t1.company, 'First Pump Co');
    assert.equal(t1.title, 'Day 2 call');
    assert.equal(t1.note, 'Mention audit');
    assert.equal(t1.step_label, 'Day 2: Call');
    assert.equal(t1.call_script, 'Hi Alice, following up on our Day 1 email.');
    assert.equal(t1.contact_name, 'Alice One');
    assert.equal(t1.contact_phone, '+44 20 1111 1111');

    // Researcher assignee=all or other id -> 403
    assert.equal((await bda1.req('get', `${f.base}/tasks?assignee=all`)).status, 403);
    assert.equal((await bda1.req('get', `${f.base}/tasks?assignee=${bda2.id}`)).status, 403);

    // Admin sees all tasks and can filter by id
    const adminAll = await f.admin.req('get', `${f.base}/tasks?assignee=all&status=open`);
    assert.equal(adminAll.status, 200, adminAll.text);
    assert.equal(adminAll.body.items.length, 2);
    const t2 = adminAll.body.items.find((x: { lead_id: number }) => x.lead_id === lead2.id);
    assert.ok(t2);

    // Sales -> 403 on tasks and skip
    assert.equal((await sales.req('get', `${f.base}/tasks`)).status, 403);
    assert.equal((await sales.req('post', `${f.base}/tasks/${t1.id}/skip`)).status, 403);

    // Foreign project -> 404
    assert.equal((await outsider.req('get', `${f.base}/tasks`)).status, 404);
    assert.equal((await outsider.req('post', `${f.base}/tasks/${t1.id}/skip`)).status, 404);
    assert.equal((await outsider.req('get', `${f.base}/leads/${lead1.id}/contact-plan`)).status, 404);

    // Skipping task in wrong project -> 404
    assert.equal(
      (await f.admin.req('post', `/projects/${f.otherProject.id}/tasks/${t1.id}/skip`)).status,
      404,
    );

    // Researcher skipping someone else's task -> 403
    assert.equal((await bda1.req('post', `${f.base}/tasks/${t2.id}/skip`)).status, 403);

    // Contact plan while call task is open: Day 1 done, Day 2 next, Day 4 waiting
    const midPlan = await bda1.req('get', `${f.base}/leads/${lead1.id}/contact-plan`);
    assert.equal(midPlan.status, 200, midPlan.text);
    assert.ok(midPlan.body.enrollment_id);
    assert.deepEqual(
      midPlan.body.steps.map((s: { label: string; state: string }) => [s.label, s.state]),
      [
        ['Day 1: Email', 'done'],
        ['Day 2: Call', 'next'],
        ['Day 4: Email', 'waiting'],
      ],
    );

    // Researcher skips their own task -> 200; skipping again -> 409
    const skipped = await bda1.req('post', `${f.base}/tasks/${t1.id}/skip`);
    assert.equal(skipped.status, 200, skipped.text);
    assert.equal((await bda1.req('post', `${f.base}/tasks/${t1.id}/skip`)).status, 409);

    // Contact plan after skip: Day 2 skipped, Day 4 next
    const postSkipPlan = await sales.req('get', `${f.base}/leads/${lead1.id}/contact-plan`);
    assert.equal(postSkipPlan.status, 200, postSkipPlan.text);
    assert.deepEqual(
      postSkipPlan.body.steps.map((s: { label: string; state: string }) => [s.label, s.state]),
      [
        ['Day 1: Email', 'done'],
        ['Day 2: Call', 'skipped'],
        ['Day 4: Email', 'next'],
      ],
    );
  } finally {
    f.dispose();
  }
});

// 11. Composer campaign: 3 followups accepted, 4 rejected, 12-hour spacing for call step, pinned mailbox preserved
test('11. composer hand-send accepts 3 followups, rejects 4, checks 12-hour spacing on call step, keeps pinned mailbox', async () => {
  const hour = 3_600_000;
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const f = await fixture({ clock: () => nowMs });
  try {
    const mb1 = await f.configureMailbox(f.project.id, {
      from_email: 'boxa@example.com',
    });
    await f.configureMailbox(f.project.id, {
      from_email: 'boxb@example.com',
    });
    const lead = await f.createLead();
    const funnel = await f.createFunnel(
      [
        emailStep(0, 'Day 1 intro'),
        callStep(1, 'Day 2 call', 'Call opener', '09:00'),
        emailStep(2, 'Day 4 follow-up'),
        emailStep(4, 'Day 8 final'),
      ],
      { activate: true },
    );
    const url = `${f.base}/leads/${lead.id}/email`;
    const message = {
      to: lead.contact_email,
      subject: 'Hello {{company}}',
      html: '<p>Hello {{contact_first_name}}, quick note about your pumps.</p>',
      funnel_id: funnel.id,
    };

    const baseMsg = { ...message, reviewed: (await previewMessage(f.admin.req, url, message))[0] };
    // 4 followups rejected by schema (400)
    const fourFollowups = await f.admin.req('post', url, {
      ...baseMsg,
      followups: [
        new Date(nowMs + 24 * hour).toISOString(),
        new Date(nowMs + 48 * hour).toISOString(),
        new Date(nowMs + 72 * hour).toISOString(),
        new Date(nowMs + 96 * hour).toISOString(),
      ],
    });
    assert.equal(fourFollowups.status, 400);

    // Call step follow-up < 12 hours after start rejected (400)
    const tooClose = await f.admin.req('post', url, {
      ...baseMsg,
      followups: [
        new Date(nowMs + 6 * hour).toISOString(),
        new Date(nowMs + 48 * hour).toISOString(),
        new Date(nowMs + 96 * hour).toISOString(),
      ],
    });
    assert.equal(tooClose.status, 400);
    assert.match(tooClose.body.error, /12 hours/);

    // 3 followups with >= 12-hour spacing accepted (201)
    const tCall = nowMs + 23 * hour;
    const tEmail2 = nowMs + 71 * hour;
    const tEmail3 = nowMs + 167 * hour;
    const ok = await f.admin.req('post', url, {
      ...baseMsg,
      followups: [
        new Date(tCall).toISOString(),
        new Date(tEmail2).toISOString(),
        new Date(tEmail3).toISOString(),
      ],
    });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(f.messages.length, 1);
    const firstFrom = f.configs[0].from_email;
    assert.equal(firstFrom, mb1.from_email);

    // Run Day 2 call step at tCall -> task created, next_send_at advances to tEmail2, mailbox_id stays pinned
    nowMs = tCall;
    await f.funnels.tick(tCall);
    const [afterCall] = await f.queue(funnel.id);
    assert.equal(afterCall.next_step, 2);
    assert.equal(afterCall.next_send_at, tEmail2);
    const enrRow = f.db
      .prepare('SELECT mailbox_id FROM funnel_enrollments WHERE id=?')
      .get(afterCall.id) as { mailbox_id: number | null };
    assert.equal(enrRow.mailbox_id, mb1.id);

    // Run Day 4 email step at tEmail2 -> keeps pinned mailbox mb1 rather than rotating to Box B
    nowMs = tEmail2;
    await f.funnels.tick(tEmail2);
    assert.equal(f.messages.length, 2);
    assert.equal(f.configs[1].from_email, firstFrom);
  } finally {
    f.dispose();
  }
});

// 12. Preview of call step -> 400; preview of step 3 -> 200; AI generator never returns call step
test('12. preview refuses call step with 400, allows step 3, and AI generator stays email-only up to 4 steps', async () => {
  const mockGenerate: Generate = async () => ({
    name: 'Four Email Sequence',
    audience: 'Industrial buyers',
    notes: 'Email only',
    steps: [
      {
        channel: 'call', // even if an AI hallucinates a channel field, output must be email-only
        delay_days: 0,
        send_time: '09:30',
        subject: 'Intro for {{company}}',
        html: '<p>Hello {{contact_first_name}}, quick question about {{company}}.</p>',
      },
      {
        channel: 'call',
        delay_days: 3,
        send_time: '10:15',
        subject: 'Second note for {{company}}',
        html: '<p>Following up briefly on {{company}}.</p>',
      },
      {
        delay_days: 7,
        send_time: '11:00',
        subject: 'Third angle for {{company}}',
        html: '<p>Sharing another idea for {{company}}.</p>',
      },
      {
        delay_days: 14,
        send_time: '09:30',
        subject: 'Final check-in for {{company}}',
        html: '<p>Closing the loop on {{company}}.</p>',
      },
    ],
  });
  const f = await fixture({ generate: mockGenerate });
  try {
    await f.configureMailbox();
    const lead = await f.createLead({ name: 'Apex Pumps Ltd' });
    const funnel = await f.createFunnel([
      emailStep(0, 'Step 1'),
      callStep(1, 'Step 2 call', 'Opener', '09:00'),
      emailStep(2, 'Step 3'),
      emailStep(4, 'Step 4 for {{company}}'),
    ]);

    // Preview call step (index 1) -> 400
    const callPrev = await f.admin.req('post', `${f.base}/funnels/${funnel.id}/preview`, {
      lead_id: lead.id,
      step: 1,
    });
    assert.equal(callPrev.status, 400);
    assert.equal(callPrev.body.error, 'This step is a call task. There is nothing to preview.');

    // Preview 4th step (index 3, email) -> 200
    const fourthPrev = await f.admin.req('post', `${f.base}/funnels/${funnel.id}/preview`, {
      lead_id: lead.id,
      step: 3,
    });
    assert.equal(fourthPrev.status, 200, fourthPrev.text);
    assert.match(fourthPrev.body.subject, /Apex Pumps Ltd/);

    // AI generator supports 4 steps and never returns a call step
    const gen = await f.admin.req('post', `${f.base}/funnels/generate`, {
      step_count: 4,
      include_ab_test: false,
    });
    assert.equal(gen.status, 200, gen.text);
    assert.equal(gen.body.steps.length, 4);
    for (const s of gen.body.steps as Array<{ channel?: string; subject?: string }>) {
      assert.notEqual(s.channel, 'call');
      assert.ok(s.subject);
    }
  } finally {
    f.dispose();
  }
});

// 13. Rhythm setting GET/PUT rules
test('13. contact-rhythm setting GET/PUT enforces roles, validation, stale revision 409, and audit', async () => {
  const f = await fixture();
  try {
    const bda = await f.createUser('BDA User', 'rhythm-bda', 'researcher', [f.project.id]);
    const sales = await f.createUser('Sales User', 'rhythm-sales', 'sales', [f.project.id]);

    // All signed-in roles can GET the default rhythm
    for (const actor of [f.admin, bda, sales]) {
      const getRes = await actor.req('get', '/settings/contact-rhythm');
      assert.equal(getRes.status, 200, getRes.text);
      assert.deepEqual(getRes.body, {
        revision: 1,
        steps: [
          { channel: 'email', delay_days: 0 },
          { channel: 'call', delay_days: 1 },
          { channel: 'email', delay_days: 2 },
        ],
      });
    }

    // Researcher and Sales get 403 on PUT
    assert.equal(
      (
        await bda.req('put', '/settings/contact-rhythm', {
          revision: 1,
          steps: [{ channel: 'email', delay_days: 0 }],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await sales.req('put', '/settings/contact-rhythm', {
          revision: 1,
          steps: [{ channel: 'email', delay_days: 0 }],
        })
      ).status,
      403,
    );

    // Validation errors -> 400
    // First step a call
    const firstCall = await f.admin.req('put', '/settings/contact-rhythm', {
      revision: 1,
      steps: [
        { channel: 'call', delay_days: 0 },
        { channel: 'email', delay_days: 1 },
      ],
    });
    assert.equal(firstCall.status, 400);
    assert.match(firstCall.body.error, /The first step must be an email\./);

    // More than 4 steps
    const tooMany = await f.admin.req('put', '/settings/contact-rhythm', {
      revision: 1,
      steps: [
        { channel: 'email', delay_days: 0 },
        { channel: 'call', delay_days: 1 },
        { channel: 'email', delay_days: 2 },
        { channel: 'email', delay_days: 4 },
        { channel: 'email', delay_days: 6 },
      ],
    });
    assert.equal(tooMany.status, 400);

    // delay_days > 30 or < 0 or later step < 1
    assert.equal(
      (
        await f.admin.req('put', '/settings/contact-rhythm', {
          revision: 1,
          steps: [
            { channel: 'email', delay_days: 0 },
            { channel: 'call', delay_days: 31 },
          ],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.admin.req('put', '/settings/contact-rhythm', {
          revision: 1,
          steps: [{ channel: 'email', delay_days: -1 }],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.admin.req('put', '/settings/contact-rhythm', {
          revision: 1,
          steps: [
            { channel: 'email', delay_days: 0 },
            { channel: 'call', delay_days: 0 },
          ],
        })
      ).status,
      400,
    );

    // Valid PUT succeeds and bumps revision
    const updated = await f.admin.req('put', '/settings/contact-rhythm', {
      revision: 1,
      steps: [
        { channel: 'email', delay_days: 0 },
        { channel: 'call', delay_days: 1 },
        { channel: 'email', delay_days: 2 },
        { channel: 'email', delay_days: 4 },
      ],
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.revision, 2);
    assert.equal(updated.body.steps.length, 4);

    // Stale revision -> 409
    const stale = await f.admin.req('put', '/settings/contact-rhythm', {
      revision: 1,
      steps: [{ channel: 'email', delay_days: 0 }],
    });
    assert.equal(stale.status, 409);

    // Audit entry written
    const auditRow = f.db
      .prepare("SELECT action FROM audit_events WHERE action='settings.contact_rhythm_updated'")
      .get() as { action: string } | undefined;
    assert.ok(auditRow);
  } finally {
    f.dispose();
  }
});
