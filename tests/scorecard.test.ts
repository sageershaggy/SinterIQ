import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { readImtLists, saveImtLists } from '../server/workspace-lists';
import { createApp } from '../server/app';
import { openDatabase, type DB } from '../server/database';
import { installScorecardSchema } from '../server/scorecard-schema';
import { explainScorecardPlans } from '../server/scorecard';
import { STAGES_LIVE_AT_META_KEY } from '../server/stage-migration';
import type { Generate } from '../server/ai';
import {
  DEFAULT_SCORECARD_TARGETS,
  type ScorecardBy,
  type ScorecardCounts,
  type ScorecardResponse,
  type ScorecardTargets,
} from '../shared/scorecard';
import {
  ScorecardStrip,
  ScorecardTable,
  ScorecardTodayLineView,
  scorecardQueryUrl,
} from '../src/ScorecardView';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-scorecard-admin-2026';
const bdaPassword = 'Disposable-scorecard-bda-2026';
const salesPassword = 'Disposable-scorecard-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host?: string): Caller {
  return (method, url, body) => {
    let req = agent[method]('/api' + url)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    if (host) req = req.set('Host', host);
    return body === undefined ? req : req.send(body);
  };
}

function tempDir(prefix = 'innovista-scorecard-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture() {
  const dir = tempDir();
  const origin = 'https://scorecard.example.com';
  const host = new URL(origin).host;
  const instance = createApp({ dataDir: dir, origin, generate: noAi });
  const { app, db } = instance;

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(
    name: string,
    username: string,
    password: string,
    role: 'researcher' | 'sales',
  ) {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA Member', 'bda-member', bdaPassword, 'researcher');
  const outsiderBda = await createUser('BDA Outsider', 'bda-outsider', bdaPassword, 'researcher');
  const sales = await createUser('Sales Member', 'sales-member', salesPassword, 'sales');
  const outsiderSales = await createUser('Sales Outsider', 'sales-outsider', salesPassword, 'sales');

  const p1Res = await admin('post', '/projects', { name: 'Project One', description: 'One' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const projectId = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', { name: 'Project Two', description: 'Two' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const otherProjectId = p2Res.body.id as number;

  for (const member of [bda, sales]) {
    const assign = await admin('put', `/users/${member.id}/projects`, { project_ids: [projectId] });
    assert.equal(assign.status, 200, assign.text);
  }

  // Two active brands (default brand + a second brand).
  const brandsRes = await admin('get', '/brands');
  assert.equal(brandsRes.status, 200, brandsRes.text);
  const brand1Id = brandsRes.body[0].id as number;
  const brand1Name = brandsRes.body[0].name as string;

  const b2Res = await admin('post', '/brands', {
    name: 'Apex Advisory',
    services: ['CRM Audit'],
    colour: '#1d4ed8',
  });
  assert.equal(b2Res.status, 201, b2Res.text);
  const brand2Id = b2Res.body.id as number;
  const brand2Name = b2Res.body.name as string;

  return {
    dir,
    host,
    app,
    db,
    adminId,
    admin,
    bda,
    outsiderBda,
    sales,
    outsiderSales,
    projectId,
    otherProjectId,
    brand1Id,
    brand1Name,
    brand2Id,
    brand2Name,
  };
}

let seq = 0;

function insertLead(
  db: DB,
  projectId: number,
  opts: {
    name?: string;
    lane?: string | null;
    channel?: string | null;
    brandId?: number | null;
    archivedAt?: string | null;
    email?: string;
    notes?: string;
  } = {},
): number {
  seq++;
  const name = opts.name ?? `SecretCompany-${seq} LLC`;
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const stamp = '2026-11-01T00:00:00.000Z';
  const row = db
    .prepare(
      `INSERT INTO leads
        (project_id, name, name_key, website, website_key, country, industry, notes,
         contact_email, lane, channel, brand_id, archived_at, created_at, updated_at)
       VALUES (?, ?, ?, '', '', 'UAE', 'Tech', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      projectId,
      name,
      key,
      opts.notes ?? `Confidential note ${seq}`,
      opts.email ?? `lead${seq}@secret-company.example`,
      opts.lane ?? null,
      opts.channel ?? null,
      opts.brandId ?? null,
      opts.archivedAt ?? null,
      stamp,
      stamp,
    );
  return Number(row.lastInsertRowid);
}

function insertEmail(
  db: DB,
  projectId: number,
  leadId: number,
  createdAt: string,
  status: 'SENT' | 'FAILED' = 'SENT',
  error = '',
): number {
  seq++;
  const row = db
    .prepare(
      `INSERT INTO email_messages
        (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
       VALUES (?, ?, ?, 'Hello', 'Body text', ?, ?, 'Manager QA', ?)`,
    )
    .run(projectId, leadId, `to${seq}@example.com`, status, error, createdAt);
  return Number(row.lastInsertRowid);
}

function insertReply(
  db: DB,
  projectId: number,
  leadId: number,
  receivedAt: string,
  replyCategory = 'INTERESTED',
): number {
  seq++;
  const row = db
    .prepare(
      `INSERT INTO incoming_messages
        (account_key, uid_validity, uid, internet_message_id, references_json,
         from_email, from_name, to_email, subject, body, received_at,
         project_id, lead_id, reply_category, created_at)
       VALUES ('acct-1', '1', ?, ?, '[]', ?, 'Contact', 'team@example.com',
               'Re: Hello', 'Sounds good', ?, ?, ?, ?, ?)`,
    )
    .run(
      seq,
      `<msg-${seq}@example.com>`,
      `reply${seq}@example.com`,
      receivedAt,
      projectId,
      leadId,
      replyCategory,
      receivedAt,
    );
  return Number(row.lastInsertRowid);
}

function insertHandoff(
  db: DB,
  projectId: number,
  leadId: number,
  givenAt: string,
  source: 'REPLY' | 'CALL' | 'NOTE' | 'BEFORE_V2' = 'NOTE',
): number {
  const row = db
    .prepare(
      `INSERT INTO sales_handoffs
        (project_id, lead_id, note, source, given_by, given_at)
       VALUES (?, ?, 'Private handoff note', ?, 'Manager QA', ?)`,
    )
    .run(projectId, leadId, source, givenAt);
  return Number(row.lastInsertRowid);
}

function insertStageEvent(
  db: DB,
  projectId: number,
  leadId: number,
  toStatus: string,
  createdAt: string,
  cause: 'person' | 'system' | 'migration' = 'person',
): number {
  const row = db
    .prepare(
      `INSERT INTO lead_status_events
        (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'REPLIED', ?, NULL, 'Manager QA', ?, ?, '')`,
    )
    .run(projectId, leadId, toStatus, createdAt, cause);
  return Number(row.lastInsertRowid);
}

function insertSalesCall(
  db: DB,
  projectId: number,
  leadId: number,
  callerId: number,
  opts: {
    status: 'SCHEDULED' | 'DONE' | 'MOVED' | 'CANCELLED';
    result?: 'OFFER' | 'WON' | 'LOST' | 'LATER' | 'NO_ANSWER' | null;
    createdAt: string;
    closedAt?: string | null;
  },
): number {
  const row = db
    .prepare(
      `INSERT INTO sales_calls
        (project_id, lead_id, scheduled_at, channel, caller_id, status, result,
         created_by_id, created_by, created_at, closed_at)
       VALUES (?, ?, ?, 'VIDEO', ?, ?, ?, ?, 'Manager QA', ?, ?)`,
    )
    .run(
      projectId,
      leadId,
      opts.createdAt,
      callerId,
      opts.status,
      opts.result ?? null,
      callerId,
      opts.createdAt,
      opts.closedAt ?? null,
    );
  return Number(row.lastInsertRowid);
}

function insertBounce(
  db: DB,
  projectId: number | null,
  leadId: number | null,
  createdAt: string,
): number {
  seq++;
  const row = db
    .prepare(
      `INSERT INTO email_bounces (recipient, project_id, lead_id, source, status_code, created_at)
       VALUES (?, ?, ?, 'SMTP', '550', ?)`,
    )
    .run(`bounce${seq}@example.com`, projectId, leadId, createdAt);
  return Number(row.lastInsertRowid);
}

function tableSql(db: DB, table: string): string {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
    .get(table) as { sql: string } | undefined;
  assert.ok(row, `Expected table ${table}`);
  return row.sql;
}

const COUNT_KEYS: ReadonlyArray<
  keyof Omit<ScorecardCounts, 'reply_rate' | 'bounce_rate'>
> = [
  'contacts',
  'emails',
  'emailed',
  'replied',
  'positive',
  'audits',
  'calls_booked',
  'calls_held',
  'proposals',
  'wins',
  'bounced',
];

test('1. scorecard schema adds only the 7 indexes, is idempotent, and leaves protected tables byte-identical', () => {
  const dir = tempDir();
  const { db } = openDatabase(dir);
  try {
    const protectedTables = ['call_logs', 'funnel_enrollments', 'signals', 'signal_queries'];
    const beforeProtected = Object.fromEntries(protectedTables.map((t) => [t, tableSql(db, t)]));
    const beforeTables = (
      db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{
        name: string;
        sql: string;
      }>
    );
    const expectedIndexes = [
      'email_messages_sent_at',
      'incoming_received',
      'status_events_to',
      'email_bounces_project_at',
      'sales_calls_created',
      'sales_calls_closed',
      'handoffs_given',
    ];
    const indexNames = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>
    ).map((r) => r.name);
    for (const idx of expectedIndexes) {
      assert.ok(indexNames.includes(idx), `Missing expected index ${idx}`);
    }

    const indexesBefore = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='index' ORDER BY name")
      .all();

    // Installing a second time changes nothing.
    installScorecardSchema(db);

    const afterTables = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name")
      .all();
    const indexesAfter = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type='index' ORDER BY name")
      .all();
    assert.deepEqual(afterTables, beforeTables);
    assert.deepEqual(indexesAfter, indexesBefore);

    for (const t of protectedTables) {
      assert.equal(tableSql(db, t), beforeProtected[t], `${t} schema must be byte-identical`);
    }
  } finally {
    cleanup(dir, db);
  }
});

test('2. week bounds follow Monday-to-Monday in tz and reject invalid query params with 400', async () => {
  const fx = await createFixture();
  try {
    const leadMonDubai = insertLead(fx.db, fx.projectId);
    const leadSunDubai = insertLead(fx.db, fx.projectId);
    const leadMonNy = insertLead(fx.db, fx.projectId);

    // 2026-12-06T20:30:00Z = Mon 2026-12-07 00:30 Asia/Dubai (in week 2026-12-07),
    // but Sun 2026-12-06 15:30 America/New_York (in week 2026-11-30).
    insertEmail(fx.db, fx.projectId, leadMonDubai, '2026-12-06T20:30:00Z');
    // 2026-12-06T19:59:59Z = Sun 2026-12-06 23:59:59 Asia/Dubai (in week 2026-11-30).
    insertEmail(fx.db, fx.projectId, leadSunDubai, '2026-12-06T19:59:59Z');
    // 2026-12-07T05:30:00Z = Mon 2026-12-07 00:30 America/New_York (in week 2026-12-07 for both).
    insertEmail(fx.db, fx.projectId, leadMonNy, '2026-12-07T05:30:00Z');

    const dubai = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=Asia/Dubai`,
    );
    assert.equal(dubai.status, 200, dubai.text);
    const body = dubai.body as ScorecardResponse;
    assert.equal(body.tz, 'Asia/Dubai');
    assert.equal(body.weeks.length, 2);
    assert.equal(body.weeks[0].start, '2026-12-07');
    assert.equal(body.weeks[0].end, '2026-12-14');
    assert.equal(body.weeks[0].total.contacts, 2); // leadMonDubai + leadMonNy
    assert.equal(body.weeks[1].start, '2026-11-30');
    assert.equal(body.weeks[1].end, '2026-12-07');
    assert.equal(body.weeks[1].total.contacts, 1); // leadSunDubai

    const ny = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=America/New_York`,
    );
    assert.equal(ny.status, 200, ny.text);
    assert.equal(ny.body.tz, 'America/New_York');
    assert.equal(ny.body.weeks[0].start, '2026-12-07');
    assert.equal(ny.body.weeks[0].total.contacts, 1); // only leadMonNy
    assert.equal(ny.body.weeks[1].total.contacts, 2); // leadMonDubai + leadSunDubai

    // DST crossing week in America/New_York (clocks fall back Sun 2026-11-01).
    const dst = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-11-01&weeks=2&tz=America/New_York`,
    );
    assert.equal(dst.status, 200, dst.text);
    assert.equal(dst.body.weeks[0].start, '2026-10-26');
    assert.equal(dst.body.weeks[0].end, '2026-11-02');

    // Invalid params -> 400.
    for (const qs of [
      'tz=Mars/Olympus',
      'week=2026-02-30',
      'week=not-a-date',
      'weeks=0',
      'weeks=9',
      'weeks=-1',
      'weeks=abc',
      'by=invalid',
    ]) {
      const bad = await fx.admin('get', `/projects/${fx.projectId}/scorecard?${qs}`);
      assert.equal(bad.status, 400, `Expected 400 for ${qs}, got ${bad.status}: ${bad.text}`);
    }
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('3. contacts count first sent email per company, exclude FAILED/pending/blocked and other projects', async () => {
  const fx = await createFixture();
  try {
    const twiceThisWeek = insertLead(fx.db, fx.projectId);
    const lastAndThisWeek = insertLead(fx.db, fx.projectId);
    const failedOnly = insertLead(fx.db, fx.projectId);
    const pendingOnly = insertLead(fx.db, fx.projectId);
    const otherProjLead = insertLead(fx.db, fx.otherProjectId);

    insertEmail(fx.db, fx.projectId, twiceThisWeek, '2026-12-08T10:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, twiceThisWeek, '2026-12-10T10:00:00.000Z', 'SENT');

    insertEmail(fx.db, fx.projectId, lastAndThisWeek, '2026-12-02T10:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, lastAndThisWeek, '2026-12-09T10:00:00.000Z', 'SENT');

    insertEmail(fx.db, fx.projectId, failedOnly, '2026-12-09T10:00:00.000Z', 'FAILED', 'SMTP refused');
    const pendingMsgId = insertEmail(
      fx.db,
      fx.projectId,
      pendingOnly,
      '2026-12-09T11:00:00.000Z',
      'FAILED',
      'Delivery pending; mailbox acceptance is not yet confirmed.',
    );
    fx.db
      .prepare(
        `INSERT INTO email_deliveries
          (delivery_key, project_id, lead_id, recipient, status, message_id, started_at, error)
         VALUES ('k-pending', ?, ?, 'p@example.com', 'BLOCKED', ?, ?, '')`,
      )
      .run(fx.projectId, pendingOnly, pendingMsgId, Date.now());

    insertEmail(fx.db, fx.otherProjectId, otherProjLead, '2026-12-09T10:00:00.000Z', 'SENT');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.equal(body.weeks[0].total.contacts, 1); // only twiceThisWeek
    assert.equal(body.weeks[1].total.contacts, 1); // only lastAndThisWeek
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('4. emails sent and companies emailed match fixture and exclude FAILED', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);
    const l3 = insertLead(fx.db, fx.projectId);

    insertEmail(fx.db, fx.projectId, l1, '2026-12-08T09:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l1, '2026-12-09T09:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l2, '2026-12-10T09:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l3, '2026-12-10T10:00:00.000Z', 'FAILED', '550');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.weeks[0].total.emails, 3);
    assert.equal(res.body.weeks[0].total.emailed, 2);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('5. reply rate excludes OOO and un-emailed leads, dedupes per company, rounds to 1 decimal, null on 0 emailed', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);
    const l3 = insertLead(fx.db, fx.projectId);
    const neverEmailed = insertLead(fx.db, fx.projectId);
    const emailedAfterReply = insertLead(fx.db, fx.projectId);

    insertEmail(fx.db, fx.projectId, l1, '2026-12-08T08:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l2, '2026-12-08T08:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l3, '2026-12-08T08:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, emailedAfterReply, '2026-12-10T12:00:00.000Z', 'SENT');

    // Two valid replies from l1 -> counts once.
    insertReply(fx.db, fx.projectId, l1, '2026-12-08T10:00:00.000Z', 'INTERESTED');
    insertReply(fx.db, fx.projectId, l1, '2026-12-09T10:00:00.000Z', 'QUESTION');
    // OOO from l2 -> excluded.
    insertReply(fx.db, fx.projectId, l2, '2026-12-08T11:00:00.000Z', 'OUT_OF_OFFICE');
    // Never emailed -> excluded.
    insertReply(fx.db, fx.projectId, neverEmailed, '2026-12-08T12:00:00.000Z', 'INTERESTED');
    // Emailed only after reply -> excluded.
    insertReply(fx.db, fx.projectId, emailedAfterReply, '2026-12-09T12:00:00.000Z', 'INTERESTED');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const [thisWeek, prevWeek] = res.body.weeks as ScorecardResponse['weeks'];
    // emailed = 4 (l1, l2, l3, emailedAfterReply); replied = 1 (l1) => 25.0%
    assert.equal(thisWeek.total.emailed, 4);
    assert.equal(thisWeek.total.replied, 1);
    assert.equal(thisWeek.total.reply_rate, 25);

    // Add a 5th and 6th company emailed so 1/6 = 16.7% (one decimal rounding check).
    const l5 = insertLead(fx.db, fx.projectId);
    const l6 = insertLead(fx.db, fx.projectId);
    insertEmail(fx.db, fx.projectId, l5, '2026-12-08T08:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l6, '2026-12-08T08:00:00.000Z', 'SENT');
    const rounded = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(rounded.body.weeks[0].total.reply_rate, 16.7);

    // Previous week had 0 emails -> reply_rate must be null (not 0 and not NaN).
    assert.equal(prevWeek.total.emailed, 0);
    assert.strictEqual(prevWeek.total.reply_rate, null);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('6. positive replies count sales_handoffs in the week and exclude BEFORE_V2', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);
    const l3 = insertLead(fx.db, fx.projectId);

    insertHandoff(fx.db, fx.projectId, l1, '2026-12-09T10:00:00.000Z', 'NOTE');
    insertHandoff(fx.db, fx.projectId, l2, '2026-12-09T11:00:00.000Z', 'BEFORE_V2');
    insertHandoff(fx.db, fx.projectId, l3, '2026-12-02T10:00:00.000Z', 'NOTE');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.weeks[0].total.positive, 1);
    assert.equal(res.body.weeks[1].total.positive, 1);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('7. stage lines dedupe per company per week, ignore pre-stages_live_since and migration rows, and keep Won after Lost', async () => {
  const fx = await createFixture();
  try {
    fx.db
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run(STAGES_LIVE_AT_META_KEY, '2026-12-08T00:00:00.000Z');

    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);

    // Before stages_live_since -> ignored.
    insertStageEvent(fx.db, fx.projectId, l1, 'AUDIT_SENT', '2026-12-07T23:59:59.000Z', 'person');
    // Migration row at exact stages_live_since -> ignored.
    insertStageEvent(fx.db, fx.projectId, l2, 'PROPOSAL', '2026-12-08T00:00:00.000Z', 'migration');

    // Duplicate events for same company in the week -> counted once each.
    insertStageEvent(fx.db, fx.projectId, l1, 'AUDIT_SENT', '2026-12-08T10:00:00.000Z', 'person');
    insertStageEvent(fx.db, fx.projectId, l1, 'AUDIT_SENT', '2026-12-09T10:00:00.000Z', 'person');
    insertStageEvent(fx.db, fx.projectId, l1, 'CALL_BOOKED', '2026-12-08T11:00:00.000Z', 'person');
    insertStageEvent(fx.db, fx.projectId, l1, 'CALL_BOOKED', '2026-12-09T11:00:00.000Z', 'person');
    insertStageEvent(fx.db, fx.projectId, l1, 'PROPOSAL', '2026-12-09T12:00:00.000Z', 'person');
    insertStageEvent(fx.db, fx.projectId, l1, 'WON', '2026-12-10T10:00:00.000Z', 'person');
    // Later moved to LOST -> WON still counts in that week.
    insertStageEvent(fx.db, fx.projectId, l1, 'LOST', '2026-12-11T10:00:00.000Z', 'person');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const total = res.body.weeks[0].total as ScorecardCounts;
    assert.equal(total.audits, 1);
    assert.equal(total.calls_booked, 1);
    assert.equal(total.proposals, 1);
    assert.equal(total.wins, 1);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('8. calls held counts DONE calls excluding NO_ANSWER and uses closed_at', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);
    const l3 = insertLead(fx.db, fx.projectId);
    const l4 = insertLead(fx.db, fx.projectId);
    const l5 = insertLead(fx.db, fx.projectId);
    const l6 = insertLead(fx.db, fx.projectId);

    // Created last week, closed this week with OFFER -> counts this week.
    insertSalesCall(fx.db, fx.projectId, l1, fx.sales.id, {
      status: 'DONE',
      result: 'OFFER',
      createdAt: '2026-12-03T10:00:00.000Z',
      closedAt: '2026-12-09T10:00:00.000Z',
    });
    // DONE with WON -> counts.
    insertSalesCall(fx.db, fx.projectId, l2, fx.sales.id, {
      status: 'DONE',
      result: 'WON',
      createdAt: '2026-12-08T10:00:00.000Z',
      closedAt: '2026-12-09T11:00:00.000Z',
    });
    // DONE with NO_ANSWER -> excluded.
    insertSalesCall(fx.db, fx.projectId, l3, fx.sales.id, {
      status: 'DONE',
      result: 'NO_ANSWER',
      createdAt: '2026-12-08T10:00:00.000Z',
      closedAt: '2026-12-09T12:00:00.000Z',
    });
    // SCHEDULED, MOVED, CANCELLED -> excluded.
    insertSalesCall(fx.db, fx.projectId, l4, fx.sales.id, {
      status: 'SCHEDULED',
      createdAt: '2026-12-09T10:00:00.000Z',
    });
    insertSalesCall(fx.db, fx.projectId, l5, fx.sales.id, {
      status: 'MOVED',
      createdAt: '2026-12-09T10:00:00.000Z',
      closedAt: '2026-12-09T13:00:00.000Z',
    });
    insertSalesCall(fx.db, fx.projectId, l6, fx.sales.id, {
      status: 'CANCELLED',
      createdAt: '2026-12-09T10:00:00.000Z',
      closedAt: '2026-12-09T14:00:00.000Z',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.weeks[0].total.calls_held, 2);
    assert.equal(res.body.weeks[1].total.calls_held, 0);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('9. bounce rate divides bounces by emails sent and ignores bounces with no lead', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId);
    const l2 = insertLead(fx.db, fx.projectId);
    insertEmail(fx.db, fx.projectId, l1, '2026-12-08T09:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l1, '2026-12-09T09:00:00.000Z', 'SENT');
    insertEmail(fx.db, fx.projectId, l2, '2026-12-10T09:00:00.000Z', 'SENT');

    insertBounce(fx.db, fx.projectId, l1, '2026-12-09T12:00:00.000Z');
    // Detached bounce with lead_id NULL -> not counted in row or total.
    insertBounce(fx.db, fx.projectId, null, '2026-12-09T13:00:00.000Z');

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.weeks[0].total.bounced, 1);
    assert.equal(res.body.weeks[0].total.bounce_rate, 33.3);
    assert.strictEqual(res.body.weeks[1].total.bounce_rate, null);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('10. dimensions list present + configured + fallback last, rows sum to total, and reject SQL injection', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId, {
      lane: 'UAE SMEs',
      channel: 'Database',
      brandId: fx.brand1Id,
    });
    const l2 = insertLead(fx.db, fx.projectId, {
      lane: null,
      channel: null,
      brandId: null,
    });
    const l3 = insertLead(fx.db, fx.projectId, {
      lane: 'Legacy Lane',
      channel: 'Meta ad',
      brandId: fx.brand2Id,
    });

    for (const [leadId, day] of [
      [l1, '2026-12-08'],
      [l2, '2026-12-09'],
      [l3, '2026-12-10'],
    ] as const) {
      insertEmail(fx.db, fx.projectId, leadId, `${day}T09:00:00.000Z`, 'SENT');
      insertReply(fx.db, fx.projectId, leadId, `${day}T11:00:00.000Z`, 'INTERESTED');
      insertHandoff(fx.db, fx.projectId, leadId, `${day}T12:00:00.000Z`, 'NOTE');
      insertStageEvent(fx.db, fx.projectId, leadId, 'AUDIT_SENT', `${day}T13:00:00.000Z`);
      insertStageEvent(fx.db, fx.projectId, leadId, 'CALL_BOOKED', `${day}T14:00:00.000Z`);
      insertStageEvent(fx.db, fx.projectId, leadId, 'PROPOSAL', `${day}T15:00:00.000Z`);
      insertStageEvent(fx.db, fx.projectId, leadId, 'WON', `${day}T16:00:00.000Z`);
      insertSalesCall(fx.db, fx.projectId, leadId, fx.sales.id, {
        status: 'DONE',
        result: 'WON',
        createdAt: `${day}T14:00:00.000Z`,
        closedAt: `${day}T15:30:00.000Z`,
      });
      insertBounce(fx.db, fx.projectId, leadId, `${day}T17:00:00.000Z`);
    }

    saveImtLists(fx.db, {
      ...readImtLists(fx.db),
      lanes: ['UK agencies'],
      channels: ['LinkedIn ad'],
    });
    const cases: Array<{ by: ScorecardBy; fallback: string; configured: string }> = [
      { by: 'lane', fallback: 'No lane', configured: 'UK agencies' },
      { by: 'brand', fallback: 'No brand yet', configured: fx.brand2Name },
      { by: 'channel', fallback: 'Not set', configured: 'LinkedIn ad' },
    ];

    for (const { by, fallback, configured } of cases) {
      const res = await fx.admin(
        'get',
        `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=${by}&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      const week = (res.body as ScorecardResponse).weeks[0];
      const keys = week.rows.map((r) => r.key);
      assert.equal(keys[keys.length - 1], fallback, `${by} fallback must be last`);
      assert.ok(keys.includes(configured), `${by} must include configured value ${configured}`);
      if (by === 'lane') {
        assert.ok(keys.includes('Legacy Lane'), 'lane must include present non-configured value');
      }
      for (const k of COUNT_KEYS) {
        const sum = week.rows.reduce((acc, r) => acc + r[k], 0);
        assert.equal(sum, week.total[k], `${by} rows must sum to total for ${k}`);
      }
    }

    const noneRes = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=none&tz=UTC`,
    );
    assert.equal(noneRes.status, 200, noneRes.text);
    assert.equal(noneRes.body.weeks[0].rows.length, 1);
    assert.equal(noneRes.body.weeks[0].rows[0].key, 'All');

    const injected = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&by=lane;DROP`,
    );
    assert.equal(injected.status, 400);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('11. archived companies are counted and archiving later changes no past number', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { lane: 'UAE SMEs' });
    insertEmail(fx.db, fx.projectId, leadId, '2026-12-08T10:00:00.000Z', 'SENT');
    insertReply(fx.db, fx.projectId, leadId, '2026-12-09T10:00:00.000Z', 'INTERESTED');
    insertHandoff(fx.db, fx.projectId, leadId, '2026-12-09T11:00:00.000Z', 'NOTE');

    const before = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane&tz=UTC`,
    );
    assert.equal(before.status, 200, before.text);

    fx.db
      .prepare("UPDATE leads SET archived_at='2026-12-12T00:00:00.000Z', archived_reason='Closed' WHERE id=?")
      .run(leadId);

    const after = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane&tz=UTC`,
    );
    assert.equal(after.status, 200, after.text);
    assert.deepEqual(after.body.weeks[0], before.body.weeks[0]);
    assert.equal(after.body.weeks[0].total.contacts, 1);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('12. access rules allow members including Sales, return 404 for non-members/unknown, 401 unauthenticated, and leak no PII', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, {
      name: 'TopSecretWidgetCo',
      email: 'ceo@topsecretwidget.example',
      notes: 'Confidential board memo',
      lane: 'UAE SMEs',
    });
    insertEmail(fx.db, fx.projectId, leadId, '2026-12-08T10:00:00.000Z', 'SENT');

    const bdaRes = await fx.bda.call(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane`,
    );
    assert.equal(bdaRes.status, 200, bdaRes.text);

    const salesRes = await fx.sales.call(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane`,
    );
    assert.equal(salesRes.status, 200, salesRes.text);

    const raw = JSON.stringify(salesRes.body);
    assert.ok(!raw.includes('TopSecretWidgetCo'), 'Must not include company name');
    assert.ok(!raw.includes('ceo@topsecretwidget.example'), 'Must not include contact email');
    assert.ok(!raw.includes('Confidential board memo'), 'Must not include notes');

    const outsiderBdaRes = await fx.outsiderBda.call(
      'get',
      `/projects/${fx.projectId}/scorecard`,
    );
    assert.equal(outsiderBdaRes.status, 404);

    const outsiderSalesRes = await fx.outsiderSales.call(
      'get',
      `/projects/${fx.projectId}/scorecard`,
    );
    assert.equal(outsiderSalesRes.status, 404);

    const otherProjForBda = await fx.bda.call(
      'get',
      `/projects/${fx.otherProjectId}/scorecard`,
    );
    assert.equal(otherProjForBda.status, 404);

    const unknownProj = await fx.admin('get', '/projects/999999/scorecard');
    assert.equal(unknownProj.status, 404);

    const unauth = await request(fx.app)
      .get(`/api/projects/${fx.projectId}/scorecard`)
      .set('Host', fx.host);
    assert.equal(unauth.status, 401);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('13. targets default values, Manager PUT 200, non-admin 403, invalid input 400, carried in scorecard response', async () => {
  const fx = await createFixture();
  try {
    for (const caller of [fx.admin, fx.bda.call, fx.sales.call]) {
      const getRes = await caller('get', '/settings/scorecard-targets');
      assert.equal(getRes.status, 200, getRes.text);
      assert.deepEqual(getRes.body, DEFAULT_SCORECARD_TARGETS);
    }

    const updated: ScorecardTargets = {
      contacts: 150,
      reply_rate: 4.5,
      positive: 12,
      audits: 11,
      calls_booked: 8,
      proposals: 4,
      wins: 2,
      bounce_rate: 1.5,
    };

    const putBda = await fx.bda.call('put', '/settings/scorecard-targets', updated);
    assert.equal(putBda.status, 403);

    const putSales = await fx.sales.call('put', '/settings/scorecard-targets', updated);
    assert.equal(putSales.status, 403);

    const unknownKey = await fx.admin('put', '/settings/scorecard-targets', {
      ...updated,
      rogue: 99,
    });
    assert.equal(unknownKey.status, 400);

    const negativeVal = await fx.admin('put', '/settings/scorecard-targets', {
      ...updated,
      contacts: -5,
    });
    assert.equal(negativeVal.status, 400);

    const highRate = await fx.admin('put', '/settings/scorecard-targets', {
      ...updated,
      reply_rate: 105,
    });
    assert.equal(highRate.status, 400);

    const putOk = await fx.admin('put', '/settings/scorecard-targets', updated);
    assert.equal(putOk.status, 200, putOk.text);
    assert.deepEqual(putOk.body, updated);

    const sc = await fx.admin('get', `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1`);
    assert.equal(sc.status, 200, sc.text);
    assert.deepEqual(sc.body.targets, updated);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('14. isolation: two projects with identical data return their own numbers and deleting one keeps the other intact', async () => {
  const fx = await createFixture();
  try {
    for (const pid of [fx.projectId, fx.otherProjectId]) {
      const lid = insertLead(fx.db, pid, { lane: 'UAE SMEs' });
      insertEmail(fx.db, pid, lid, '2026-12-08T10:00:00.000Z', 'SENT');
      insertReply(fx.db, pid, lid, '2026-12-09T10:00:00.000Z', 'INTERESTED');
      insertHandoff(fx.db, pid, lid, '2026-12-09T12:00:00.000Z', 'NOTE');
      insertBounce(fx.db, pid, lid, '2026-12-10T10:00:00.000Z');
    }

    const p1Before = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane&tz=UTC`,
    );
    const p2Before = await fx.admin(
      'get',
      `/projects/${fx.otherProjectId}/scorecard?week=2026-12-09&weeks=1&by=lane&tz=UTC`,
    );
    assert.equal(p1Before.status, 200);
    assert.equal(p2Before.status, 200);
    assert.deepEqual(p1Before.body.weeks[0].total, p2Before.body.weeks[0].total);
    assert.equal(p1Before.body.weeks[0].total.contacts, 1);

    const del = await fx.admin('delete', `/projects/${fx.otherProjectId}`, {
      confirm_name: 'Project Two',
    });
    assert.equal(del.status, 200, del.text);

    const p1After = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&by=lane&tz=UTC`,
    );
    assert.equal(p1After.status, 200, p1After.text);
    assert.deepEqual(p1After.body.weeks[0], p1Before.body.weeks[0]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('15. performance guard: 20,000 emails and 5,000 companies answer weeks=8&by=lane under 2s and use the new indexes', async () => {
  const fx = await createFixture();
  try {
    const lanes = ['UAE SMEs', 'UK agencies', 'GCC enterprise', null];
    const insertLeadStmt = fx.db.prepare(
      `INSERT INTO leads
        (project_id, name, name_key, website, website_key, country, industry, notes,
         lane, created_at, updated_at)
       VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')`,
    );
    const insertEmailStmt = fx.db.prepare(
      `INSERT INTO email_messages
        (project_id, lead_id, to_email, subject, body, status, error, created_by, created_at)
       VALUES (?, ?, ?, 'Hi', 'Body', 'SENT', '', 'Manager QA', ?)`,
    );
    const insertReplyStmt = fx.db.prepare(
      `INSERT INTO incoming_messages
        (account_key, uid_validity, uid, internet_message_id, references_json,
         from_email, from_name, to_email, subject, body, received_at,
         project_id, lead_id, reply_category, created_at)
       VALUES ('perf', '1', ?, ?, '[]', 'c@example.com', 'C', 't@example.com',
               'Re', 'Yes', ?, ?, ?, 'INTERESTED', ?)`,
    );

    const baseMs = Date.parse('2026-10-19T08:00:00.000Z'); // ~8 weeks span
    const leadIds: number[] = [];
    fx.db.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        const res = insertLeadStmt.run(
          fx.projectId,
          `PerfCo ${i}`,
          `perfco${i}`,
          lanes[i % lanes.length],
        );
        leadIds.push(Number(res.lastInsertRowid));
      }
      for (let i = 0; i < 20000; i++) {
        const lid = leadIds[i % 5000];
        const ts = new Date(baseMs + ((i * 239_000) % (56 * 86_400_000))).toISOString();
        insertEmailStmt.run(fx.projectId, lid, `p${i}@example.com`, ts);
      }
      for (let i = 0; i < 200; i++) {
        const lid = leadIds[i];
        const ts = new Date(baseMs + 45 * 86_400_000 + i * 60_000).toISOString();
        insertReplyStmt.run(i + 1, `<perf-${i}@example.com>`, ts, fx.projectId, lid, ts);
      }
    })();

    // Verify EXPLAIN QUERY PLAN for lines 1, 2 and 4 uses the new indexes.
    const plans = explainScorecardPlans(
      fx.db,
      fx.projectId,
      '2026-12-07T00:00:00.000Z',
      '2026-12-14T00:00:00.000Z',
      'lane',
    );
    assert.match(
      plans.contacts.join(' | '),
      /email_messages_sent_at/,
      `Line 1 plan must use email_messages_sent_at: ${plans.contacts.join(' | ')}`,
    );
    assert.match(
      plans.emails.join(' | '),
      /email_messages_sent_at/,
      `Line 2 plan must use email_messages_sent_at: ${plans.emails.join(' | ')}`,
    );
    assert.match(
      plans.replied.join(' | '),
      /incoming_received/,
      `Line 4 plan must use incoming_received: ${plans.replied.join(' | ')}`,
    );

    const started = performance.now();
    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=8&by=lane&tz=Asia/Dubai`,
    );
    const elapsedMs = performance.now() - started;
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.weeks.length, 8);
    assert.ok(elapsedMs < 2000, `Expected scorecard under 2000ms, took ${Math.round(elapsedMs)}ms`);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('16. UI render: null rate shows dash, met target shows tick, high bounce shows warning chip, segmented control builds request URL', () => {
  const sampleData: ScorecardResponse = {
    tz: 'Asia/Dubai',
    by: 'lane',
    targets: DEFAULT_SCORECARD_TARGETS,
    weeks: [
      {
        start: '2026-12-07',
        end: '2026-12-14',
        total: {
          contacts: 142,
          emails: 480,
          emailed: 480,
          replied: 21,
          reply_rate: 4.4,
          positive: 5,
          audits: 7,
          calls_booked: 6,
          calls_held: 4,
          proposals: 3,
          wins: 1,
          bounced: 14,
          bounce_rate: 2.9,
        },
        rows: [
          {
            key: 'UAE SMEs',
            contacts: 142,
            emails: 480,
            emailed: 480,
            replied: 21,
            reply_rate: 4.4,
            positive: 5,
            audits: 7,
            calls_booked: 6,
            calls_held: 4,
            proposals: 3,
            wins: 1,
            bounced: 14,
            bounce_rate: 2.9,
          },
          {
            key: 'No lane',
            contacts: 0,
            emails: 0,
            emailed: 0,
            replied: 0,
            reply_rate: null,
            positive: 0,
            audits: 0,
            calls_booked: 0,
            calls_held: 0,
            proposals: 0,
            wins: 0,
            bounced: 0,
            bounce_rate: null,
          },
        ],
      },
      {
        start: '2026-11-30',
        end: '2026-12-07',
        total: {
          contacts: 0,
          emails: 0,
          emailed: 0,
          replied: 0,
          reply_rate: null,
          positive: 0,
          audits: 0,
          calls_booked: 0,
          calls_held: 0,
          proposals: 0,
          wins: 0,
          bounced: 0,
          bounce_rate: null,
        },
        rows: [],
      },
    ],
  };

  const adminHtml = renderToStaticMarkup(
    React.createElement(ScorecardTable, {
      data: sampleData,
      by: 'lane',
      onChangeBy: () => {},
      isAdmin: true,
      initialExpandedStarts: ['2026-12-07'],
    }),
  );

  // Dash for null rate, never 0% and never NaN.
  assert.ok(adminHtml.includes('–'), 'Null rate should render en-dash');
  assert.ok(!adminHtml.includes('NaN'), 'Must never render NaN');
  assert.ok(!adminHtml.includes('0.0%'), 'Null rate must never render 0.0%');

  // Tick on met target (contacts 142 >= 120, reply_rate 4.4 >= 4, calls_booked 6 >= 6, proposals 3 >= 3, wins 1 >= 1).
  assert.ok(adminHtml.includes('scorecard-actual is-met'), 'Met target must show met/tick marker');
  // Warning chip on bounce rate above target (2.9 > 2.0).
  assert.ok(adminHtml.includes('scorecard-warn-chip'), 'Bounce rate above target must render warning chip');
  assert.ok(adminHtml.includes('2.9%'), 'Bounce rate text must appear');
  // Segmented control labels.
  for (const label of ['All', 'By lane', 'By brand', 'By channel']) {
    assert.ok(adminHtml.includes(label), `Segmented control must show ${label}`);
  }
  // Muted fallback row.
  assert.ok(adminHtml.includes('scorecard-subrow is-muted'), 'No lane row must be muted');
  assert.ok(adminHtml.includes('No lane'), 'No lane row must be rendered');
  // Admin sees Edit targets.
  assert.ok(adminHtml.includes('Edit targets'), 'Manager must see Edit targets');

  // Non-admin does not see Edit targets.
  const bdaHtml = renderToStaticMarkup(
    React.createElement(ScorecardTable, {
      data: sampleData,
      by: 'none',
      onChangeBy: () => {},
      isAdmin: false,
    }),
  );
  assert.ok(!bdaHtml.includes('Edit targets'), 'Non-manager must not see Edit targets');

  // Strip renders the 4 summary cells and toggle.
  const stripHtml = renderToStaticMarkup(
    React.createElement(ScorecardStrip, {
      week: sampleData.weeks[0],
      targets: sampleData.targets,
      open: false,
      onToggle: () => {},
    }),
  );
  for (const text of [
    'Contacts this week',
    'Positive replies',
    'Calls held',
    'Proposals out',
    'Target 120',
    'Open scorecard',
  ]) {
    assert.ok(stripHtml.includes(text), `Strip must show ${text}`);
  }

  // Today one-line version.
  const todayHtml = renderToStaticMarkup(
    React.createElement(ScorecardTodayLineView, {
      projectId: 7,
      week: sampleData.weeks[0],
    }),
  );
  assert.ok(
    todayHtml.includes('This week') && todayHtml.includes('142</b>Contacted') &&
      todayHtml.includes('4.4% replies · 5 positive') &&
      todayHtml.includes(sampleData.weeks[0].total.replied + '</b>Replied') &&
      todayHtml.includes(sampleData.weeks[0].total.calls_booked + '</b>Calls booked'),
    `Unexpected Today line: ${todayHtml}`,
  );
  assert.ok(todayHtml.includes('Open scorecard'));

  // Segmented control request URL helper changes `by`.
  assert.equal(scorecardQueryUrl(7, 'none'), '/projects/7/scorecard?weeks=6&by=none');
  assert.equal(scorecardQueryUrl(7, 'lane'), '/projects/7/scorecard?weeks=6&by=lane');
  assert.equal(scorecardQueryUrl(7, 'brand'), '/projects/7/scorecard?weeks=6&by=brand');
  assert.equal(scorecardQueryUrl(7, 'channel'), '/projects/7/scorecard?weeks=6&by=channel');
});

test('Audit records enforce workspace capacity, project visibility and stage progression', async () => {
  const fx = await createFixture();
  const { db, admin, sales, bda, projectId: p, otherProjectId: q } = fx;
  try {
    const make = (project: number, stage = 'REPLIED') => {
      const lead = insertLead(db, project);
      insertStageEvent(db, project, lead, stage, new Date().toISOString());
      return '/projects/' + project + '/leads/' + lead + '/audit';
    };
    const path = make(p);
    const other = make(q);
    const settings = '/settings/audits';
    const save = (weekly_cap: number, stage_enabled = true) =>
      admin('put', settings, { weekly_cap, stage_enabled });
    await save(101).expect(400);
    await save(0).expect(200);
    await admin('post', path, {}).expect(409);
    await save(10).expect(200);
    for (const member of [bda, sales]) {
      await member.call('put', settings, { weekly_cap: 99, stage_enabled: true }).expect(403);
      await member.call('post', other, {}).expect(404);
      await member.call('post', path + '/void', {}).expect(403);
    }
    await sales.call('post', make(p, 'QUALIFIED'), {}).expect(409);
    await sales.call('post', path, { note: 'Private audit detail' }).expect(201);
    await bda.call('post', path, {}).expect(200);
    const id = Number(path.split('/')[4]);
    const stage = () =>
      db
        .prepare(
          'SELECT to_status,created_by FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
        )
        .get(p, id);
    assert.deepEqual(stage(), { to_status: 'AUDIT_SENT', created_by: 'IMT' });
    await admin('post', path + '/void', {}).expect(200);
    assert.deepEqual(stage(), { to_status: 'AUDIT_SENT', created_by: 'IMT' });
    await bda.call('post', path, {}).expect(201);
    await admin('post', other, {}).expect(201);
    const summary = await sales.call('get', '/audits/week').expect(200);
    assert.equal(summary.body.used, 2);
    assert.equal(summary.body.items.length, 1);
    await admin('get', '/audits/week?week=2026-12-09').expect(400);
    await save(12, false).expect(200);
    const paths = Array.from({ length: 12 }, () => make(p));
    // Keep a single loopback listener open for the entire wave. An agent using
    // Supertest's temporary listener closes it as soon as the first response finishes.
    const listener = fx.app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) =>
      listener.once('listening', resolve).once('error', reject),
    );
    const results = await (async () => {
      try {
        const agent = request.agent(listener);
        const login = await makeCaller(agent, '', fx.host)('post', '/auth/login', {
          username: 'sales-member',
          password: salesPassword,
        }).expect(200);
        const call = makeCaller(agent, login.body.csrf_token, fx.host);
        return await Promise.all(paths.map((url) => call('post', url, {})));
      } finally {
        await new Promise<void>((resolve, reject) =>
          listener.close((err) => (err ? reject(err) : resolve())),
        );
      }
    })();
    assert.equal(results.filter((r) => r.status === 201).length, 10);
    assert.equal(results.filter((r) => r.status === 409).length, 2);
    assert.equal((await admin('get', '/audits/week')).body.used, 12);
    assert.equal(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_events WHERE detail LIKE '%Private audit detail%'",
        )
        .pluck()
        .get(),
      0,
    );
  } finally {
    cleanup(fx.dir, db);
  }
});
