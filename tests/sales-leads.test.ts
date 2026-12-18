import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { currentStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Stage } from '../shared/stages';
import type { Lead, Project } from '../shared/types';
import type { LeadSales, SalesLeads, WorkingHours } from '../shared/sales';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-sales-leads-admin-2026';
const bdaPassword = 'Disposable-sales-leads-bda-2026';
const salesPassword = 'Disposable-sales-leads-sales-2026';

const noAi: Generate = async () => {
  throw new Error('Sales leads tests must never call an AI provider.');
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

function tempDir(prefix = 'innovista-sales-leads-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Shared fixture: one Manager, two BDAs, two Sales accounts, two projects, and a helper to
 * create leads and hand them to Sales via 1.8's route. Supports a mutable test clock.
 */
async function createFixture(initialIso = '2026-01-12T06:00:00.000Z') {
  // Default initial clock: Monday 2026-01-12 10:00 Dubai (06:00Z).
  let nowMs = Date.parse(initialIso);
  const dir = tempDir();
  const origin = 'https://salesleads.example.com';
  const host = new URL(origin).host;
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    generate: noAi,
    clock: () => nowMs,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function loginAs(username: string, password: string) {
    const agent = request.agent(instance.app);
    const res = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(res.status, 200, res.text);
    return {
      agent,
      csrf: res.body.csrf_token as string,
      call: makeCaller(agent, res.body.csrf_token, host),
    };
  }

  async function createUser(
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
    password: string,
    projectIds: number[] = [],
  ) {
    const created = await admin('post', '/users', { username, name, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const session = await loginAs(username, password);
    return { id, username, name, role, ...session };
  }

  async function createProject(name: string) {
    const res = await admin('post', '/projects', {
      name,
      description: 'Test project for Sales leads.',
      website: 'https://example.org',
    });
    assert.equal(res.status, 201, res.text);
    return res.body as Project;
  }

  const project1 = await createProject('Alpha Project');
  const project2 = await createProject('Beta Project');

  const bda1 = await createUser('bda-one', 'Shahmin BDA', 'researcher', bdaPassword, [project1.id]);
  const bda2 = await createUser('bda-two', 'Asma BDA', 'researcher', bdaPassword, [project1.id, project2.id]);
  const salesA = await createUser('sales-a', 'Hana Sales', 'sales', salesPassword, [project1.id]);
  const salesB = await createUser('sales-b', 'Omar Sales', 'sales', salesPassword, [project1.id]);
  const salesOut = await createUser('sales-out', 'Outside Sales', 'sales', salesPassword, [project2.id]);

  let seq = 0;
  async function addLead(projectId: number, name: string, extra: Record<string, unknown> = {}) {
    seq++;
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      website: `https://lead-${seq}.example`,
      contact_name: 'Elena Weber',
      contact_role: 'Head of Engineering',
      contact_email: `elena-${seq}@lead.example`,
      contact_phone: '+971 50 123 4567',
      ...extra,
    });
    assert.equal(res.status, 201, res.text);
    return res.body as Lead;
  }

  function seedStage(projectId: number, leadId: number, stage: Stage) {
    const prev = currentStage(instance.db, projectId, leadId);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,?,'Manager QA',?,'person','')`,
      )
      .run(projectId, leadId, prev, stage, adminId, new Date(nowMs).toISOString());
  }

  async function giveLeadToSales(
    projectId: number,
    name: string,
    opts?: { note?: string; to?: number | null; ownerBda?: typeof bda1; givenAtIso?: string },
  ) {
    const lead = await addLead(projectId, name);
    const giver = opts?.ownerBda ?? bda1;
    await admin('put', `/projects/${projectId}/leads/${lead.id}/assignment`, {
      account_id: giver.id,
    });
    seedStage(projectId, lead.id, 'CONTACTED');
    const res = await giver.call('post', `/projects/${projectId}/leads/${lead.id}/handoff`, {
      note: opts?.note ?? 'Interested in AI Lead Desk, wants pricing next week.',
      from_stage: 'CONTACTED',
      from: null,
      to: opts?.to ?? null,
    });
    assert.equal(res.status, 201, res.text);
    if (opts?.givenAtIso) {
      instance.db
        .prepare('UPDATE sales_handoffs SET given_at=? WHERE project_id=? AND lead_id=?')
        .run(opts.givenAtIso, projectId, lead.id);
    }
    return lead;
  }

  return {
    dir,
    instance,
    app: instance.app,
    db: instance.db,
    adminId,
    admin,
    project1,
    project2,
    bda1,
    bda2,
    salesA,
    salesB,
    salesOut,
    addLead,
    seedStage,
    giveLeadToSales,
    setClock: (iso: string) => {
      nowMs = Date.parse(iso);
    },
    getClock: () => nowMs,
    dispose: () => {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// Access & role tests (1-3)
// ---------------------------------------------------------------------------

test('1. BDA member: GET /sales, take, schedule, result, deal, later each answer 403 and write nothing', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'BDA Guard Co');
    // Also book a call as Sales A so we can hit the result route cleanly with a real callId.
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z', // Mon 12:00 Dubai
      channel: 'PHONE',
    });
    assert.equal(booked.status, 201, booked.text);
    const callId = (booked.body as LeadSales).open_call!.id;

    const handoffBefore = f.db.prepare('SELECT * FROM sales_handoffs').all();
    const callsBefore = f.db.prepare('SELECT * FROM sales_calls').all();
    const dealsBefore = f.db.prepare('SELECT * FROM deals').all();
    const logsBefore = f.db.prepare('SELECT * FROM call_logs').all();

    assert.equal((await f.bda1.call('get', `/projects/${f.project1.id}/sales`)).status, 403);
    assert.equal(
      (await f.bda1.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {})).status,
      403,
    );
    assert.equal(
      (
        await f.bda1.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
          scheduled_at: '2026-01-12T09:00:00.000Z',
          channel: 'PHONE',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.bda1.call(
          'post',
          `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
          { result: 'OFFER', notes: 'Should not save.' },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await f.bda1.call('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/deal`, {
          outcome: 'WON',
          plan: 'AI Lead Desk',
          monthly_value: 1500,
          currency: 'USD',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.bda1.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/later`, {
          later_on: '2026-01-20',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.bda1.call('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`, {
          account_id: f.salesB.id,
          updated_at: null,
        })
      ).status,
      403,
    );

    // BDA CAN read the lead's Sales panel (GET /leads/:leadId/sales).
    const readPanel = await f.bda1.call('get', `/projects/${f.project1.id}/leads/${lead.id}/sales`);
    assert.equal(readPanel.status, 200, readPanel.text);

    assert.deepEqual(f.db.prepare('SELECT * FROM sales_handoffs').all(), handoffBefore);
    assert.deepEqual(f.db.prepare('SELECT * FROM sales_calls').all(), callsBefore);
    assert.deepEqual(f.db.prepare('SELECT * FROM deals').all(), dealsBefore);
    assert.deepEqual(f.db.prepare('SELECT * FROM call_logs').all(), logsBefore);
  } finally {
    f.dispose();
  }
});

test('2. Sales account not a member of the project gets 404 on every Sales route; member gets 200', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Scoped Sales Co');

    // Member gets 200 on list and detail.
    const memberList = await f.salesA.call('get', `/projects/${f.project1.id}/sales`);
    assert.equal(memberList.status, 200, memberList.text);
    const memberDetail = await f.salesA.call('get', `/projects/${f.project1.id}/leads/${lead.id}/sales`);
    assert.equal(memberDetail.status, 200, memberDetail.text);

    // Non-member Sales gets 404 on every Sales route for project1.
    assert.equal((await f.salesOut.call('get', `/projects/${f.project1.id}/sales`)).status, 404);
    assert.equal(
      (await f.salesOut.call('get', `/projects/${f.project1.id}/leads/${lead.id}/sales`)).status,
      404,
    );
    assert.equal(
      (await f.salesOut.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {}))
        .status,
      404,
    );
    assert.equal(
      (
        await f.salesOut.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
          scheduled_at: '2026-01-12T08:00:00.000Z',
          channel: 'PHONE',
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await f.salesOut.call(
          'post',
          `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/1/result`,
          { result: 'OFFER', notes: '' },
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await f.salesOut.call('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/deal`, {
          outcome: 'LOST',
          lost_reason: 'No budget',
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await f.salesOut.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/later`, {
          later_on: '2026-01-20',
        })
      ).status,
      404,
    );
  } finally {
    f.dispose();
  }
});

test('3. Manager: GET /sales 200; take answers 403 ("Only Sales takes a lead"); owner change 200', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Manager Control Co');

    const list = await f.admin('get', `/projects/${f.project1.id}/sales`);
    assert.equal(list.status, 200, list.text);
    assert.equal((list.body as SalesLeads).counts.new, 1);

    const takeRes = await f.admin('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {});
    assert.equal(takeRes.status, 403, takeRes.text);
    assert.match(takeRes.body.error, /Only Sales takes a lead/i);

    const ownerChange = await f.admin(
      'put',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`,
      { account_id: f.salesB.id, updated_at: null },
    );
    assert.equal(ownerChange.status, 200, ownerChange.text);
    assert.equal((ownerChange.body as LeadSales).owner?.id, f.salesB.id);

    // Stale updated_at answers 409.
    const staleOwner = await f.admin(
      'put',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`,
      { account_id: f.salesA.id, updated_at: null },
    );
    assert.equal(staleOwner.status, 409, staleOwner.text);

    // Assigning a BDA or non-member Sales answers 400.
    const updatedAt = (ownerChange.body as LeadSales).updated_at;
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`, {
          account_id: f.bda1.id,
          updated_at: updatedAt,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`, {
          account_id: f.salesOut.id,
          updated_at: updatedAt,
        })
      ).status,
      400,
    );
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Take race & guards (4-5)
// ---------------------------------------------------------------------------

test('4. Take race: Sales A takes -> 200; Sales B takes same lead -> 409 naming A; lead from other project -> 404', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Race Co');
    const otherLead = await f.giveLeadToSales(f.project2.id, 'Other Project Co', {
      ownerBda: f.bda2,
    });

    const first = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {});
    assert.equal(first.status, 200, first.text);
    assert.equal((first.body as LeadSales).owner?.id, f.salesA.id);
    assert.equal((first.body as LeadSales).step, 'schedule');

    const second = await f.salesB.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {});
    assert.equal(second.status, 409, second.text);
    assert.match(second.body.error, /Hana Sales/);

    // Row still has Sales A.
    const row = f.db
      .prepare('SELECT owner_id FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .get(f.project1.id, lead.id) as { owner_id: number | null };
    assert.equal(row.owner_id, f.salesA.id);

    // Lead from the other project -> 404.
    const cross = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${otherLead.id}/sales/take`,
      {},
    );
    assert.equal(cross.status, 404, cross.text);
  } finally {
    f.dispose();
  }
});

test('5. Take on a lead with no hand-off -> 409 "Give this company to Sales first."; on a Won lead -> 409', async () => {
  const f = await createFixture();
  try {
    const noHandoff = await f.addLead(f.project1.id, 'No Handoff Co');
    const r1 = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${noHandoff.id}/sales/take`,
      {},
    );
    assert.equal(r1.status, 409, r1.text);
    assert.equal(r1.body.error, 'Give this company to Sales first.');

    const wonLead = await f.giveLeadToSales(f.project1.id, 'Already Won Co');
    f.seedStage(f.project1.id, wonLead.id, 'WON');
    const r2 = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${wonLead.id}/sales/take`,
      {},
    );
    assert.equal(r2.status, 409, r2.text);
    assert.equal(r2.body.error, 'This company is closed. Open the deal to change it.');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Scheduling calls (6-8)
// ---------------------------------------------------------------------------

test('6. Schedule ownership & caller checks: Sales B on A -> 403; Sales A names B -> 403; Manager names BDA -> 400; Manager names B -> 201 and B owns it', async () => {
  const f = await createFixture();
  try {
    const leadA = await f.giveLeadToSales(f.project1.id, 'Owned By A Co');
    assert.equal(
      (await f.salesA.call('post', `/projects/${f.project1.id}/leads/${leadA.id}/sales/take`, {}))
        .status,
      200,
    );

    const slot = '2026-01-12T08:00:00.000Z'; // Mon 12:00 Dubai

    // Sales B tries to schedule on A's company -> 403 naming Hana Sales.
    const r1 = await f.salesB.call('post', `/projects/${f.project1.id}/leads/${leadA.id}/sales/calls`, {
      scheduled_at: slot,
      channel: 'PHONE',
    });
    assert.equal(r1.status, 403, r1.text);
    assert.match(r1.body.error, /Hana Sales/);

    // Sales A names Sales B as caller -> 403.
    const r2 = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${leadA.id}/sales/calls`, {
      scheduled_at: slot,
      channel: 'PHONE',
      caller_id: f.salesB.id,
    });
    assert.equal(r2.status, 403, r2.text);

    // Unowned lead: Manager names BDA as caller -> 400.
    const leadFree = await f.giveLeadToSales(f.project1.id, 'Manager Book Co');
    const r3 = await f.admin('post', `/projects/${f.project1.id}/leads/${leadFree.id}/sales/calls`, {
      scheduled_at: slot,
      channel: 'VIDEO',
      caller_id: f.bda1.id,
    });
    assert.equal(r3.status, 400, r3.text);

    // Manager names Sales B -> 201 and B owns it.
    const r4 = await f.admin('post', `/projects/${f.project1.id}/leads/${leadFree.id}/sales/calls`, {
      scheduled_at: slot,
      channel: 'VIDEO',
      caller_id: f.salesB.id,
    });
    assert.equal(r4.status, 201, r4.text);
    assert.equal((r4.body as LeadSales).owner?.id, f.salesB.id);
    assert.equal((r4.body as LeadSales).open_call?.caller_id, f.salesB.id);
    assert.equal((r4.body as LeadSales).open_call?.channel, 'VIDEO');
  } finally {
    f.dispose();
  }
});

test('7. Schedule outside working hours, in the past, or >60 days ahead -> 400; Monday 17:30 Dubai -> 201', async () => {
  // Clock: Monday 2026-01-12 08:00 Dubai (04:00Z).
  const f = await createFixture('2026-01-12T04:00:00.000Z');
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Hours Check Co');

    const badSlots = [
      ['Saturday 10:00 Dubai', '2026-01-17T06:00:00.000Z'],
      ['Monday 08:30 Dubai', '2026-01-12T04:30:00.000Z'],
      ['Monday 18:00 Dubai', '2026-01-12T14:00:00.000Z'],
      ['In the past', '2026-01-12T03:00:00.000Z'],
      ['61 days ahead', '2026-03-16T06:00:00.000Z'],
    ] as const;

    for (const [label, iso] of badSlots) {
      const res = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
        scheduled_at: iso,
        channel: 'PHONE',
      });
      assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} (${res.text})`);
    }

    // Monday 17:30 Dubai (13:30Z) -> 201.
    const ok = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T13:30:00.000Z',
      channel: 'PHONE',
    });
    assert.equal(ok.status, 201, ok.text);
  } finally {
    f.dispose();
  }
});

test('8. Schedule moves stage to CALL_BOOKED by person; second schedule marks first MOVED and leaves one SCHEDULED row', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Move Call Co');

    const first = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'PHONE',
    });
    assert.equal(first.status, 201, first.text);
    const firstCallId = (first.body as LeadSales).open_call!.id;

    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'CALL_BOOKED');
    const stageEv = f.db
      .prepare(
        'SELECT from_status,to_status,created_by_id,created_by,cause FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(f.project1.id, lead.id);
    assert.deepEqual(stageEv, {
      from_status: 'REPLIED',
      to_status: 'CALL_BOOKED',
      created_by_id: f.salesA.id,
      created_by: 'Hana Sales',
      cause: 'person',
    });

    const second = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      replaces_call_id: firstCallId,
      scheduled_at: '2026-01-13T07:00:00.000Z',
      channel: 'VIDEO',
    });
    assert.equal(second.status, 201, second.text);
    const secondCallId = (second.body as LeadSales).open_call!.id;
    assert.notEqual(secondCallId, firstCallId);

    const rows = f.db
      .prepare('SELECT id,status,closed_at FROM sales_calls WHERE project_id=? AND lead_id=? ORDER BY id ASC')
      .all(f.project1.id, lead.id) as Array<{ id: number; status: string; closed_at: string | null }>;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'MOVED');
    assert.ok(rows[0].closed_at);
    assert.equal(rows[1].status, 'SCHEDULED');
    assert.equal(rows[1].closed_at, null);

    // Partial unique index refuses a second direct SCHEDULED insert.
    assert.throws(() => {
      f.db
        .prepare(
          `INSERT INTO sales_calls (project_id,lead_id,scheduled_at,channel,caller_id,status,created_by_id,created_by,created_at)
           VALUES (?,?,?,'PHONE',?,'SCHEDULED',?,'Test',?)`,
        )
        .run(
          f.project1.id,
          lead.id,
          '2026-01-14T07:00:00.000Z',
          f.salesA.id,
          f.salesA.id,
          '2026-01-12T06:00:00.000Z',
        );
    }, /UNIQUE/i);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Call results (9-12)
// ---------------------------------------------------------------------------

test('9. Result "Send an offer" -> PROPOSAL, call_logs INTERESTED with actor name, call DONE, qualification fields unchanged', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Offer Co');
    const snap = () =>
      f.db.prepare('SELECT status,score,revision,reviewed FROM leads WHERE id=?').get(lead.id);
    const before = snap();

    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'VIDEO',
    });
    assert.equal(booked.status, 201, booked.text);
    const callId = (booked.body as LeadSales).open_call!.id;

    const res = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      { result: 'OFFER', notes: 'Budget is 2k USD/mo, CFO approves Friday.' },
    );
    assert.equal(res.status, 200, res.text);
    assert.equal((res.body as LeadSales).step, 'offer');
    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'PROPOSAL');

    const callRow = f.db
      .prepare('SELECT status,result,call_log_id FROM sales_calls WHERE id=?')
      .get(callId) as { status: string; result: string; call_log_id: number | null };
    assert.equal(callRow.status, 'DONE');
    assert.equal(callRow.result, 'OFFER');
    assert.ok(callRow.call_log_id);

    const logRow = f.db
      .prepare('SELECT outcome,notes,created_by FROM call_logs WHERE id=?')
      .get(callRow.call_log_id) as { outcome: string; notes: string; created_by: string };
    assert.deepEqual(logRow, {
      outcome: 'INTERESTED',
      notes: 'Budget is 2k USD/mo, CFO approves Friday.',
      created_by: 'Hana Sales',
    });

    assert.deepEqual(snap(), before);

    // Recording result a second time on a DONE call answers 409.
    const dup = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      { result: 'OFFER', notes: '' },
    );
    assert.equal(dup.status, 409, dup.text);
  } finally {
    f.dispose();
  }
});

test('10. Result No answer without next_slot -> 400; with next_slot -> new SCHEDULED call, stage CALL_BOOKED', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'No Answer Co');
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'PHONE',
    });
    const callId = (booked.body as LeadSales).open_call!.id;

    const missing = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      { result: 'NO_ANSWER', notes: 'Rang out.' },
    );
    assert.equal(missing.status, 400, missing.text);
    assert.match(missing.body.error, /Choose when to try again/i);

    const ok = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      {
        result: 'NO_ANSWER',
        notes: 'Voicemail left.',
        next_slot: { scheduled_at: '2026-01-13T07:30:00.000Z', channel: 'PHONE' },
      },
    );
    assert.equal(ok.status, 200, ok.text);
    const body = ok.body as LeadSales;
    assert.equal(body.step, 'call');
    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'CALL_BOOKED');
    assert.ok(body.open_call);
    assert.notEqual(body.open_call.id, callId);
    assert.equal(body.open_call.scheduled_at, '2026-01-13T07:30:00.000Z');

    const log = f.db
      .prepare('SELECT outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, lead.id) as { outcome: string };
    assert.equal(log.outcome, 'NO_ANSWER');
  } finally {
    f.dispose();
  }
});

test('11. Result Won (with/without deal) and Result Lost (with/without reason)', async () => {
  const f = await createFixture();
  try {
    // Won flow
    const leadWon = await f.giveLeadToSales(f.project1.id, 'Won Call Co');
    const b1 = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${leadWon.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'VIDEO',
    });
    const call1 = (b1.body as LeadSales).open_call!.id;

    const wonMissing = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${leadWon.id}/sales/calls/${call1}/result`,
      { result: 'WON', notes: 'Signed!' },
    );
    assert.equal(wonMissing.status, 400, wonMissing.text);

    const wonOk = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${leadWon.id}/sales/calls/${call1}/result`,
      {
        result: 'WON',
        notes: 'Signed annual.',
        deal: {
          plan: 'AI Lead Desk',
          setup_fee: 600,
          monthly_value: 1500,
          minimum_term_months: 6,
          currency: 'USD',
        },
      },
    );
    assert.equal(wonOk.status, 200, wonOk.text);
    assert.equal((wonOk.body as LeadSales).step, 'closed');
    assert.equal(currentStage(f.db, f.project1.id, leadWon.id), 'WON');
    assert.equal((wonOk.body as LeadSales).deal?.outcome, 'WON');
    assert.equal((wonOk.body as LeadSales).deal?.monthly_value, 1500);
    const wonLog = f.db
      .prepare('SELECT outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, leadWon.id) as { outcome: string };
    assert.equal(wonLog.outcome, 'INTERESTED');

    // Lost flow
    const leadLost = await f.giveLeadToSales(f.project1.id, 'Lost Call Co');
    const b2 = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${leadLost.id}/sales/calls`, {
      scheduled_at: '2026-01-12T09:00:00.000Z',
      channel: 'PHONE',
    });
    const call2 = (b2.body as LeadSales).open_call!.id;

    const lostMissing = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${leadLost.id}/sales/calls/${call2}/result`,
      { result: 'LOST', notes: 'Not going ahead.' },
    );
    assert.equal(lostMissing.status, 400, lostMissing.text);
    assert.match(lostMissing.body.error, /Write why it was lost/i);

    const lostOk = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${leadLost.id}/sales/calls/${call2}/result`,
      {
        result: 'LOST',
        notes: 'Hired internally.',
        deal: { lost_reason: 'In-house hire' },
      },
    );
    assert.equal(lostOk.status, 200, lostOk.text);
    assert.equal(currentStage(f.db, f.project1.id, leadLost.id), 'LOST');
    assert.equal((lostOk.body as LeadSales).deal?.outcome, 'LOST');
    assert.equal((lostOk.body as LeadSales).deal?.lost_reason, 'In-house hire');

    const lostStageEv = f.db
      .prepare('SELECT to_status,reason FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, leadLost.id) as { to_status: string; reason: string };
    assert.deepEqual(lostStageEv, { to_status: 'LOST', reason: 'In-house hire' });

    const lostLog = f.db
      .prepare('SELECT outcome FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, leadLost.id) as { outcome: string };
    assert.equal(lostLog.outcome, 'NOT_INTERESTED');
  } finally {
    f.dispose();
  }
});

test('12. Result Later with today date -> 400; with future date -> stage LATER, later_on set, call log CALLBACK with next_action_at', async () => {
  // Clock: 2026-01-12 10:00 Dubai (today = 2026-01-12).
  const f = await createFixture('2026-01-12T06:00:00.000Z');
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Later Call Co');
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'PHONE',
    });
    const callId = (booked.body as LeadSales).open_call!.id;

    const todayBad = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      { result: 'LATER', notes: 'Call back later.', later_on: '2026-01-12' },
    );
    assert.equal(todayBad.status, 400, todayBad.text);

    const futureOk = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
      { result: 'LATER', notes: 'Revisit in February.', later_on: '2026-02-01' },
    );
    assert.equal(futureOk.status, 200, futureOk.text);
    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'LATER');
    assert.equal((futureOk.body as LeadSales).later_on, '2026-02-01');
    assert.equal((futureOk.body as LeadSales).step, 'later');

    const log = f.db
      .prepare('SELECT outcome,next_action_at FROM call_logs WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, lead.id) as { outcome: string; next_action_at: string | null };
    assert.deepEqual(log, { outcome: 'CALLBACK', next_action_at: '2026-02-01' });
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Deal validation & stale edits (13)
// ---------------------------------------------------------------------------

test('13. Deal validation (negative fee, term 0/61, bad currency, WON without plan -> 400), stale edit -> 409, Won -> Lost writes stage event & audit', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Deal Valid Co');
    assert.equal(
      (await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {}))
        .status,
      200,
    );
    // Move to PROPOSAL via general status route (Sales is allowed REPLIED -> PROPOSAL).
    const prop = await f.salesA.call('put', `/projects/${f.project1.id}/leads/${lead.id}/pipeline-status`, {
      from: 'REPLIED',
      status: 'PROPOSAL',
    });
    assert.equal(prop.status, 200, prop.text);

    const url = `/projects/${f.project1.id}/leads/${lead.id}/sales/deal`;
    const badPayloads = [
      { outcome: 'WON', plan: 'AI Lead Desk', setup_fee: -1, monthly_value: 1000, currency: 'USD' },
      { outcome: 'WON', plan: 'AI Lead Desk', monthly_value: 1000, minimum_term_months: 0, currency: 'USD' },
      { outcome: 'WON', plan: 'AI Lead Desk', monthly_value: 1000, minimum_term_months: 61, currency: 'USD' },
      { outcome: 'WON', plan: 'AI Lead Desk', monthly_value: 1000, currency: 'XYZ' },
      { outcome: 'WON', plan: '   ', monthly_value: 1000, currency: 'USD' },
    ];
    for (const payload of badPayloads) {
      const res = await f.salesA.call('put', url, payload);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(payload)}, got ${res.status}: ${res.text}`);
    }

    // Valid WON save.
    const won = await f.salesA.call('put', url, {
      outcome: 'WON',
      plan: 'Growth Desk',
      setup_fee: 500,
      monthly_value: 2000,
      minimum_term_months: 3,
      currency: 'USD',
    });
    assert.equal(won.status, 200, won.text);
    const savedUpdatedAt = (won.body as LeadSales).deal!.updated_at;
    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'WON');

    // Edit with old updated_at -> 409.
    const stale = await f.salesA.call('put', url, {
      outcome: 'LOST',
      lost_reason: 'Budget freeze',
      updated_at: '2020-01-01T00:00:00.000Z',
    });
    assert.equal(stale.status, 409, stale.text);

    // Edit Won -> Lost with fresh updated_at -> writes stage event with reason and audit row.
    f.setClock('2026-01-12T07:00:00.000Z');
    const changed = await f.salesA.call('put', url, {
      outcome: 'LOST',
      plan: 'Growth Desk',
      setup_fee: 500,
      monthly_value: 2000,
      minimum_term_months: 3,
      currency: 'USD',
      lost_reason: 'Budget freeze',
      updated_at: savedUpdatedAt,
    });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(currentStage(f.db, f.project1.id, lead.id), 'LOST');

    const lastStage = f.db
      .prepare('SELECT from_status,to_status,reason FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project1.id, lead.id);
    assert.deepEqual(lastStage, { from_status: 'WON', to_status: 'LOST', reason: 'Budget freeze' });

    const audits = f.db
      .prepare("SELECT action,detail FROM audit_events WHERE project_id=? AND action='sales.deal_saved' ORDER BY id")
      .all(f.project1.id) as Array<{ action: string; detail: string }>;
    assert.equal(audits.length, 2);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// D6 Later return & owner removal (14)
// ---------------------------------------------------------------------------

test('14. D6 with fixed clock: Later on 15 Jan -> later; 15 Jan 08:00 Dubai -> schedule for A; remove A -> new, open calls cancelled, B takes it', async () => {
  // Start: Mon 2026-01-12 10:00 Dubai (06:00Z)
  const f = await createFixture('2026-01-12T06:00:00.000Z');
  try {
    const laterLead = await f.giveLeadToSales(f.project1.id, 'D6 Later Co');
    assert.equal(
      (await f.salesA.call('post', `/projects/${f.project1.id}/leads/${laterLead.id}/sales/take`, {}))
        .status,
      200,
    );
    const laterRes = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${laterLead.id}/sales/later`,
      { later_on: '2026-01-15' },
    );
    assert.equal(laterRes.status, 200, laterRes.text);
    assert.equal((laterRes.body as LeadSales).step, 'later');

    // Also give Sales A a second lead with an open booked call to verify call cancellation on removal.
    const callLead = await f.giveLeadToSales(f.project1.id, 'D6 Open Call Co');
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${callLead.id}/sales/calls`, {
      scheduled_at: '2026-01-13T08:00:00.000Z',
      channel: 'PHONE',
    });
    assert.equal(booked.status, 201, booked.text);
    const openCallId = (booked.body as LeadSales).open_call!.id;

    // On 12 Jan: laterLead is in tab `later`.
    const list12 = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    const row12 = list12.rows.find((r) => r.lead_id === laterLead.id)!;
    assert.equal(row12.step, 'later');
    assert.equal(row12.owner?.id, f.salesA.id);

    // Advance clock to 15 Jan 08:00 Dubai (04:00Z): laterLead returns to `schedule` for owner A.
    f.setClock('2026-01-15T04:00:00.000Z');
    const list15 = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    const row15 = list15.rows.find((r) => r.lead_id === laterLead.id)!;
    assert.equal(row15.step, 'schedule');
    assert.equal(row15.owner?.id, f.salesA.id);

    // Remove Sales A (DELETE /api/users/:id).
    const removed = await f.admin('delete', `/users/${f.salesA.id}`);
    assert.equal(removed.status, 200, removed.text);

    // laterLead is now in `new` with owner null; A's open call is CANCELLED.
    const listAfter = (await f.salesB.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    const rowAfter = listAfter.rows.find((r) => r.lead_id === laterLead.id)!;
    assert.equal(rowAfter.step, 'new');
    assert.equal(rowAfter.owner, null);

    const callAfter = f.db
      .prepare('SELECT status,closed_at FROM sales_calls WHERE id=?')
      .get(openCallId) as { status: string; closed_at: string | null };
    assert.equal(callAfter.status, 'CANCELLED');
    assert.ok(callAfter.closed_at);

    // Sales B can now take laterLead (and later_on is cleared).
    const takenByB = await f.salesB.call(
      'post',
      `/projects/${f.project1.id}/leads/${laterLead.id}/sales/take`,
      {},
    );
    assert.equal(takenByB.status, 200, takenByB.text);
    assert.equal((takenByB.body as LeadSales).owner?.id, f.salesB.id);
    assert.equal((takenByB.body as LeadSales).later_on, null);
    assert.equal((takenByB.body as LeadSales).step, 'schedule');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Waiting timer in the list (15)
// ---------------------------------------------------------------------------

test('15. Waiting timer in GET /sales with fixed clock: Wed 90m nearly, Fri->Mon 75m, Sat->Mon 30m, 120m overdue, stops at taken_at', async () => {
  // Wed 2026-01-14 11:30 Dubai (07:30Z)
  const f = await createFixture('2026-01-14T07:30:00.000Z');
  try {
    const wedLead = await f.giveLeadToSales(f.project1.id, 'Wed Wait Co', {
      givenAtIso: '2026-01-14T06:00:00.000Z', // Wed 10:00 Dubai
    });

    const listWed = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    const wedRow = listWed.rows.find((r) => r.lead_id === wedLead.id)!;
    assert.equal(wedRow.waiting_minutes, 90);
    assert.equal(wedRow.wait_state, 'nearly');

    // At 12:00 Dubai (08:00Z) -> 120m overdue.
    f.setClock('2026-01-14T08:00:00.000Z');
    const listOverdue = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    const overdueRow = listOverdue.rows.find((r) => r.lead_id === wedLead.id)!;
    assert.equal(overdueRow.waiting_minutes, 120);
    assert.equal(overdueRow.wait_state, 'overdue');

    // Take at 12:00 Dubai -> timer stops at taken_at (120m), stays 120m even at 15:00 Dubai.
    const taken = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${wedLead.id}/sales/take`,
      {},
    );
    assert.equal(taken.status, 200, taken.text);
    f.setClock('2026-01-14T11:00:00.000Z'); // 15:00 Dubai
    const detailAfter = (
      await f.salesA.call('get', `/projects/${f.project1.id}/leads/${wedLead.id}/sales`)
    ).body as LeadSales;
    assert.equal(detailAfter.waiting_minutes, 120);

    // Fri 17:30 Dubai (2026-01-16T13:30Z) & Sat 12:00 Dubai (2026-01-17T08:00Z), checked on Mon 09:45 / 09:30 Dubai.
    const friLead = await f.giveLeadToSales(f.project1.id, 'Fri Wait Co', {
      givenAtIso: '2026-01-16T13:30:00.000Z',
    });
    const satLead = await f.giveLeadToSales(f.project1.id, 'Sat Wait Co', {
      givenAtIso: '2026-01-17T08:00:00.000Z',
    });

    f.setClock('2026-01-19T05:30:00.000Z'); // Mon 09:30 Dubai
    const listMon930 = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    assert.equal(listMon930.rows.find((r) => r.lead_id === satLead.id)!.waiting_minutes, 30);

    f.setClock('2026-01-19T05:45:00.000Z'); // Mon 09:45 Dubai
    const listMon945 = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    assert.equal(listMon945.rows.find((r) => r.lead_id === friLead.id)!.waiting_minutes, 75);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Working hours settings (17)
// ---------------------------------------------------------------------------

test('17. Working hours settings: GET default, researcher & Sales PUT -> 403, invalid values -> 400, Manager PUT -> 200', async () => {
  const f = await createFixture();
  try {
    const def = await f.salesA.call('get', '/settings/working-hours');
    assert.equal(def.status, 200, def.text);
    assert.deepEqual(def.body, {
      time_zone: 'Asia/Dubai',
      days: [1, 2, 3, 4, 5],
      start: '09:00',
      end: '18:00',
      answer_within_minutes: 120,
    });

    const validUpdate: WorkingHours = {
      time_zone: 'Europe/London',
      days: [1, 2, 3, 4, 5],
      start: '08:30',
      end: '17:30',
      answer_within_minutes: 90,
    };
    assert.equal((await f.bda1.call('put', '/settings/working-hours', validUpdate)).status, 403);
    assert.equal((await f.salesA.call('put', '/settings/working-hours', validUpdate)).status, 403);

    const invalidCases = [
      { ...validUpdate, start: '18:00', end: '09:00' }, // start after end
      { ...validUpdate, days: [] }, // empty days
      { ...validUpdate, time_zone: 'Mars/Olympus' }, // unknown zone
      { ...validUpdate, answer_within_minutes: 10 }, // too small (10 min)
    ];
    for (const bad of invalidCases) {
      const res = await f.admin('put', '/settings/working-hours', bad);
      assert.equal(res.status, 400, `Expected 400 for ${JSON.stringify(bad)}, got ${res.status}: ${res.text}`);
    }

    const saved = await f.admin('put', '/settings/working-hours', validUpdate);
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body, validUpdate);

    const reread = await f.bda1.call('get', '/settings/working-hours');
    assert.equal(reread.status, 200, reread.text);
    assert.deepEqual(reread.body, validUpdate);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Audit hygiene (18)
// ---------------------------------------------------------------------------

test('18. Audit: each write leaves one sales.* event and no event detail contains call note or hand-off note', async () => {
  const f = await createFixture();
  try {
    const secretHandoffNote = 'SECRET_HANDOFF_NOTE_XYZ_999';
    const secretCallNote = 'SECRET_CALL_NOTE_ABC_777';
    const lead = await f.giveLeadToSales(f.project1.id, 'Audit Clean Co', {
      note: secretHandoffNote,
    });

    const countSalesAudits = () =>
      (
        f.db
          .prepare("SELECT COUNT(*) n FROM audit_events WHERE project_id=? AND action LIKE 'sales.%'")
          .get(f.project1.id) as { n: number }
      ).n;

    assert.equal(countSalesAudits(), 0);

    // 1. Take
    assert.equal(
      (await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/take`, {})).status,
      200,
    );
    assert.equal(countSalesAudits(), 1);

    // 2. Owner change
    const afterTake = (
      await f.salesA.call('get', `/projects/${f.project1.id}/leads/${lead.id}/sales`)
    ).body as LeadSales;
    assert.equal(
      (
        await f.admin('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/owner`, {
          account_id: f.salesA.id,
          updated_at: afterTake.updated_at,
        })
      ).status,
      200,
    );
    assert.equal(countSalesAudits(), 2);

    // 3. Schedule call
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'PHONE',
    });
    assert.equal(booked.status, 201);
    assert.equal(countSalesAudits(), 3);

    // 4. Move call
    const moved = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead.id}/sales/calls`, {
      replaces_call_id: (booked.body as LeadSales).open_call!.id,
      scheduled_at: '2026-01-12T09:00:00.000Z',
      channel: 'VIDEO',
    });
    assert.equal(moved.status, 201);
    assert.equal(countSalesAudits(), 4);
    const callId = (moved.body as LeadSales).open_call!.id;

    // 5. Call result (OFFER) with secret call note
    assert.equal(
      (
        await f.salesA.call(
          'post',
          `/projects/${f.project1.id}/leads/${lead.id}/sales/calls/${callId}/result`,
          { result: 'OFFER', notes: secretCallNote },
        )
      ).status,
      200,
    );
    assert.equal(countSalesAudits(), 5);

    // 6. Deal save
    assert.equal(
      (
        await f.salesA.call('put', `/projects/${f.project1.id}/leads/${lead.id}/sales/deal`, {
          outcome: 'WON',
          plan: 'AI Lead Desk',
          setup_fee: 400,
          monthly_value: 1500,
          minimum_term_months: 3,
          currency: 'USD',
        })
      ).status,
      200,
    );
    assert.equal(countSalesAudits(), 6);

    // 7. Later on a second lead
    const lead2 = await f.giveLeadToSales(f.project1.id, 'Audit Later Co', {
      note: secretHandoffNote,
    });
    assert.equal(
      (
        await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lead2.id}/sales/later`, {
          later_on: '2026-01-25',
        })
      ).status,
      200,
    );
    assert.equal(countSalesAudits(), 7);

    // Verify no audit event anywhere contains either secret note.
    const allAudits = f.db.prepare('SELECT action, detail FROM audit_events').all() as Array<{
      action: string;
      detail: string;
    }>;
    for (const row of allAudits) {
      assert.ok(
        !row.detail.includes(secretHandoffNote),
        `Hand-off note leaked into audit ${row.action}: ${row.detail}`,
      );
      assert.ok(
        !row.detail.includes(secretCallNote),
        `Call note leaked into audit ${row.action}: ${row.detail}`,
      );
    }
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Archived lead (20)
// ---------------------------------------------------------------------------

test('20. Archived lead is not listed in GET /sales and take answers 409 "This company is archived."', async () => {
  const f = await createFixture();
  try {
    const lead = await f.giveLeadToSales(f.project1.id, 'Archived Sales Co');

    const arch = await f.admin('post', `/projects/${f.project1.id}/leads/${lead.id}/archive`, {
      reason: 'COMPANY_CLOSED',
    });
    assert.equal(arch.status, 200, arch.text);

    const list = (await f.salesA.call('get', `/projects/${f.project1.id}/sales`)).body as SalesLeads;
    assert.equal(
      list.rows.some((r) => r.lead_id === lead.id),
      false,
    );
    assert.equal(list.counts.new, 0);

    const takeRes = await f.salesA.call(
      'post',
      `/projects/${f.project1.id}/leads/${lead.id}/sales/take`,
      {},
    );
    assert.equal(takeRes.status, 409, takeRes.text);
    assert.equal(takeRes.body.error, 'This company is archived.');
  } finally {
    f.dispose();
  }
});

test('21. who filters (all/mine/accountId), role change away from sales releases ownership & calls, lost_reason fallback, and sales_new_count', async () => {
  const f = await createFixture();
  try {
    const lUnowned = await f.giveLeadToSales(f.project1.id, 'Unowned Pool Co');
    const lForA = await f.giveLeadToSales(f.project1.id, 'Owned A Co', { to: f.salesA.id });
    const lForB = await f.giveLeadToSales(f.project1.id, 'Owned B Co', { to: f.salesB.id });

    // Project sales_new_count reflects unowned new lead (1).
    const projList = (await f.salesA.call('get', '/projects')).body as Project[];
    assert.equal(projList.find((p) => p.id === f.project1.id)?.sales_new_count, 1);

    // Sales A with who=mine sees unowned + A's own (not B's).
    const mineA = (await f.salesA.call('get', `/projects/${f.project1.id}/sales?who=mine`))
      .body as SalesLeads;
    const mineAIds = mineA.rows.map((r) => r.lead_id).sort((a, b) => a - b);
    assert.deepEqual(mineAIds, [lUnowned.id, lForA.id].sort((a, b) => a - b));

    // Sales sending who=<accountId> answers 400; Manager succeeds.
    assert.equal(
      (await f.salesA.call('get', `/projects/${f.project1.id}/sales?who=${f.salesB.id}`)).status,
      400,
    );
    const mgrForB = (
      await f.admin('get', `/projects/${f.project1.id}/sales?who=${f.salesB.id}`)
    ).body as SalesLeads;
    const mgrForBIds = mgrForB.rows.map((r) => r.lead_id).sort((a, b) => a - b);
    assert.deepEqual(mgrForBIds, [lUnowned.id, lForB.id].sort((a, b) => a - b));

    // Book a call for Sales A, then change A's role away from sales -> owner released & call cancelled.
    const booked = await f.salesA.call('post', `/projects/${f.project1.id}/leads/${lForA.id}/sales/calls`, {
      scheduled_at: '2026-01-12T08:00:00.000Z',
      channel: 'PHONE',
    });
    assert.equal(booked.status, 201, booked.text);
    const callId = (booked.body as LeadSales).open_call!.id;

    const changed = await f.admin('patch', `/users/${f.salesA.id}`, { role: 'researcher' });
    assert.equal(changed.status, 200, changed.text);

    const afterRoleChange = (
      await f.salesB.call('get', `/projects/${f.project1.id}/leads/${lForA.id}/sales`)
    ).body as LeadSales;
    assert.equal(afterRoleChange.owner, null);
    assert.equal(afterRoleChange.step, 'new');
    const callStatus = (
      f.db.prepare('SELECT status FROM sales_calls WHERE id=?').get(callId) as { status: string }
    ).status;
    assert.equal(callStatus, 'CANCELLED');

    // Legacy LOST stage without a deal row still exposes lead_status_events.reason.
    const legacyLost = await f.giveLeadToSales(f.project1.id, 'Legacy Lost Co');
    f.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,'REPLIED','LOST',NULL,'IMT migration',?,'migration','Not interested')`,
      )
      .run(f.project1.id, legacyLost.id, '2026-01-12T06:00:00.000Z');
    const lostDetail = (
      await f.salesB.call('get', `/projects/${f.project1.id}/leads/${legacyLost.id}/sales`)
    ).body as LeadSales;
    assert.equal(lostDetail.deal, null);
    assert.equal(lostDetail.lost_reason, 'Not interested');
  } finally {
    f.dispose();
  }
});

test('QA 8 - booking replay keeps the original call and stale moves cannot replace it', async (t) => {
  const f = await createFixture();
  t.after(() => f.dispose());
  const lead = await f.giveLeadToSales(f.project1.id, 'Replay Calls');
  const url = '/projects/' + f.project1.id + '/leads/' + lead.id + '/sales/calls';
  const book = (body: object) => f.salesA.call('post', url, body);
  const slot = { scheduled_at: '2026-01-12T08:00:00Z', channel: 'PHONE' };
  const [a, b] = await Promise.all([book(slot), book(slot)]);
  assert.equal(a.status, 201);
  assert.equal(b.body.open_call.id, a.body.open_call.id);
  assert.equal(b.body.calls.length, 1);
  const later = { ...slot, scheduled_at: '2026-01-13T08:00:00Z' };
  assert.equal((await book(later)).status, 409);
  const move = { ...later, replaces_call_id: a.body.open_call.id };
  const moved = await book(move);
  assert.equal(moved.status, 201);
  assert.equal((await book(move)).body.open_call.id, moved.body.open_call.id);
  assert.equal((await book(slot)).body.open_call.id, moved.body.open_call.id);
  assert.equal((await book({ ...slot, replaces_call_id: a.body.open_call.id })).status, 409);
  await f.salesA
    .call('post', url + '/' + moved.body.open_call.id + '/result', {
      result: 'OFFER',
      notes: 'Send offer',
    })
    .expect(200);
  const replay = await book(move);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.open_call, null);
  assert.equal(replay.body.calls.length, 2);
});

for (const withId of [false, true]) {
  test('delta: a delayed booking retry preserves Later, request ID ' + withId, async (t) => {
    const f = await createFixture('2026-01-12T06:00:00.000Z');
    t.after(() => f.dispose());
    const lead = await f.giveLeadToSales(f.project1.id, 'Deferred booking');
    const base = '/projects/' + f.project1.id + '/leads/' + lead.id + '/sales';
    const book = (body: object) => f.salesA.call('post', base + '/calls', body);
    const slot = {
      scheduled_at: '2026-01-13T08:00:00Z',
      channel: 'PHONE',
      ...(withId ? { request_id: crypto.randomUUID() } : {}),
    };
    const first = await book(slot);
    assert.equal(first.status, 201, first.text);
    if (withId)
      assert.equal((await book({ ...slot, scheduled_at: '2026-01-14T08:00:00Z' })).status, 409);
    await f.salesA.call('post', base + '/later', { later_on: '2026-01-15' }).expect(200);
    const retry = await book(slot);
    assert.equal(retry.status, 201, retry.text);
    assert.equal(retry.body.later_on, '2026-01-15');
    assert.equal(retry.body.open_call, null);
    assert.equal(retry.body.calls.length, 1);
    assert.equal((await book({ ...slot, request_id: crypto.randomUUID() })).status, 409);
  });
}

test('returning from Later permits a new booking intent for the original future slot', async (t) => {
  const f = await createFixture('2026-01-12T06:00:00.000Z');
  t.after(() => f.dispose());
  const lead = await f.giveLeadToSales(f.project1.id, 'Rebooking');
  const base = '/projects/' + f.project1.id + '/leads/' + lead.id + '/sales';
  const book = (request_id: string) => f.salesA.call('post', base + '/calls', {
    request_id, scheduled_at: '2026-01-19T08:00:00Z', channel: 'PHONE', caller_id: f.salesA.id,
  }).expect(201);
  const original = crypto.randomUUID();
  const first = (await book(original)).body.open_call;
  await f.salesA.call('post', base + '/later', { later_on: '2026-01-15' }).expect(200);
  f.setClock('2026-01-15T04:00:00.000Z');
  assert.equal((await book(original)).body.open_call, null);
  const fresh = crypto.randomUUID();
  const second = (await book(fresh)).body.open_call;
  assert.notEqual(second.id, first.id);
  assert.equal(second.scheduled_at, first.scheduled_at);
  const retry = await book(fresh);
  assert.equal(retry.body.open_call.id, second.id);
  assert.equal(retry.body.calls.length, 2);
});
