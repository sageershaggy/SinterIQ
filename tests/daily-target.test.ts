import { confirmAddress, approveSteps } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { readSendingPolicy } from '../server/sending-policy';
import { adminDailyProgress } from '../server/daily-progress';
import type { Send, SmtpConfig } from '../server/email';
import type { Brand } from '../shared/brands';
import type { Lead, Project } from '../shared/types';

// Wednesday 2026-06-17 08:00:00Z = 12:00:00 Asia/Dubai (working day Mon-Fri).
const WEDNESDAY_NOON_DUBAI = Date.parse('2026-06-17T08:00:00.000Z');
// Saturday 2026-06-20 08:00:00Z = 12:00:00 Asia/Dubai (weekend).
const SATURDAY_NOON_DUBAI = Date.parse('2026-06-20T08:00:00.000Z');

function tempDir(prefix = 'innovista-daily-target-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function disposeDir(dir: string) {
  assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
  fs.rmSync(dir, { recursive: true, force: true });
}

function qualifyLeadDirect(
  db: ReturnType<typeof createApp>['db'],
  projectId: number,
  leadId: number,
) {
  db.prepare(
    `INSERT INTO lead_status_events
      (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
     VALUES (?,?,'NEW','QUALIFIED',1,'Manager QA',?,'person','')`,
  ).run(projectId, leadId, new Date(WEDNESDAY_NOON_DUBAI).toISOString());
}

async function createFixture(options?: { nowMs?: number; sendMail?: Send }) {
  const dir = tempDir();
  let currentNowMs = options?.nowMs ?? WEDNESDAY_NOON_DUBAI;
  const sentMessages: Parameters<Send>[1][] = [];
  const sentConfigs: SmtpConfig[] = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://mail.example.com',
    clock: () => currentNowMs,
    fetchWebsite: async (url) => ({
      url,
      title: 'Target Project',
      content: 'Target Project builds industrial equipment for enterprise clients.',
      truncated: false,
    }),
    sendMail:
      options?.sendMail ||
      (async (config, message) => {
        message.beforeSend?.();
        sentConfigs.push(config);
        sentMessages.push(message);
      }),
  });

  async function loginAs(username: string, password: string) {
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ username, password });
    assert.equal(login.status, 200, login.text);
    const csrf = login.body.csrf_token as string;
    const call = (
      method: 'get' | 'post' | 'put' | 'patch' | 'delete',
      url: string,
      body?: object,
    ) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'mail.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };
    return {
      id: login.body.user.id as number,
      name: login.body.user.name as string,
      call,
    };
  }

  const adminAgent = request.agent(instance.app);
  const setup = await adminAgent
    .post('/api/auth/setup')
    .set('Host', 'mail.example.com')
    .set('X-Requested-With', 'Innovista')
    .send({
      name: 'Manager QA',
      username: 'manager-qa',
      password: 'Disposable-manager-QA-2026',
    });
  assert.equal(setup.status, 201, setup.text);
  const adminCsrf = setup.body.csrf_token as string;
  const adminId = setup.body.user.id as number;
  const admin = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    url: string,
    body?: object,
  ) => {
    const r = adminAgent[method]('/api' + url)
      .set('Host', 'mail.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', adminCsrf);
    return body === undefined ? r : r.send(body);
  };

  async function createUser(
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[] = [],
  ) {
    const password = 'Disposable-' + username + '-2026!';
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    if (projectIds.length) {
      const assign = await admin('put', `/users/${created.body.id}/projects`, {
        project_ids: projectIds,
      });
      assert.equal(assign.status, 200, assign.text);
    }
    return loginAs(username, password);
  }

  const projRes = await admin('post', '/projects', {
    name: 'Target Project',
    website: 'https://example.org',
  });
  assert.equal(projRes.status, 201, projRes.text);
  const project = projRes.body as Project;
  const brands = (await admin('get', '/brands')).body as Brand[];

  async function addLead(
    projectId: number,
    name: string,
    contactEmail: string,
    qualified = true,
  ) {
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      contact_email: contactEmail,
    });
    assert.equal(res.status, 201, res.text);
    const lead = res.body as Lead;
    if (qualified) qualifyLeadDirect(instance.db, projectId, lead.id);
    if (qualified) confirmAddress(instance.db, projectId, lead.id);
    return lead;
  }

  async function addMailbox(projectId: number, overrides: Record<string, unknown> = {}) {
    const email = (overrides.from_email as string) || 'desk@sender.example';
    return admin('post', `/projects/${projectId}/mailboxes`, {
      brand_id: brands[0].id,
      owner_id: null,
      host: '8.8.8.8',
      port: 587,
      secure: false,
      username: email,
      password: 'fixture-smtp-secret-value',
      from_name: 'Desk Team',
      from_email: email,
      copy_to: 'copy@sender.example',
      signature: 'Desk Team\nOffice 12, Dubai Media City, Dubai',
      ...overrides,
    });
  }

  function insertMessage(params: {
    leadId: number;
    sentByAccountId: number | null;
    createdBy?: string;
    status?: 'SENT' | 'FAILED';
    kind?: 'outreach' | 'reply';
    createdAt: string;
    toEmail?: string;
  }) {
    instance.db
      .prepare(
        `INSERT INTO email_messages
          (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at,from_email,sent_by_account_id,kind)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        project.id,
        params.leadId,
        params.toEmail ?? 'buyer@client.example',
        'Outreach note',
        'Hello there',
        params.status ?? 'SENT',
        '',
        params.createdBy ?? 'BDA',
        params.createdAt,
        'desk@sender.example',
        params.sentByAccountId,
        params.kind ?? 'outreach',
      );
  }

  return {
    ...instance,
    dir,
    adminId,
    admin,
    createUser,
    project,
    brands,
    addLead,
    addMailbox,
    insertMessage,
    sentMessages,
    sentConfigs,
    setNow(ms: number) {
      currentNowMs = ms;
    },
    dispose() {
      instance.db.close();
      disposeDir(dir);
    },
  };
}

test('1. counts only SENT outreach for the account inside the workspace day', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const bda1 = await f.createUser('Shahmin', 'shahmin', 'researcher', [f.project.id]);
    const bda2 = await f.createUser('Asma', 'asma', 'researcher', [f.project.id]);
    const lead = await f.addLead(f.project.id, 'Apex Co', 'buyer@apex.example');

    const todayIso = new Date(WEDNESDAY_NOON_DUBAI).toISOString();
    // Yesterday in Asia/Dubai (2026-06-16 12:00 Dubai = 08:00Z).
    const yesterdayIso = '2026-06-16T08:00:00.000Z';

    // 2 valid SENT outreach messages for bda1 today.
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, createdAt: todayIso });
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, createdAt: todayIso });
    // Excluded: reply by bda1 today.
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, kind: 'reply', createdAt: todayIso });
    // Excluded: FAILED send by bda1 today.
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, status: 'FAILED', createdAt: todayIso });
    // Excluded: another person's send today.
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda2.id, createdBy: bda2.name, createdAt: todayIso });
    // Excluded: yesterday's send by bda1.
    f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, createdAt: yesterdayIso });
    // Excluded: pre-2.1 row with NULL sent_by_account_id even if created_by matches bda1's name.
    f.insertMessage({ leadId: lead.id, sentByAccountId: null, createdBy: bda1.name, createdAt: todayIso });

    const res = await bda1.call('get', '/me/daily-progress');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.date, '2026-06-17');
    assert.equal(res.body.timezone, 'Asia/Dubai');
    assert.equal(res.body.working_day, true);
    assert.equal(res.body.emails_sent, 2);
    assert.equal(res.body.target, 55);
    assert.deepEqual(res.body.range, { min: 50, max: 60 });
    assert.equal(res.body.state, 'behind');

    // Reaching range.min (50) marks state as 'done'.
    for (let i = 0; i < 48; i++) {
      f.insertMessage({ leadId: lead.id, sentByAccountId: bda1.id, createdBy: bda1.name, createdAt: todayIso });
    }
    const doneRes = await bda1.call('get', '/me/daily-progress');
    assert.equal(doneRes.status, 200, doneRes.text);
    assert.equal(doneRes.body.emails_sent, 50);
    assert.equal(doneRes.body.state, 'done');
  } finally {
    f.dispose();
  }
});

test('2. day boundary in Asia/Dubai at 23:59 and 00:01 with process in UTC', async () => {
  // 2026-06-17 23:59:00 Asia/Dubai = 2026-06-17T19:59:00.000Z (Wednesday)
  // 2026-06-18 00:01:00 Asia/Dubai = 2026-06-17T20:01:00.000Z (Thursday)
  const dubai2359 = Date.parse('2026-06-17T19:59:00.000Z');
  const dubai0001 = Date.parse('2026-06-17T20:01:00.000Z');
  const f = await createFixture({ nowMs: dubai2359 });
  try {
    const bda = await f.createUser('Nadia', 'nadia', 'researcher', [f.project.id]);
    const lead = await f.addLead(f.project.id, 'Boundary Co', 'buyer@boundary.example');

    f.insertMessage({
      leadId: lead.id,
      sentByAccountId: bda.id,
      createdBy: bda.name,
      createdAt: new Date(dubai2359).toISOString(),
    });
    f.insertMessage({
      leadId: lead.id,
      sentByAccountId: bda.id,
      createdBy: bda.name,
      createdAt: new Date(dubai0001).toISOString(),
    });

    // At 23:59 Dubai on 2026-06-17, only the 23:59 message belongs to 2026-06-17.
    const late = await bda.call('get', '/me/daily-progress');
    assert.equal(late.status, 200, late.text);
    assert.equal(late.body.date, '2026-06-17');
    assert.equal(late.body.emails_sent, 1);

    // Two minutes later (00:01 Dubai on 2026-06-18), only the 00:01 message belongs to 2026-06-18.
    f.setNow(dubai0001);
    const early = await bda.call('get', '/me/daily-progress');
    assert.equal(early.status, 200, early.text);
    assert.equal(early.body.date, '2026-06-18');
    assert.equal(early.body.emails_sent, 1);
  } finally {
    f.dispose();
  }
});

test('3. two accounts with the same display name are counted separately', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const sara1 = await f.createUser('Sara Ali', 'sara-1', 'researcher', [f.project.id]);
    const sara2 = await f.createUser('Sara Ali', 'sara-2', 'researcher', [f.project.id]);
    const lead = await f.addLead(f.project.id, 'Twin Name Co', 'buyer@twin.example');
    const todayIso = new Date(WEDNESDAY_NOON_DUBAI).toISOString();

    for (let i = 0; i < 3; i++) {
      f.insertMessage({ leadId: lead.id, sentByAccountId: sara1.id, createdBy: 'Sara Ali', createdAt: todayIso });
    }
    f.insertMessage({ leadId: lead.id, sentByAccountId: sara2.id, createdBy: 'Sara Ali', createdAt: todayIso });

    const r1 = await sara1.call('get', '/me/daily-progress');
    const r2 = await sara2.call('get', '/me/daily-progress');
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r1.body.emails_sent, 3);
    assert.equal(r2.body.emails_sent, 1);

    const adminRes = await f.admin('get', '/admin/daily-progress');
    assert.equal(adminRes.status, 200, adminRes.text);
    const row1 = adminRes.body.rows.find((r: { account_id: number }) => r.account_id === sara1.id);
    const row2 = adminRes.body.rows.find((r: { account_id: number }) => r.account_id === sara2.id);
    assert.equal(row1?.emails_sent, 3);
    assert.equal(row2?.emails_sent, 1);
  } finally {
    f.dispose();
  }
});

test('4. funnel message sent by worker is credited to enrolling account, not Manager who started funnel', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const bda = await f.createUser('Shahmin', 'shahmin-f', 'researcher', [f.project.id]);
    const mb = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'shahmin@sender.example',
    });
    assert.equal(mb.status, 201, mb.text);

    // Attach a training note + website, set rubric and publish training v1 so leads can be enrolled in a funnel.
    const note = await f.admin('post', `/projects/${f.project.id}/sources`, {
      revision: f.project.revision,
      title: 'Target profile',
      content: 'Industrial pump manufacturers with engineering teams.',
    });
    assert.equal(note.status, 201, note.text);
    const afterNote = (await f.admin('get', `/projects/${f.project.id}`)).body.project as Project;
    const site = await f.admin('post', `/projects/${f.project.id}/sources/website`, {
      revision: afterNote.revision,
      url: 'https://example.org',
    });
    assert.equal(site.status, 201, site.text);
    const afterSite = (await f.admin('get', `/projects/${f.project.id}`)).body.project as Project;
    const rubric = await f.admin('put', `/projects/${f.project.id}/training/rubric`, {
      revision: afterSite.revision,
      rubric: {
        summary: 'Industrial pump manufacturers.',
        criteria: ['Manufactures industrial pumps'],
        exclusions: [],
        questions: [],
      },
    });
    assert.equal(rubric.status, 200, rubric.text);
    const pub = await f.admin('post', `/projects/${f.project.id}/training/publish`, {
      revision: rubric.body.revision,
    });
    assert.equal(pub.status, 200, pub.text);

    const lead = await f.addLead(f.project.id, 'Funnel Lead', 'lead@funnel.example', true);
    // Mark lead qualified against current training version and revision with a run record.
    const runId = Number(
      f.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
           VALUES (?,?,1,?,'{}','[]','test','test',?,'Manager QA')`,
        )
        .run(
          f.project.id,
          lead.id,
          lead.revision,
          new Date(WEDNESDAY_NOON_DUBAI).toISOString(),
        ).lastInsertRowid,
    );
    f.db
      .prepare(
        `UPDATE leads SET status='QUALIFIED', score=85, training_version=1, qualified_revision=revision, latest_run_id=? WHERE id=?`,
      )
      .run(runId, lead.id);

    // Manager creates and activates the funnel.
    const created = await f.admin('post', `/projects/${f.project.id}/funnels`, {
      name: 'Intro Sequence',
      audience: 'Target companies',
      skip_weekends: false,
      steps: [
        {
          delay_days: 0,
          subject: 'Hello {{company}}',
          body: 'Hello, could our services help {{company}}? Best regards, {{sender_name}}.',
        },
      ],
    });
    assert.equal(created.status, 201, created.text);
    const funnelId = created.body.id as number;

    const active = await f.admin('patch', `/projects/${f.project.id}/funnels/${funnelId}`, {
      status: 'ACTIVE',
      revision: created.body.revision,
    });
    assert.equal(active.status, 200, active.text);

    // BDA enrolls the lead.
    const enroll = await bda.call(
      'post',
      `/projects/${f.project.id}/funnels/${funnelId}/enrollments`,
      { lead_ids: [lead.id] },
    );
    assert.equal(enroll.status, 201, enroll.text);

    // Force enrollment due at simulated clock and tick worker.
    f.db
      .prepare('UPDATE funnel_enrollments SET next_send_at=? WHERE funnel_id=?')
      .run(WEDNESDAY_NOON_DUBAI - 1000, funnelId);
    await approveSteps(f.db, f.admin);
    await f.funnels.tick(WEDNESDAY_NOON_DUBAI);
    assert.equal(f.sentMessages.length, 1);

    const bdaProgress = await bda.call('get', '/me/daily-progress');
    assert.equal(bdaProgress.status, 200, bdaProgress.text);
    assert.equal(bdaProgress.body.emails_sent, 1);

    const mgrProgress = await f.admin('get', '/me/daily-progress');
    assert.equal(mgrProgress.status, 200, mgrProgress.text);
    assert.equal(mgrProgress.body.emails_sent, 0);
  } finally {
    f.dispose();
  }
});

test('5. capacity sums own active unpaused non-failing mailboxes at effective caps, excludes shared, computes shortfall', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const bda = await f.createUser('Asma', 'asma-cap', 'researcher', [f.project.id]);
    const otherBda = await f.createUser('Tariq', 'tariq-cap', 'researcher', [f.project.id]);

    // Two ready owned mailboxes at daily_cap=25 -> capacity 50 vs target 55 => shortfall 5.
    const m1 = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma1@sender.example',
      daily_cap: 25,
    });
    assert.equal(m1.status, 201, m1.text);
    const m2 = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma2@sender.example',
      daily_cap: 25,
    });
    assert.equal(m2.status, 201, m2.text);

    // Shared mailbox (owner_id: null) -> must count for nobody.
    const shared = await f.addMailbox(f.project.id, {
      owner_id: null,
      from_email: 'shared@sender.example',
      daily_cap: 30,
    });
    assert.equal(shared.status, 201, shared.text);

    // Other BDA's mailbox -> must not count for Asma.
    const otherMb = await f.addMailbox(f.project.id, {
      owner_id: otherBda.id,
      from_email: 'tariq1@sender.example',
      daily_cap: 25,
    });
    assert.equal(otherMb.status, 201, otherMb.text);

    // Inactive owned mailbox -> excluded from capacity and ready/paused.
    const inactive = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma-off@sender.example',
      daily_cap: 25,
      active: false,
    });
    assert.equal(inactive.status, 201, inactive.text);

    // Paused owned mailbox -> increments mailboxes_paused, excluded from capacity.
    const paused = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma-paused@sender.example',
      daily_cap: 25,
    });
    assert.equal(paused.status, 201, paused.text);
    f.db
      .prepare("UPDATE mailboxes SET paused_at=?, pause_reason='MANUAL' WHERE id=?")
      .run(new Date(WEDNESDAY_NOON_DUBAI).toISOString(), paused.body.id);

    // DNS-failing owned mailbox -> excluded from capacity and ready.
    const badDns = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma-dns@sender.example',
      daily_cap: 25,
    });
    assert.equal(badDns.status, 201, badDns.text);
    f.db.prepare("UPDATE mailboxes SET spf_status='fail' WHERE id=?").run(badDns.body.id);

    const beforeWarm = await bda.call('get', '/me/daily-progress');
    assert.equal(beforeWarm.status, 200, beforeWarm.text);
    assert.equal(beforeWarm.body.capacity, 50);
    assert.equal(beforeWarm.body.mailboxes_ready, 2);
    assert.equal(beforeWarm.body.mailboxes_paused, 1);
    assert.equal(beforeWarm.body.shortfall, 5);

    // Add a warming owned mailbox started today (day 1 = week 1 ramp cap = 10, not daily_cap 25).
    const warming = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'asma-warm@sender.example',
      daily_cap: 25,
      warmup_started_on: '2026-06-17',
    });
    assert.equal(warming.status, 201, warming.text);

    const afterWarm = await bda.call('get', '/me/daily-progress');
    assert.equal(afterWarm.status, 200, afterWarm.text);
    assert.equal(afterWarm.body.capacity, 60);
    assert.equal(afterWarm.body.mailboxes_ready, 3);
    assert.equal(afterWarm.body.mailboxes_paused, 1);
    assert.equal(afterWarm.body.shortfall, 0);

    // Verify shared mailbox did not count for otherBda either (only their own 25).
    const otherRes = await otherBda.call('get', '/me/daily-progress');
    assert.equal(otherRes.status, 200, otherRes.text);
    assert.equal(otherRes.body.capacity, 25);
    assert.equal(otherRes.body.mailboxes_ready, 1);
    assert.equal(otherRes.body.shortfall, 30);
  } finally {
    f.dispose();
  }
});

test('6. access control: /me/daily-progress and /admin/daily-progress roles and removed accounts', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const bdaActive = await f.createUser('Active BDA', 'bda-active', 'researcher', [f.project.id]);
    const bdaRemoved = await f.createUser('Removed BDA', 'bda-removed', 'researcher', [f.project.id]);
    const bdaRevoked = await f.createUser('Revoked BDA', 'bda-revoked', 'researcher', [f.project.id]);
    const sales = await f.createUser('Sales Rep', 'sales-rep', 'sales', [f.project.id]);

    // Remove bdaRemoved and revoke bdaRevoked.
    f.db
      .prepare('UPDATE accounts SET active=0, removed_at=? WHERE id=?')
      .run(new Date(WEDNESDAY_NOON_DUBAI).toISOString(), bdaRemoved.id);
    f.db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(bdaRevoked.id);

    // /me/daily-progress: researcher 200, admin 200, sales 403.
    assert.equal((await bdaActive.call('get', '/me/daily-progress')).status, 200);
    assert.equal((await f.admin('get', '/me/daily-progress')).status, 200);
    assert.equal((await sales.call('get', '/me/daily-progress')).status, 403);

    // /admin/daily-progress: researcher 403, sales 403, admin 200 with active researchers only.
    assert.equal((await bdaActive.call('get', '/admin/daily-progress')).status, 403);
    assert.equal((await sales.call('get', '/admin/daily-progress')).status, 403);

    const adminRes = await f.admin('get', '/admin/daily-progress');
    assert.equal(adminRes.status, 200, adminRes.text);
    assert.equal(adminRes.body.date, '2026-06-17');
    assert.equal(adminRes.body.timezone, 'Asia/Dubai');
    assert.equal(adminRes.body.target, 55);
    assert.deepEqual(adminRes.body.range, { min: 50, max: 60 });
    const ids = adminRes.body.rows.map((r: { account_id: number }) => r.account_id);
    assert.deepEqual(ids, [bdaActive.id]);
  } finally {
    f.dispose();
  }
});

test('7. changing target via PUT /api/settings/sending reflects at once; invalid target/range 400; stale revision 409', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    const bda = await f.createUser('Layla', 'layla-set', 'researcher', [f.project.id]);
    const initial = readSendingPolicy(f.db);
    assert.equal(initial.email_target, 55);
    assert.deepEqual(initial.email_range, { min: 50, max: 60 });

    // email_target: 5 (below 10) -> 400.
    const tooLow = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_target: 5,
    });
    assert.equal(tooLow.status, 400);

    // email_target: 201 (above 200) -> 400.
    const tooHigh = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_target: 201,
    });
    assert.equal(tooHigh.status, 400);

    // Range that excludes the target (target 55 not in 60..70) -> 400.
    const badRange = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_range: { min: 60, max: 70 },
    });
    assert.equal(badRange.status, 400);

    // Target outside existing range (70 not in 50..60) -> 400.
    const outsideRange = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_target: 70,
    });
    assert.equal(outsideRange.status, 400);

    // Valid update: change target to 60 (inside default 50..60).
    const updated = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_target: 60,
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.email_target, 60);
    assert.deepEqual(updated.body.email_range, { min: 50, max: 60 });

    // Stale revision -> 409.
    const stale = await f.admin('put', '/settings/sending', {
      revision: initial.revision,
      email_target: 55,
    });
    assert.equal(stale.status, 409);

    // Reflected immediately on both daily-progress endpoints.
    const me = await bda.call('get', '/me/daily-progress');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.target, 60);
    assert.equal(me.body.shortfall, 60);

    const all = await f.admin('get', '/admin/daily-progress');
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.target, 60);

    // Audit log records the change.
    const auditRow = f.db
      .prepare("SELECT detail FROM audit_events WHERE action='settings.sending_updated' ORDER BY id DESC LIMIT 1")
      .get() as { detail: string } | undefined;
    assert.ok(auditRow?.detail.includes('email_target=60'), auditRow?.detail);
  } finally {
    f.dispose();
  }
});

test('8. all-BDA daily progress query is one grouped statement with no per-person loop', async () => {
  const f = await createFixture({ nowMs: WEDNESDAY_NOON_DUBAI });
  try {
    await f.createUser('BDA One', 'bda-one', 'researcher', [f.project.id]);
    await f.createUser('BDA Two', 'bda-two', 'researcher', [f.project.id]);

    function countStatements(): { total: number; messageQueries: number } {
      const origPrepare = f.db.prepare.bind(f.db);
      let total = 0;
      let messageQueries = 0;
      (f.db as unknown as { prepare: typeof origPrepare }).prepare = ((sql: string) => {
        total += 1;
        if (/email_messages/i.test(sql)) messageQueries += 1;
        return origPrepare(sql);
      }) as typeof origPrepare;
      try {
        adminDailyProgress(f.db, WEDNESDAY_NOON_DUBAI);
      } finally {
        (f.db as unknown as { prepare: typeof origPrepare }).prepare = origPrepare;
      }
      return { total, messageQueries };
    }

    const withTwo = countStatements();
    assert.equal(withTwo.messageQueries, 1);

    // Add 6 more BDAs: statement counts must stay identical (O(1), no per-person loop).
    for (let i = 3; i <= 8; i++) {
      await f.createUser(`BDA ${i}`, `bda-${i}`, 'researcher', [f.project.id]);
    }
    const withEight = countStatements();
    assert.equal(withEight.messageQueries, 1);
    assert.equal(withEight.total, withTwo.total);
  } finally {
    f.dispose();
  }
});

test('9. weekends show no target (uses sales working hours days)', async () => {
  const f = await createFixture({ nowMs: SATURDAY_NOON_DUBAI });
  try {
    const bda = await f.createUser('Weekend BDA', 'bda-wknd', 'researcher', [f.project.id]);
    const mb = await f.addMailbox(f.project.id, {
      owner_id: bda.id,
      from_email: 'wknd@sender.example',
      daily_cap: 25,
    });
    assert.equal(mb.status, 201, mb.text);
    const lead = await f.addLead(f.project.id, 'Saturday Lead', 'sat@client.example');
    f.insertMessage({
      leadId: lead.id,
      sentByAccountId: bda.id,
      createdBy: bda.name,
      createdAt: new Date(SATURDAY_NOON_DUBAI).toISOString(),
    });

    const me = await bda.call('get', '/me/daily-progress');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.date, '2026-06-20');
    assert.equal(me.body.working_day, false);
    assert.equal(me.body.target, null);
    assert.equal(me.body.range, null);
    assert.equal(me.body.state, null);
    assert.equal(me.body.shortfall, 0);
    assert.equal(me.body.emails_sent, 1);
    assert.equal(me.body.capacity, 25);
    assert.equal(me.body.mailboxes_ready, 1);

    const all = await f.admin('get', '/admin/daily-progress');
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.working_day, false);
    assert.equal(all.body.target, null);
    assert.equal(all.body.range, null);
    assert.equal(all.body.rows[0].shortfall, 0);
    assert.equal(all.body.rows[0].emails_sent, 1);

    // If working hours are updated to include Saturday (6), target applies immediately.
    const wh = await f.admin('put', '/settings/working-hours', {
      time_zone: 'Asia/Dubai',
      days: [1, 2, 3, 4, 5, 6],
      start: '09:00',
      end: '18:00',
      answer_within_minutes: 120,
    });
    assert.equal(wh.status, 200, wh.text);

    const meWorking = await bda.call('get', '/me/daily-progress');
    assert.equal(meWorking.status, 200, meWorking.text);
    assert.equal(meWorking.body.working_day, true);
    assert.equal(meWorking.body.target, 55);
    assert.deepEqual(meWorking.body.range, { min: 50, max: 60 });
    assert.equal(meWorking.body.state, 'behind');
    assert.equal(meWorking.body.shortfall, 30);
  } finally {
    f.dispose();
  }
});
