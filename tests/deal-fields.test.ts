import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { LeadDealFields, SalesNextStepResponse } from '../shared/deal-fields';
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
    opts: {
      name?: string;
      stage?: string;
      assignedTo?: number | null;
      withHandoff?: boolean;
      salesOwnerId?: number | null;
      qualified?: boolean;
    } = {},
  ) {
    seq++;
    const name = opts.name ?? `DealCo ${seq}`;
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const stamp = new Date(clock()).toISOString();
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads
            (project_id, name, name_key, website, website_key, country, industry, notes,
             assigned_to, revision, status, score, reviewed, qualified_revision, created_at, updated_at)
           VALUES (?, ?, ?, '', '', 'UAE', 'Tech', '', ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          projectId,
          name,
          key,
          opts.assignedTo ?? null,
          opts.qualified ? 3 : 1,
          opts.qualified ? 'QUALIFIED' : 'UNREVIEWED',
          opts.qualified ? 85 : null,
          opts.qualified ? 1 : 0,
          opts.qualified ? 3 : null,
          stamp,
          stamp,
        ).lastInsertRowid,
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

test('1. Open deal fields: Sales and Manager edit fields with optimistic concurrency, commercial history stays separate from research provenance, and pushes count only moves later', async () => {
  const f = await createFixture('2026-12-10T10:00:00.000Z');
  try {
    const lead = f.seedLead(f.p1.id, {
      name: 'Forecast Co',
      stage: 'PROPOSAL',
      assignedTo: f.bdaA.id,
      withHandoff: true,
      salesOwnerId: f.salesA.id,
      qualified: true,
    });

    // Initial GET returns empty defaults and NO key named "next_step".
    const initial = await f.salesA.call('get', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`);
    assert.equal(initial.status, 200, initial.text);
    const initBody = initial.body as LeadDealFields;
    assert.equal('next_step' in initial.body, false, 'deal-fields must never return a key named next_step');
    assert.equal('next_step_text' in initial.body, false);
    assert.equal(initBody.has_handoff, true);
    assert.equal(initBody.expected_value, null);
    assert.equal(initBody.expected_currency, null);
    assert.equal(initBody.expected_close_date, null);
    assert.equal(initBody.confidence, null);
    assert.equal(initBody.close_date_pushes, 0);
    assert.equal(initBody.sales_next_step, '');
    assert.equal(initBody.sales_next_step_at, null);
    assert.equal(initBody.updated_at, null);

    // Sales A sets initial open deal fields.
    const patch1 = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 4000,
      expected_currency: 'usd',
      expected_close_date: '2026-12-20',
      confidence: 'possible',
      sales_next_step: 'Send revised quote by Thursday',
      updated_at: initBody.updated_at,
    });
    assert.equal(patch1.status, 200, patch1.text);
    const body1 = patch1.body as LeadDealFields;
    assert.equal('next_step' in patch1.body, false);
    assert.equal(body1.expected_value, 4000);
    assert.equal(body1.expected_currency, 'USD');
    assert.equal(body1.expected_close_date, '2026-12-20');
    assert.equal(body1.confidence, 'possible');
    assert.equal(body1.close_date_pushes, 0); // first date set is not a push
    assert.equal(body1.sales_next_step, 'Send revised quote by Thursday');
    assert.equal(body1.sales_next_step_at, '2026-12-10T10:00:00.000Z');
    assert.equal(body1.updated_at, '2026-12-10T10:00:00.000Z');

    // Stale updated_at -> 409 Conflict.
    const stalePatch = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 9000,
      updated_at: null,
    });
    assert.equal(stalePatch.status, 409, stalePatch.text);

    // The owner moves close date LATER -> push #1.
    f.setClock('2026-12-12T09:00:00.000Z');
    const patch2 = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2026-12-28',
      confidence: 'likely',
      updated_at: body1.updated_at,
    });
    assert.equal(patch2.status, 200, patch2.text);
    const body2 = patch2.body as LeadDealFields;
    assert.equal(body2.close_date_pushes, 1);
    assert.equal(body2.confidence, 'likely');
    assert.equal(body2.sales_next_step_at, '2026-12-10T10:00:00.000Z'); // unchanged

    // Manager moves close date EARLIER -> pushes stays 1.
    f.setClock('2026-12-13T09:00:00.000Z');
    const patch3 = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2026-12-22',
      updated_at: body2.updated_at,
    });
    assert.equal(patch3.status, 200, patch3.text);
    const body3 = patch3.body as LeadDealFields;
    assert.equal(body3.close_date_pushes, 1);

    // Move LATER again -> push #2.
    f.setClock('2026-12-14T09:00:00.000Z');
    const patch4 = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_close_date: '2027-01-10',
      updated_at: body3.updated_at,
    });
    assert.equal(patch4.status, 200, patch4.text);
    const body4 = patch4.body as LeadDealFields;
    assert.equal(body4.close_date_pushes, 2);

    // Repeated edits at the same clock tick still advance updated_at monotonically.
    const patch5 = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 4500,
      updated_at: body4.updated_at,
    });
    assert.equal(patch5.status, 200, patch5.text);
    const body5 = patch5.body as LeadDealFields;
    assert.notEqual(body5.updated_at, body4.updated_at);

    // Two PATCHes at once with the same updated_at: one wins (200), one gets 409!
    const [raceA, raceB] = await Promise.all([
      f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
        expected_value: 5100,
        updated_at: body5.updated_at,
      }),
      f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
        expected_value: 5200,
        updated_at: body5.updated_at,
      }),
    ]);
    assert.deepEqual([raceA.status, raceB.status].sort((a, b) => a - b), [200, 409]);

    // Commercial history is in deal_field_history, NEVER in lead_field_history (research provenance).
    const researchHistoryCount = (
      f.db
        .prepare('SELECT COUNT(*) n FROM lead_field_history WHERE project_id = ? AND lead_id = ?')
        .get(f.p1.id, lead.id) as { n: number }
    ).n;
    assert.equal(researchHistoryCount, 0, 'Commercial fields must stay out of lead_field_history');

    const profileRes = await f.salesA.call('get', `/projects/${f.p1.id}/leads/${lead.id}/research-profile`);
    assert.equal(profileRes.status, 200);
    assert.deepEqual(profileRes.body.history, []);

    const historyRows = f.db
      .prepare(
        `SELECT field, previous_value, new_value, changed_by, changed_at
         FROM deal_field_history
         WHERE project_id = ? AND lead_id = ?
         ORDER BY id ASC`,
      )
      .all(f.p1.id, lead.id) as Array<{
      field: string;
      previous_value: string;
      new_value: string;
      changed_by: string;
      changed_at: string;
    }>;
    assert.ok(historyRows.some((r) => r.field === 'expected_value' && r.previous_value === '' && r.new_value === '4000' && r.changed_by === 'Sales Alpha'));
    assert.ok(historyRows.some((r) => r.field === 'expected_close_date' && r.previous_value === '2026-12-20' && r.new_value === '2026-12-28' && r.changed_by === 'Sales Alpha'));
    assert.ok(historyRows.some((r) => r.field === 'confidence' && r.previous_value === 'possible' && r.new_value === 'likely' && r.changed_by === 'Sales Alpha'));
    assert.ok(historyRows.some((r) => r.field === 'sales_next_step' && r.new_value === 'Send revised quote by Thursday' && r.changed_by === 'Sales Alpha'));

    // Qualification revision, review, score and decision MUST NOT change.
    const leadRow = f.db
      .prepare('SELECT revision, reviewed, score, status, qualified_revision FROM leads WHERE id = ?')
      .get(lead.id) as {
      revision: number;
      reviewed: number;
      score: number;
      status: string;
      qualified_revision: number;
    };
    assert.deepEqual(leadRow, {
      revision: 3,
      reviewed: 1,
      score: 85,
      status: 'QUALIFIED',
      qualified_revision: 3,
    });

    // Reflected in GET /sales and GET /leads/:id/sales using sales_next_step / sales_next_step_at.
    const leadSalesRes = await f.salesA.call('get', `/projects/${f.p1.id}/leads/${lead.id}/sales`);
    assert.equal('next_step' in leadSalesRes.body, false);
    assert.equal('next_step_text' in leadSalesRes.body, false);
    const leadSales = leadSalesRes.body as LeadSales;
    assert.equal(leadSales.expected_currency, 'USD');
    assert.equal(leadSales.expected_close_date, '2027-01-10');
    assert.equal(leadSales.confidence, 'likely');
    assert.equal(leadSales.close_date_pushes, 2);
    assert.equal(leadSales.sales_next_step, 'Send revised quote by Thursday');
    assert.equal(leadSales.sales_next_step_at, '2026-12-10T10:00:00.000Z');

    const salesList = (await f.salesA.call('get', `/projects/${f.p1.id}/sales`)).body as SalesLeads;
    const row = salesList.rows.find((r) => r.lead_id === lead.id);
    assert.ok(row);
    assert.equal('next_step' in row, false);
    assert.equal(row.sales_next_step, 'Send revised quote by Thursday');
    assert.equal(row.close_date_pushes, 2);
  } finally {
    f.dispose();
  }
});

test('2. sales_next_step before hand-off: owning BDA edits with concurrency; non-owning BDA 403; qualification untouched; Lead.next_step stays computed', async () => {
  const f = await createFixture('2026-12-15T10:00:00.000Z');
  try {
    const preHandoff = f.seedLead(f.p1.id, {
      name: 'PreHandoff Co',
      stage: 'QUALIFIED',
      assignedTo: f.bdaA.id,
      withHandoff: false,
      qualified: true,
    });

    // Owning BDA edits sales_next_step before hand-off via /sales-next-step.
    const okNext = await f.bdaA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/sales-next-step`, {
      sales_next_step: 'Call procurement tomorrow',
      updated_at: null,
    });
    assert.equal(okNext.status, 200, okNext.text);
    assert.equal(
      f.db.prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='lead.sales_next_step_updated'")
        .pluck().get(f.p1.id),
      'Company #' + preHandoff.id,
    );
    assert.equal('next_step' in okNext.body, false);
    const nsBody = okNext.body as SalesNextStepResponse;
    assert.equal(nsBody.sales_next_step, 'Call procurement tomorrow');
    assert.equal(nsBody.sales_next_step_at, '2026-12-15T10:00:00.000Z');
    assert.equal(nsBody.updated_at, '2026-12-15T10:00:00.000Z');

    // Concurrent edit with stale updated_at gets 409.
    const staleNext = await f.bdaA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/sales-next-step`, {
      sales_next_step: 'Stale overwrite',
      updated_at: null,
    });
    assert.equal(staleNext.status, 409, staleNext.text);

    // Two PATCHes at once on /sales-next-step -> one 200, one 409.
    const [r1, r2] = await Promise.all([
      f.bdaA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/sales-next-step`, {
        sales_next_step: 'Concurrent A',
        updated_at: nsBody.updated_at,
      }),
      f.admin('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/sales-next-step`, {
        sales_next_step: 'Concurrent B',
        updated_at: nsBody.updated_at,
      }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 409]);

    // Non-owning BDA gets 403.
    const bdaBForbidden = await f.bdaB.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/sales-next-step`, {
      sales_next_step: 'Hijack',
      updated_at: r1.status === 200 ? r1.body.updated_at : r2.body.updated_at,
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
      updated_at: null,
    });
    assert.equal(bdaDealForbidden.status, 403, bdaDealForbidden.text);

    // Sales trying to edit open deal fields on lead WITHOUT hand-off gets 409.
    const noHandoffDeal = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${preHandoff.id}/deal-fields`, {
      expected_value: 2000,
      updated_at: null,
    });
    assert.equal(noHandoffDeal.status, 409, noHandoffDeal.text);

    // Unassigned outsider Sales gets 404.
    const outsider = await f.outsiderSales.call('patch', `/projects/${f.p1.id}/leads/${handedOff.id}/deal-fields`, {
      expected_value: 2000,
      updated_at: null,
    });
    assert.equal(outsider.status, 404, outsider.text);

    // Lead GET returns sales_next_step and sales_next_step_at without clobbering existing computed Lead.next_step,
    // and qualification revision/review/score/status are untouched.
    const leadRes = await f.bdaA.call('get', `/projects/${f.p1.id}/leads/${preHandoff.id}`);
    assert.equal(leadRes.status, 200, leadRes.text);
    assert.equal('next_step_text' in leadRes.body, false);
    assert.ok(['Concurrent A', 'Concurrent B'].includes(leadRes.body.sales_next_step));
    assert.ok(leadRes.body.sales_next_step_at);
    assert.equal(leadRes.body.next_step, 'CALL_READY'); // computed from status=QUALIFIED, score=85
    assert.equal(leadRes.body.revision, 3);
    assert.equal(leadRes.body.reviewed, true);
    assert.equal(leadRes.body.score, 85);
    assert.equal(leadRes.body.status, 'QUALIFIED');
  } finally {
    f.dispose();
  }
});

test('3. Open deal fields validation, rejecting old next_step key, View as read-only (403) and archived project read-only (409)', async () => {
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
      { sales_next_step: 'x'.repeat(201) },
      { next_step: 'Rejected old key' },
      { next_step_text: 'Rejected old key' },
      { unknown_field: 1 },
    ];
    for (const payload of badPayloads) {
      const res = await f.salesA.call('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, payload);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}, got ${res.status}: ${res.text}`);
    }

    // View as blocks PATCH with 403.
    await f.admin('post', '/admin/view-as', { account_id: f.salesA.id }).expect(200);
    const inViewAs = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 1500,
      updated_at: null,
    });
    assert.equal(inViewAs.status, 403, inViewAs.text);
    await f.admin('delete', '/admin/view-as').expect(200);

    // Archived project blocks PATCH with 409.
    await f.admin('post', `/projects/${f.p1.id}/archive`, {}).expect(200);
    const inArchived = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/deal-fields`, {
      expected_value: 1500,
      updated_at: null,
    });
    assert.equal(inArchived.status, 409, inArchived.text);
    const nextInArchived = await f.admin('patch', `/projects/${f.p1.id}/leads/${lead.id}/sales-next-step`, {
      sales_next_step: 'Cannot edit archived',
      updated_at: null,
    });
    assert.equal(nextInArchived.status, 409, nextInArchived.text);
  } finally {
    f.dispose();
  }
});

test('4. Won and lost reasons: current outcomes by outcome date, reopened deals excluded, month-end timezone boundaries, old deals valid', async () => {
  const f = await createFixture('2026-12-10T10:00:00.000Z');
  try {
    const lWon1 = f.seedLead(f.p1.id, { name: 'Won Speed Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lWonLegacy = f.seedLead(f.p1.id, { name: 'Won Legacy Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lLost1 = f.seedLead(f.p1.id, { name: 'Lost Comp Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lLost2 = f.seedLead(f.p1.id, { name: 'Lost Price Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lReopened = f.seedLead(f.p1.id, { name: 'Reopened Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lTzEdge = f.seedLead(f.p1.id, { name: 'TzEdge Co', stage: 'PROPOSAL', withHandoff: true, salesOwnerId: f.salesA.id });
    const lOtherProj = f.seedLead(f.p2.id, { name: 'Other Proj Lost', stage: 'PROPOSAL', withHandoff: true });

    // Invalid reason for WON -> 400 (Chose a competitor is Lost-only).
    assert.equal(
      (
        await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lWon1.id}/sales/deal`, {
          outcome: 'WON',
          plan: 'Growth',
          monthly_value: 1500,
          currency: 'USD',
          reason_code: 'Chose a competitor',
        })
      ).status,
      400,
    );

    // Competitor name > 80 chars -> 400.
    assert.equal(
      (
        await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lLost1.id}/sales/deal`, {
          outcome: 'LOST',
          reason_code: 'Chose a competitor',
          competitor_name: 'C'.repeat(81),
        })
      ).status,
      400,
    );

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

    // Old-style WON without reason_code stays valid.
    const wonLegacy = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lWonLegacy.id}/sales/deal`, {
      outcome: 'WON',
      plan: 'Starter',
      monthly_value: 800,
      currency: 'USD',
    });
    assert.equal(wonLegacy.status, 200, wonLegacy.text);
    assert.equal((wonLegacy.body as LeadSales).deal?.reason_code, null);

    // Valid LOST with reason_code and competitor.
    const lost1 = await f.salesA.call('put', `/projects/${f.p1.id}/leads/${lLost1.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Chose a competitor',
      competitor_name: 'Acme Rival',
    });
    assert.equal(lost1.status, 200, lost1.text);

    // Deal marked LOST then reopened back to PROPOSAL must NOT be counted in reasons-summary.
    await f.salesA
      .call('put', `/projects/${f.p1.id}/leads/${lReopened.id}/sales/deal`, {
        outcome: 'LOST',
        reason_code: 'No budget',
      })
      .expect(200);
    f.db
      .prepare(
        `INSERT INTO lead_status_events (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
         VALUES (?, ?, 'LOST', 'PROPOSAL', ?, 'Manager QA', '2026-12-11T10:00:00.000Z', 'person', 'Reopened')`,
      )
      .run(f.p1.id, lReopened.id, f.adminId);

    // Second LOST on Dec 20.
    f.setClock('2026-12-20T10:00:00.000Z');
    await f.salesA
      .call('put', `/projects/${f.p1.id}/leads/${lLost2.id}/sales/deal`, {
        outcome: 'LOST',
        reason_code: 'Price',
        lost_reason: 'Wanted 40% discount',
      })
      .expect(200);

    // Month-end boundary: Won at 2026-12-31T21:00Z -> Dec 31 in UTC, Jan 1 in Asia/Dubai (+04:00).
    f.setClock('2026-12-31T21:00:00.000Z');
    await f.salesA
      .call('put', `/projects/${f.p1.id}/leads/${lTzEdge.id}/sales/deal`, {
        outcome: 'WON',
        plan: 'Enterprise',
        monthly_value: 3000,
        currency: 'USD',
        reason_code: 'Relationship',
      })
      .expect(200);

    // Another project's deal must never leak.
    await f.admin('put', `/projects/${f.p2.id}/leads/${lOtherProj.id}/sales/deal`, {
      outcome: 'LOST',
      reason_code: 'Timing',
    }).expect(200);

    // December in UTC includes lTzEdge (3 won, 2 lost; reopened excluded).
    for (const caller of [f.admin, f.salesA.call, f.bdaA.call]) {
      const res = await caller(
        'get',
        `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-01&to=2026-12-31&tz=UTC`,
      );
      assert.equal(res.status, 200, res.text);
      const summary = res.body as DealReasonsSummary;
      assert.equal(summary.won_total, 3);
      assert.equal(summary.lost_total, 2);
      assert.ok(summary.won.some((r) => r.reason === 'Relationship' && r.count === 1));
      assert.ok(!summary.lost.some((r) => r.reason === 'No budget'), 'Reopened deal must not be counted');
      assert.ok(summary.competitors.some((c) => c.competitor === 'Acme Rival' && c.count === 1));
    }

    // December in Asia/Dubai excludes lTzEdge (falls into Jan 2027 in Dubai!).
    const dubaiDec = (
      await f.admin(
        'get',
        `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-01&to=2026-12-31&tz=Asia/Dubai`,
      ).expect(200)
    ).body as DealReasonsSummary;
    assert.equal(dubaiDec.won_total, 2);
    const dubaiJan = (
      await f.admin(
        'get',
        `/projects/${f.p1.id}/sales/reasons-summary?from=2027-01-01&to=2027-01-31&tz=Asia/Dubai`,
      ).expect(200)
    ).body as DealReasonsSummary;
    assert.equal(dubaiJan.won_total, 1);
    assert.deepEqual(dubaiJan.won, [{ reason: 'Relationship', count: 1 }]);

    // Outsider gets 404; invalid range gets 400.
    assert.equal((await f.outsiderSales.call('get', `/projects/${f.p1.id}/sales/reasons-summary`)).status, 404);
    assert.equal((await f.admin('get', `/projects/${f.p1.id}/sales/reasons-summary?from=2026-12-20&to=2026-12-01`)).status, 400);
  } finally {
    f.dispose();
  }
});
