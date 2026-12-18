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

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-rev-targets-'));
  const origin = 'https://targets.example.com';
  const host = new URL(origin).host;
  const clock = () => Date.parse('2026-12-15T10:00:00.000Z');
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
         expected_value, expected_currency, expected_close_date, confidence)
       VALUES (?, ?, 'Open deal', 'NOTE', ?, 'Manager QA', ?, ?, ?, ?, ?)`,
    ).run(
      projectId,
      leadId,
      adminId,
      stamp,
      opts.expectedValue,
      opts.expectedCurrency,
      opts.expectedCloseDate,
      opts.confidence,
    );
    return leadId;
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { app, db, admin, bda, sales, outsider, p1, p2, seedOpenDeal, dispose };
}

test('1. Monthly revenue target per project and currency: Manager sets it; BDA & Sales read it; View as & archived blocked', async () => {
  const f = await createFixture();
  try {
    // Default empty targets.
    for (const caller of [f.admin, f.bda.call, f.sales.call]) {
      const res = await caller('get', `/projects/${f.p1.id}/scorecard/revenue-targets`);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.body.targets, []);
    }

    // Outsider gets 404.
    assert.equal((await f.outsider.call('get', `/projects/${f.p1.id}/scorecard/revenue-targets`)).status, 404);

    // BDA and Sales cannot PUT targets -> 403.
    const payload = {
      targets: [
        { currency: 'USD', amount: 25000 },
        { currency: 'AED', amount: 90000 },
      ],
    };
    assert.equal((await f.bda.call('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, payload)).status, 403);
    assert.equal((await f.sales.call('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, payload)).status, 403);

    // Validation: bad currency, negative amount, duplicate currency -> 400.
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

    // Manager sets targets on P1; P2 stays independent.
    const saved = await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, payload);
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body.targets, [
      { currency: 'USD', amount: 25000 },
      { currency: 'AED', amount: 90000 },
    ]);

    const p2Targets = await f.admin('get', `/projects/${f.p2.id}/scorecard/revenue-targets`);
    assert.deepEqual(p2Targets.body.targets, []);

    // View as blocks PUT -> 403.
    await f.admin('post', '/admin/view-as', { account_id: f.bda.id }).expect(200);
    assert.equal((await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, payload)).status, 403);
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks PUT -> 409.
    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    assert.equal((await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, payload)).status, 409);
  } finally {
    f.dispose();
  }
});

test('2. Scorecard returns weighted (0.7 / 0.4 / 0.1) and unweighted expected revenue for the month plus monthly revenue targets to Manager, Sales and BDA', async () => {
  const f = await createFixture();
  try {
    await f.admin('put', `/projects/${f.p1.id}/scorecard/revenue-targets`, {
      targets: [
        { currency: 'USD', amount: 10000 },
        { currency: 'AED', amount: 50000 },
      ],
    }).expect(200);

    // Open deals closing in December 2026:
    // USD 10,000 likely (0.7 -> 7,000)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 10000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-20',
      confidence: 'likely',
    });
    // USD 5,000 possible (0.4 -> 2,000)
    f.seedOpenDeal(f.p1.id, {
      stage: 'CALL_BOOKED',
      expectedValue: 5000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-31',
      confidence: 'possible',
    });
    // USD 2,000 long_shot (0.1 -> 200)
    f.seedOpenDeal(f.p1.id, {
      stage: 'REPLIED',
      expectedValue: 2000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-01',
      confidence: 'long_shot',
    });
    // AED 20,000 possible (0.4 -> 8,000)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 20000,
      expectedCurrency: 'AED',
      expectedCloseDate: '2026-12-18',
      confidence: 'possible',
    });

    // Excluded deals:
    // 1. Closing in January 2027 (outside month)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 99000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2027-01-05',
      confidence: 'likely',
    });
    // 2. Closed WON (not open)
    f.seedOpenDeal(f.p1.id, {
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
    // 4. Archived lead (not open)
    f.seedOpenDeal(f.p1.id, {
      stage: 'PROPOSAL',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
      archivedAt: '2026-12-12T00:00:00.000Z',
    });
    // 5. Other project
    f.seedOpenDeal(f.p2.id, {
      stage: 'PROPOSAL',
      expectedValue: 50000,
      expectedCurrency: 'USD',
      expectedCloseDate: '2026-12-10',
      confidence: 'likely',
    });

    // Manager, Sales AND BDA all receive the same expected revenue and monthly targets.
    for (const caller of [f.admin, f.sales.call, f.bda.call]) {
      const res = await caller(
        'get',
        `/projects/${f.p1.id}/scorecard?week=2026-12-15&weeks=1&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      const body = res.body as ScorecardResponse;
      assert.deepEqual(body.revenue_targets, [
        { currency: 'USD', amount: 10000 },
        { currency: 'AED', amount: 50000 },
      ]);
      assert.deepEqual(body.month?.expected_weighted, [
        { currency: 'USD', amount: 9200 },
        { currency: 'AED', amount: 8000 },
      ]);
      assert.deepEqual(body.month?.expected_unweighted, [
        { currency: 'USD', amount: 17000 },
        { currency: 'AED', amount: 20000 },
      ]);
    }
  } finally {
    f.dispose();
  }
});
