import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { LeadDealFields, NextStepResponse } from '../shared/deal-fields';
import type { DealReasonsSummary, LeadSales, SalesLeads } from '../shared/sales';

const adminPassword = 'Disposable-dealfields-admin-2026';
const bdaPassword = 'Disposable-dealfields-bda-2026';
const salesPassword = 'Disposable-dealfields-sales-2026';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-deal-fields-'));
  const origin = 'https://deals.example.com';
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
    return {
      id: created.body.id as number,
      name,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bdaA = await createUser('BDA Alpha', 'bda-alpha', bdaPassword, 'researcher');
  const bdaB = await createUser('BDA Beta', 'bda-beta', bdaPassword, 'researcher');
  const salesA = await createUser('Sales Alpha', 'sales-alpha', salesPassword, 'sales');
  const salesB = await createUser('Sales Beta', 'sales-beta', salesPassword, 'sales');
  const outsiderSales = await createUser('Sales Outsider', 'sales-outsider', salesPassword, 'sales');

  const p1 = (await admin('post', '/projects', { name: 'Deals Project 1', description: 'One' })).body;
  const p2 = (await admin('post', '/projects', { name: 'Deals Project 2', description: 'Two' })).body;

  for (const member of [bdaA, bdaB, salesA, salesB]) {
    const res = await admin('put', `/users/${member.id}/projects`, { project_ids: [p1.id] });
    assert.equal(res.status, 200, res.text);
  }

  let seq = 0;
  function seedLead(
    projectId: number,
    opts: { name?: string; stage?: string; assignedTo?: number | null; withHandoff?: boolean; salesOwnerId?: number | null } = {},
  ) {
    seq++;
    const name = opts.name ?? `DealCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = new Date(clock()).toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads (project_id, name, name_key, website, website_key, country, industry, notes, assigned_to, created_at, updated_at)
           VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, ?, ?)`,
        )
        .run(projectId, name, key, opts.assignedTo ?? null, stamp, stamp).lastInsertRowid,
    );
    const stage = opts.stage ?? (opts.withHandoff ? 'REPLIED' : 'ASSIGNED');
    db.prepare(
      `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, 'NEW', ?, ?, 'Manager QA', ?, 'person', '')`,
    ).run(projectId, id, stage, adminId, stamp);
    if (opts.withHandoff) {
      db.prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, owner_id, given_by_id, given_by, given_at)
         VALUES (?, ?, 'Interested in enterprise plan.', 'NOTE', ?, ?, 'Manager QA', ?)`,
      ).run(projectId, id, opts.salesOwnerId ?? null, adminId, stamp);
    }
    return { id, name };
  }

  const dispose = () => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { app, db, host, adminId, admin, bdaA, bdaB, salesA, salesB, outsiderSales, p1, p2, seedLead, setClock, dispose };
}

test('1. Open deal fields: Sales and Manager edit expected value, currency, close date, confidence, next step; field history and close-date pushes tracked', async () => {
  const f = await createFixture('2026-12-10T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id, {
      name: 'Forecast Co',
      stage: 'PROPOSAL',
      assignedTo: f.bdaA.id,
      withHandoff: true,
      salesOwnerId: f.salesA.id,
    });

    // Initial GET returns empty defaults.
    const initial = await f.salesA.call('get', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`);
    assert.equal(initial.status, 200, initial.text);
    const initBody = initial.body as LeadDealFields;
    assert.equal(initBody.has_handoff, true);
    assert.equal(initBody.expected_value, null);
    assert.equal(initBody.expected_currency, null);
    assert.equal(initBody.expected_close_date, null);
    assert.equal(initBody.confidence, null);
    assert.equal(initBody.close_date_pushes, 0);
    assert.equal(initBody.next_step, '');
    assert.equal(initBody.next_step_at, null);

    // Sales A sets initial open deal fields.
    const patch1 = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 4000,
      expected_currency: 'usd',
      expected_close_date: '2026-12-20',
      confidence: 'possible',
      next_step: 'Send revised quote by Thursday',
    });
    assert.equal(patch1.status, 200, patch1.text);
    const body1 = patch1.body as LeadDealFields;
    assert.equal(body1.expected_value, 4000);
    assert.equal(body1.expected_currency, 'USD');
    assert.equal(body1.expected_close_date, '2026-12-20');
    assert.equal(body1.confidence, 'possible');
    assert.equal(body1.close_date_pushes, 0); // first date set is not a push
    assert.equal(body1.next_step, 'Send revised quote by Thursday');
    assert.equal(body1.next_step_at, '2026-12-10T10:00:00.000Z');

    // Another Sales in the same project (Sales B) moves close date LATER -> push #1.
    f.setClock('2026-12-12T09:00:00.000Z');
    const patch2 = await f.salesB.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2026-12-28',
      confidence: 'likely',
    });
    assert.equal(patch2.status, 200, patch2.text);
    assert.equal((patch2.body as LeadDealFields).close_date_pushes, 1);
    assert.equal((patch2.body as LeadDealFields).confidence, 'likely');
    assert.equal((patch2.body as LeadDealFields).next_step_at, '2026-12-10T10:00:00.000Z'); // unchanged

    // Manager moves close date EARLIER -> pushes stays 1.
    f.setClock('2026-12-13T09:00:00.000Z');
    const patch3 = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2026-12-22',
    });
    assert.equal(patch3.status, 200, patch3.text);
    assert.equal((patch3.body as LeadDealFields).close_date_pushes, 1);

    // Move LATER again -> push #2.
    f.setClock('2026-12-14T09:00:00.000Z');
    const patch4 = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2027-01-10',
    });
    assert.equal(patch4.status, 200, patch4.text);
    assert.equal((patch4.body as LeadDealFields).close_date_pushes, 2);

    // Verify field history recorded every change with actor and timestamp.
    const historyRows = f.db
      .prepare(
        `SELECT field, previous_value, new_value, origin, changed_by, changed_at
         FROM lead_field_history
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(f.p1.id, lead.id) as Array<{
      field: string;
      previous_value: string;
      new_value: string;
      origin: string;
      changed_by: string;
      changed_at: string;
    }>;
    assert.ok(historyRows.some((r) => r.field === 'expected_value' && r.previous_value === '' && r.new_value === '4000' && r.changed_by === 'Sales Alpha'));
    assert.ok(historyRows.some((r) => r.field === 'expected_close_date' && r.previous_value === '2026-12-20' && r.new_value === '2026-12-28' && r.changed_by === 'Sales Beta'));
    assert.ok(historyRows.some((r) => r.field === 'confidence' && r.previous_value === 'possible' && r.new_value === 'likely' && r.changed_by === 'Sales Beta'));
    assert.ok(historyRows.some((r) => r.field === 'next_step' && r.new_value === 'Send revised quote by Thursday' && r.changed_by === 'Sales Alpha'));

    // Reflected in GET /sales and GET /leads/:id/sales and GET /leads/:id/handoff.
    const leadSales = (await f.salesA.call('get', `/projects/${f.p1.id}/leads/${lead.id}/sales`)).body as LeadSales;
    assert.equal(leadSales.expected_value, 4000);
    assert.equal(leadSales.expected_currency, 'USD');
    assert.equal(leadSales.expected_close_date, '2027-01-10');
    assert.equal(leadSales.confidence, 'likely');
    assert.equal(leadSales.close_date_pushes, 2);
    assert.equal(leadSales.next_step_text, 'Send revised quote by Thursday');
    assert.equal(leadSales.next_step_at, '2026-12-10T10:00:00.000Z');

    const salesList = (await f.salesA.call('get', `/projects/${f.p1.id}/sales`)).body as SalesLeads;
    const row = salesList.rows.find((r) => r.lead_id === lead.id);
    assert.ok(row);
    assert.equal(row.expected_value, 4000);
    assert.equal(row.close_date_pushes, 2);
  } finally {
    f.dispose();
  }
});

test('2. Next step before hand-off and role permissions: owning BDA edits next step only; non-owning BDA 403; BDA cannot edit open deal fields', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const preHandoff = f.seedLead(f.p1.id, {
      name: 'PreHandoff Co',
      stage: 'QUALIFIED',
      assignedTo: f.bdaA.id,
      withHandoff: false,
    });

    // Owning BDA can edit next step before hand-off via /next-step.
    const okNext = await f.bdaA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/next-step`, {
      next_step: 'Call procurement tomorrow',
    });
    assert.equal(okNext.status, 200, okNext.text);
    const nsBody = okNext.body as NextStepResponse;
    assert.equal(nsBody.next_step, 'Call procurement tomorrow');
    assert.equal(nsBody.next_step_at, '2026-12-15T10:00:00.000Z');

    // Non-owning BDA gets 403.
    const bdaBForbidden = await f.bdaB.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/next-step`, {
      next_step: 'Hijack',
    });
    assert.equal(bdaBForbidden.status, 403, bdaBForbidden.text);

    // BDA cannot edit open deal fields (even on owned lead with hand-off).
    const handedOff = f.seedLead(f.p1.id, {
      name: 'WithHandoff Co',
      stage: 'REPLIED',
      assignedTo: f.bdaA.id,
      withHandoff: true,
    });
    const bdaDealForbidden = await f.bdaA.call('patch', `/projects/${f.p1.id}/leads/${handedOff.id}/deal-fields`, {
      expected_value: 2000,
    });
    assert.equal(bdaDealForbidden.status, 403, bdaDealForbidden.text);

    // Sales trying to edit open deal fields on lead WITHOUT hand-off gets 409.
    const noHandoffDeal = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/deal-fields`, {
      expected_value: 2000,
    });
    assert.equal(noHandoffDeal.status, 409, noHandoffDeal.text);

    // Unassigned outsider Sales gets 404.
    const outsider = await f.outsiderSales.call('patch', `/projects/${f.p1.id}/leads/${handedOff.id}/deal-fields`, {
      expected_value: 2000,
    });
    assert.equal(outsider.status, 404, outsider.text);

    // Lead GET returns next_step_text without clobbering existing Lead.next_step enum.
    const leadRes = await f.bdaA.call('get', `/projects/${f.p1.id}/leads/${preHandoff.id}`);
    assert.equal(leadRes.status, 200, leadRes.text);
    assert.equal(leadRes.body.next_step_text, 'Call procurement tomorrow');
    assert.equal(leadRes.body.next_step_at, '2026-12-15T10:00:00.000Z');
    assert.equal(leadRes.body.next_step, 'NONE');
  } finally {
    f.dispose();
  }
});

test('3. Open deal fields validation, View as read-only (403) and archived project read-only (409)', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id, {
      name: 'Guard Co',
      stage: 'PROPOSAL',
      assignedTo: f.bdaA.id,
      withHandoff: true,
      salesOwnerId: f.salesA.id,
    });

    const badPayloads = [
      { expected_value: -10 },
      { expected_value: 12.5 },
      { expected_value: 1000, expected_currency: 'ZZZ' },
      { expected_close_date: '2026-02-30' },
      { confidence: 'certain' },
      { next_step: 'x'.repeat(201) },
      { unknown_field: 1 },
    ];
    for (const payload of badPayloads) {
      const res = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, payload);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}, got ${res.status}: ${res.text}`);
    }

    // View as blocks PATCH with 403.
    const startViewAs = await f.admin('post', '/admin/view-as', { account_id: f.salesA.id });
    assert.equal(startViewAs.status, 200, startViewAs.text);
    const inViewAs = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 1500,
    });
    assert.equal(inViewAs.status, 403, inViewAs.text);
    const endViewAs = await f.admin('delete', '/admin/view-as');
    assert.equal(endViewAs.status, 200, endViewAs.text);

    // Archived project blocks PATCH with 409.
    const arch = await f.admin('post', `/projects/${f.p1.id}/archive`, {});
    assert.equal(arch.status, 200, arch.text);
    const inArchived = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 1500,
    });
    assert.equal(inArchived.status, 409, inArchived.text);
    const nextInArchived = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/next-step`, {
      next_step: 'Cannot edit archived',
    });
    assert.equal(nextInArchived.status, 409, nextInArchived.text);
  } finally {
    f.dispose();
  }
});

test('4. Won and lost reasons, competitor name, old deals without reason stay valid, and GET /sales/reasons-summary', async () => {
  const f = await createFixture('2026-12-10T10:00:00.000Z');
  try {
    const lWon1 = f.seedLead(f.p1.id, { name: 'Won Speed Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lWonLegacy = f.seedLead(f.p1.id, { name: 'Won Legacy Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lLost1 = f.seedLead(f.p1.id, { name: 'Lost Comp Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lLost2 = f.seedLead(f.p1.id, { name: 'Lost Price Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lOtherProj = f.seedLead(f.p2.id, { name: 'Other Proj Lost', stage: 'PROPOSAL', withHandoff: true });

    // Invalid reason for WON -> 400 (Chose a competitor is Lost-only).
    const badWonReason = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lWon1.id}/sales/deal`, {
      outcome: 'WON',
      plan: 'Growth',
      monthly_value: 1500,
      currency: 'USD',
      reason_code: 'Chose a competitor',
    });
    assert.equal(badWonReason.status, 400, badWonReason.text);

    // Competitor name > 80 chars -> 400.
    const badComp = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lLost1.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Chose a competitor',
      competitor_name: 'C'.repeat(81),
    });
    assert.equal(badComp.status, 400, badComp.text);

    // Valid WON with reason_code, competitor_name, and note.
    const won1 = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lWon1.id}/sales/deal`, {
      outcome: 'WON',
      plan: 'Growth',
      monthly_value: 2000,
      currency: 'USD',
      reason_code: 'Speed',
      competitor_name: 'Rival Corp',
      lost_reason: 'Fast turnaround won them over',
    });
    assert.equal(won1.status, 200, won1.text);
    assert.equal((won1.body as LeadSales).deal?.reason_code, 'Speed');
    assert.equal((won1.body as LeadSales).deal?.competitor_name, 'Rival Corp');
    assert.equal((won1.body as LeadSales).deal?.lost_reason, 'Fast turnaround won them over');

    // Old-style WON without reason_code stays valid.
    const wonLegacy = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lWonLegacy.id}/sales/deal`, {
      outcome: 'WON',
      plan: 'Starter',
      monthly_value: 800,
      currency: 'USD',
    });
    assert.equal(wonLegacy.status, 200, wonLegacy.text);
    assert.equal((wonLegacy.body as LeadSales).deal?.reason_code, null);

    // Valid LOST with reason_code and competitor (without requiring separate free note).
    const lost1 = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lLost1.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Chose a competitor',
      competitor_name: 'Acme Rival',
    });
    assert.equal(lost1.status, 200, lost1.text);
    assert.equal((lost1.body as LeadSales).deal?.reason_code, 'Chose a competitor');
    assert.equal((lost1.body as LeadSales).deal?.competitor_name, 'Acme Rival');

    // Second LOST on a later date (Dec 20).
    f.setClock('2026-12-20T10:00:00.000Z');
    const lost2 = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lLost2.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Price',
      lost_reason: 'Wanted 40% discount',
    });
    assert.equal(lost2.status, 200, lost2.text);

    // Another project's deal must never leak into project 1 summary.
    const otherLost = await f.admin('put', `/projects/${f.p2.id}/leads/${lOtherProj.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Timing',
    });
    assert.equal(otherLost.status, 200, otherLost.text);

    // Full December summary (all roles in project can read; outsider gets 404).
    for (const caller of [f.admin, f.salesA.call, f.bdaA.call]) {
      const res = await caller(
        'get',
        `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-01&to=2026-12-31&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      const summary = res.body as DealReasonsSummary;
      assert.equal(summary.won_total, 2);
      assert.equal(summary.lost_total, 2);
      assert.deepEqual(summary.won, [
        { reason: 'Speed', count: 1 },
        { reason: 'Unspecified', count: 1 },
      ]);
      assert.deepEqual(summary.lost, [
        { reason: 'Chose a competitor', count: 1 },
        { reason: 'Price', count: 1 },
      ]);
      assert.ok(summary.competitors.some((c) => c.competitor === 'Acme Rival' && c.count === 1));
    }

    // Narrow date range excludes Dec 20 Lost deal.
    const narrow = await f.admin(
      'get',
      `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-01&to=2026-12-15&tz=UTC`,
    );
    assert.equal(narrow.status, 200, narrow.text);
    assert.equal((narrow.body as DealReasonsSummary).lost_total, 1);

    // Outsider gets 404; invalid date range gets 400.
    const outsiderRes = await f.outsiderSales.call('get', `/projects/${f.p1.id}/sales/reasons-summary`);
    assert.equal(outsiderRes.status, 404);
    const badRange = await f.admin('get', `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-20&to=2026-12-01`);
    assert.equal(badRange.status, 400);
  } finally {
    f.dispose();
  }
});
