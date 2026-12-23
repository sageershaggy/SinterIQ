import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { readToday } from '../server/today';
import type { Generate } from '../server/ai';
import { stages } from '../shared/stages';
import type { TeamActivityRow } from '../shared/team-activity';
import type { BdaToday, ManagerToday, SalesToday } from '../shared/today';
import type { SalesLeads } from '../shared/sales';
import type { Project, User } from '../shared/types';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const r = agent[method]('/api' + url)
      .set('Host', 'today.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? r : r.send(body);
  };
}

/**
 * Shared fixture: one Manager, two BDAs, two Sales accounts and two projects.
 * Fixed clock: 2026-12-10T10:00:00.000Z (Thursday in UTC and Asia/Dubai).
 */
async function todayFixture(clockIso = '2026-12-10T10:00:00.000Z') {
  let nowMs = Date.parse(clockIso);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-today-'));
  const instance = createApp({
    dataDir: dir,
    origin: 'https://today.example.com',
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
    clock: () => nowMs,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
    name: 'Sageer Manager',
    username: 'today-manager',
    password: 'Disposable-today-manager-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token);
  const manager = {
    id: setup.body.user.id as number,
    name: 'Sageer Manager',
    call: admin,
  };

  const p1Res = await admin('post', '/projects', { name: 'Alpha Project' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const project1Id = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', { name: 'Beta Project' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const project2Id = p2Res.body.id as number;

  const publishTraining = (projectId: number) => {
    const stamp = new Date(nowMs).toISOString();
    instance.db
      .prepare(
        `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
         VALUES (?, 1, 1, '{"rubric":{"summary":"","criteria":[],"exclusions":[],"questions":[]},"sources":[]}', ?, 'Sageer Manager')`,
      )
      .run(projectId, stamp);
    instance.db
      .prepare('UPDATE projects SET revision=1, trained_revision=1, active_version=1 WHERE id=?')
      .run(projectId);
  };
  publishTraining(project1Id);
  publishTraining(project2Id);

  const makeAccount = async (
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) => {
    const password = `Disposable-${username}-2026`;
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return { id, name, role, call: makeCaller(agent, login.body.csrf_token) };
  };

  const bda1 = await makeAccount('Shahmin BDA', 'today-bda1', 'researcher', [project1Id]);
  const bda2 = await makeAccount('Asma BDA', 'today-bda2', 'researcher', [project1Id, project2Id]);
  const sales1 = await makeAccount('Omar Sales', 'today-sales1', 'sales', [project1Id]);
  const sales2 = await makeAccount('Hana Sales', 'today-sales2', 'sales', [project1Id, project2Id]);

  const addLead = async (projectId: number, name: string, extra?: Record<string, unknown>) => {
    const res = await admin('post', `/projects/${projectId}/leads`, { name, ...extra });
    assert.equal(res.status, 201, res.text);
    return res.body.id as number;
  };

  const addCheckRun = (projectId: number, leadId: number, score = 82) => {
    const stamp = new Date(nowMs).toISOString();
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
           VALUES (?, ?, 1, 1, ?, '[]', 'fake', 'fake', ?, 'Sageer Manager')`,
        )
        .run(projectId, leadId, JSON.stringify({ decision: 'QUALIFIED', score }), stamp)
        .lastInsertRowid,
    );
    instance.db
      .prepare(
        `UPDATE leads
         SET status='QUALIFIED', score=?, latest_run_id=?, training_version=1, qualified_revision=revision
         WHERE id=? AND project_id=?`,
      )
      .run(score, runId, leadId, projectId);
  };

  const setStage = (
    projectId: number,
    leadId: number,
    from: string,
    to: string,
    actor: { id: number | null; name: string },
    atIso: string,
    cause: 'person' | 'system' = actor.id === null ? 'system' : 'person',
  ) => {
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')`,
      )
      .run(projectId, leadId, from, to, actor.id, actor.name, atIso, cause);
  };

  return {
    ...instance,
    dir,
    setClock: (iso: string) => {
      nowMs = Date.parse(iso);
    },
    cleanup: () => {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
    manager,
    bda1,
    bda2,
    sales1,
    sales2,
    project1Id,
    project2Id,
    makeAccount,
    addLead,
    addCheckRun,
    setStage,
  };
}

test('1. BDA without person -> kind bda; Sales -> kind sales; Manager -> kind manager', async () => {
  const f = await todayFixture();
  try {
    const addTask = async (title: string, due_at: string, projectId=f.project1Id) => {
      const res = await f.bda1.call('post', '/projects/' + projectId + '/my-tasks', {title,due_at});
      assert.equal(res.status, 201, res.text);
    };
    await addTask('Review pricing','2026-12-10T10:15:00.000Z');
    await addTask('Tomorrow','2026-12-11T12:00:00.000Z');
    const bdaRes = await f.bda1.call('get', `/projects/${f.project1Id}/today`);
    assert.equal(bdaRes.status, 200, bdaRes.text);
    assert.equal((bdaRes.body as BdaToday).kind, 'bda');
    assert.equal((bdaRes.body as BdaToday).person.id, f.bda1.id);
    assert.equal(bdaRes.body.due_tasks.total, 1);
    assert.deepEqual(bdaRes.body.due_tasks.rows.map((row: {title:string})=>row.title), ['Review pricing']);

    // Passing own person id is also allowed.
    const bdaOwn = await f.bda1.call('get', `/projects/${f.project1Id}/today?person=${f.bda1.id}`);
    assert.equal(bdaOwn.status, 200, bdaOwn.text);
    assert.equal((bdaOwn.body as BdaToday).kind, 'bda');

    const salesRes = await f.sales1.call('get', `/projects/${f.project1Id}/today`);
    assert.equal(salesRes.status, 200, salesRes.text);
    assert.equal((salesRes.body as SalesToday).kind, 'sales');
    assert.equal((salesRes.body as SalesToday).person.id, f.sales1.id);
    assert.equal(salesRes.body.due_tasks.total, 0);
    assert.equal(salesRes.body.replies_waiting, 0);

    const salesOwn = await f.sales1.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.sales1.id}`,
    );
    assert.equal(salesOwn.status, 200, salesOwn.text);
    assert.equal((salesOwn.body as SalesToday).kind, 'sales');

    const mgrRes = await f.manager.call('get', `/projects/${f.project1Id}/today`);
    assert.equal(mgrRes.status, 200, mgrRes.text);
    assert.equal((mgrRes.body as ManagerToday).kind, 'manager');
    assert.equal((mgrRes.body as ManagerToday).person.id, f.manager.id);
  } finally {
    f.cleanup();
  }
});

test('2. BDA or Sales requesting another person gets 403 without leaking details', async () => {
  const f = await todayFixture();
  try {
    const bdaOther = await f.bda1.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.bda2.id}`,
    );
    assert.equal(bdaOther.status, 403, bdaOther.text);
    assert.deepEqual(bdaOther.body, { error: 'You can only see your own day.' });

    const salesOther = await f.sales1.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.manager.id}`,
    );
    assert.equal(salesOther.status, 403, salesOther.text);
    assert.deepEqual(salesOther.body, { error: 'You can only see your own day.' });
  } finally {
    f.cleanup();
  }
});

test('3. Manager with person=<BDA> gets their BDA payload; non-member or removed account gets 400', async () => {
  const f = await todayFixture();
  try {
    const l1 = await f.addLead(f.project1Id, 'Assigned to BDA1 Co');
    assert.equal(
      (
        await f.manager.call('put', `/projects/${f.project1Id}/leads/${l1}/assignment`, {
          account_id: f.bda1.id,
        })
      ).status,
      200,
    );

    const asBda = await f.manager.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.bda1.id}`,
    );
    assert.equal(asBda.status, 200, asBda.text);
    const body = asBda.body as BdaToday;
    assert.equal(body.kind, 'bda');
    assert.equal(body.person.id, f.bda1.id);
    assert.equal(body.waiting_check, 1);

    // Non-member of project2 (bda1 is only on project1).
    const outsider = await f.manager.call(
      'get',
      `/projects/${f.project2Id}/today?person=${f.bda1.id}`,
    );
    assert.equal(outsider.status, 400, outsider.text);
    assert.deepEqual(outsider.body, { error: 'That person does not work in this project.' });

    // Unknown account id.
    const unknown = await f.manager.call('get', `/projects/${f.project1Id}/today?person=999999`);
    assert.equal(unknown.status, 400, unknown.text);
    assert.deepEqual(unknown.body, { error: 'That person does not work in this project.' });

    // Removed account.
    const tempBda = await f.makeAccount('Temp BDA', 'temp-bda-rem', 'researcher', [f.project1Id]);
    const removed = await f.manager.call('delete', `/users/${tempBda.id}`);
    assert.equal(removed.status, 200, removed.text);
    const removedRes = await f.manager.call(
      'get',
      `/projects/${f.project1Id}/today?person=${tempBda.id}`,
    );
    assert.equal(removedRes.status, 400, removedRes.text);
    assert.deepEqual(removedRes.body, { error: 'That person does not work in this project.' });
  } finally {
    f.cleanup();
  }
});

test('4. BDA or Sales on an unassigned project gets 404', async () => {
  const f = await todayFixture();
  try {
    const bdaHidden = await f.bda1.call('get', `/projects/${f.project2Id}/today`);
    assert.equal(bdaHidden.status, 404, bdaHidden.text);

    const salesHidden = await f.sales1.call('get', `/projects/${f.project2Id}/today`);
    assert.equal(salesHidden.status, 404, salesHidden.text);
  } finally {
    f.cleanup();
  }
});

test('5. Day boundary respects tz (20:30 UTC -> next day in Asia/Dubai, same day in UTC) and invalid tz falls back to UTC', async () => {
  // Set "now" to 2026-12-10T21:00:00Z:
  // - in UTC: still 2026-12-10
  // - in Asia/Dubai (+04:00): already 2026-12-11 (01:00)
  const f = await todayFixture('2026-12-10T21:00:00.000Z');
  try {
    const leadId = await f.addLead(f.project1Id, 'Timezone Boundary Co');
    // Call logged at 20:30 UTC on 2026-12-10 = 00:30 on 2026-12-11 in Asia/Dubai.
    f.db
      .prepare(
        `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by_id, created_by, created_at)
         VALUES (?, ?, 'CONNECTED', 'Late UTC call', ?, ?, '2026-12-10T20:30:00.000Z')`,
      )
      .run(f.project1Id, leadId, f.bda1.id, f.bda1.name);

    // At 2026-12-10T21:00Z, Dubai is 2026-12-11 -> counts for Dubai today!
    const dubaiRes = await f.bda1.call(
      'get',
      `/projects/${f.project1Id}/today?tz=Asia/Dubai`,
    );
    assert.equal(dubaiRes.status, 200, dubaiRes.text);
    assert.equal((dubaiRes.body as BdaToday).today, '2026-12-11');
    assert.equal((dubaiRes.body as BdaToday).calls_today, 1);

    // At 2026-12-10T21:00Z, UTC is 2026-12-10 -> also counts for UTC today!
    const utcRes = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(utcRes.status, 200, utcRes.text);
    assert.equal((utcRes.body as BdaToday).today, '2026-12-10');
    assert.equal((utcRes.body as BdaToday).calls_today, 1);

    // Advance clock to 2026-12-11T08:00:00Z:
    // - in Asia/Dubai: still 2026-12-11 -> 20:30 UTC call STILL counts for today!
    // - in UTC: now 2026-12-11 -> 20:30 UTC call was yesterday (0 today)!
    f.setClock('2026-12-11T08:00:00.000Z');
    const dubaiMorning = await f.bda1.call(
      'get',
      `/projects/${f.project1Id}/today?tz=Asia/Dubai`,
    );
    assert.equal(dubaiMorning.status, 200, dubaiMorning.text);
    assert.equal((dubaiMorning.body as BdaToday).today, '2026-12-11');
    assert.equal((dubaiMorning.body as BdaToday).calls_today, 1);

    const utcMorning = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(utcMorning.status, 200, utcMorning.text);
    assert.equal((utcMorning.body as BdaToday).today, '2026-12-11');
    assert.equal((utcMorning.body as BdaToday).calls_today, 0);

    // Invalid tz falls back to UTC without error.
    const badTz = await f.bda1.call(
      'get',
      `/projects/${f.project1Id}/today?tz=${encodeURIComponent('Mars/Olympus')}`,
    );
    assert.equal(badTz.status, 200, badTz.text);
    assert.equal((badTz.body as BdaToday).today, '2026-12-11');
    assert.equal((badTz.body as BdaToday).calls_today, 0);
  } finally {
    f.cleanup();
  }
});

test('6. Consistency with team-activity and account-id separation for duplicate display names', async () => {
  const f = await todayFixture('2026-12-10T10:00:00.000Z');
  try {
    // Add a third BDA with the EXACT SAME display name as bda1 to prove counting uses account_id.
    const twinBda = await f.makeAccount(f.bda1.name, 'today-bda-twin', 'researcher', [
      f.project1Id,
    ]);

    const l1 = await f.addLead(f.project1Id, 'Consistency One');
    const l2 = await f.addLead(f.project1Id, 'Consistency Two');
    const l3 = await f.addLead(f.project1Id, 'Consistency Three');

    // Assign and check l1 (by bda1), l2 (by bda2), l3 (by twinBda).
    for (const [leadId, acc] of [
      [l1, f.bda1],
      [l2, f.bda2],
      [l3, twinBda],
    ] as const) {
      await f.manager.call('put', `/projects/${f.project1Id}/leads/${leadId}/assignment`, {
        account_id: acc.id,
      });
      f.addCheckRun(f.project1Id, leadId, 85);
      f.setStage(f.project1Id, leadId, 'ASSIGNED', 'QUALIFIED', acc, '2026-12-10T09:00:00.000Z');
    }

    // Calls: 2 for bda1, 1 for twinBda, 1 for sales1 (all on 2026-12-10).
    f.db
      .prepare(
        `INSERT INTO call_logs (project_id, lead_id, outcome, notes, created_by_id, created_by, created_at)
         VALUES (?, ?, 'CONNECTED', 'c1', ?, ?, '2026-12-10T09:10:00.000Z'),
                (?, ?, 'CALLBACK', 'c2', ?, ?, '2026-12-10T09:20:00.000Z'),
                (?, ?, 'CONNECTED', 'c3', ?, ?, '2026-12-10T09:30:00.000Z'),
                (?, ?, 'CONNECTED', 'c4', ?, ?, '2026-12-10T09:40:00.000Z')`,
      )
      .run(
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l3,
        twinBda.id,
        twinBda.name,
        f.project1Id,
        l1,
        f.sales1.id,
        f.sales1.name,
      );

    // Emails: 3 SENT for bda1, 1 FAILED for bda1, 1 SENT for twinBda.
    f.db
      .prepare(
        `INSERT INTO email_messages (project_id, lead_id, to_email, subject, body, status, error, created_by_id, created_by, created_at)
         VALUES (?, ?, 'a@ex.com', 'S1', 'B', 'SENT', '', ?, ?, '2026-12-10T08:00:00.000Z'),
                (?, ?, 'b@ex.com', 'S2', 'B', 'SENT', '', ?, ?, '2026-12-10T08:05:00.000Z'),
                (?, ?, 'c@ex.com', 'S3', 'B', 'SENT', '', ?, ?, '2026-12-10T08:10:00.000Z'),
                (?, ?, 'd@ex.com', 'S4', 'B', 'FAILED', 'Err', ?, ?, '2026-12-10T08:15:00.000Z'),
                (?, ?, 'e@ex.com', 'S5', 'B', 'SENT', '', ?, ?, '2026-12-10T08:20:00.000Z')`,
      )
      .run(
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l1,
        f.bda1.id,
        f.bda1.name,
        f.project1Id,
        l3,
        twinBda.id,
        twinBda.name,
      );

    // Handoff by bda1 on 2026-12-10.
    f.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at)
         VALUES (?, ?, 'Wants quote', 'NOTE', ?, ?, '2026-12-10T09:50:00.000Z')`,
      )
      .run(f.project1Id, l1, f.bda1.id, f.bda1.name);

    const todayRes = await f.manager.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(todayRes.status, 200, todayRes.text);
    const mgr = todayRes.body as ManagerToday;

    const actRes = await f.manager.call(
      'get',
      `/admin/team-activity?from=2026-12-10&to=2026-12-10&tz=UTC&project_id=${f.project1Id}`,
    );
    assert.equal(actRes.status, 200, actRes.text);
    const actRows = actRes.body as TeamActivityRow[];
    const actOf = (id: number) => actRows.find((r) => r.account_id === id)!;

    for (const row of mgr.bda) {
      const act = actOf(row.account_id);
      assert.equal(row.emails, act.emails_sent);
      assert.equal(row.calls, act.calls);
      assert.equal(row.checked, act.checked);
      assert.equal(row.given_to_sales, act.given_to_sales);
    }
    for (const row of mgr.sales) {
      const act = actOf(row.account_id);
      assert.equal(row.calls_made, act.calls);
    }

    // Verify duplicate-name BDAs did NOT bleed into each other.
    const bda1Row = mgr.bda.find((r) => r.account_id === f.bda1.id)!;
    const twinRow = mgr.bda.find((r) => r.account_id === twinBda.id)!;
    assert.equal(bda1Row.emails, 3);
    assert.equal(bda1Row.calls, 2);
    assert.equal(bda1Row.checked, 1);
    assert.equal(bda1Row.given_to_sales, 1);
    assert.equal(twinRow.emails, 1);
    assert.equal(twinRow.calls, 1);
    assert.equal(twinRow.checked, 1);
    assert.equal(twinRow.given_to_sales, 0);
  } finally {
    f.cleanup();
  }
});

test('7. Checked counts only moves to QUALIFIED or NOT_A_FIT by that account', async () => {
  const f = await todayFixture('2026-12-10T10:00:00.000Z');
  try {
    const l1 = await f.addLead(f.project1Id, 'Qualified Lead');
    const l2 = await f.addLead(f.project1Id, 'Not Fit Lead');
    const l3 = await f.addLead(f.project1Id, 'Contacted Lead');
    const l4 = await f.addLead(f.project1Id, 'Other Person Lead');

    f.setStage(f.project1Id, l1, 'ASSIGNED', 'QUALIFIED', f.bda1, '2026-12-10T09:00:00.000Z');
    f.setStage(f.project1Id, l2, 'ASSIGNED', 'NOT_A_FIT', f.bda1, '2026-12-10T09:10:00.000Z');
    f.setStage(f.project1Id, l3, 'QUALIFIED', 'CONTACTED', f.bda1, '2026-12-10T09:20:00.000Z');
    f.setStage(f.project1Id, l4, 'ASSIGNED', 'QUALIFIED', f.bda2, '2026-12-10T09:30:00.000Z');

    const res = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(res.status, 200, res.text);
    assert.equal((res.body as BdaToday).checked_today, 2);
  } finally {
    f.cleanup();
  }
});

test('8. To check, Ready for first email and task groups exclude archived leads, others leads, and other projects', async () => {
  const f = await todayFixture('2026-12-10T10:00:00.000Z');
  try {
    // Active ASSIGNED for bda2 in project1 (should count).
    const p1Assigned = await f.addLead(f.project1Id, 'P1 Assigned Mine');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${p1Assigned}/assignment`, {
      account_id: f.bda2.id,
    });

    // Archived ASSIGNED for bda2 in project1 (excluded).
    const p1Archived = await f.addLead(f.project1Id, 'P1 Archived Mine');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${p1Archived}/assignment`, {
      account_id: f.bda2.id,
    });
    f.db
      .prepare("UPDATE leads SET archived_at='2026-12-10T09:00:00.000Z' WHERE id=?")
      .run(p1Archived);

    // Active ASSIGNED for bda1 in project1 (not bda2's).
    const p1OtherOwner = await f.addLead(f.project1Id, 'P1 Assigned Other');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${p1OtherOwner}/assignment`, {
      account_id: f.bda1.id,
    });

    // Active ASSIGNED for bda2 in project2 (wrong project).
    const p2Assigned = await f.addLead(f.project2Id, 'P2 Assigned Mine');
    await f.manager.call('put', `/projects/${f.project2Id}/leads/${p2Assigned}/assignment`, {
      account_id: f.bda2.id,
    });

    // Active QUALIFIED for bda2 in project1 (should count as Ready for first email).
    const p1Qualified = await f.addLead(f.project1Id, 'P1 Qualified Mine');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${p1Qualified}/assignment`, {
      account_id: f.bda2.id,
    });
    f.addCheckRun(f.project1Id, p1Qualified, 78);
    f.setStage(
      f.project1Id,
      p1Qualified,
      'ASSIGNED',
      'QUALIFIED',
      f.bda2,
      '2026-12-10T09:00:00.000Z',
    );

    // Archived QUALIFIED for bda2 in project1 (excluded).
    const p1ArchivedQual = await f.addLead(f.project1Id, 'P1 Archived Qualified');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${p1ArchivedQual}/assignment`, {
      account_id: f.bda2.id,
    });
    f.setStage(
      f.project1Id,
      p1ArchivedQual,
      'ASSIGNED',
      'QUALIFIED',
      f.bda2,
      '2026-12-10T09:00:00.000Z',
    );
    f.db
      .prepare("UPDATE leads SET archived_at='2026-12-10T09:05:00.000Z' WHERE id=?")
      .run(p1ArchivedQual);

    const res = await f.bda2.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(res.status, 200, res.text);
    const body = res.body as BdaToday;

    assert.equal(body.waiting_check, 1);
    assert.deepEqual(
      body.tasks.check.rows.map((r) => r.lead_id),
      [p1Assigned],
    );
    assert.equal(body.ready_first_email, 1);
    assert.deepEqual(
      body.tasks.ready.rows.map((r) => r.lead_id),
      [p1Qualified],
    );
  } finally {
    f.cleanup();
  }
});

test('9. Interested: give to Sales lists REPLIED lead without hand-off and drops it once handed off', async () => {
  const f = await todayFixture('2026-12-10T10:00:00.000Z');
  try {
    const leadId = await f.addLead(f.project1Id, 'Replied Lead Co');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${leadId}/assignment`, {
      account_id: f.bda1.id,
    });
    f.addCheckRun(f.project1Id, leadId, 88);
    f.setStage(f.project1Id, leadId, 'ASSIGNED', 'QUALIFIED', f.bda1, '2026-12-10T08:00:00.000Z');
    f.setStage(
      f.project1Id,
      leadId,
      'QUALIFIED',
      'REPLIED',
      { id: null, name: 'IMT' },
      '2026-12-10T08:30:00.000Z',
      'system',
    );

    const before = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(before.status, 200, before.text);
    assert.deepEqual(
      (before.body as BdaToday).tasks.give_to_sales.rows.map((r) => r.lead_id),
      [leadId],
    );

    // Give to Sales via 1.8 route.
    const handoff = await f.bda1.call('post', `/projects/${f.project1Id}/leads/${leadId}/handoff`, {
      note: 'They asked for pricing next week.',
      from_stage: 'REPLIED',
      from: null,
      to: null,
    });
    assert.equal(handoff.status, 201, handoff.text);

    const after = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(after.status, 200, after.text);
    assert.equal((after.body as BdaToday).tasks.give_to_sales.rows.length, 0);
    assert.equal((after.body as BdaToday).tasks.give_to_sales.total, 0);
  } finally {
    f.cleanup();
  }
});

test('10. Sales Today matches GET /sales tab counts and counts only caller SCHEDULED calls inside today', async () => {
  // Thursday 2026-12-10 06:00 UTC = 10:00 Asia/Dubai (inside working hours 09:00-18:00).
  const f = await todayFixture('2026-12-10T06:00:00.000Z');
  try {
    const makeHandedOff = async (name: string) => {
      const id = await f.addLead(f.project1Id, name);
      await f.manager.call('put', `/projects/${f.project1Id}/leads/${id}/assignment`, {
        account_id: f.bda1.id,
      });
      f.addCheckRun(f.project1Id, id, 80);
      f.setStage(f.project1Id, id, 'ASSIGNED', 'QUALIFIED', f.bda1, '2026-12-10T05:00:00.000Z');
      const res = await f.bda1.call('post', `/projects/${f.project1Id}/leads/${id}/handoff`, {
        note: `Interest from ${name}`,
        from_stage: 'QUALIFIED',
        from: null,
        to: null,
      });
      assert.equal(res.status, 201, res.text);
      return id;
    };

    // 1. New (unowned)
    await makeHandedOff('Sales New Co');

    // 2. Schedule (owned by sales1, no call yet)
    const schedId = await makeHandedOff('Sales Schedule Co');
    assert.equal(
      (await f.sales1.call('post', `/projects/${f.project1Id}/leads/${schedId}/sales/take`, {}))
        .status,
      200,
    );

    // 3. Call booked TODAY for sales1
    const callTodayId = await makeHandedOff('Sales Call Today Co');
    assert.equal(
      (
        await f.sales1.call('post', `/projects/${f.project1Id}/leads/${callTodayId}/sales/take`, {})
      ).status,
      200,
    );
    const bookToday = await f.sales1.call(
      'post',
      `/projects/${f.project1Id}/leads/${callTodayId}/sales/calls`,
      {
        scheduled_at: '2026-12-10T10:00:00.000Z', // 14:00 Dubai, same day UTC
        channel: 'VIDEO',
      },
    );
    assert.equal(bookToday.status, 201, bookToday.text);

    // 4. Call booked TOMORROW for sales1 (must NOT count in calls due today)
    const callTomorrowId = await makeHandedOff('Sales Call Tomorrow Co');
    assert.equal(
      (
        await f.sales1.call(
          'post',
          `/projects/${f.project1Id}/leads/${callTomorrowId}/sales/take`,
          {},
        )
      ).status,
      200,
    );
    const bookTomorrow = await f.sales1.call(
      'post',
      `/projects/${f.project1Id}/leads/${callTomorrowId}/sales/calls`,
      {
        scheduled_at: '2026-12-11T10:00:00.000Z',
        channel: 'PHONE',
      },
    );
    assert.equal(bookTomorrow.status, 201, bookTomorrow.text);

    // 5. Call booked TODAY for sales2 (other caller — must NOT count for sales1)
    const callOtherId = await makeHandedOff('Sales Call Other Co');
    assert.equal(
      (
        await f.sales2.call('post', `/projects/${f.project1Id}/leads/${callOtherId}/sales/take`, {})
      ).status,
      200,
    );
    const bookOther = await f.sales2.call(
      'post',
      `/projects/${f.project1Id}/leads/${callOtherId}/sales/calls`,
      {
        scheduled_at: '2026-12-10T11:00:00.000Z',
        channel: 'PHONE',
      },
    );
    assert.equal(bookOther.status, 201, bookOther.text);

    // 6. Offer waiting for sales1
    const offerId = await makeHandedOff('Sales Offer Co');
    assert.equal(
      (await f.sales1.call('post', `/projects/${f.project1Id}/leads/${offerId}/sales/take`, {}))
        .status,
      200,
    );
    const moveProposal = await f.sales1.call(
      'put',
      `/projects/${f.project1Id}/leads/${offerId}/pipeline-status`,
      { from: 'REPLIED', status: 'PROPOSAL' },
    );
    assert.equal(moveProposal.status, 200, moveProposal.text);

    const salesRes = await f.sales1.call('get', `/projects/${f.project1Id}/sales?who=mine`);
    assert.equal(salesRes.status, 200, salesRes.text);
    const salesData = salesRes.body as SalesLeads;

    const todayRes = await f.sales1.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(todayRes.status, 200, todayRes.text);
    const todayData = todayRes.body as SalesToday;

    assert.equal(todayData.new_leads_count, salesData.counts.new);
    assert.equal(todayData.to_schedule_count, salesData.counts.schedule);
    assert.equal(todayData.offers_waiting_count, salesData.counts.offer);
    assert.equal(todayData.calls_due_today_count, 1);
    assert.deepEqual(
      todayData.calls_today.map((r) => r.lead_id),
      [callTodayId],
    );
  } finally {
    f.cleanup();
  }
});

test('11. Manager strip counts per stage add up to project non-archived leads', async () => {
  const f = await todayFixture('2026-12-10T10:00:00.000Z');
  try {
    // 1 NEW (unowned)
    const lNew = await f.addLead(f.project1Id, 'Strip New Co');
    // 1 ASSIGNED
    const lAssigned = await f.addLead(f.project1Id, 'Strip Assigned Co');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${lAssigned}/assignment`, {
      account_id: f.bda1.id,
    });
    // 1 QUALIFIED
    const lQual = await f.addLead(f.project1Id, 'Strip Qualified Co');
    await f.manager.call('put', `/projects/${f.project1Id}/leads/${lQual}/assignment`, {
      account_id: f.bda1.id,
    });
    f.setStage(f.project1Id, lQual, 'ASSIGNED', 'QUALIFIED', f.bda1, '2026-12-10T09:00:00.000Z');
    // 1 NOT_A_FIT
    const lNotFit = await f.addLead(f.project1Id, 'Strip Not Fit Co');
    f.setStage(f.project1Id, lNotFit, 'NEW', 'NOT_A_FIT', f.bda1, '2026-12-10T09:05:00.000Z');
    // 1 Archived (must not be counted)
    const lArchived = await f.addLead(f.project1Id, 'Strip Archived Co');
    f.db
      .prepare("UPDATE leads SET archived_at='2026-12-10T09:10:00.000Z' WHERE id=?")
      .run(lArchived);
    // 1 in project2 (must not be counted)
    await f.addLead(f.project2Id, 'Other Project Co');

    const res = await f.manager.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
    assert.equal(res.status, 200, res.text);
    const body = res.body as ManagerToday;

    const stripTotal = stages.reduce((sum, stage) => sum + (body.strip[stage] ?? 0), 0);
    assert.equal(stripTotal, 4);
    assert.equal(body.strip.NEW, 1);
    assert.equal(body.strip.ASSIGNED, 1);
    assert.equal(body.strip.QUALIFIED, 1);
    assert.equal(body.strip.NOT_A_FIT, 1);
    assert.equal(body.no_person.total, 1);
    assert.deepEqual(
      body.no_person.rows.map((r) => r.lead_id),
      [lNew],
    );
    assert.equal(body.interested_target, 3);
  } finally {
    f.cleanup();
  }
});

for (const queue of ['no person', 'check'] as const) {
  test(`Today ${queue} puts inbound companies oldest first before limiting to 50`, async () => {
    const f = await todayFixture();
    try {
      const checking = queue === 'check';
      const viewer = checking ? f.bda1 : f.manager;
      const insert = f.db.prepare(
        `INSERT INTO leads (project_id, name, name_key, created_at, updated_at,
                            assigned_to, assigned_at, came_to_us_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const add = (name: string, day: string, inbound: string | null = null) => {
        const at = `2026-12-${day}T10:00:00.000Z`;
        const id = Number(
          insert.run(
            f.project1Id,
            name,
            name,
            at,
            at,
            checking ? viewer.id : null,
            checking ? at : null,
            inbound,
          ).lastInsertRowid,
        );
        if (checking) f.setStage(f.project1Id, id, 'NEW', 'ASSIGNED', viewer, at);
        return id;
      };
      // Found rows sort by creation or assignment date, then id.
      const third = add('Third', '04');
      const first = add('First', '03');
      const second = add('Second', '03');
      for (let i = 0; i < 47; i++) add(`Found ${i}`, '05');
      const newer = add('Newer inquiry', checking ? '06' : '01', '2026-12-09T12:00:00.000Z');
      const older = add('Older inquiry', checking ? '07' : '02', '2026-12-08T12:00:00.000Z');
      const res = await viewer.call('get', `/projects/${f.project1Id}/today?tz=UTC`);
      assert.equal(res.status, 200, res.text);
      const list = checking
        ? (res.body as BdaToday).tasks.check
        : (res.body as ManagerToday).no_person;
      assert.equal(list.total, 52);
      assert.equal(list.rows.length, 50);
      assert.deepEqual(
        list.rows.slice(0, 5).map((row) => row.lead_id),
        [older, newer, first, second, third],
      );
    } finally {
      f.cleanup();
    }
  });
}

test('readToday matches the Today route', async () => {
  const clockIso = '2026-12-10T06:00:00.000Z';
  const clock = () => Date.parse(clockIso);
  const f = await todayFixture(clockIso);
  try {
    await f.addLead(f.project1Id, 'Unassigned Co');

    const assignedId = await f.addLead(f.project1Id, 'Assigned Co');
    assert.equal(
      (
        await f.manager.call('put', `/projects/${f.project1Id}/leads/${assignedId}/assignment`, {
          account_id: f.bda1.id,
        })
      ).status,
      200,
    );

    const qualifiedId = await f.addLead(f.project1Id, 'Qualified Co');
    assert.equal(
      (
        await f.manager.call('put', `/projects/${f.project1Id}/leads/${qualifiedId}/assignment`, {
          account_id: f.bda1.id,
        })
      ).status,
      200,
    );
    f.addCheckRun(f.project1Id, qualifiedId, 84);
    f.setStage(
      f.project1Id,
      qualifiedId,
      'ASSIGNED',
      'QUALIFIED',
      f.bda1,
      '2026-12-10T05:00:00.000Z',
    );

    const handoffId = await f.addLead(f.project1Id, 'Handed Off Co');
    assert.equal(
      (
        await f.manager.call('put', `/projects/${f.project1Id}/leads/${handoffId}/assignment`, {
          account_id: f.bda1.id,
        })
      ).status,
      200,
    );
    f.addCheckRun(f.project1Id, handoffId, 88);
    f.setStage(
      f.project1Id,
      handoffId,
      'ASSIGNED',
      'QUALIFIED',
      f.bda1,
      '2026-12-10T05:10:00.000Z',
    );
    assert.equal(
      (
        await f.bda1.call('post', `/projects/${f.project1Id}/leads/${handoffId}/handoff`, {
          note: 'Ready for a call.',
          from_stage: 'QUALIFIED',
          from: null,
          to: null,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await f.sales1.call('post', `/projects/${f.project1Id}/leads/${handoffId}/sales/take`, {})
      ).status,
      200,
    );
    assert.equal(
      (
        await f.sales1.call('post', `/projects/${f.project1Id}/leads/${handoffId}/sales/calls`, {
          scheduled_at: '2026-12-10T10:00:00.000Z',
          channel: 'VIDEO',
        })
      ).status,
      201,
    );

    const projectRes = await f.manager.call('get', `/projects/${f.project1Id}`);
    assert.equal(projectRes.status, 200, projectRes.text);
    const project = projectRes.body.project as Project;

    const managerUser: User = {
      id: f.manager.id,
      username: 'today-manager',
      name: f.manager.name,
      role: 'admin',
    };
    const bdaUser: User = {
      id: f.bda1.id,
      username: 'today-bda1',
      name: f.bda1.name,
      role: 'researcher',
    };
    const salesUser: User = {
      id: f.sales1.id,
      username: 'today-sales1',
      name: f.sales1.name,
      role: 'sales',
    };

    const mgrRoute = await f.manager.call('get', `/projects/${f.project1Id}/today?tz=Asia/Dubai`);
    assert.equal(mgrRoute.status, 200, mgrRoute.text);
    assert.deepEqual(
      readToday(f.db, project, managerUser, { tz: 'Asia/Dubai' }, clock),
      mgrRoute.body,
    );

    const mgrForBdaRoute = await f.manager.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.bda1.id}&tz=UTC`,
    );
    assert.equal(mgrForBdaRoute.status, 200, mgrForBdaRoute.text);
    assert.deepEqual(
      readToday(f.db, project, managerUser, { person: String(f.bda1.id), tz: 'UTC' }, clock),
      mgrForBdaRoute.body,
    );

    const bdaRoute = await f.bda1.call('get', `/projects/${f.project1Id}/today?tz=Asia/Dubai`);
    assert.equal(bdaRoute.status, 200, bdaRoute.text);
    assert.deepEqual(
      readToday(f.db, project, bdaUser, { tz: 'Asia/Dubai' }, clock),
      bdaRoute.body,
    );

    const salesRoute = await f.sales1.call('get', `/projects/${f.project1Id}/today?tz=Asia/Dubai`);
    assert.equal(salesRoute.status, 200, salesRoute.text);
    assert.deepEqual(
      readToday(f.db, project, salesUser, { tz: 'Asia/Dubai' }, clock),
      salesRoute.body,
    );
  } finally {
    f.cleanup();
  }
});
