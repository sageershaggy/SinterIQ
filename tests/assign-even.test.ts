import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { shareEvenly } from '../server/assign-even';
import { currentStage } from '../server/stages';
import { HttpError } from '../server/validation';
import type { Generate } from '../server/ai';
import type { Role } from '../shared/roles';
import type { Stage } from '../shared/stages';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-assign-admin-2026';
const memberPassword = 'Disposable-assign-member-2026';

const noAi: Generate = async () => {
  throw new Error('This suite must never call an AI provider.');
};

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

interface Caller {
  id: number;
  call: (method: HttpMethod, url: string, body?: object) => request.Test;
}

async function createFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-assign-even-'));
  const instance = createApp({ dataDir: dir, generate: noAi });
  const makeCall =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: HttpMethod, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  const adminAgent = request.agent(instance.app);
  const setup = await makeCall(adminAgent, '')('post', '/auth/setup', {
    name: 'Manager Lead',
    username: 'assign-admin',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCall(adminAgent, setup.body.csrf_token);
  const adminId = setup.body.user.id as number;

  const projectRes = await admin('post', '/projects', { name: 'Even Share Project' });
  assert.equal(projectRes.status, 201, projectRes.text);
  const projectId = projectRes.body.id as number;

  const otherProjectRes = await admin('post', '/projects', { name: 'Other Project' });
  assert.equal(otherProjectRes.status, 201, otherProjectRes.text);
  const otherProjectId = otherProjectRes.body.id as number;

  async function createUser(
    username: string,
    name: string,
    role: Role,
    projectIds: number[] = [projectId],
  ): Promise<Caller> {
    const res = await admin('post', '/users', {
      name,
      username,
      password: memberPassword,
      role,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length > 0 && role !== 'admin') {
      const grant = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(grant.status, 200, grant.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCall(agent, '')('post', '/auth/login', {
      username,
      password: memberPassword,
    });
    assert.equal(login.status, 200, login.text);
    return { id, call: makeCall(agent, login.body.csrf_token) };
  }

  async function addLead(name: string, pid = projectId): Promise<number> {
    const res = await admin('post', `/projects/${pid}/leads`, { name });
    assert.equal(res.status, 201, res.text);
    return res.body.id as number;
  }

  function setStageDirect(leadId: number, to: Stage, pid = projectId) {
    const cur = currentStage(instance.db, pid, leadId);
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,NULL,'IMT',datetime('now'),'system','')`,
      )
      .run(pid, leadId, cur, to);
  }

  function dispose() {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return {
    ...instance,
    admin,
    adminId,
    projectId,
    otherProjectId,
    createUser,
    addLead,
    setStageDirect,
    dispose,
  };
}

test('1. shareEvenly worked example: loads {Asma 2, Shahmin 0} and 5 leads -> Shahmin, Shahmin, Asma, Shahmin, Asma', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');

    // Give Asma 2 open ASSIGNED leads.
    const existing1 = await f.addLead('Existing 1');
    const existing2 = await f.addLead('Existing 2');
    assert.equal(
      (
        await f.admin('put', `/projects/${f.projectId}/leads/${existing1}/assignment`, {
          account_id: asma.id,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.admin('put', `/projects/${f.projectId}/leads/${existing2}/assignment`, {
          account_id: asma.id,
        })
      ).status,
      200,
    );

    const leads = [
      await f.addLead('New 1'),
      await f.addLead('New 2'),
      await f.addLead('New 3'),
      await f.addLead('New 4'),
      await f.addLead('New 5'),
    ];

    // Pass unsorted to verify shareEvenly sorts oldest first (id ASC).
    const plan = shareEvenly(f.db, f.projectId, [leads[4], leads[2], leads[0], leads[3], leads[1]]);
    assert.deepEqual(plan, [
      { leadId: leads[0], accountId: shahmin.id },
      { leadId: leads[1], accountId: shahmin.id },
      { leadId: leads[2], accountId: asma.id },
      { leadId: leads[3], accountId: shahmin.id },
      { leadId: leads[4], accountId: asma.id },
    ]);

    // Pure function: never writes.
    for (const id of leads) {
      const row = f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as {
        assigned_to: number | null;
      };
      assert.equal(row.assigned_to, null);
    }
  } finally {
    f.dispose();
  }
});

test('2. shareEvenly breaks ties by name case-insensitively ("asma" before "Shahmin"), then by id', async () => {
  const f = await createFixture();
  try {
    // Create Shahmin first (lower id) and lowercase "asma" second (higher id) to prove name beats id.
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const asma1 = await f.createUser('asma1', 'asma', 'researcher');
    const asma2 = await f.createUser('asma2', 'Asma', 'researcher');

    const leads = [await f.addLead('Tie 1'), await f.addLead('Tie 2'), await f.addLead('Tie 3')];
    const plan = shareEvenly(f.db, f.projectId, leads);

    // Both asma1 and asma2 have lower(name) === 'asma', ahead of 'shahmin'; between them, lower id (asma1) wins.
    assert.deepEqual(plan, [
      { leadId: leads[0], accountId: asma1.id },
      { leadId: leads[1], accountId: asma2.id },
      { leadId: leads[2], accountId: shahmin.id },
    ]);
  } finally {
    f.dispose();
  }
});

test('3. leads in the request are not counted in the load (sharing the same five twice gives the same split)', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');

    const leads = [
      await f.addLead('Repeat 1'),
      await f.addLead('Repeat 2'),
      await f.addLead('Repeat 3'),
      await f.addLead('Repeat 4'),
      await f.addLead('Repeat 5'),
    ];

    const first = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: leads,
      mode: 'even',
    });
    assert.equal(first.status, 200, first.text);

    const ownerAfterFirst = leads.map(
      (id) =>
        (f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as { assigned_to: number })
          .assigned_to,
    );
    assert.deepEqual(ownerAfterFirst, [asma.id, shahmin.id, asma.id, shahmin.id, asma.id]);

    // Share the exact same five leads again -> identical split because these five are excluded from load.
    const second = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: leads,
      mode: 'even',
    });
    assert.equal(second.status, 200, second.text);
    const ownerAfterSecond = leads.map(
      (id) =>
        (f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(id) as { assigned_to: number })
          .assigned_to,
    );
    assert.deepEqual(ownerAfterSecond, ownerAfterFirst);
    assert.deepEqual(second.body.by_person, first.body.by_person);
  } finally {
    f.dispose();
  }
});

test('4. archived leads and leads past ASSIGNED do not count in the load', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');

    // Give Asma 3 leads: one archived at ASSIGNED, one at QUALIFIED, one at CONTACTED.
    const archLead = await f.addLead('Archived Assigned');
    const qualLead = await f.addLead('Qualified Co');
    const contLead = await f.addLead('Contacted Co');
    for (const id of [archLead, qualLead, contLead]) {
      assert.equal(
        (
          await f.admin('put', `/projects/${f.projectId}/leads/${id}/assignment`, {
            account_id: asma.id,
          })
        ).status,
        200,
      );
    }
    f.db.prepare("UPDATE leads SET archived_at=datetime('now') WHERE id=?").run(archLead);
    f.setStageDirect(qualLead, 'QUALIFIED');
    f.setStageDirect(contLead, 'CONTACTED');

    // Give Shahmin 1 active ASSIGNED lead.
    const shahminOpen = await f.addLead('Shahmin Open');
    assert.equal(
      (
        await f.admin('put', `/projects/${f.projectId}/leads/${shahminOpen}/assignment`, {
          account_id: shahmin.id,
        })
      ).status,
      200,
    );

    // Asma's open load is 0; Shahmin's is 1 -> next lead must go to Asma.
    const fresh = await f.addLead('Fresh Co');
    const plan = shareEvenly(f.db, f.projectId, [fresh]);
    assert.deepEqual(plan, [{ leadId: fresh, accountId: asma.id }]);
  } finally {
    f.dispose();
  }
});

test('5. admins, Sales, inactive, removed and non-member researchers are never chosen', async () => {
  const f = await createFixture();
  try {
    await f.createUser('sales-u', 'AAA Sales', 'sales', [f.projectId]);
    const inactive = await f.createUser('inactive-bda', 'AAB Inactive', 'researcher', [f.projectId]);
    const removed = await f.createUser('removed-bda', 'AAC Removed', 'researcher', [f.projectId]);
    await f.createUser('outsider-bda', 'AAD Outsider', 'researcher', [f.otherProjectId]);
    const activeMember = await f.createUser('real-bda', 'ZZZ Real BDA', 'researcher', [f.projectId]);

    f.db.prepare('UPDATE accounts SET active=0 WHERE id=?').run(inactive.id);
    f.db.prepare("UPDATE accounts SET removed_at=datetime('now') WHERE id=?").run(removed.id);

    const leads = [await f.addLead('Target 1'), await f.addLead('Target 2')];
    const plan = shareEvenly(f.db, f.projectId, leads);
    assert.deepEqual(plan, [
      { leadId: leads[0], accountId: activeMember.id },
      { leadId: leads[1], accountId: activeMember.id },
    ]);
  } finally {
    f.dispose();
  }
});

test('6. no BDA on the project: mode:"even" answers 409 with exact message and changes nothing', async () => {
  const f = await createFixture();
  try {
    // Project has Manager (admin) and a Sales user, but zero BDAs.
    await f.createUser('only-sales', 'Only Sales', 'sales', [f.projectId]);
    const leadId = await f.addLead('Lonely Co');

    // Direct shareEvenly throws HttpError(409, ...).
    assert.throws(
      () => shareEvenly(f.db, f.projectId, [leadId]),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 409 &&
        err.message ===
          'Nobody in business development works on this project yet. Add a person to the project first.',
    );

    // Route answers 409 and changes nothing.
    const res = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      mode: 'even',
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(
      res.body.error,
      'Nobody in business development works on this project yet. Add a person to the project first.',
    );
    const row = f.db.prepare('SELECT assigned_to FROM leads WHERE id=?').get(leadId) as {
      assigned_to: number | null;
    };
    assert.equal(row.assigned_to, null);
    assert.equal(currentStage(f.db, f.projectId, leadId), 'NEW');
  } finally {
    f.dispose();
  }
});

test('7. a share is one transaction: mid-way failure rolls back every lead owner', async () => {
  const f = await createFixture();
  try {
    await f.createUser('asma', 'Asma', 'researcher');
    await f.createUser('shahmin', 'Shahmin', 'researcher');

    const lead1 = await f.addLead('Atomic 1');
    const lead2 = await f.addLead('Atomic 2');

    // Simulate a failure mid-way by deleting lead2 as soon as lead1 is assigned.
    f.db.exec(`
      CREATE TRIGGER fail_mid_share AFTER UPDATE ON leads
      WHEN NEW.id = ${lead1} AND NEW.assigned_to IS NOT NULL
      BEGIN
        DELETE FROM leads WHERE id = ${lead2};
      END;
    `);

    const res = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [lead1, lead2],
      mode: 'even',
    });
    assert.ok(res.status >= 400, `Expected failure status, got ${res.status}`);

    // Both leads must be intact and still unassigned at stage NEW.
    const r1 = f.db.prepare('SELECT id, assigned_to FROM leads WHERE id=?').get(lead1) as
      | { id: number; assigned_to: number | null }
      | undefined;
    const r2 = f.db.prepare('SELECT id, assigned_to FROM leads WHERE id=?').get(lead2) as
      | { id: number; assigned_to: number | null }
      | undefined;
    assert.ok(r1, 'lead1 must still exist');
    assert.ok(r2, 'lead2 must still exist after rollback');
    assert.equal(r1.assigned_to, null);
    assert.equal(r2.assigned_to, null);
    assert.equal(currentStage(f.db, f.projectId, lead1), 'NEW');
    assert.equal(currentStage(f.db, f.projectId, lead2), 'NEW');
  } finally {
    f.dispose();
  }
});

test('8. Manager POST /leads/assign {ids, mode:"even"} returns by_person, advances stage to ASSIGNED, sets assigned_at, audits and notifies', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');

    // Seed Asma with 2 open ASSIGNED leads to match the worked example.
    for (const name of ['Existing 1', 'Existing 2']) {
      const id = await f.addLead(name);
      await f.admin('put', `/projects/${f.projectId}/leads/${id}/assignment`, {
        account_id: asma.id,
      });
    }

    const ids = [
      await f.addLead('Share 1'),
      await f.addLead('Share 2'),
      await f.addLead('Share 3'),
      await f.addLead('Share 4'),
      await f.addLead('Share 5'),
    ];

    const res = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids,
      mode: 'even',
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.assigned, 5);
    assert.deepEqual(res.body.by_person, [
      { account_id: shahmin.id, name: 'Shahmin', count: 3 },
      { account_id: asma.id, name: 'Asma', count: 2 },
    ]);

    for (const id of ids) {
      const row = f.db
        .prepare('SELECT assigned_to, assigned_at FROM leads WHERE id=?')
        .get(id) as { assigned_to: number | null; assigned_at: string | null };
      assert.ok(row.assigned_to !== null);
      assert.ok(row.assigned_at && row.assigned_at.length > 0);
      assert.equal(currentStage(f.db, f.projectId, id), 'ASSIGNED');
    }

    // Audit detail uses names, not ids.
    const auditRow = f.db
      .prepare(
        "SELECT detail FROM audit_events WHERE project_id=? AND action='leads.assigned' ORDER BY id DESC LIMIT 1",
      )
      .get(f.projectId) as { detail: string } | undefined;
    assert.equal(auditRow?.detail, '5 lead(s) shared evenly: Shahmin 3, Asma 2.');

    // One summary notification for Shahmin (3 leads) and one for Asma (2 leads, plus earlier 2).
    const shahminNotes = f.db
      .prepare("SELECT title FROM notifications WHERE account_id=? AND kind='assignment'")
      .all(shahmin.id) as Array<{ title: string }>;
    assert.equal(shahminNotes.length, 1);
    assert.match(shahminNotes[0].title, /3 leads/);
  } finally {
    f.dispose();
  }
});

test('9. BDA permissions: mode:"even" -> 403, assign to another -> 403, take unowned -> 200 ASSIGNED, release own -> 200 stays ASSIGNED and back on No person yet', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher');
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher');
    const leadId = await f.addLead('BDA Target');

    // mode:'even' -> 403
    const evenRes = await asma.call('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      mode: 'even',
    });
    assert.equal(evenRes.status, 403, evenRes.text);

    // Assigning to another BDA -> 403
    const otherRes = await asma.call('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      account_id: shahmin.id,
    });
    assert.equal(otherRes.status, 403, otherRes.text);

    // Taking an unowned lead -> 200 and stage ASSIGNED
    const takeRes = await asma.call('put', `/projects/${f.projectId}/leads/${leadId}/assignment`, {
      account_id: asma.id,
    });
    assert.equal(takeRes.status, 200, takeRes.text);
    assert.equal(takeRes.body.assigned_to, asma.id);
    assert.equal(currentStage(f.db, f.projectId, leadId), 'ASSIGNED');

    // Not on no-person-yet while owned
    const whileOwned = await asma.call('get', `/projects/${f.projectId}/no-person-yet`);
    assert.equal(whileOwned.status, 200, whileOwned.text);
    assert.equal(whileOwned.body.count, 0);

    // Releasing own -> 200, stage stays ASSIGNED, back on No person yet
    const releaseRes = await asma.call(
      'put',
      `/projects/${f.projectId}/leads/${leadId}/assignment`,
      { account_id: null },
    );
    assert.equal(releaseRes.status, 200, releaseRes.text);
    assert.equal(releaseRes.body.assigned_to, null);
    assert.equal(currentStage(f.db, f.projectId, leadId), 'ASSIGNED');

    const afterRelease = await asma.call('get', `/projects/${f.projectId}/no-person-yet`);
    assert.equal(afterRelease.status, 200, afterRelease.text);
    assert.equal(afterRelease.body.count, 1);
    assert.equal(afterRelease.body.leads[0].id, leadId);
    assert.equal(afterRelease.body.leads[0].stage, 'ASSIGNED');
  } finally {
    f.dispose();
  }
});

test('10. Sales gets 403 on every assignment route and on GET /no-person-yet', async () => {
  const f = await createFixture();
  try {
    const sales = await f.createUser('sales-user', 'Omar Sales', 'sales', [f.projectId]);
    const bda = await f.createUser('bda-user', 'Asma BDA', 'researcher', [f.projectId]);
    const leadId = await f.addLead('Sales Denied Co');

    assert.equal(
      (
        await sales.call('put', `/projects/${f.projectId}/leads/${leadId}/assignment`, {
          account_id: bda.id,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await sales.call('post', `/projects/${f.projectId}/leads/assign`, {
          ids: [leadId],
          account_id: bda.id,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await sales.call('post', `/projects/${f.projectId}/leads/assign`, {
          ids: [leadId],
          mode: 'even',
        })
      ).status,
      403,
    );
    assert.equal((await sales.call('get', `/projects/${f.projectId}/no-person-yet`)).status, 403);
  } finally {
    f.dispose();
  }
});

test('11. assigning a Sales account as owner answers 400', async () => {
  const f = await createFixture();
  try {
    const sales = await f.createUser('sales-owner', 'Hana Sales', 'sales', [f.projectId]);
    const leadId = await f.addLead('No Sales Owner Co');

    const putRes = await f.admin('put', `/projects/${f.projectId}/leads/${leadId}/assignment`, {
      account_id: sales.id,
    });
    assert.equal(putRes.status, 400, putRes.text);

    const postRes = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      account_id: sales.id,
    });
    assert.equal(postRes.status, 400, postRes.text);
  } finally {
    f.dispose();
  }
});

test('13. GET /no-person-yet and status=UNASSIGNED list only unowned, unarchived NEW/ASSIGNED leads of that project, queue order', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('bda-list', 'Asma', 'researcher', [f.projectId]);

    const newOld = await f.addLead('New Old');
    const released = await f.addLead('Released Lead');
    const owned = await f.addLead('Owned Lead');
    const qualifiedUnowned = await f.addLead('Qualified Unowned');
    const archivedUnowned = await f.addLead('Archived Unowned');
    const newLatest = await f.addLead('New Latest');
    const otherProjLead = await f.addLead('Other Project Lead', f.otherProjectId);

    // Released: assign then unassign -> assigned_to NULL, stage ASSIGNED.
    await f.admin('put', `/projects/${f.projectId}/leads/${released}/assignment`, {
      account_id: bda.id,
    });
    await f.admin('put', `/projects/${f.projectId}/leads/${released}/assignment`, {
      account_id: null,
    });

    // Owned: assigned_to bda.id.
    await f.admin('put', `/projects/${f.projectId}/leads/${owned}/assignment`, {
      account_id: bda.id,
    });

    // Qualified without an owner: stage QUALIFIED, assigned_to NULL -> excluded!
    f.setStageDirect(qualifiedUnowned, 'QUALIFIED');

    // Archived without an owner -> excluded!
    f.db.prepare("UPDATE leads SET archived_at=datetime('now') WHERE id=?").run(archivedUnowned);

    const res = await f.admin('get', `/projects/${f.projectId}/no-person-yet`);
    assert.equal(res.status, 200, res.text);
    const ids = (res.body.leads as Array<{ id: number }>).map((l) => l.id);
    assert.equal(res.body.count, 3);
    // Queue order (waiting longest first): newOld, released, newLatest.
    assert.deepEqual(ids, [newOld, released, newLatest]);
    assert.ok(!ids.includes(owned));
    assert.ok(!ids.includes(qualifiedUnowned));
    assert.ok(!ids.includes(archivedUnowned));
    assert.ok(!ids.includes(otherProjLead));

    // Lead list filter status=UNASSIGNED matches the exact same set.
    const filtered = await f.admin('get', `/projects/${f.projectId}/leads?status=UNASSIGNED`);
    assert.equal(filtered.status, 200, filtered.text);
    assert.equal(filtered.body.total, 3);
    const filteredIds = (filtered.body.leads as Array<{ id: number }>)
      .map((l) => l.id)
      .sort((a, b) => a - b);
    assert.deepEqual(filteredIds, [newOld, released, newLatest]);
  } finally {
    f.dispose();
  }
});

test('14. GET /assignees omits Sales and returns open_count and role', async () => {
  const f = await createFixture();
  try {
    const asma = await f.createUser('asma', 'Asma', 'researcher', [f.projectId]);
    const shahmin = await f.createUser('shahmin', 'Shahmin', 'researcher', [f.projectId]);
    const sales = await f.createUser('omar', 'Omar', 'sales', [f.projectId]);

    // Give Asma 2 open ASSIGNED leads + 1 QUALIFIED lead + 1 archived ASSIGNED lead + 1 in another project.
    const a1 = await f.addLead('Asma Open 1');
    const a2 = await f.addLead('Asma Open 2');
    const aQual = await f.addLead('Asma Qualified');
    const aArch = await f.addLead('Asma Archived');
    for (const id of [a1, a2, aQual, aArch]) {
      await f.admin('put', `/projects/${f.projectId}/leads/${id}/assignment`, {
        account_id: asma.id,
      });
    }
    f.setStageDirect(aQual, 'QUALIFIED');
    f.db.prepare("UPDATE leads SET archived_at=datetime('now') WHERE id=?").run(aArch);

    // Other project open lead for Asma must not affect this project's open_count.
    await f.admin('put', `/users/${asma.id}/projects`, {
      project_ids: [f.projectId, f.otherProjectId],
    });
    const otherLead = await f.addLead('Other Open', f.otherProjectId);
    await f.admin('put', `/projects/${f.otherProjectId}/leads/${otherLead}/assignment`, {
      account_id: asma.id,
    });

    const res = await f.admin('get', `/projects/${f.projectId}/assignees`);
    assert.equal(res.status, 200, res.text);
    const list = res.body as Array<{ id: number; name: string; role: Role; open_count: number }>;

    assert.ok(!list.some((p) => p.id === sales.id), 'Sales must be omitted from /assignees');
    const asmaRow = list.find((p) => p.id === asma.id);
    const shahminRow = list.find((p) => p.id === shahmin.id);
    const adminRow = list.find((p) => p.id === f.adminId);
    assert.ok(asmaRow);
    assert.ok(shahminRow);
    assert.ok(adminRow);
    assert.equal(asmaRow.role, 'researcher');
    assert.equal(asmaRow.open_count, 2);
    assert.equal(shahminRow.role, 'researcher');
    assert.equal(shahminRow.open_count, 0);
    assert.equal(adminRow.role, 'admin');
    assert.equal(adminRow.open_count, 0);
  } finally {
    f.dispose();
  }
});

test('15. POST /leads/assign rejects body with both account_id and mode, or neither, with 400', async () => {
  const f = await createFixture();
  try {
    const bda = await f.createUser('asma', 'Asma', 'researcher', [f.projectId]);
    const leadId = await f.addLead('Bad Body Co');

    // Both account_id and mode -> 400
    const both = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      account_id: bda.id,
      mode: 'even',
    });
    assert.equal(both.status, 400, both.text);

    // Both null account_id and mode -> 400
    const bothNull = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      account_id: null,
      mode: 'even',
    });
    assert.equal(bothNull.status, 400, bothNull.text);

    // Neither -> 400
    const neither = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
    });
    assert.equal(neither.status, 400, neither.text);

    // Unknown mode -> 400
    const badMode = await f.admin('post', `/projects/${f.projectId}/leads/assign`, {
      ids: [leadId],
      mode: 'round-robin',
    });
    assert.equal(badMode.status, 400, badMode.text);
  } finally {
    f.dispose();
  }
});
