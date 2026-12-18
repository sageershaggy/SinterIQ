import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { computeCampaignAttribution } from '../shared/campaigns';
import type { Generate } from '../server/ai';

const ORIGIN = 'https://c4-camp.example.com';
const HOST = 'c4-camp.example.com';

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

test('pure attribution maths: first-touch vs even-split across multiple campaigns and currencies', () => {
  const deals = [
    // Lead 1 belongs to Campaign 10 (first) and Campaign 20: $10,000 USD
    { lead_id: 1, currency: 'USD', amount: 10000, campaign_ids: [10, 20], first_campaign_id: 10 },
    // Lead 2 belongs to Campaign 10, 20 (first), and 30: 3,000 EUR
    { lead_id: 2, currency: 'EUR', amount: 3000, campaign_ids: [10, 20, 30], first_campaign_id: 20 },
    // Lead 3 belongs only to Campaign 10: $4,000 USD
    { lead_id: 3, currency: 'USD', amount: 4000, campaign_ids: [10], first_campaign_id: 10 },
  ];

  const c10 = computeCampaignAttribution(10, deals);
  assert.equal(c10.first_touch_wins, 2);
  assert.deepEqual(c10.first_touch, [{ currency: 'USD', amount: 14000 }]);
  assert.deepEqual(c10.even_split, [
    { currency: 'USD', amount: 9000 }, // 5000 + 4000
    { currency: 'EUR', amount: 1000 }, // 3000 / 3
  ]);

  const c20 = computeCampaignAttribution(20, deals);
  assert.equal(c20.first_touch_wins, 1);
  assert.deepEqual(c20.first_touch, [{ currency: 'EUR', amount: 3000 }]);
  assert.deepEqual(c20.even_split, [
    { currency: 'USD', amount: 5000 }, // 10000 / 2
    { currency: 'EUR', amount: 1000 }, // 3000 / 3
  ]);

  const c30 = computeCampaignAttribution(30, deals);
  assert.equal(c30.first_touch_wins, 0);
  assert.deepEqual(c30.first_touch, []);
  assert.deepEqual(c30.even_split, [{ currency: 'EUR', amount: 1000 }]);
});

test('campaigns: types, dates, cost/currency, multi-campaign membership, member status, Payback card, roles, View as, archived project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-c4-camp-'));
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

    const proj = (await admin('post', '/projects', { name: 'Campaign Payback Project' })).body;

    async function addUser(name: string, username: string, role: 'researcher' | 'sales') {
      const r = await admin('post', '/users', {
        name,
        username,
        password: 'StrongPassword!1234',
        role,
      });
      await admin('put', `/users/${r.body.id}/projects`, { project_ids: [proj.id] });
      const ag = request.agent(instance.app);
      const login = await ag
        .post('/api/auth/login')
        .set('Host', HOST)
        .set('Origin', ORIGIN)
        .set('X-Requested-With', 'Innovista')
        .send({ username, password: 'StrongPassword!1234' });
      return { id: r.body.id as number, call: makeCaller(ag, login.body.csrf_token) };
    }
    const bda = await addUser('BDA Camp', 'bdacamp', 'researcher');
    const sales = await addUser('Sales Camp', 'salescamp', 'sales');

    const brands = (await admin('get', '/brands')).body as Array<{ id: number; services: string[] }>;
    const brand = brands[0];

    // Create an AD campaign and an EVENT campaign with dates, actual_cost, and cost_currency.
    const adCamp = await admin('post', `/projects/${proj.id}/campaigns`, {
      name: 'Q4 LinkedIn Ad',
      campaign_type: 'AD',
      channel: 'LinkedIn ad',
      brand_id: brand.id,
      service: brand.services[0],
      lane: 'UAE SMEs',
      start_date: '2026-10-01',
      end_date: '2026-12-31',
      actual_cost: 4000,
      cost_currency: 'USD',
      consent_text: 'I agree that Innovista Digital may contact me about this service at any time.',
    });
    assert.equal(adCamp.status, 201, adCamp.text);
    assert.equal(adCamp.body.campaign_type, 'AD');
    assert.equal(adCamp.body.actual_cost, 4000);
    assert.equal(adCamp.body.cost_currency, 'USD');

    // Invalid date range (end before start) -> 400.
    const badDate = await admin('post', `/projects/${proj.id}/campaigns`, {
      name: 'Bad Dates Event',
      campaign_type: 'EVENT',
      channel: 'Event',
      brand_id: brand.id,
      service: brand.services[0],
      lane: 'UAE SMEs',
      start_date: '2026-12-15',
      end_date: '2026-12-01',
    });
    assert.equal(badDate.status, 400, badDate.text);

    // Non-AD campaign types (Event, Outbound list, Webinar, Other) accept non-ad channels and optional consent_text.
    const eventCamp = await admin('post', `/projects/${proj.id}/campaigns`, {
      name: 'Hannover Messe 2026',
      campaign_type: 'EVENT',
      channel: 'Event',
      brand_id: brand.id,
      service: brand.services[0],
      lane: 'UAE SMEs',
      start_date: '2026-11-01',
      end_date: '2026-11-05',
      actual_cost: 6500,
      cost_currency: 'EUR',
    });
    assert.equal(eventCamp.status, 201, eventCamp.text);
    assert.equal(eventCamp.body.campaign_type, 'EVENT');

    const listCamp = await admin('post', `/projects/${proj.id}/campaigns`, {
      name: 'DACH Outbound List',
      campaign_type: 'OUTBOUND_LIST',
      channel: 'Database',
      brand_id: brand.id,
      service: brand.services[0],
      lane: 'UAE SMEs',
      actual_cost: 500,
      cost_currency: 'USD',
    });
    assert.equal(listCamp.status, 201, listCamp.text);

    // Create two companies.
    const lead1 = (await admin('post', `/projects/${proj.id}/leads`, { name: 'Multi Touch Co' })).body;
    const lead2 = (await admin('post', `/projects/${proj.id}/leads`, { name: 'Single Touch Co' })).body;

    // Add lead1 to Ad campaign first -> leads.campaign_id becomes adCamp.id ("first campaign").
    const membersPath = `/projects/${proj.id}/campaigns/${adCamp.body.id}/members`;
    assert.equal((await bda.call('post', membersPath, { lead_ids: [lead1.id] })).status, 403);
    const add1 = await admin('post', `/projects/${proj.id}/campaigns/${adCamp.body.id}/members`, {
      lead_ids: [lead1.id, lead2.id],
    });
    assert.equal(add1.status, 201, add1.text);
    assert.equal(
      (instance.db.prepare('SELECT campaign_id FROM leads WHERE id=?').get(lead1.id) as { campaign_id: number })
        .campaign_id,
      adCamp.body.id,
    );

    // Also add lead1 to Event campaign -> lead1 now belongs to BOTH campaigns, while leads.campaign_id stays adCamp.id!
    const add2 = await admin('post', `/projects/${proj.id}/campaigns/${eventCamp.body.id}/members`, {
      lead_ids: [lead1.id],
    });
    assert.equal(add2.status, 201, add2.text);
    assert.equal(
      (instance.db.prepare('SELECT campaign_id FROM leads WHERE id=?').get(lead1.id) as { campaign_id: number })
        .campaign_id,
      adCamp.body.id,
    );

    // Lead campaigns endpoint lists both campaigns for lead1.
    const leadCamps = await sales.call('get', `/projects/${proj.id}/leads/${lead1.id}/campaigns`);
    assert.equal(leadCamps.status, 200, leadCamps.text);
    assert.equal(leadCamps.body.campaigns.length, 2);

    // Mark lead1 QUALIFIED + WON with $10,000 USD monthly deal; mark lead2 QUALIFIED + REPLIED.
    const stamp = '2026-12-10T10:00:00.000Z';
    instance.db.prepare("UPDATE leads SET status='QUALIFIED', score=90 WHERE id IN (?,?)").run(lead1.id, lead2.id);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'QUALIFIED','WON',?,'Manager',?,'person','')`,
      )
      .run(proj.id, lead1.id, adminId, stamp);
    instance.db
      .prepare(
        `INSERT INTO deals (project_id,lead_id,outcome,plan,monthly_value,currency,created_by_id,created_by,created_at,updated_at)
         VALUES (?,?,'WON','Growth',10000,'USD',?,'Manager',?,?)`,
      )
      .run(proj.id, lead1.id, adminId, stamp, stamp);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'CONTACTED','REPLIED',?,'Manager',?,'system','')`,
      )
      .run(proj.id, lead2.id, adminId, stamp);

    // Check Ad campaign Payback:
    // companies=2, qualified=2, replies=2 (WON counts as replied too or lead2 replied), wins=1
    // First-touch revenue: $10,000 USD (lead1's first campaign is adCamp)
    // Even-split revenue: $5,000 USD (lead1 split across 2 campaigns)
    const adPayback = await sales.call('get', `/projects/${proj.id}/campaigns/${adCamp.body.id}/payback`);
    assert.equal(adPayback.status, 200, adPayback.text);
    assert.equal(adPayback.body.cost.amount, 4000);
    assert.equal(adPayback.body.cost.currency, 'USD');
    assert.equal(adPayback.body.companies, 2);
    assert.equal(adPayback.body.qualified, 2);
    assert.equal(adPayback.body.wins, 1);
    assert.deepEqual(adPayback.body.revenue_won.first_touch, [{ currency: 'USD', amount: 10000 }]);
    assert.deepEqual(adPayback.body.revenue_won.even_split, [{ currency: 'USD', amount: 5000 }]);

    // Check Event campaign Payback:
    // companies=1, wins=1, first-touch revenue=[], even-split revenue=[{ USD, 5000 }]!
    const evPayback = await bda.call('get', `/projects/${proj.id}/campaigns/${eventCamp.body.id}/payback`);
    assert.equal(evPayback.status, 200, evPayback.text);
    assert.equal(evPayback.body.companies, 1);
    assert.equal(evPayback.body.wins, 1);
    assert.equal(evPayback.body.first_touch_wins, 0);
    assert.deepEqual(evPayback.body.revenue_won.first_touch, []);
    assert.deepEqual(evPayback.body.revenue_won.even_split, [{ currency: 'USD', amount: 5000 }]);

    // A second deal adds revenue once. A deal can also close before the company stage moves.
    const win = instance.db.prepare(
      `INSERT INTO opportunities (project_id,lead_id,name,stage,monthly_value,currency,closed_at,created_at,updated_at)
       VALUES (?,?,'Renewal','WON',?,'USD',?,?,?)`,
    );
    win.run(proj.id, lead1.id, 2000, stamp, stamp, stamp);
    win.run(proj.id, lead2.id, 3000, stamp, stamp, stamp);
    const updated = await sales.call('get', `/projects/${proj.id}/campaigns/${adCamp.body.id}/payback`);
    assert.equal(updated.body.wins, 2);
    assert.equal(updated.body.first_touch_wins, 2);
    assert.deepEqual(updated.body.revenue_won.first_touch, [{ currency: 'USD', amount: 15000 }]);
    assert.deepEqual(updated.body.revenue_won.even_split, [{ currency: 'USD', amount: 9000 }]);

    // Members list shows derived member statuses (lead1=WON, lead2=REPLIED).
    const membersRes = await sales.call('get', `/projects/${proj.id}/campaigns/${adCamp.body.id}/members`);
    assert.equal(membersRes.status, 200, membersRes.text);
    const m1 = membersRes.body.members.find((m: { lead_id: number }) => m.lead_id === lead1.id);
    const m2 = membersRes.body.members.find((m: { lead_id: number }) => m.lead_id === lead2.id);
    assert.equal(m1.member_status, 'WON');
    assert.equal(m2.member_status, 'REPLIED');

    // Only Managers can change membership or status.
    assert.equal((await bda.call('patch', membersPath + '/' + lead2.id, { member_status: 'POSITIVE' })).status, 403);
    assert.equal((await bda.call('delete', membersPath + '/' + lead2.id)).status, 403);
    assert.equal(
      (
        await sales.call('patch', `/projects/${proj.id}/campaigns/${adCamp.body.id}/members/${lead2.id}`, {
          member_status: 'POSITIVE',
        })
      ).status,
      403,
    );
    const patchStatus = await admin(
      'patch',
      `/projects/${proj.id}/campaigns/${adCamp.body.id}/members/${lead2.id}`,
      { member_status: 'POSITIVE' },
    );
    assert.equal(patchStatus.status, 200, patchStatus.text);
    assert.equal(patchStatus.body.member_status, 'POSITIVE');

    instance.db
      .prepare("UPDATE leads SET archived_at='now' WHERE project_id=? AND id=?")
      .run(proj.id, lead2.id);
    const base = '/projects/' + proj.id + '/campaigns';
    const list = (await admin('get', base)).body.campaigns;
    for (const campaign of [adCamp, eventCamp]) {
      const id = campaign.body.id;
      const summary = list.find((c: { id: number }) => c.id === id);
      assert.equal(summary.leads, 1);
      assert.equal(summary.qualified, 1);
      assert.equal(summary.interested, 1);
      const detail = (await admin('get', base + '/' + id + '/leads')).body;
      assert.equal(detail.total, 1);
      assert.deepEqual(
        detail.leads.map((l: { id: number }) => l.id),
        [lead1.id],
      );
    }

    // View as cannot mutate campaign members -> 403.
    await admin('post', '/admin/view-as', { account_id: bda.id });
    assert.equal(
      (
        await admin('post', `/projects/${proj.id}/campaigns/${listCamp.body.id}/members`, {
          lead_ids: [lead2.id],
        })
      ).status,
      403,
    );
    await admin('delete', '/admin/view-as');

    // Archived project refuses writes with 409.
    await admin('post', `/projects/${proj.id}/archive`);
    assert.equal(
      (
        await admin('post', `/projects/${proj.id}/campaigns/${listCamp.body.id}/members`, {
          lead_ids: [lead2.id],
        })
      ).status,
      409,
    );
  } finally {
    if (instance.db.open) instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('16 · even splits conserve every cent in stable campaign order', () => {
  const amounts = [1, 2, 3].map(
    (id) =>
      computeCampaignAttribution(id, [
        {
          lead_id: 1,
          amount: 2,
          currency: 'USD',
          campaign_ids: [3, 1, 2, 2],
          first_campaign_id: 3,
        },
      ]).even_split[0].amount,
  );
  assert.deepEqual(amounts, [0.67, 0.67, 0.66]);
});
