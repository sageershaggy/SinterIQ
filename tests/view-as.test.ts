import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { notifyProject, notifyProjectAccount } from '../server/notifications';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import {
  isViewAsAllowedWrite,
  VIEW_AS_READ_ONLY_ERROR,
  VIEW_AS_READ_ONLY_TIP,
  viewAsAuditLabel,
  viewAsBarText,
  viewAsEndToast,
  viewAsStartToast,
} from '../shared/view-as';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

const READ_ONLY_ERROR = VIEW_AS_READ_ONLY_ERROR;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const r = agent[method]('/api' + url)
      .set('Host', 'viewas.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? r : r.send(body);
  };
}

/**
 * Shared fixture for task 1.12 ("View as"):
 * - manager1 (Sageer, admin)
 * - manager2 (Furqan, admin)
 * - bda (Shahmin, researcher, member of project1 only)
 * - sales (Omar, sales, member of project1 only)
 * - project1 (Alpha) and project2 (Beta)
 * - a qualified lead in project1 with a Sales hand-off so every write route in test 4 has
 *   a valid target and would mutate the database if the read-only gate were absent.
 */
async function viewAsFixture() {
  const nowMs = Date.parse('2026-12-10T10:00:00.000Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-view-as-'));
  const instance = createApp({
    dataDir: dir,
    origin: 'https://viewas.example.com',
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
    clock: () => nowMs,
  });

  const m1Agent = request.agent(instance.app);
  const setup = await makeCaller(m1Agent, '')('post', '/auth/setup', {
    name: 'Sageer',
    username: 'viewas-manager1',
    password: 'Disposable-viewas-m1-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  const m1Csrf = setup.body.csrf_token as string;
  const m1Call = makeCaller(m1Agent, m1Csrf);
  const manager1 = {
    id: setup.body.user.id as number,
    name: 'Sageer',
    username: 'viewas-manager1',
    password: 'Disposable-viewas-m1-2026',
    agent: m1Agent,
    csrf: m1Csrf,
    call: m1Call,
  };

  const p1Res = await m1Call('post', '/projects', { name: 'Alpha Project' });
  assert.equal(p1Res.status, 201, p1Res.text);
  const project1Id = p1Res.body.id as number;

  const p2Res = await m1Call('post', '/projects', { name: 'Beta Project' });
  assert.equal(p2Res.status, 201, p2Res.text);
  const project2Id = p2Res.body.id as number;

  const stamp = new Date(nowMs).toISOString();
  for (const pid of [project1Id, project2Id]) {
    instance.db
      .prepare(
        `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
         VALUES (?, 1, 1, '{"rubric":{"summary":"","criteria":[],"exclusions":[],"questions":[]},"sources":[]}', ?, 'Sageer')`,
      )
      .run(pid, stamp);
    instance.db
      .prepare('UPDATE projects SET revision=1, trained_revision=1, active_version=1 WHERE id=?')
      .run(pid);
  }

  const makeAccount = async (
    name: string,
    username: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) => {
    const password = `Disposable-${username}-2026`;
    const created = await m1Call('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await m1Call('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    const csrf = login.body.csrf_token as string;
    return { id, name, username, password, role, agent, csrf, call: makeCaller(agent, csrf) };
  };

  const manager2 = await makeAccount('Furqan', 'viewas-manager2', 'admin', []);
  const bda = await makeAccount('Shahmin', 'viewas-bda', 'researcher', [project1Id]);
  const sales = await makeAccount('Omar', 'viewas-sales', 'sales', [project1Id]);

  const leadRes = await m1Call('post', `/projects/${project1Id}/leads`, {
    name: 'Kestrel Valves GmbH',
    website: 'https://kestrel-valves.example.com',
    contact_name: 'Lukas Meyer',
    contact_email: 'lukas@kestrel-valves.example.com',
    contact_phone: '+49 40 555 1234',
  });
  assert.equal(leadRes.status, 201, leadRes.text);
  const leadId = leadRes.body.id as number;

  // Give the lead a current qualification run and move to QUALIFIED so calls/handoffs work.
  const runId = Number(
    instance.db
      .prepare(
        `INSERT INTO qualification_runs
          (project_id, lead_id, training_version, lead_revision, result_json, evidence_json, provider, model, created_at, created_by)
         VALUES (?, ?, 1, 1, '{"decision":"QUALIFIED","score":84,"confidence":85,"summary":"Good fit.","criteria":[],"exclusions":[],"gaps":[],"next_steps":[],"outreach":{"contact_name":"","contact_role":"","contact_source_ids":[],"why_qualified":"","call_script":""}}', '[]', 'test', 'test', ?, 'Sageer')`,
      )
      .run(project1Id, leadId, stamp).lastInsertRowid,
  );
  instance.db
    .prepare(
      `UPDATE leads
       SET status='QUALIFIED', score=84, confidence=85, latest_run_id=?, training_version=1, qualified_revision=1
       WHERE id=? AND project_id=?`,
    )
    .run(runId, leadId, project1Id);
  checkedCompany(instance.db,project1Id,leadId);
  const qualRes = await m1Call('post', `/projects/${project1Id}/leads/${leadId}/check-decision`, {
    decision: 'QUALIFIED',
    from_stage: 'NEW',
  });
  assert.equal(qualRes.status, 200, qualRes.text);

  // Give to Sales so sales/take has an open hand-off.
  const handoffRes = await m1Call('post', `/projects/${project1Id}/leads/${leadId}/handoff`, {
    note: 'Interested in demo',
    from_stage: 'QUALIFIED',
    from: null,
    to: null,
  });
  assert.equal(handoffRes.status, 201, handoffRes.text);

  const viewAsAudits = () =>
    instance.db
      .prepare(
        "SELECT project_id, actor, action, detail FROM audit_events WHERE action IN ('view_as.started','view_as.ended') ORDER BY id ASC",
      )
      .all() as Array<{ project_id: number | null; actor: string; action: string; detail: string }>;

  const signInSecondSession = async (username: string, password: string) => {
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    const csrf = login.body.csrf_token as string;
    return { agent, csrf, call: makeCaller(agent, csrf) };
  };

  const dispose = () => {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return {
    ...instance,
    dir,
    manager1,
    manager2,
    bda,
    sales,
    project1Id,
    project2Id,
    leadId,
    viewAsAudits,
    signInSecondSession,
    dispose,
  };
}

test('1. BDA and Sales get 403 on view-as routes and view_as: null from /auth/me', async () => {
  const f = await viewAsFixture();
  try {
    for (const actor of [f.bda, f.sales]) {
      const start = await actor.call('post', '/admin/view-as', { account_id: f.bda.id });
      assert.equal(start.status, 403, `${actor.role} POST /admin/view-as: ${start.text}`);

      const stop = await actor.call('delete', '/admin/view-as');
      assert.equal(stop.status, 403, `${actor.role} DELETE /admin/view-as: ${stop.text}`);

      const me = await actor.call('get', '/auth/me');
      assert.equal(me.status, 200, me.text);
      assert.equal(me.body.view_as, null);
    }
    assert.equal(f.viewAsAudits().length, 0);
  } finally {
    f.dispose();
  }
});

test('2. Manager starts viewing as BDA -> 200 with BDA project_ids, audit row, and /auth/me reflects it', async () => {
  const f = await viewAsFixture();
  try {
    const started = await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(started.status, 200, started.text);
    assert.deepEqual(started.body, {
      view_as: {
        id: f.bda.id,
        name: 'Shahmin',
        role: 'researcher',
        project_ids: [f.project1Id],
      },
    });

    const audits = f.viewAsAudits();
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0], {
      project_id: null,
      actor: 'Sageer',
      action: 'view_as.started',
      detail: 'Viewing as Shahmin (BDA)',
    });

    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.user.id, f.manager1.id);
    assert.equal(me.body.user.role, 'admin');
    assert.deepEqual(me.body.view_as, {
      id: f.bda.id,
      name: 'Shahmin',
      role: 'researcher',
      project_ids: [f.project1Id],
    });
  } finally {
    f.dispose();
  }
});

test('3. POST /api/admin/view-as without CSRF token is refused with 403', async () => {
  const f = await viewAsFixture();
  try {
    const res = await f.manager1.agent
      .post('/api/admin/view-as')
      .set('Host', 'viewas.example.com')
      .set('X-Requested-With', 'Innovista')
      .send({ account_id: f.bda.id });
    assert.equal(res.status, 403, res.text);
    assert.match(res.body.error, /security token/i);

    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.body.view_as, null);
    assert.equal(f.viewAsAudits().length, 0);
  } finally {
    f.dispose();
  }
});

test('4. While viewing, every write route answers 403 with read-only message and changes nothing in DB', async () => {
  const f = await viewAsFixture();
  try {
    const start = await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(start.status, 200, start.text);

    const snapshot = () => ({
      lead: f.db.prepare('SELECT name, assigned_to, revision FROM leads WHERE id=?').get(f.leadId),
      calls: (f.db.prepare('SELECT COUNT(*) n FROM call_logs').get() as { n: number }).n,
      stages: (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }).n,
      handoff: f.db
        .prepare('SELECT owner_id FROM sales_handoffs WHERE lead_id=?')
        .get(f.leadId),
      hours: f.db.prepare("SELECT value FROM settings WHERE key='sales_working_hours'").get(),
      accounts: (f.db.prepare('SELECT COUNT(*) n FROM accounts').get() as { n: number }).n,
      projects: (f.db.prepare('SELECT COUNT(*) n FROM projects').get() as { n: number }).n,
      leads: (f.db.prepare('SELECT COUNT(*) n FROM leads').get() as { n: number }).n,
      sources: (f.db.prepare('SELECT COUNT(*) n FROM sources').get() as { n: number }).n,
      uploads: (f.db.prepare('SELECT COUNT(*) n FROM source_uploads').get() as { n: number }).n,
    });
    const before = snapshot();

    const base = `/projects/${f.project1Id}/leads/${f.leadId}`;
    const leadBefore = (await f.manager1.call('get', base)).body;

    const attempts: Array<{ label: string; res: request.Response }> = [
      {
        label: 'PUT lead',
        res: await f.manager1.call('put', base, {
          name: 'Changed Name',
          revision: leadBefore.revision,
        }),
      },
      {
        label: 'POST calls',
        res: await f.manager1.call('post', base + '/calls', {
          outcome: 'CONNECTED',
          notes: 'Should fail',
        }),
      },
      {
        label: 'PUT assignment',
        res: await f.manager1.call('put', base + '/assignment', {
          account_id: f.bda.id,
        }),
      },
      {
        label: 'PUT pipeline-status',
        res: await f.manager1.call('put', base + '/pipeline-status', {
          status: 'PROPOSAL',
          from: 'REPLIED',
        }),
      },
      {
        label: 'POST sales/take',
        res: await f.manager1.call('post', base + '/sales/take', {}),
      },
      {
        label: 'PUT working-hours',
        res: await f.manager1.call('put', '/settings/working-hours', {
          time_zone: 'UTC',
          days: [1, 2, 3, 4, 5],
          start: '08:00',
          end: '17:00',
          answer_within_minutes: 60,
        }),
      },
      {
        label: 'POST users/invite',
        res: await f.manager1.call('post', '/users/invite', {
          name: 'Blocked Invite',
          email: 'blocked@zengineering.in',
          role: 'researcher',
          project_ids: [f.project1Id],
        }),
      },
      {
        label: 'POST projects',
        res: await f.manager1.call('post', '/projects', { name: 'Blocked Project' }),
      },
      {
        label: 'DELETE lead',
        res: await f.manager1.call('delete', base),
      },
      {
        label: 'POST multipart sources/upload',
        res: await f.manager1.agent
          .post(`/api/projects/${f.project1Id}/sources/upload`)
          .set('Host', 'viewas.example.com')
          .set('X-Requested-With', 'Innovista')
          .set('X-CSRF-Token', f.manager1.csrf)
          .field('revision', '1')
          .attach('file', Buffer.from('Blocked source text'), 'blocked.txt'),
      },
    ];

    for (const { label, res } of attempts) {
      assert.equal(res.status, 403, `${label}: expected 403, got ${res.status} (${res.text})`);
      assert.equal(res.body.error, READ_ONLY_ERROR, `${label}: wrong error message`);
    }

    assert.deepEqual(snapshot(), before);
  } finally {
    f.dispose();
  }
});

test('5. While viewing, reads remain authorized as Manager (server did not switch identity)', async () => {
  const f = await viewAsFixture();
  try {
    const start = await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(start.status, 200, start.text);

    // Sanity check: the BDA really cannot see project2.
    assert.equal((await f.bda.call('get', `/projects/${f.project2Id}`)).status, 404);

    // Manager while viewing as BDA still reaches both projects on the server.
    const list = await f.manager1.call('get', '/projects');
    assert.equal(list.status, 200, list.text);
    const ids = (list.body as Array<{ id: number }>).map((p) => p.id);
    assert.ok(ids.includes(f.project1Id));
    assert.ok(ids.includes(f.project2Id));

    const p2 = await f.manager1.call('get', `/projects/${f.project2Id}`);
    assert.equal(p2.status, 200, p2.text);
    assert.equal(p2.body.project.id, f.project2Id);
  } finally {
    f.dispose();
  }
});

test('6. Header and query view-as overrides are ignored for both Manager and BDA', async () => {
  const f = await viewAsFixture();
  try {
    // Normal Manager session (not viewing): headers/query naming BDA do NOT turn on read-only.
    const mgrWrite = await f.manager1.agent
      .post(`/api/projects?view_as=${f.bda.id}`)
      .set('Host', 'viewas.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', f.manager1.csrf)
      .set('X-View-As', String(f.bda.id))
      .send({ name: 'Header Ignored Project' });
    assert.equal(mgrWrite.status, 201, mgrWrite.text);

    // BDA session with header/query naming Manager still cannot create a project.
    const bdaWrite = await f.bda.agent
      .post(`/api/projects?view_as=${f.manager1.id}`)
      .set('Host', 'viewas.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', f.bda.csrf)
      .set('X-View-As', String(f.manager1.id))
      .send({ name: 'Spoofed Project' });
    assert.equal(bdaWrite.status, 403, bdaWrite.text);
  } finally {
    f.dispose();
  }
});

test('7. DELETE /api/admin/view-as ends viewing, audits it, and restores writes', async () => {
  const f = await viewAsFixture();
  try {
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );
    assert.equal(
      (await f.manager1.call('post', '/projects', { name: 'While Viewing' })).status,
      403,
    );

    const ended = await f.manager1.call('delete', '/admin/view-as');
    assert.equal(ended.status, 200, ended.text);
    assert.deepEqual(ended.body, { view_as: null });

    // Idempotent when not viewing (and does not write a second ended audit row).
    const endedAgain = await f.manager1.call('delete', '/admin/view-as');
    assert.equal(endedAgain.status, 200, endedAgain.text);
    assert.deepEqual(endedAgain.body, { view_as: null });

    const audits = f.viewAsAudits();
    assert.equal(audits.length, 2);
    assert.equal(audits[0].action, 'view_as.started');
    assert.deepEqual(audits[1], {
      project_id: null,
      actor: 'Sageer',
      action: 'view_as.ended',
      detail: 'Stopped viewing as Shahmin (BDA)',
    });

    const created = await f.manager1.call('post', '/projects', { name: 'After Ending View' });
    assert.equal(created.status, 201, created.text);
  } finally {
    f.dispose();
  }
});

test('8. POST /api/auth/logout while viewing succeeds and audits "(signed out)"', async () => {
  const f = await viewAsFixture();
  try {
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );

    const out = await f.manager1.call('post', '/auth/logout');
    assert.equal(out.status, 200, out.text);

    const audits = f.viewAsAudits();
    assert.equal(audits.length, 2);
    assert.deepEqual(audits[1], {
      project_id: null,
      actor: 'Sageer',
      action: 'view_as.ended',
      detail: 'Stopped viewing as Shahmin (BDA) (signed out)',
    });

    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.body.user, null);
    assert.equal(me.body.view_as, null);
  } finally {
    f.dispose();
  }
});

test('9. Target validation: self, another Manager, invited, revoked, removed -> 400; unknown id -> 404', async () => {
  const f = await viewAsFixture();
  try {
    // Self -> 400
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.manager1.id })).status,
      400,
    );
    // Another Manager -> 400
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.manager2.id })).status,
      400,
    );

    // Invited (password_set=0) -> 400
    const invited = await f.manager1.call('post', '/users/invite', {
      name: 'Invited Person',
      email: 'invited@zengineering.in',
      role: 'researcher',
      project_ids: [f.project1Id],
    });
    assert.equal(invited.status, 201, invited.text);
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: invited.body.id })).status,
      400,
    );

    // Revoked (active=0) -> 400
    const revokedCreated = await f.manager1.call('post', '/users', {
      name: 'Revoked BDA',
      username: 'revoked-bda',
      password: 'Disposable-revoked-bda-2026',
      role: 'researcher',
    });
    assert.equal(revokedCreated.status, 201);
    assert.equal(
      (await f.manager1.call('patch', `/users/${revokedCreated.body.id}`, { active: false }))
        .status,
      200,
    );
    assert.equal(
      (
        await f.manager1.call('post', '/admin/view-as', {
          account_id: revokedCreated.body.id,
        })
      ).status,
      400,
    );

    // Removed -> 400
    const removedCreated = await f.manager1.call('post', '/users', {
      name: 'Removed BDA',
      username: 'removed-bda',
      password: 'Disposable-removed-bda-2026',
      role: 'researcher',
    });
    assert.equal(removedCreated.status, 201);
    assert.equal(
      (await f.manager1.call('delete', `/users/${removedCreated.body.id}`)).status,
      200,
    );
    assert.equal(
      (
        await f.manager1.call('post', '/admin/view-as', {
          account_id: removedCreated.body.id,
        })
      ).status,
      400,
    );

    // Unknown id -> 404
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: 999999 })).status,
      404,
    );

    assert.equal(f.viewAsAudits().length, 0);
  } finally {
    f.dispose();
  }
});

test('10. Removing the viewed BDA clears the flag on next request, audits "(account removed)", and writes work', async () => {
  const f = await viewAsFixture();
  try {
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );
    // Second Manager removes the BDA.
    assert.equal((await f.manager2.call('delete', `/users/${f.bda.id}`)).status, 200);

    // First Manager's very next request clears the flag and can write again.
    const created = await f.manager1.call('post', '/projects', { name: 'After BDA Removed' });
    assert.equal(created.status, 201, created.text);

    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.body.view_as, null);

    const audits = f.viewAsAudits();
    assert.equal(audits.length, 2);
    assert.deepEqual(audits[1], {
      project_id: null,
      actor: 'Sageer',
      action: 'view_as.ended',
      detail: 'Stopped viewing as Shahmin (BDA) (account removed)',
    });
  } finally {
    f.dispose();
  }
});

test('11. Demoting the viewing Manager clears the flag, audits "(role changed)", and enforces BDA rights only', async () => {
  const f = await viewAsFixture();
  try {
    // Give manager1 membership in project1 so after demotion to BDA they can reach project1.
    assert.equal(
      (
        await f.manager2.call('put', `/users/${f.manager1.id}/projects`, {
          project_ids: [f.project1Id],
        })
      ).status,
      200,
    );

    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );

    // Second Manager demotes the first Manager to BDA.
    assert.equal(
      (await f.manager2.call('patch', `/users/${f.manager1.id}`, { role: 'researcher' })).status,
      200,
    );

    // Next request clears the flag and shows BDA role.
    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.status, 200, me.text);
    assert.equal(me.body.user.role, 'researcher');
    assert.equal(me.body.view_as, null);

    const audits = f.viewAsAudits();
    assert.equal(audits.length, 2);
    assert.deepEqual(audits[1], {
      project_id: null,
      actor: 'Sageer',
      action: 'view_as.ended',
      detail: 'Stopped viewing as Shahmin (BDA) (role changed)',
    });

    // Manager-only route is refused as BDA (not read-only).
    const adminAttempt = await f.manager1.call('post', '/projects', { name: 'Demoted Admin' });
    assert.equal(adminAttempt.status, 403, adminAttempt.text);
    assert.notEqual(adminAttempt.body.error, READ_ONLY_ERROR);

    // Unassigned project2 is now 404 (BDA rights only).
    assert.equal((await f.manager1.call('get', `/projects/${f.project2Id}`)).status, 404);

    // Assigned project1 allows normal BDA writes now that View as ended.
    const bdaWrite = await f.manager1.call('post', `/projects/${f.project1Id}/leads`, {
      name: 'BDA Created Company',
    });
    assert.equal(bdaWrite.status, 201, bdaWrite.text);
  } finally {
    f.dispose();
  }
});

test('12. Two sessions of the same Manager: viewing in one does not make the other read-only', async () => {
  const f = await viewAsFixture();
  try {
    const session2 = await f.signInSecondSession(f.manager1.username, f.manager1.password);

    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );

    // Session 1 is read-only.
    const blocked = await f.manager1.call('post', '/projects', { name: 'Blocked On Session 1' });
    assert.equal(blocked.status, 403, blocked.text);
    assert.equal(blocked.body.error, READ_ONLY_ERROR);

    // Session 2 is NOT viewing and can still write.
    const me2 = await session2.call('get', '/auth/me');
    assert.equal(me2.status, 200);
    assert.equal(me2.body.view_as, null);

    const allowed = await session2.call('post', '/projects', { name: 'Allowed On Session 2' });
    assert.equal(allowed.status, 201, allowed.text);
  } finally {
    f.dispose();
  }
});

test('13. Today ?person=<BDA> works while viewing, and Sales ?who=<Sales id> works for Manager and answers 400 for Sales', async () => {
  const f = await viewAsFixture();
  try {
    // Assign the lead in Sales leads to Omar so who=<sales.id> has a match.
    const assignSales = await f.sales.call(
      'post',
      `/projects/${f.project1Id}/leads/${f.leadId}/sales/take`,
      {},
    );
    assert.equal(assignSales.status, 200, assignSales.text);

    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );

    const today = await f.manager1.call(
      'get',
      `/projects/${f.project1Id}/today?person=${f.bda.id}`,
    );
    assert.equal(today.status, 200, today.text);
    assert.equal(today.body.kind, 'bda');
    assert.equal(today.body.person.id, f.bda.id);
    assert.equal(today.body.person.name, 'Shahmin');

    const salesForManager = await f.manager1.call(
      'get',
      `/projects/${f.project1Id}/sales?who=${f.sales.id}`,
    );
    assert.equal(salesForManager.status, 200, salesForManager.text);
    assert.equal(salesForManager.body.who, String(f.sales.id));
    assert.equal(salesForManager.body.rows.length, 1);
    assert.equal(salesForManager.body.rows[0].lead_id, f.leadId);

    // Sales account passing a numeric account id gets 400.
    const salesForSales = await f.sales.call(
      'get',
      `/projects/${f.project1Id}/sales?who=${f.sales.id}`,
    );
    assert.equal(salesForSales.status, 400, salesForSales.text);
  } finally {
    f.dispose();
  }
});

test('14. Starting as Sales while already viewing as BDA audits ended (BDA) then started (Sales)', async () => {
  const f = await viewAsFixture();
  try {
    const first = await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(first.status, 200, first.text);

    const second = await f.manager1.call('post', '/admin/view-as', { account_id: f.sales.id });
    assert.equal(second.status, 200, second.text);
    assert.deepEqual(second.body, {
      view_as: {
        id: f.sales.id,
        name: 'Omar',
        role: 'sales',
        project_ids: [f.project1Id],
      },
    });

    const audits = f.viewAsAudits();
    assert.deepEqual(audits, [
      {
        project_id: null,
        actor: 'Sageer',
        action: 'view_as.started',
        detail: 'Viewing as Shahmin (BDA)',
      },
      {
        project_id: null,
        actor: 'Sageer',
        action: 'view_as.ended',
        detail: 'Stopped viewing as Shahmin (BDA)',
      },
      {
        project_id: null,
        actor: 'Sageer',
        action: 'view_as.started',
        detail: 'Viewing as Omar (Sales)',
      },
    ]);

    const me = await f.manager1.call('get', '/auth/me');
    assert.equal(me.body.view_as.id, f.sales.id);
    assert.equal(me.body.view_as.role, 'sales');
  } finally {
    f.dispose();
  }
});

test('15. Shared view-as formatting helpers and write allowlist match spec', () => {
  assert.equal(VIEW_AS_READ_ONLY_ERROR, 'Read-only while viewing as someone else.');
  assert.equal(VIEW_AS_READ_ONLY_TIP, 'Read-only while viewing as someone else');
  assert.equal(
    viewAsBarText({ name: 'Shahmin', role: 'researcher' }),
    'Viewing as Shahmin, BDA. Read-only.',
  );
  assert.equal(
    viewAsBarText({ name: 'Omar', role: 'sales' }),
    'Viewing as Omar, Sales. Read-only.',
  );
  assert.equal(
    viewAsStartToast({ name: 'Shahmin', role: 'researcher' }),
    'You see IMT as Shahmin, BDA',
  );
  assert.equal(
    viewAsEndToast({ name: 'Sageer', role: 'admin' }),
    'Back to your view (Sageer, Manager)',
  );
  assert.equal(viewAsAuditLabel({ name: 'Shahmin', role: 'researcher' }), 'Shahmin (BDA)');
  assert.equal(isViewAsAllowedWrite('DELETE', '/admin/view-as'), true);
  assert.equal(isViewAsAllowedWrite('POST', '/admin/view-as'), true);
  assert.equal(isViewAsAllowedWrite('POST', '/auth/logout'), true);
  assert.equal(isViewAsAllowedWrite('POST', '/projects'), false);
  assert.equal(isViewAsAllowedWrite('PUT', '/projects/1/leads/1'), false);
});

test('16. GET /api/integrations/upwork/callback is also refused with 403 while viewing as someone else', async () => {
  const f = await viewAsFixture();
  try {
    assert.equal(
      (await f.manager1.call('post', '/admin/view-as', { account_id: f.bda.id })).status,
      200,
    );
    const cb = await f.manager1.call(
      'get',
      '/integrations/upwork/callback?state=fake&code=fake',
    );
    assert.equal(cb.status, 403, cb.text);
    assert.equal(cb.body.error, READ_ONLY_ERROR);
  } finally {
    f.dispose();
  }
});

test('View as uses the viewed member for changes, call tasks, notifications, preferences and jobs', async (t) => {
  const f = await viewAsFixture();
  t.after(f.dispose);
  const { db, manager1, bda, project1Id: pid, project2Id: other, leadId } = f;
  const stamp = new Date().toISOString();
  const base = '/projects/' + pid;
  db.prepare('UPDATE leads SET assigned_to=? WHERE project_id=? AND id=?').run(bda.id, pid, leadId);
  db.prepare(
    "INSERT INTO company_changes(project_id,lead_id,kind,text,detected_at) VALUES (?,?,'PAGE','New page',?)",
  ).run(pid, leadId, stamp);
  db.prepare('INSERT OR REPLACE INTO monday_preferences(account_id,enabled) VALUES (?,0)').run(
    bda.id,
  );
  notifyProjectAccount(db, pid, bda.id, 'training_draft', 'Member only');
  notifyProjectAccount(db, other, manager1.id, 'training_draft', 'Manager only');
  for (const id of [pid, other]) {
    db.prepare(
      "INSERT INTO qualification_jobs (project_id,status,scope,training_version,training_revision,total,created_by_id,created_by,created_at,updated_at) VALUES (?,'RUNNING','all',1,1,1,?,?,?,?)",
    ).run(id, manager1.id, manager1.name, stamp, stamp);
  }
  const seq = db
    .prepare(
      "INSERT INTO funnels (project_id,name,steps_json,status,created_at,created_by) VALUES (?,'Intro','[]','ACTIVE',?,'QA')",
    )
    .run(pid, stamp).lastInsertRowid;
  const enrollment = db
    .prepare(
      "INSERT INTO funnel_enrollments (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_send_at,created_at,updated_at) VALUES (?,?,?,'qa@example.com',1,1,?,'QA','QUEUED',0,?,?)",
    )
    .run(pid, seq, leadId, bda.id, stamp, stamp).lastInsertRowid;
  db.prepare(
    "INSERT INTO sequence_tasks (project_id,lead_id,enrollment_id,funnel_id,step,kind,title,assignee_id,due_at,created_at) VALUES (?,?,?,?,1,'CALL','Call',?,0,?)",
  ).run(pid, leadId, enrollment, seq, bda.id, stamp);

  await manager1.call('post', '/admin/view-as', { account_id: bda.id }).expect(200);
  const get = async (url: string) => (await manager1.call('get', url).expect(200)).body;
  assert.equal((await get(base + '/changes?mine=1')).changes[0].lead_id, leadId);
  for (const assignee of ['me', String(bda.id)])
    assert.equal((await get(base + '/tasks?assignee=' + assignee)).items[0].assignee_id, bda.id);
  const feed = await get('/notifications');
  assert.deepEqual(feed, (await bda.call('get', '/notifications')).body);
  assert.match(JSON.stringify(feed), /Member only/);
  assert.doesNotMatch(JSON.stringify(feed), /Manager only/);
  assert.equal((await get('/account/monday-summary')).enabled, false);
  const current = await get(base + '/qualification-jobs/current');
  assert.equal(current.can_start_project_wide, false);
  assert.equal(current.job.can_stop, false);
  const jobs = (await get('/analysis/running')).running;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].project_id, pid);
  assert.equal(jobs[0].mine, false);
});

test('Notifications exclude Sales from research updates and hide archived rows and unread counts', async (t) => {
  const f = await viewAsFixture();
  t.after(f.dispose);
  const { db, sales, bda, project1Id: pid } = f;
  for (const kind of [
    'training_published',
    'training_draft',
    'qualification_job',
    'leads_imported',
  ] as const)
    notifyProject(db, pid, kind, 'Research only ' + kind);
  const salesFeed = await sales.call('get', '/notifications').expect(200);
  assert.doesNotMatch(salesFeed.text, /Research only/);
  assert.equal(
    db
      .prepare(
        "SELECT COUNT(*) FROM project_notifications WHERE account_id=? AND title LIKE 'Research only%'",
      )
      .pluck()
      .get(sales.id),
    0,
  );
  const before = await bda.call('get', '/notifications').expect(200);
  assert.ok(before.body.unread >= 4);
  await f.manager1.call('post', '/projects/' + pid + '/archive', {}).expect(200);
  assert.deepEqual((await bda.call('get', '/notifications')).body, { items: [], unread: 0 });
});
