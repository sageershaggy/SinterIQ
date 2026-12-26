import { approvedDelivery, readyForMail } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import {
  DEFAULT_SENDING_POLICY,
  effectiveCap,
  readSendingPolicy,
  sentToday,
  warmupState,
} from '../server/sending-policy';
import { pickMailbox } from '../server/mailbox-pick';
import type { Send, SmtpConfig } from '../server/email';
import type { Brand } from '../shared/brands';
import type { MailboxPublic } from '../shared/mailbox';
import type { SendingPolicy } from '../shared/sending-policy';
import type { Lead, Project } from '../shared/types';

function tempDir(prefix = 'innovista-sending-policy-') {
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
     VALUES (?,?,'NEW','QUALIFIED',1,'Admin QA',?,'person','')`,
  ).run(projectId, leadId, new Date().toISOString());
}

async function createFixture(options?: { clock?: () => number; sendMail?: Send }) {
  const dir = tempDir();
  const sentMessages: Parameters<Send>[1][] = [];
  const sentConfigs: SmtpConfig[] = [];
  const instance = createApp({
    dataDir: dir,
    origin: 'https://mail.example.com',
    clock: options?.clock,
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
    return { id: login.body.user.id as number, call };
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

  const projRes = await admin('post', '/projects', { name: 'Policy Project' });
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
    return lead;
  }

  async function addMailbox(
    projectId: number,
    overrides: Record<string, unknown> = {},
  ) {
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

  function insertDelivery(
    mailboxId: number,
    status: 'SENDING' | 'SENT' | 'FAILED' | 'UNKNOWN' | 'BLOCKED',
    startedAtMs: number,
    keySuffix: string,
  ) {
    instance.db
      .prepare(
        `INSERT INTO email_deliveries
          (delivery_key,project_id,lead_id,recipient,status,started_at,mailbox_id)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        `seed:${mailboxId}:${keySuffix}`,
        project.id,
        1,
        `seed-${keySuffix}@customer.example`,
        status,
        startedAtMs,
        mailboxId,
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
    insertDelivery,
    sentMessages,
    sentConfigs,
    dispose() {
      instance.db.close();
      disposeDir(dir);
    },
  };
}

test('1. effectiveCap: week ramp by day, never above daily_cap, future date answers 0 and is rejected with 400 on save', async () => {
  const policy: SendingPolicy = { ...DEFAULT_SENDING_POLICY };
  // Today in Asia/Dubai: 2026-12-13 (10:00 Dubai = 06:00Z)
  const day1 = Date.parse('2026-12-13T06:00:00Z');
  const day7 = Date.parse('2026-12-19T06:00:00Z');
  const day8 = Date.parse('2026-12-20T06:00:00Z');
  const day15 = Date.parse('2026-12-27T06:00:00Z');
  const day21 = Date.parse('2027-01-02T06:00:00Z');
  const day22 = Date.parse('2027-01-03T06:00:00Z');

  // Warm date today -> week-1 cap (10)
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day1), 10);
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day7), 10);
  // Day 8 -> week-2 cap (15)
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day8), 15);
  // Day 15 -> week-3 cap (20)
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day15), 20);
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day21), 20);
  // Day 22 and '' -> daily_cap (30)
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '2026-12-13' }, policy, day22), 30);
  assert.equal(effectiveCap({ daily_cap: 30, warmup_started_on: '' }, policy, day1), 30);

  // Cap is never above daily_cap (e.g. daily_cap=12 during week 2 where ramp=15)
  assert.equal(effectiveCap({ daily_cap: 12, warmup_started_on: '2026-12-13' }, policy, day8), 12);
  assert.equal(effectiveCap({ daily_cap: 12, warmup_started_on: '2026-12-13' }, policy, day15), 12);

  // Future warmup_started_on answers 0
  assert.equal(effectiveCap({ daily_cap: 25, warmup_started_on: '2026-12-14' }, policy, day1), 0);

  // Warmup state labels
  const day9 = Date.parse('2026-12-21T06:00:00Z');
  assert.deepEqual(warmupState('2026-12-13', policy, day9), {
    state: 'warming',
    day: 9,
    of: 21,
    label: 'Warming, day 9 of 21',
  });
  assert.deepEqual(warmupState('', policy, day1), {
    state: 'ready',
    day: null,
    of: 21,
    label: 'Ready',
  });
  assert.deepEqual(warmupState('2026-12-13', policy, day22), {
    state: 'ready',
    day: null,
    of: 21,
    label: 'Ready',
  });

  // Future warmup_started_on is rejected with 400 on PUT and POST
  const f = await createFixture({ clock: () => day1 });
  try {
    const badCreate = await f.addMailbox(f.project.id, {
      from_email: 'future@sender.example',
      warmup_started_on: '2026-12-14',
    });
    assert.equal(badCreate.status, 400, badCreate.text);

    const created = await f.addMailbox(f.project.id, {
      from_email: 'ok@sender.example',
      daily_cap: 30,
      warmup_started_on: '2026-12-13',
    });
    assert.equal(created.status, 201, created.text);
    const mb = created.body as MailboxPublic;
    assert.equal(mb.daily_cap, 30);
    assert.equal(mb.effective_cap, 10);
    assert.equal(mb.sent_today, 0);
    assert.equal(mb.warmup.state, 'warming');
    assert.equal(mb.warmup.day, 1);
    assert.equal(mb.warmup.of, 21);
    assert.equal(mb.warmup.label, 'Warming, day 1 of 21');

    const badUpdate = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: mb.revision,
      warmup_started_on: '2026-12-14',
    });
    assert.equal(badUpdate.status, 400, badUpdate.text);

    // Setting warmup_started_on to null marks it already warm
    const warmed = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: mb.revision,
      warmup_started_on: null,
    });
    assert.equal(warmed.status, 200, warmed.text);
    assert.equal((warmed.body as MailboxPublic).effective_cap, 30);
    assert.equal((warmed.body as MailboxPublic).warmup.state, 'ready');
    assert.equal((warmed.body as MailboxPublic).warmup.label, 'Ready');
  } finally {
    f.dispose();
  }
});

test('2. day boundary: Asia/Dubai 23:30 vs 00:30 counts on separate days regardless of TZ=UTC, and changing timezone updates immediately', async () => {
  const prevTz = process.env.TZ;
  process.env.TZ = 'UTC';
  const f = await createFixture();
  try {
    const created = await f.addMailbox(f.project.id, { from_email: 'tz@sender.example' });
    assert.equal(created.status, 201, created.text);
    const mb = created.body as MailboxPublic;

    // 2026-12-13 23:30 Dubai = 2026-12-13T19:30:00Z
    const beforeMidnightDubai = Date.parse('2026-12-13T19:30:00Z');
    // 2026-12-14 00:30 Dubai = 2026-12-13T20:30:00Z
    const afterMidnightDubai = Date.parse('2026-12-13T20:30:00Z');

    f.insertDelivery(mb.id, 'SENT', beforeMidnightDubai, 'd1');
    f.insertDelivery(mb.id, 'SENT', afterMidnightDubai, 'd2');

    // In Asia/Dubai, they fall on different days (1 each)
    assert.equal(sentToday(f.db, mb.id, beforeMidnightDubai, 'Asia/Dubai'), 1);
    assert.equal(sentToday(f.db, mb.id, afterMidnightDubai, 'Asia/Dubai'), 1);

    // Changing workspace timezone to UTC puts both 19:30Z and 20:30Z on the same UTC day without restart
    const policy = readSendingPolicy(f.db);
    const upd = await f.admin('put', '/settings/sending', {
      revision: policy.revision,
      timezone: 'UTC',
    });
    assert.equal(upd.status, 200, upd.text);
    const updatedPolicy = readSendingPolicy(f.db);
    assert.equal(updatedPolicy.timezone, 'UTC');
    assert.equal(sentToday(f.db, mb.id, beforeMidnightDubai, updatedPolicy.timezone), 2);
    assert.equal(sentToday(f.db, mb.id, afterMidnightDubai, updatedPolicy.timezone), 2);
  } finally {
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
    f.dispose();
  }
});

test('3. sentToday counts SENDING, SENT, UNKNOWN and ignores FAILED and BLOCKED', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({ clock: () => nowMs });
  try {
    const created = await f.addMailbox(f.project.id, { from_email: 'count@sender.example' });
    assert.equal(created.status, 201, created.text);
    const mb = created.body as MailboxPublic;

    f.insertDelivery(mb.id, 'SENDING', nowMs - 5000, 's1');
    f.insertDelivery(mb.id, 'SENT', nowMs - 4000, 's2');
    f.insertDelivery(mb.id, 'UNKNOWN', nowMs - 3000, 's3');
    f.insertDelivery(mb.id, 'FAILED', nowMs - 2000, 's4');
    f.insertDelivery(mb.id, 'BLOCKED', nowMs - 1000, 's5');

    assert.equal(sentToday(f.db, mb.id, nowMs, 'Asia/Dubai'), 3);

    // Verify GET /mailboxes reports the same sent_today
    const list = await f.admin('get', '/mailboxes');
    assert.equal(list.status, 200, list.text);
    const item = (list.body.items as MailboxPublic[]).find((m) => m.id === mb.id)!;
    assert.equal(item.sent_today, 3);
  } finally {
    f.dispose();
  }
});

test('4. pickMailbox skips a mailbox at its cap, picks lowest sent/cap, breaks ties by id, and reply ignores cap', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({ clock: () => nowMs });
  try {
    const bda = await f.createUser('BDA Rotate', 'bda-rot', 'researcher', [f.project.id]);
    const brandId = f.brands[0].id;

    // mb1: cap 10, mb2: cap 20, mb3: cap 20 (all owned by bda)
    const mb1 = (
      await f.addMailbox(f.project.id, {
        brand_id: brandId,
        owner_id: bda.id,
        from_email: 'mb1@sender.example',
        daily_cap: 10,
      })
    ).body as MailboxPublic;
    const mb2 = (
      await f.addMailbox(f.project.id, {
        brand_id: brandId,
        owner_id: bda.id,
        from_email: 'mb2@sender.example',
        daily_cap: 20,
      })
    ).body as MailboxPublic;
    const mb3 = (
      await f.addMailbox(f.project.id, {
        brand_id: brandId,
        owner_id: bda.id,
        from_email: 'mb3@sender.example',
        daily_cap: 20,
      })
    ).body as MailboxPublic;
    assert.ok(mb1.id < mb2.id && mb2.id < mb3.id);

    // All at 0 sent -> tie broken by id -> mb1
    assert.equal(
      pickMailbox(f.db, f.secrets, {
        projectId: f.project.id,
        brandId,
        accountId: bda.id,
        accountRole: 'researcher',
        kind: 'outreach',
        nowMs,
      }).mailbox_id,
      mb1.id,
    );

    // Put mb1 at 5/10 (0.50), mb2 at 8/20 (0.40), mb3 at 10/20 (0.50) -> lowest ratio is mb2 (0.40)
    for (let i = 0; i < 5; i++) f.insertDelivery(mb1.id, 'SENT', nowMs - i * 1000, `m1-${i}`);
    for (let i = 0; i < 8; i++) f.insertDelivery(mb2.id, 'SENT', nowMs - i * 1000, `m2-${i}`);
    for (let i = 0; i < 10; i++) f.insertDelivery(mb3.id, 'SENT', nowMs - i * 1000, `m3-${i}`);

    assert.equal(
      pickMailbox(f.db, f.secrets, {
        projectId: f.project.id,
        brandId,
        accountId: bda.id,
        accountRole: 'researcher',
        kind: 'outreach',
        nowMs,
      }).mailbox_id,
      mb2.id,
    );

    // Bring mb2 to 10/20 (0.50) -> tie at 0.50 across mb1, mb2, mb3 -> lowest id wins (mb1)
    f.insertDelivery(mb2.id, 'SENT', nowMs - 20_000, 'm2-extra1');
    f.insertDelivery(mb2.id, 'SENT', nowMs - 21_000, 'm2-extra2');
    assert.equal(
      pickMailbox(f.db, f.secrets, {
        projectId: f.project.id,
        brandId,
        accountId: bda.id,
        accountRole: 'researcher',
        kind: 'outreach',
        nowMs,
      }).mailbox_id,
      mb1.id,
    );

    // Fill mb1 to cap (10/10) -> mb1 skipped, mb2 and mb3 tied at 10/20 -> mb2 wins
    for (let i = 5; i < 10; i++) f.insertDelivery(mb1.id, 'SENT', nowMs - i * 1000, `m1-${i}`);
    assert.equal(
      pickMailbox(f.db, f.secrets, {
        projectId: f.project.id,
        brandId,
        accountId: bda.id,
        accountRole: 'researcher',
        kind: 'outreach',
        nowMs,
      }).mailbox_id,
      mb2.id,
    );

    // Fill mb2 and mb3 to cap (20/20 each) -> outreach throws 409, reply ignores cap (unpinned and pinned)
    for (let i = 10; i < 20; i++) {
      f.insertDelivery(mb2.id, 'SENT', nowMs - i * 1000, `m2-${i}`);
      f.insertDelivery(mb3.id, 'SENT', nowMs - i * 1000, `m3-${i}`);
    }
    assert.throws(
      () =>
        pickMailbox(f.db, f.secrets, {
          projectId: f.project.id,
          brandId,
          accountId: bda.id,
          accountRole: 'researcher',
          kind: 'outreach',
          nowMs,
        }),
      (err: { status?: number; message?: string }) =>
        err.status === 409 &&
        err.message ===
          `All ${f.brands[0].name} mailboxes reached today's limit. They reset at midnight (Dubai time).`,
    );

    const unpinnedReply = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId,
      accountId: bda.id,
      accountRole: 'researcher',
      kind: 'reply',
      nowMs,
    });
    assert.equal(unpinnedReply.mailbox_id, mb1.id);

    const pinnedReply = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId,
      accountId: bda.id,
      accountRole: 'researcher',
      kind: 'reply',
      pinnedMailboxId: mb3.id,
      nowMs,
    });
    assert.equal(pinnedReply.mailbox_id, mb3.id);
  } finally {
    f.dispose();
  }
});

test('5. all mailboxes at cap -> composer send answers 409 with day-limit text and writes nothing to email_deliveries', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  const f = await createFixture({ clock: () => nowMs });
  try {
    const mb = (
      await f.addMailbox(f.project.id, {
        brand_id: f.brands[0].id,
        from_email: 'full@sender.example',
        daily_cap: 10,
      })
    ).body as MailboxPublic;
    for (let i = 0; i < 10; i++) f.insertDelivery(mb.id, 'SENT', nowMs - i * 1000, `full-${i}`);

    const lead = await f.addLead(f.project.id, 'Capped Co', 'buyer@capped.example');

    // Draft endpoint also reports mailbox: null and mailbox_error with the 409 text
    const draft = await f.admin('get', `/projects/${f.project.id}/leads/${lead.id}/email/draft`);
    assert.equal(draft.status, 200, draft.text);
    assert.equal(draft.body.mailbox, null);
    assert.equal(
      draft.body.mailbox_error,
      `All ${f.brands[0].name} mailboxes reached today's limit. They reset at midnight (Dubai time).`,
    );

    const beforeCount = (
      f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }
    ).n;
    const send = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: 'buyer@capped.example',
      subject: 'Hello Capped Co',
      body: 'Hello team at Capped Co, would a brief conversation make sense?',
    });
    assert.equal(send.status, 409, send.text);
    assert.equal(
      send.body.error,
      `All ${f.brands[0].name} mailboxes reached today's limit. They reset at midnight (Dubai time).`,
    );
    const afterCount = (
      f.db.prepare('SELECT COUNT(*) n FROM email_deliveries').get() as { n: number }
    ).n;
    assert.equal(afterCount, beforeCount);
    assert.equal(f.sentMessages.length, 0);
  } finally {
    f.dispose();
  }
});

test('6. race: reserving the last slot then calling outreach.send again for the same mailbox answers 409, while reply still sends', async () => {
  const nowMs = Date.parse('2026-12-13T10:00:00Z');
  let enteredFirst!: () => void;
  let releaseFirst!: () => void;
  const firstInFlight = new Promise<void>((resolve) => {
    enteredFirst = resolve;
  });
  const allowFirstToFinish = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;

  const f = await createFixture({
    clock: () => nowMs,
    sendMail: async (_config, message) => {
      calls++;
      if (calls === 1) {
        enteredFirst();
        await allowFirstToFinish;
      }
      message.beforeSend?.();
    },
  });
  try {
    const mb = (
      await f.addMailbox(f.project.id, {
        brand_id: f.brands[0].id,
        from_email: 'race@sender.example',
        daily_cap: 10,
      })
    ).body as MailboxPublic;
    // Pre-fill 9 of 10 slots
    for (let i = 0; i < 9; i++) f.insertDelivery(mb.id, 'SENT', nowMs - (i + 1) * 1000, `r-${i}`);

    const lead1 = await f.addLead(f.project.id, 'Race One', 'one@race.example');
    const lead2 = await f.addLead(f.project.id, 'Race Two', 'two@race.example');
    const picked = pickMailbox(f.db, f.secrets, {
      projectId: f.project.id,
      brandId: f.brands[0].id,
      accountId: f.adminId,
      accountRole: 'admin',
      kind: 'outreach',
      nowMs,
    });

    readyForMail(f.db, f.project.id, lead1.id);
    readyForMail(f.db, f.project.id, lead2.id);
    const approved = (mail: Parameters<typeof f.outreach.send>[0]) =>
      f.outreach.send(approvedDelivery(f.db, mail));

    // First send reserves the 10th (last) slot and pauses during SMTP delivery
    const firstSend = approved({
      projectId: f.project.id,
      leadId: lead1.id,
      actor: 'Manager QA',
      sentByAccountId: f.adminId,
      kind: 'outreach',
      config: picked.config,
      to: 'one@race.example',
      subject: 'Race slot 10',
      text: 'Hello Race One, this reserves the final slot for today.',
      html: '<p>Hello Race One</p>',
      nowMs,
    });
    await firstInFlight;

    // Second concurrent outreach.send for the SAME mailbox must be refused with 409
    await assert.rejects(
      () =>
        approved({
          projectId: f.project.id,
          leadId: lead2.id,
          actor: 'Manager QA',
          sentByAccountId: f.adminId,
          kind: 'outreach',
          config: picked.config,
          to: 'two@race.example',
          subject: 'Race slot 11',
          text: 'Hello Race Two, this should hit the cap.',
          html: '<p>Hello Race Two</p>',
          nowMs,
        }),
      (err: { status?: number; message?: string }) =>
        err.status === 409 && err.message === "This mailbox reached today's limit (10).",
    );

    // Reply on the same full mailbox is NOT refused by the cap
    const lead3 = await f.addLead(f.project.id, 'Reply Co', 'three@race.example');
    const incoming = f.db.prepare(`INSERT INTO incoming_messages
      (project_id,lead_id,account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,created_at)
      VALUES(?,?,'test','1',1,'<reply@race.example>','[]','three@race.example','Buyer','race@sender.example','Inquiry','Details?',?,?)`)
      .run(f.project.id, lead3.id, new Date(nowMs).toISOString(), new Date(nowMs).toISOString());
    const replyId = await approved({
      replyId: Number(incoming.lastInsertRowid),
      projectId: f.project.id,
      leadId: lead3.id,
      actor: 'Manager QA',
      sentByAccountId: f.adminId,
      kind: 'reply',
      config: picked.config,
      to: 'three@race.example',
      subject: 'Re: Inquiry',
      text: 'Thanks for replying, happy to send over details today.',
      html: '<p>Thanks for replying</p>',
      nowMs,
    });
    assert.ok(replyId > 0);

    releaseFirst();
    await firstSend;
    // 9 pre-filled + 1 first outreach + 1 reply = 11 (and 0 for the refused second outreach)
    assert.equal(sentToday(f.db, mb.id, nowMs, 'Asia/Dubai'), 11);
  } finally {
    releaseFirst();
    f.dispose();
  }
});

test('9. GET/PUT /api/settings/sending: any role reads, researcher/sales 403 on PUT, bad timezone/offset/ramp 400, stale revision 409, valid change audited', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('BDA User', 'bda-pol', 'researcher', [f.project.id]);
    const sales = await f.createUser('Sales User', 'sales-pol', 'sales', [f.project.id]);

    // Every signed-in role can read GET /api/settings/sending
    for (const caller of [f.admin, bda.call, sales.call]) {
      const res = await caller('get', '/settings/sending');
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.timezone, 'Asia/Dubai');
      assert.equal(res.body.warmup_days, 21);
      assert.equal(res.body.default_daily_cap, 25);
      assert.equal(res.body.revision, 1);
      assert.deepEqual(res.body.warmup_ramp, [
        { week: 1, cap: 10 },
        { week: 2, cap: 15 },
        { week: 3, cap: 20 },
      ]);
    }

    // Researcher and Sales get 403 on PUT
    assert.equal(
      (await bda.call('put', '/settings/sending', { revision: 1, timezone: 'UTC' })).status,
      403,
    );
    assert.equal(
      (await sales.call('put', '/settings/sending', { revision: 1, timezone: 'UTC' })).status,
      403,
    );

    // Invalid timezone Mars/Base -> 400
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: 1, timezone: 'Mars/Base' })).status,
      400,
    );

    // Offset +240 and 240 -> 400 (must be IANA name)
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: 1, timezone: '+240' })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', '/settings/sending', { revision: 1, timezone: '240' })).status,
      400,
    );

    // Ramp not ascending -> 400
    assert.equal(
      (
        await f.admin('put', '/settings/sending', {
          revision: 1,
          warmup_ramp: [
            { week: 1, cap: 20 },
            { week: 2, cap: 15 },
            { week: 3, cap: 25 },
          ],
        })
      ).status,
      400,
    );

    // Ramp cap outside 1..50 -> 400
    assert.equal(
      (
        await f.admin('put', '/settings/sending', {
          revision: 1,
          warmup_ramp: [{ week: 1, cap: 0 }],
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.admin('put', '/settings/sending', {
          revision: 1,
          warmup_ramp: [{ week: 1, cap: 51 }],
        })
      ).status,
      400,
    );

    // Valid update succeeds, bumps revision, and is audited
    const saved = await f.admin('put', '/settings/sending', {
      revision: 1,
      timezone: 'Europe/London',
      warmup_days: 28,
      warmup_ramp: [
        { week: 1, cap: 8 },
        { week: 2, cap: 14 },
        { week: 3, cap: 20 },
        { week: 4, cap: 25 },
      ],
      default_daily_cap: 30,
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(saved.body.revision, 2);
    assert.equal(saved.body.timezone, 'Europe/London');
    assert.equal(saved.body.warmup_days, 28);
    assert.equal(saved.body.default_daily_cap, 30);

    // Stale revision 1 -> 409
    const stale = await f.admin('put', '/settings/sending', {
      revision: 1,
      timezone: 'Asia/Dubai',
    });
    assert.equal(stale.status, 409, stale.text);

    // Audit row written with project_id IS NULL and action 'settings.sending_updated'
    const auditRow = f.db
      .prepare(
        "SELECT project_id, actor, action, detail FROM audit_events WHERE action='settings.sending_updated' ORDER BY id DESC LIMIT 1",
      )
      .get() as
      | { project_id: number | null; actor: string; action: string; detail: string }
      | undefined;
    assert.ok(auditRow, 'Expected settings.sending_updated audit entry');
    assert.equal(auditRow.project_id, null);
    assert.equal(auditRow.actor, 'Manager QA');
  } finally {
    f.dispose();
  }
});

test('10. daily_cap 9 and 51 answer 400 on POST and PUT', async () => {
  const f = await createFixture();
  try {
    assert.equal(
      (await f.addMailbox(f.project.id, { from_email: 'low@sender.example', daily_cap: 9 })).status,
      400,
    );
    assert.equal(
      (await f.addMailbox(f.project.id, { from_email: 'high@sender.example', daily_cap: 51 }))
        .status,
      400,
    );

    const created = await f.addMailbox(f.project.id, {
      from_email: 'valid@sender.example',
      daily_cap: 25,
    });
    assert.equal(created.status, 201, created.text);
    const mb = created.body as MailboxPublic;

    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
          revision: mb.revision,
          daily_cap: 9,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
          revision: mb.revision,
          daily_cap: 51,
        })
      ).status,
      400,
    );

    // Boundary values 10 and 50 are accepted
    const minOk = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: mb.revision,
      daily_cap: 10,
    });
    assert.equal(minOk.status, 200, minOk.text);
    assert.equal((minOk.body as MailboxPublic).daily_cap, 10);

    const maxOk = await f.admin('put', `/projects/${f.project.id}/mailboxes/${mb.id}`, {
      revision: (minOk.body as MailboxPublic).revision,
      daily_cap: 50,
    });
    assert.equal(maxOk.status, 200, maxOk.text);
    assert.equal((maxOk.body as MailboxPublic).daily_cap, 50);
  } finally {
    f.dispose();
  }
});
