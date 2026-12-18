import {migrateOpportunities} from '../server/opportunities-schema';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { ScorecardResponse } from '../shared/scorecard';

const adminPassword = 'Disposable-targets-admin-2026';
const bdaPassword = 'Disposable-targets-bda-2026';
const salesPassword = 'Disposable-targets-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string, host: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function createFixture(initialIso = '2026-12-15T10:00:00.000Z') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-rev-targets-'));
  const origin = 'https://targets.example.com';
  const host = new URL(origin).host;
  let nowMs = Date.parse(initialIso);
  const clock = () => nowMs;
  const setClock = (iso: string) => {
    nowMs = Date.parse(iso);
  };
  const { app, db } = createApp({ dataDir: dir, origin, generate: noAi, clock });

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);
  const adminId = setup.body.user.id as number;

  async function createUser(name: string, username: string, password: string, role: 'researcher' | 'sales') {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id: created.body.id as number, call: makeCaller(agent, login.body.csrf_token, host) };
  }

  const bda = await createUser('BDA Member', 'bda-member', bdaPassword, 'researcher');
  const sales = await createUser('Sales Member', 'sales-member', salesPassword, 'sales');
  const outsider = await createUser('BDA Outsider', 'bda-outsider', bdaPassword, 'researcher');

  const p1 = (await admin('post', '/projects', { name: 'Targets P1', description: 'One' })).body;
  const p2 = (await admin('post', '/projects', { name: 'Targets P2', description: 'Two' })).body;
  for (const member of [bda, sales]) {
    assert.equal((await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] })).status, 200);
  }

  let seq = 0;
  function seedOpenDeal(
    projectId: number,
    opts: {
      stage?: string;
      expectedValue: number | null;
      expectedCurrency: string | null;
      expectedCloseDate: string | null;
      confidence: 'likely' | 'possible' | 'long_shot' | null;
      laterOn?: string | null;
      archivedAt?: string | null;
    },
  ) {
    seq++;
    const name = `PipelineCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = '2026-12-01T00:00:00.000Z';
    const leadId = Number(
      db
        .prepare(
          `INSERT INTO leads (project_id, name, name_key, website, website_key, country, industry, notes, archived_at, created_at, updated_at)
           VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, ?, ?)`,
        )
        .run(projectId, name, key, opts.archivedAt ?? null, stamp, stamp).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'NEW', ?, ?, 'Manager QA', ?, 'person', '')`,
    ).run(projectId, leadId, opts.stage ?? 'PROPOSAL', adminId, stamp);
    db.prepare(
      `INSERT INTO sales_handoffs
        (project_id, lead_id, note, source, given_by_id, given_by, given_at,
         later_on, expected_value, expected_currency, expected_close_date, confidence)
       VALUES (?, ?, 'Open deal', 'NOTE', ?, 'Manager QA', ?, ?, ?, ?, ?, ?)`,
    ).run(
      projectId,
      leadId,
      adminId,
      stamp,
      opts.laterOn ?? null,
      opts.expectedValue,
      opts.expectedCurrency,
      opts.expectedCloseDate,
      opts.confidence,
    );
    migrateOpportunities(db);
    return leadId;
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { app, db, admin, adminId, bda, sales, outsider, p1, p2, seedOpenDeal, setClock, dispose };
}

test('1. Monthly revenue targets per project, month and currency: Manager sets per month; BDA & Sales read; View as & archived blocked', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    // Default empty targets for current month (2026-12).
    for (const caller of [f.admin, f.bda.call, f.sales.call]) {
      const res = await caller('get', `/projects/${f.p1.id}/scorecard/revenue-targets`);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.month, '2026-12');
      assert.deepEqual(res.body.targets, []);
    }

    // Outsider gets 404.
    assert.equal((await f.outsider.call('get', `/projects/${f.p1.id}/scorecard/revenue-targets`)).status, 404);

    const decPayload = {
      month: '2026-12',
      targets: [
        { currency: 'USD', amount: 25000 },
        { currency: 'AED', amount: 90000 },
      ],
    };
    const janPayload = {
      month: '2027-01',
      targets: [{ currency: 'USD', amount: 40000 }],
    };

    // BDA and Sales cannot PUT targets -> 403.
    assert.equal((await f.bda.call('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, decPayload)).status, 403);
    assert.equal((await f.sales.call('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, decPayload)).status, 403);

    // Validation: bad month, bad currency, negative amount, duplicate currency -> 400.
    assert.equal(
      (await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, { month: '2026-13', targets: [] })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, { targets: [{ currency: 'ZZZ', amount: 1000 }] })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, { targets: [{ currency: 'USD', amount: -5 }] })).status,
      400,
    );
    assert.equal(
      (await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, {
        targets: [
          { currency: 'USD', amount: 1000 },
          { currency: 'usd', amount: 2000 },
        ],
      })).status,
      400,
    );

    // Manager sets separate targets for 2026-12 and 2027-01 on P1; P2 stays independent.
    const savedDec = await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, decPayload);
    assert.equal(savedDec.status, 200, savedDec.text);
    assert.equal(savedDec.body.month, '2026-12');
    assert.deepEqual(savedDec.body.targets, [
      { currency: 'USD', amount: 25000 },
      { currency: 'AED', amount: 90000 },
    ]);

    const savedJan = await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, janPayload);
    assert.equal(savedJan.status, 200, savedJan.text);
    assert.equal(savedJan.body.month, '2027-01');
    assert.deepEqual(savedJan.body.targets, [{ currency: 'USD', amount: 40000 }]);

    // Reading Dec still returns Dec targets; reading Jan returns Jan targets; P2 is empty.
    const readDec = await f.bda.call('get', `/projects/${f.p1.id}/scorecard/revenue-targets?month=2026-12`);
    assert.deepEqual(readDec.body.targets, [
      { currency: 'USD', amount: 25000 },
      { currency: 'AED', amount: 90000 },
    ]);
    const readJan = await f.sales.call('get', `/projects/${f.p1.id}/scorecard/revenue-targets?month=2027-01`);
    assert.deepEqual(readJan.body.targets, [{ currency: 'USD', amount: 40000 }]);
    const p2Targets = await f.admin('get', `/projects/${f.p2.id}/scorecard/revenue-targets?month=2026-12`);
    assert.deepEqual(p2Targets.body.targets, []);

    // View as blocks PUT -> 403.
    await f.admin('post', '/admin/view-as', { account_id: f.bda.id }).expect(200);
    assert.equal((await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, decPayload)).status, 403);
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks PUT -> 409.
    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    assert.equal((await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, decPayload)).status, 409);
  } finally {
    f.dispose();
  }
});

test('2. Forecast contract: weighted precision & final rounding, no-confidence, no-date, Later excluded, reopened deals count again, mixed currencies, month-end timezone boundary', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, {
      month: '2026-12',
      targets: [
        { currency: 'USD', amount: 10000 },
        { currency: 'AED', amount: 50000 },
      ],
    }).expect(200);
    await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, {
      month: '2027-01',
      targets: [{ currency: 'USD', amount: 99000 }],
    }).expect(200);

    // Full-precision weighting summed before rounding:
    // Two USD deals of 333 at long_shot (0.1): 33.3 + 33.3 = 66.6 -> rounds to 67 (NOT 33 + 33 = 66).
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 333,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'long_shot',
    });
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 333,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-12',
      confidence: 'long_shot',
    });
    // USD 10,000 likely (0.7 -> 7,000) + USD 5,000 possible (0.4 -> 2,000)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 10000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-20',
      confidence: 'likely',
    });
    f.seedOpenDeal(f.p1.id, {
      stage: 'CALL_BOOKED',
      expectedValue: 5000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-31',
      confidence: 'possible',
    });
    // USD 3,000 with NO confidence in Dec -> counted in unweighted and no_confidence, NOT in weighted!
    f.seedOpenDeal(f.p1.id, {
      stage: 'REPLIED',
      expectedValue: 3000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-19',
      confidence: null,
    });
    // AED 20,000 possible (0.4 -> 8,000)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 20000,
      expectedCurrency: 'AED',
      expectedCloseDate: '2026-12-18',
      confidence: 'possible',
    });
    // EUR 4,500 with NO close date -> shown in expected_no_date, NOT in any month!
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 4500,
      expectedCurrency: 'EUR',
      expectedCloseDate: null,
      confidence: 'likely',
    });

    // Old deal without any forecast fields (all null) -> stays valid, ignored cleanly.
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: null,
      expectedCurrency: null,
      expectedCloseDate: null,
      confidence: null,
    });

    // Excluded deals:
    // 1. Closing in Jan 2027 (counted in Jan, not Dec)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 10000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2027-01-05',
      confidence: 'likely',
    });
    // 2. Closed WON (not open)
    const wonLeadId = f.seedOpenDeal(f.p1.id, {
      stage: 'WON',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
    });
    // 3. Closed LOST (not open)
    f.seedOpenDeal(f.p1.id, {
      stage: 'LOST',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
    });
    // 4. Stage LATER (excluded!)
    f.seedOpenDeal(f.p1.id, {
      stage: 'LATER',
      laterOn: '2026-12-25',
      expectedValue: 40000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-20',
      confidence: 'likely',
    });
    f.seedOpenDeal(f.p1.id, {
      stage: 'LATER',
      laterOn: null,
      expectedValue: 40000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-20',
      confidence: 'likely',
    });
    // 5. Archived lead (excluded!)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
      archivedAt: '2026-12-12T00:00:00.000Z',
    });
    // 6. Other project
    f.seedOpenDeal(f.p2.id, {
      stage: 'PROPOSAL',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
    });

    // Manager, Sales AND BDA all receive the exact same forecast & targets.
    for (const caller of [f.admin, f.sales.call, f.bda.call]) {
      const res = await caller(
        'get',
        `/projects/${f.p1.id}/scorecard?week=2026-12-15&weeks=1&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      const body = res.body as ScorecardResponse;
      assert.equal(body.revenue_targets_month, '2026-12');
      assert.deepEqual(body.revenue_targets, [
        { currency: 'USD', amount: 10000 },
        { currency: 'AED', amount: 50000 },
      ]);
      // USD weighted: 7000 + 2000 + round(66.6) = 9067; AED: 8000
      assert.deepEqual(body.month?.expected_weighted, [
        { currency: 'USD', amount: 9067 },
        { currency: 'AED', amount: 8000 },
      ]);
      // USD unweighted: 10000 + 5000 + 333 + 333 + 3000 (no confidence) = 18666; AED: 20000
      assert.deepEqual(body.month?.expected_unweighted, [
        { currency: 'USD', amount: 18666 },
        { currency: 'AED', amount: 20000 },
      ]);
      assert.deepEqual(body.month?.expected_no_confidence, [{ currency: 'USD', amount: 3000 }]);
      assert.equal(body.month?.expected_no_confidence_count, 1);
      assert.deepEqual(body.expected_no_date, [{ currency: 'EUR', amount: 4500 }]);
      assert.equal(body.expected_no_date_count, 1);
    }

    // Reopened deal: move wonLeadId (USD 50,000 likely -> 35,000 weighted) back to PROPOSAL -> counts again!
    f.db
      .prepare(
        `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
         VALUES (?, ?, 'WON', 'PROPOSAL', ?, 'Manager QA', '2026-12-15T11:00:00.000Z', 'person', 'Reopened')`,
      )
      .run(f.p1.id, wonLeadId, f.adminId);

    const afterReopen = (
      await f.admin('get', `/projects/${f.p1.id}/scorecard?week=2026-12-15&weeks=1&tz=UTC`).expect(200)
    ).body as ScorecardResponse;
    assert.deepEqual(afterReopen.month?.expected_weighted, [
      { currency: 'USD', amount: 44067 }, // 9067 + 35000
      { currency: 'AED', amount: 8000 },
    ]);
    assert.deepEqual(afterReopen.month?.expected_unweighted, [
      { currency: 'USD', amount: 68666 }, // 18666 + 50000
      { currency: 'AED', amount: 20000 },
    ]);

    // Month-end boundary in workspace time zone (Asia/Dubai default):
    // At 2026-12-31T21:00:00Z, Dubai is 2027-01-01 01:00 -> active month is 2027-01!
    f.setClock('2026-12-31T21:00:00.000Z');
    const dubaiNow = (
      await f.admin('get', `/projects/${f.p1.id}/scorecard?weeks=1`).expect(200)
    ).body as ScorecardResponse;
    assert.equal(dubaiNow.revenue_targets_month, '2027-01');
    assert.deepEqual(dubaiNow.revenue_targets, [{ currency: 'USD', amount: 99000 }]);
    assert.deepEqual(dubaiNow.month?.expected_weighted, [{ currency: 'USD', amount: 7000 }]);
    assert.deepEqual(dubaiNow.month?.expected_unweighted, [{ currency: 'USD', amount: 10000 }]);

    // Same instant in UTC is still 2026-12!
    const utcNow = (
      await f.admin('get', `/projects/${f.p1.id}/scorecard?weeks=1&tz=UTC`).expect(200)
    ).body as ScorecardResponse;
    assert.equal(utcNow.revenue_targets_month, '2026-12');
    assert.deepEqual(utcNow.revenue_targets, [
      { currency: 'USD', amount: 10000 },
      { currency: 'AED', amount: 50000 },
    ]);
  } finally {
    f.dispose();
  }
});
