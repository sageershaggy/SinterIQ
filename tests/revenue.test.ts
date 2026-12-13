import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase, type DB } from '../server/database';
import { installCrmSchema } from '../server/crm-schema';
import { dealsBetween, recurringNow, revenueBetween } from '../server/revenue';
import { computeScorecard } from '../server/scorecard';
import type { Generate } from '../server/ai';
import { DEFAULT_SCORECARD_TARGETS, type ScorecardResponse } from '../shared/scorecard';
import type { RevenueDealsResponse } from '../shared/revenue';
import {
  RevenueDealsDrawerView,
  ScorecardStrip,
  ScorecardTable,
} from '../src/ScorecardView';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-revenue-admin-2026';
const bdaPassword = 'Disposable-revenue-bda-2026';
const salesPassword = 'Disposable-revenue-sales-2026';

// Fixed clock: Tuesday 2026-12-15 10:00:00 UTC (week starting Mon 2026-12-14).
const FIXED_NOW_MS = Date.parse('2026-12-15T10:00:00.000Z');
const fixedClock = () => FIXED_NOW_MS;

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

function tempDir(prefix = 'innovista-revenue-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture() {
  const dir = tempDir();
  const origin = 'https://revenue.example.com';
  const host = new URL(origin).host;
  const instance = createApp({ dataDir: dir, origin, generate: noAi, clock: fixedClock });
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
  const sales = await createUser('Sales Member', 'sales-member', salesPassword, 'sales');
  const outsiderSales = await createUser('Sales Outsider', 'sales-outsider', salesPassword, 'sales');

  const p1Res = await admin('post', '/projects', { name: 'Revenue One', description: 'One' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const projectId = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', { name: 'Revenue Two', description: 'Two' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const otherProjectId = p2Res.body.id as number;

  for (const member of [bda, sales]) {
    const assign = await admin('put', `/users/${member.id}/projects`, { project_ids: [projectId] });
    assert.equal(assign.status, 200, assign.text);
  }

  return {
    dir,
    host,
    app,
    db,
    adminId,
    admin,
    bda,
    sales,
    outsiderSales,
    projectId,
    otherProjectId,
  };
}

let seq = 0;

function insertLead(
  db: DB,
  projectId: number,
  opts: { name?: string; archivedAt?: string | null } = {},
): number {
  seq++;
  const name = opts.name ?? `RevenueCo-${seq} LLC`;
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const stamp = '2026-10-01T00:00:00.000Z';
  const row = db
    .prepare(
      `INSERT INTO leads
        (project_id, name, name_key, website, website_key, country, industry, notes,
         archived_at, created_at, updated_at)
       VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, ?, ?)`,
    )
    .run(projectId, name, key, opts.archivedAt ?? null, stamp, stamp);
  return Number(row.lastInsertRowid);
}

function insertStageEvent(
  db: DB,
  projectId: number,
  leadId: number,
  toStatus: string,
  createdAt: string,
  fromStatus = 'PROPOSAL',
): number {
  const row = db
    .prepare(
      `INSERT INTO lead_status_events
        (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, ?, ?, NULL, 'Manager QA', ?, 'person', '')`,
    )
    .run(projectId, leadId, fromStatus, toStatus, createdAt);
  return Number(row.lastInsertRowid);
}

function insertDeal(
  db: DB,
  projectId: number,
  leadId: number,
  createdById: number,
  opts: {
    outcome: 'WON' | 'LOST';
    plan?: string;
    monthlyValue?: number | null;
    setupFee?: number | null;
    currency?: string;
    lostReason?: string;
    createdAt?: string;
    updatedAt?: string;
  },
): number {
  const createdAt = opts.createdAt ?? '2026-12-09T10:00:00.000Z';
  const updatedAt = opts.updatedAt ?? createdAt;
  const row = db
    .prepare(
      `INSERT INTO deals
        (project_id, lead_id, outcome, plan, setup_fee, monthly_value, minimum_term_months,
         currency, lost_reason, created_by_id, created_by, created_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 6, ?, ?, ?, 'Manager QA', ?, NULL, ?)`,
    )
    .run(
      projectId,
      leadId,
      opts.outcome,
      opts.plan ?? (opts.outcome === 'WON' ? 'Growth' : ''),
      opts.setupFee ?? null,
      opts.monthlyValue === undefined ? null : opts.monthlyValue,
      opts.currency ?? 'USD',
      opts.lostReason ?? (opts.outcome === 'LOST' ? 'Budget' : ''),
      createdById,
      createdAt,
      updatedAt,
    );
  return Number(row.lastInsertRowid);
}

test('1. two Won deals (USD 1,500 + USD 1,000) and one Lost (USD 700) sum per outcome in the week', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId, { name: 'Alpha Co' });
    const l2 = insertLead(fx.db, fx.projectId, { name: 'Beta Co' });
    const l3 = insertLead(fx.db, fx.projectId, { name: 'Gamma Co' });

    insertStageEvent(fx.db, fx.projectId, l1, 'WON', '2026-12-08T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l1, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1500,
      setupFee: 500,
      currency: 'USD',
    });

    insertStageEvent(fx.db, fx.projectId, l2, 'WON', '2026-12-10T14:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l2, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1000,
      currency: 'USD',
    });

    insertStageEvent(fx.db, fx.projectId, l3, 'LOST', '2026-12-11T09:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l3, fx.adminId, {
      outcome: 'LOST',
      monthlyValue: 700,
      currency: 'USD',
    });

    const direct = revenueBetween(
      fx.db,
      fx.projectId,
      '2026-12-07T00:00:00.000Z',
      '2026-12-14T00:00:00.000Z',
    );
    assert.deepEqual(direct.revenue_added, [{ currency: 'USD', amount: 2500 }]);
    assert.deepEqual(direct.revenue_lost, [{ currency: 'USD', amount: 700 }]);
    assert.equal(direct.lost_without_value, 0);

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.weeks[0].revenue_added, [{ currency: 'USD', amount: 2500 }]);
    assert.deepEqual(body.weeks[0].revenue_lost, [{ currency: 'USD', amount: 700 }]);
    assert.equal(body.weeks[0].lost_without_value, 0);
    assert.deepEqual(body.month?.revenue_added, [{ currency: 'USD', amount: 2500 }]);
    assert.deepEqual(body.month?.revenue_lost, [{ currency: 'USD', amount: 700 }]);
    assert.equal(body.month?.lost_without_value, 0);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('2. Lost deal with NULL monthly_value adds no amount to revenue_lost and increments lost_without_value', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId, { name: 'NoValueLost Co' });
    insertStageEvent(fx.db, fx.projectId, l1, 'LOST', '2026-12-09T11:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l1, fx.adminId, {
      outcome: 'LOST',
      monthlyValue: null,
      currency: 'USD',
      lostReason: 'Went with incumbent',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.weeks[0].revenue_lost, []);
    assert.equal(body.weeks[0].lost_without_value, 1);
    assert.deepEqual(body.month?.revenue_lost, []);
    assert.equal(body.month?.lost_without_value, 1);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('3. currencies stay apart: one USD and one AED deal produce two entries, never a sum', async () => {
  const fx = await createFixture();
  try {
    const lUsd = insertLead(fx.db, fx.projectId, { name: 'USD Co' });
    const lAed = insertLead(fx.db, fx.projectId, { name: 'AED Co' });

    insertStageEvent(fx.db, fx.projectId, lUsd, 'WON', '2026-12-08T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, lUsd, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1500,
      currency: 'USD',
    });

    insertStageEvent(fx.db, fx.projectId, lAed, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, lAed, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 4000,
      currency: 'AED',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.weeks[0].revenue_added, [
      { currency: 'USD', amount: 1500 },
      { currency: 'AED', amount: 4000 },
    ]);
    assert.deepEqual(body.recurring_now, [
      { currency: 'USD', amount: 1500 },
      { currency: 'AED', amount: 4000 },
    ]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('4. period edge: Won at 2026-12-13T20:30Z falls in 2026-12-14 for Asia/Dubai and 2026-12-07 for UTC', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { name: 'Midnight Edge Co' });
    insertStageEvent(fx.db, fx.projectId, leadId, 'WON', '2026-12-13T20:30Z');
    insertDeal(fx.db, fx.projectId, leadId, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1800,
      currency: 'USD',
      createdAt: '2026-12-13T20:30Z',
    });

    const dubai = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=Asia/Dubai`,
    );
    assert.equal(dubai.status, 200, dubai.text);
    const dBody = dubai.body as ScorecardResponse;
    assert.equal(dBody.weeks[0].start, '2026-12-14');
    assert.deepEqual(dBody.weeks[0].revenue_added, [{ currency: 'USD', amount: 1800 }]);
    assert.equal(dBody.weeks[1].start, '2026-12-07');
    assert.deepEqual(dBody.weeks[1].revenue_added, []);

    const utc = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=UTC`,
    );
    assert.equal(utc.status, 200, utc.text);
    const uBody = utc.body as ScorecardResponse;
    assert.equal(uBody.weeks[0].start, '2026-12-14');
    assert.deepEqual(uBody.weeks[0].revenue_added, []);
    assert.equal(uBody.weeks[1].start, '2026-12-07');
    assert.deepEqual(uBody.weeks[1].revenue_added, [{ currency: 'USD', amount: 1800 }]);

    // Drill-down route agrees with the timezone boundary.
    const dubaiDeals = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-14&to=2026-12-20&outcome=WON&tz=Asia/Dubai`,
    );
    assert.equal(dubaiDeals.status, 200, dubaiDeals.text);
    assert.equal(dubaiDeals.body.deals.length, 1);

    const utcDeals = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-14&to=2026-12-20&outcome=WON&tz=UTC`,
    );
    assert.equal(utcDeals.status, 200, utcDeals.text);
    assert.equal(utcDeals.body.deals.length, 0);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('5. company Won in week 1 then moved to Lost in week 2 counts only under Lost in week 2', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { name: 'Flipped Deal Co' });
    // Week 1 (2026-12-07..13): Won.
    insertStageEvent(fx.db, fx.projectId, leadId, 'WON', '2026-12-08T10:00:00.000Z');
    // Week 2 (2026-12-14..20): Lost, deal updated to LOST.
    insertStageEvent(fx.db, fx.projectId, leadId, 'LOST', '2026-12-15T09:00:00.000Z', 'WON');
    insertDeal(fx.db, fx.projectId, leadId, fx.adminId, {
      outcome: 'LOST',
      monthlyValue: 2200,
      currency: 'USD',
      createdAt: '2026-12-08T10:00:00.000Z',
      updatedAt: '2026-12-15T09:00:00.000Z',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    // Week 2 (index 0, start 2026-12-14)
    assert.deepEqual(body.weeks[0].revenue_added, []);
    assert.deepEqual(body.weeks[0].revenue_lost, [{ currency: 'USD', amount: 2200 }]);
    // Week 1 (index 1, start 2026-12-07): shows nothing for it
    assert.deepEqual(body.weeks[1].revenue_added, []);
    assert.deepEqual(body.weeks[1].revenue_lost, []);
    assert.deepEqual(body.recurring_now, []);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('6. editing a deal on a later day does not move it between weeks (period follows stage event)', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { name: 'Edited Deal Co' });
    // Won stage event happened in week 1 (2026-12-08).
    insertStageEvent(fx.db, fx.projectId, leadId, 'WON', '2026-12-08T10:00:00.000Z');
    // Deal row created/edited in week 2 (2026-12-15) with updated monthly value.
    insertDeal(fx.db, fx.projectId, leadId, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 3100,
      currency: 'USD',
      createdAt: '2026-12-15T08:00:00.000Z',
      updatedAt: '2026-12-15T09:30:00.000Z',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    // Week 2 (2026-12-14): nothing
    assert.deepEqual(body.weeks[0].revenue_added, []);
    // Week 1 (2026-12-07): full updated value
    assert.deepEqual(body.weeks[1].revenue_added, [{ currency: 'USD', amount: 3100 }]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('7. company moved back from WON to PROPOSAL is excluded from recurring_now and all Won figures', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { name: 'Reverted Deal Co' });
    insertStageEvent(fx.db, fx.projectId, leadId, 'WON', '2026-12-08T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, leadId, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 5000,
      currency: 'USD',
    });
    // Moved back to PROPOSAL.
    insertStageEvent(fx.db, fx.projectId, leadId, 'PROPOSAL', '2026-12-09T12:00:00.000Z', 'WON');

    assert.deepEqual(recurringNow(fx.db, fx.projectId), []);
    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.recurring_now, []);
    assert.deepEqual(body.weeks[0].revenue_added, []);
    assert.deepEqual(body.weeks[1].revenue_added, []);
    assert.deepEqual(body.month?.revenue_added, []);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('8. recurring_now equals the sum of Won monthly values for all companies currently in WON', async () => {
  const fx = await createFixture();
  try {
    // Older Won deal (outside the 6-week scorecard window) still counts in recurring_now.
    const oldWon = insertLead(fx.db, fx.projectId, { name: 'Old Won Co' });
    insertStageEvent(fx.db, fx.projectId, oldWon, 'WON', '2026-08-15T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, oldWon, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 4000,
      currency: 'USD',
      createdAt: '2026-08-15T10:00:00.000Z',
    });

    const recentWon = insertLead(fx.db, fx.projectId, { name: 'Recent Won Co' });
    insertStageEvent(fx.db, fx.projectId, recentWon, 'WON', '2026-12-14T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, recentWon, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 2500,
      currency: 'USD',
    });

    const aedWon = insertLead(fx.db, fx.projectId, { name: 'AED Won Co' });
    insertStageEvent(fx.db, fx.projectId, aedWon, 'WON', '2026-12-14T11:00:00.000Z');
    insertDeal(fx.db, fx.projectId, aedWon, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 6000,
      currency: 'AED',
    });

    const lostLead = insertLead(fx.db, fx.projectId, { name: 'Lost Co' });
    insertStageEvent(fx.db, fx.projectId, lostLead, 'LOST', '2026-12-14T12:00:00.000Z');
    insertDeal(fx.db, fx.projectId, lostLead, fx.adminId, {
      outcome: 'LOST',
      monthlyValue: 1000,
      currency: 'USD',
    });

    const expected = [
      { currency: 'USD', amount: 6500 },
      { currency: 'AED', amount: 6000 },
    ];
    assert.deepEqual(recurringNow(fx.db, fx.projectId), expected);

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=2&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.recurring_now, expected);
    // Month only contains December's Won deals, not August's.
    assert.deepEqual(body.month?.revenue_added, [
      { currency: 'USD', amount: 2500 },
      { currency: 'AED', amount: 6000 },
    ]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('9. archived Won company is counted in weekly, monthly, recurring_now, and drill-down', async () => {
  const fx = await createFixture();
  try {
    const archivedLead = insertLead(fx.db, fx.projectId, {
      name: 'Archived Winner Co',
      archivedAt: '2026-12-12T00:00:00.000Z',
    });
    insertStageEvent(fx.db, fx.projectId, archivedLead, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, archivedLead, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1900,
      currency: 'USD',
    });

    const res = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(res.status, 200, res.text);
    const body = res.body as ScorecardResponse;
    assert.deepEqual(body.weeks[0].revenue_added, [{ currency: 'USD', amount: 1900 }]);
    assert.deepEqual(body.month?.revenue_added, [{ currency: 'USD', amount: 1900 }]);
    assert.deepEqual(body.recurring_now, [{ currency: 'USD', amount: 1900 }]);

    const dealsRes = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(dealsRes.status, 200, dealsRes.text);
    const dealsBody = dealsRes.body as RevenueDealsResponse;
    assert.equal(dealsBody.deals.length, 1);
    assert.equal(dealsBody.deals[0].name, 'Archived Winner Co');
    assert.equal(dealsBody.deals[0].archived, true);
    assert.deepEqual(dealsBody.totals, [{ currency: 'USD', amount: 1900 }]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('10. another project deals are never included across scorecard, recurring_now, or /revenue/deals', async () => {
  const fx = await createFixture();
  try {
    const p1Lead = insertLead(fx.db, fx.projectId, { name: 'Shared Name Co' });
    insertStageEvent(fx.db, fx.projectId, p1Lead, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, p1Lead, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1100,
      currency: 'USD',
    });

    const p2Lead = insertLead(fx.db, fx.otherProjectId, { name: 'Shared Name Co' });
    insertStageEvent(fx.db, fx.otherProjectId, p2Lead, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.otherProjectId, p2Lead, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 9999,
      currency: 'USD',
    });

    const sc = await fx.admin(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(sc.status, 200, sc.text);
    assert.deepEqual(sc.body.weeks[0].revenue_added, [{ currency: 'USD', amount: 1100 }]);
    assert.deepEqual(sc.body.recurring_now, [{ currency: 'USD', amount: 1100 }]);

    const deals = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(deals.status, 200, deals.text);
    assert.equal(deals.body.deals.length, 1);
    assert.equal(deals.body.deals[0].lead_id, p1Lead);
    assert.deepEqual(deals.body.totals, [{ currency: 'USD', amount: 1100 }]);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('11. roles: BDA gets 403 on /revenue/deals and no revenue keys on scorecard; Sales 200 assigned / 404 unassigned; Admin 200', async () => {
  const fx = await createFixture();
  try {
    const leadId = insertLead(fx.db, fx.projectId, { name: 'Confidential Deal Co' });
    insertStageEvent(fx.db, fx.projectId, leadId, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, leadId, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 4500,
      currency: 'USD',
    });

    // BDA -> 403 on /revenue/deals (assigned and unassigned projects alike, before project read).
    const bdaDeals = await fx.bda.call(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(bdaDeals.status, 403, bdaDeals.text);

    const bdaOtherDeals = await fx.bda.call(
      'get',
      `/projects/${fx.otherProjectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(bdaOtherDeals.status, 403, bdaOtherDeals.text);

    // BDA -> 200 on scorecard, but ZERO revenue keys or values anywhere in the response.
    const bdaSc = await fx.bda.call(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=2&tz=UTC`,
    );
    assert.equal(bdaSc.status, 200, bdaSc.text);
    assert.equal('month' in bdaSc.body, false);
    assert.equal('recurring_now' in bdaSc.body, false);
    assert.equal('revenue' in bdaSc.body, false);
    for (const w of bdaSc.body.weeks) {
      assert.equal('revenue_added' in w, false);
      assert.equal('revenue_lost' in w, false);
      assert.equal('lost_without_value' in w, false);
    }
    const bdaJson = JSON.stringify(bdaSc.body);
    assert.ok(!bdaJson.includes('revenue'), 'BDA scorecard must not contain any revenue key');
    assert.ok(!bdaJson.includes('4500'), 'BDA scorecard must not contain deal amount');

    // Sales -> 200 on assigned project (both routes), 404 on unassigned project.
    const salesSc = await fx.sales.call(
      'get',
      `/projects/${fx.projectId}/scorecard?week=2026-12-09&weeks=1&tz=UTC`,
    );
    assert.equal(salesSc.status, 200, salesSc.text);
    assert.deepEqual(salesSc.body.weeks[0].revenue_added, [{ currency: 'USD', amount: 4500 }]);
    assert.deepEqual(salesSc.body.recurring_now, [{ currency: 'USD', amount: 4500 }]);

    const salesDeals = await fx.sales.call(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(salesDeals.status, 200, salesDeals.text);
    assert.equal(salesDeals.body.deals.length, 1);

    const salesUnassigned = await fx.sales.call(
      'get',
      `/projects/${fx.otherProjectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(salesUnassigned.status, 404, salesUnassigned.text);

    const outsiderSalesDeals = await fx.outsiderSales.call(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(outsiderSalesDeals.status, 404, outsiderSalesDeals.text);

    // Admin -> 200 on both projects.
    const adminDeals = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(adminDeals.status, 200, adminDeals.text);

    const adminOtherDeals = await fx.admin(
      'get',
      `/projects/${fx.otherProjectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON&tz=UTC`,
    );
    assert.equal(adminOtherDeals.status, 200, adminOtherDeals.text);

    // Unauthenticated -> 401.
    const unauth = await request(fx.app)
      .get(`/api/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=WON`)
      .set('Host', fx.host);
    assert.equal(unauth.status, 401);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('12. validation: outcome=OTHER, from > to, 400-day range, from=2026-02-30, bad tz all return 400', async () => {
  const fx = await createFixture();
  try {
    const invalidQueries = [
      'from=2026-12-07&to=2026-12-13&outcome=OTHER',
      'from=2026-12-14&to=2026-12-07&outcome=WON',
      'from=2026-01-01&to=2027-02-05&outcome=WON', // 401-day inclusive span (> 370)
      'from=2026-02-30&to=2026-03-05&outcome=WON',
      'from=2026-12-07&to=2026-02-30&outcome=LOST',
      'from=2026-12-07&to=2026-12-13', // missing outcome
      'to=2026-12-13&outcome=WON', // missing from
      'from=2026-12-07&outcome=WON', // missing to
      'from=2026-12-07&to=2026-12-13&outcome=WON&tz=Mars/Olympus',
    ];
    for (const qs of invalidQueries) {
      const res = await fx.admin('get', `/projects/${fx.projectId}/revenue/deals?${qs}`);
      assert.equal(res.status, 400, `Expected 400 for "${qs}", got ${res.status}: ${res.text}`);
    }

    // Same-day range (from === to) and 365-day range are valid (200).
    const sameDay = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-09&to=2026-12-09&outcome=WON&tz=UTC`,
    );
    assert.equal(sameDay.status, 200, sameDay.text);

    const yearRange = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-01-01&to=2026-12-31&outcome=LOST&tz=UTC`,
    );
    assert.equal(yearRange.status, 200, yearRange.text);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('13. query count: scorecard adds exactly one revenue query per call, not one per week (spy on db.prepare)', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId, { name: 'Spy Co 1' });
    insertStageEvent(fx.db, fx.projectId, l1, 'WON', '2026-12-08T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l1, fx.adminId, {
      outcome: 'WON',
      monthlyValue: 1500,
      currency: 'USD',
    });

    const origPrepare = fx.db.prepare;
    let prepared: string[] = [];
    let dealExecutions = 0;
    fx.db.prepare = ((sql: string) => {
      prepared.push(sql);
      const stmt = origPrepare.call(fx.db, sql);
      if (/\bdeals\b/i.test(sql)) {
        const origAll = stmt.all.bind(stmt) as (...args: unknown[]) => unknown[];
        return new Proxy(stmt, {
          get(target, prop) {
            if (prop === 'all') {
              return (...args: unknown[]) => {
                dealExecutions += 1;
                return origAll(...args);
              };
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return stmt;
    }) as typeof fx.db.prepare;

    try {
      // Direct computeScorecard: 6 weeks with revenue vs without revenue -> diff is exactly 1 prepare.
      prepared = [];
      dealExecutions = 0;
      computeScorecard(
        fx.db,
        fx.projectId,
        { week: '2026-12-15', weeks: '6', tz: 'UTC' },
        fixedClock,
        { includeRevenue: true },
      );
      const withRevTotal = prepared.length;
      const withRevDealsPrepares = prepared.filter((s) => /\bdeals\b/i.test(s)).length;
      assert.equal(withRevDealsPrepares, 1, 'Expected 1 deals prepare for 6-week scorecard');
      assert.equal(dealExecutions, 1, 'Expected 1 deals query execution for 6-week scorecard');

      prepared = [];
      dealExecutions = 0;
      computeScorecard(
        fx.db,
        fx.projectId,
        { week: '2026-12-15', weeks: '6', tz: 'UTC' },
        fixedClock,
        { includeRevenue: false },
      );
      const withoutRevTotal = prepared.length;
      const withoutRevDealsPrepares = prepared.filter((s) => /\bdeals\b/i.test(s)).length;
      assert.equal(withoutRevDealsPrepares, 0, 'BDA scorecard must run 0 deals queries');
      assert.equal(dealExecutions, 0);
      assert.equal(
        withRevTotal - withoutRevTotal,
        1,
        'Scorecard with revenue must add exactly 1 db.prepare call over BDA scorecard',
      );

      // Over HTTP as admin for 6 weeks -> still 1 deals query.
      prepared = [];
      dealExecutions = 0;
      const res = await fx.admin(
        'get',
        `/projects/${fx.projectId}/scorecard?week=2026-12-15&weeks=6&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      assert.equal(prepared.filter((s) => /\bdeals\b/i.test(s)).length, 1);
      assert.equal(dealExecutions, 1);
    } finally {
      fx.db.prepare = origPrepare;
    }
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('14. drill-down /revenue/deals returns rows matching totals, setup_fee in drill-down only, and NULL lost values', async () => {
  const fx = await createFixture();
  try {
    const l1 = insertLead(fx.db, fx.projectId, { name: 'Won Enterprise Co' });
    const l2 = insertLead(fx.db, fx.projectId, { name: 'Lost Valued Co' });
    const l3 = insertLead(fx.db, fx.projectId, { name: 'Lost Blank Co' });

    insertStageEvent(fx.db, fx.projectId, l1, 'WON', '2026-12-09T10:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l1, fx.adminId, {
      outcome: 'WON',
      plan: 'Enterprise',
      monthlyValue: 3000,
      setupFee: 1200,
      currency: 'USD',
    });

    insertStageEvent(fx.db, fx.projectId, l2, 'LOST', '2026-12-09T11:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l2, fx.adminId, {
      outcome: 'LOST',
      plan: 'Starter',
      monthlyValue: 500,
      currency: 'USD',
      lostReason: 'Price',
    });

    insertStageEvent(fx.db, fx.projectId, l3, 'LOST', '2026-12-10T11:00:00.000Z');
    insertDeal(fx.db, fx.projectId, l3, fx.adminId, {
      outcome: 'LOST',
      plan: '',
      monthlyValue: null,
      currency: 'USD',
      lostReason: 'Timing',
    });

    const wonDeals = dealsBetween(
      fx.db,
      fx.projectId,
      '2026-12-07T00:00:00.000Z',
      '2026-12-14T00:00:00.000Z',
      'WON',
    );
    assert.equal(wonDeals.length, 1);
    assert.equal(wonDeals[0].lead_id, l1);
    assert.equal(wonDeals[0].name, 'Won Enterprise Co');
    assert.equal(wonDeals[0].plan, 'Enterprise');
    assert.equal(wonDeals[0].monthly_value, 3000);
    assert.equal(wonDeals[0].setup_fee, 1200);
    assert.equal(wonDeals[0].currency, 'USD');

    const lostRes = await fx.admin(
      'get',
      `/projects/${fx.projectId}/revenue/deals?from=2026-12-07&to=2026-12-13&outcome=LOST&tz=UTC`,
    );
    assert.equal(lostRes.status, 200, lostRes.text);
    const lostBody = lostRes.body as RevenueDealsResponse;
    assert.equal(lostBody.from, '2026-12-07');
    assert.equal(lostBody.to, '2026-12-13');
    assert.equal(lostBody.outcome, 'LOST');
    assert.equal(lostBody.deals.length, 2);
    assert.deepEqual(lostBody.totals, [{ currency: 'USD', amount: 500 }]);
    const blankDeal = lostBody.deals.find((d) => d.lead_id === l3);
    assert.ok(blankDeal);
    assert.strictEqual(blankDeal.monthly_value, null);
  } finally {
    cleanup(fx.dir, fx.db);
  }
});

test('15. UI render: Manager/Sales see dark revenue cell, multi-currency lines, columns, unvalued lost count, drawer; BDA sees none', () => {
  const sampleData: ScorecardResponse = {
    tz: 'Asia/Dubai',
    by: 'none',
    targets: DEFAULT_SCORECARD_TARGETS,
    month: {
      start: '2026-12-01',
      end: '2026-12-31',
      revenue_added: [
        { currency: 'USD', amount: 2500 },
        { currency: 'AED', amount: 4000 },
      ],
      revenue_lost: [{ currency: 'USD', amount: 500 }],
      lost_without_value: 2,
    },
    recurring_now: [{ currency: 'USD', amount: 6500 }],
    weeks: [
      {
        start: '2026-12-07',
        end: '2026-12-14',
        total: {
          contacts: 100,
          emails: 200,
          emailed: 100,
          replied: 5,
          reply_rate: 5,
          positive: 3,
          audits: 2,
          calls_booked: 2,
          calls_held: 2,
          proposals: 2,
          wins: 2,
          bounced: 1,
          bounce_rate: 0.5,
        },
        rows: [],
        revenue_added: [
          { currency: 'USD', amount: 2500 },
          { currency: 'AED', amount: 4000 },
        ],
        revenue_lost: [{ currency: 'USD', amount: 500 }],
        lost_without_value: 2,
      },
    ],
  };

  // Manager / Sales strip shows dark cell with all required wording.
  const managerStrip = renderToStaticMarkup(
    React.createElement(ScorecardStrip, {
      week: sampleData.weeks[0],
      targets: sampleData.targets,
      month: sampleData.month,
      recurringNow: sampleData.recurring_now,
      showRevenue: true,
      open: false,
      onToggle: () => {},
    }),
  );
  for (const text of [
    'Monthly revenue added',
    'USD 2,500',
    '+ AED 4,000',
    'Lost this month: USD 500',
    'Recurring now: USD 6,500',
    '2 lost deals have no value',
  ]) {
    assert.ok(managerStrip.includes(text), `Manager strip must show "${text}": ${managerStrip}`);
  }

  // Manager / Sales table shows Revenue added & Revenue lost columns.
  const managerTable = renderToStaticMarkup(
    React.createElement(ScorecardTable, {
      data: sampleData,
      by: 'none',
      onChangeBy: () => {},
      isAdmin: true,
      showRevenue: true,
    }),
  );
  for (const text of ['Revenue added', 'Revenue lost', 'USD 2,500', '+ AED 4,000', 'USD 500', '2 lost deals have no value']) {
    assert.ok(managerTable.includes(text), `Manager table must show "${text}"`);
  }

  // BDA sees none of the revenue UI even if rendered.
  const bdaStrip = renderToStaticMarkup(
    React.createElement(ScorecardStrip, {
      week: sampleData.weeks[0],
      targets: sampleData.targets,
      showRevenue: false,
      open: false,
      onToggle: () => {},
    }),
  );
  assert.ok(!bdaStrip.includes('Monthly revenue added'));
  assert.ok(!bdaStrip.includes('Lost this month'));
  assert.ok(!bdaStrip.includes('Recurring now'));
  assert.ok(!bdaStrip.includes('2,500'));

  const bdaTable = renderToStaticMarkup(
    React.createElement(ScorecardTable, {
      data: {
        tz: sampleData.tz,
        by: 'none',
        targets: sampleData.targets,
        weeks: [
          {
            start: sampleData.weeks[0].start,
            end: sampleData.weeks[0].end,
            total: sampleData.weeks[0].total,
            rows: [],
          },
        ],
      },
      by: 'none',
      onChangeBy: () => {},
      isAdmin: false,
      showRevenue: false,
    }),
  );
  assert.ok(!bdaTable.includes('Revenue added'));
  assert.ok(!bdaTable.includes('Revenue lost'));
  assert.ok(!bdaTable.includes('2,500'));

  // Drawer renders "No value recorded" for a lost deal with NULL monthly value.
  const drawerHtml = renderToStaticMarkup(
    React.createElement(RevenueDealsDrawerView, {
      projectId: 7,
      title: 'Revenue lost · 7 Dec',
      from: '2026-12-07',
      to: '2026-12-13',
      tz: 'Asia/Dubai',
      loading: false,
      error: '',
      data: {
        from: '2026-12-07',
        to: '2026-12-13',
        outcome: 'LOST',
        totals: [{ currency: 'USD', amount: 500 }],
        deals: [
          {
            lead_id: 11,
            name: 'Valued Lost Co',
            plan: 'Starter',
            monthly_value: 500,
            setup_fee: null,
            currency: 'USD',
            closed_at: '2026-12-09T10:00:00.000Z',
            lost_reason: 'Budget',
            archived: false,
          },
          {
            lead_id: 12,
            name: 'Unvalued Lost Co',
            plan: '',
            monthly_value: null,
            setup_fee: null,
            currency: 'USD',
            closed_at: '2026-12-10T10:00:00.000Z',
            lost_reason: 'No reply',
            archived: false,
          },
        ],
      },
      onClose: () => {},
    }),
  );
  assert.ok(drawerHtml.includes('Valued Lost Co'));
  assert.ok(drawerHtml.includes('USD 500'));
  assert.ok(drawerHtml.includes('Unvalued Lost Co'));
  assert.ok(drawerHtml.includes('No value recorded'));
});

test('16. lead_status_events_to index is installed and idempotent', () => {
  const dir = tempDir();
  const { db } = openDatabase(dir);
  try {
    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>
    ).map((r) => r.name);
    assert.ok(indexes.includes('lead_status_events_to'), 'Missing lead_status_events_to index');
    // Re-running installCrmSchema is idempotent.
    installCrmSchema(db);
  } finally {
    cleanup(dir, db);
  }
});
