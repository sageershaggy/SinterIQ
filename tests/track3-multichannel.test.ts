import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import type { WarmEmailLead } from '../shared/calls';
import type { Lead, Project } from '../shared/types';

delete process.env.INNOVISTA_SETUP_TOKEN;

const noAi: Generate = async () => {
  throw new Error('This test must not call an AI provider.');
};

type Agent = ReturnType<typeof request.agent>;
type Session = { id?: number; agent: Agent; csrf: string; host: string };

function apiReq(
  session: Session,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
  url: string,
  body?: object,
) {
  const call = session.agent[method]('/api' + url)
    .set('Host', session.host)
    .set('X-Requested-With', 'Innovista')
    .set('X-CSRF-Token', session.csrf);
  return body === undefined ? call : call.send(body);
}

async function createBridgeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-track3-bridge-'));
  const host = 'research.example.com';
  const instance = createApp({
    dataDir: dir,
    origin: 'https://' + host,
    runJobs: false,
    generate: noAi,
  });

  const admin: Session = { agent: request.agent(instance.app), csrf: '', host };
  const setup = await apiReq(admin, 'post', '/auth/setup', {
    name: 'Bridge Admin',
    username: 'bridge-admin',
    password: 'Disposable-bridge-admin-2026',
  });
  assert.equal(setup.status, 201, setup.text);
  admin.csrf = setup.body.csrf_token;
  admin.id = setup.body.user.id;

  const p1 = (await apiReq(admin, 'post', '/projects', { name: 'Main Project' })).body as Project;
  const p2 = (await apiReq(admin, 'post', '/projects', { name: 'Other Project' })).body as Project;

  async function makeResearcher(username: string, name: string, projectIds: number[]) {
    const created = await apiReq(admin, 'post', '/users', {
      name,
      username,
      password: 'Disposable-bridge-user-2026',
      role: 'researcher',
    });
    assert.equal(created.status, 201, created.text);
    const granted = await apiReq(admin, 'put', `/users/${created.body.id}/projects`, {
      project_ids: projectIds,
    });
    assert.equal(granted.status, 200, granted.text);
    const agent = request.agent(instance.app);
    const login = await agent
      .post('/api/auth/login')
      .set('Host', host)
      .set('X-Requested-With', 'Innovista')
      .send({ username, password: 'Disposable-bridge-user-2026' });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      agent,
      csrf: login.body.csrf_token as string,
      host,
    };
  }

  const assigned = await makeResearcher('bridge-caller', 'Bridge Caller', [p1.id]);
  const outsider = await makeResearcher('bridge-outsider', 'Bridge Outsider', [p2.id]);

  function seedFunnel(projectId: number, name: string) {
    const nowIso = new Date().toISOString();
    return Number(
      instance.db
        .prepare(
          `INSERT INTO funnels (project_id,name,audience,steps_json,status,revision,created_at,created_by,updated_at)
           VALUES (?,?,?,'[]','ACTIVE',1,?,'Bridge Admin',?)`,
        )
        .run(projectId, name, 'Qualified', nowIso, nowIso).lastInsertRowid,
    );
  }

  function seedEnrollment(
    projectId: number,
    funnelId: number,
    leadId: number,
    recipient: string,
    status: string,
  ) {
    const nowIso = new Date().toISOString();
    return Number(
      instance.db
        .prepare(
          `INSERT INTO funnel_enrollments
           (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,reason,created_at,updated_at)
           VALUES (?,?,?,?,1,1,?,'Bridge Admin',?,0,?,'',?,?)`,
        )
        .run(
          projectId,
          funnelId,
          leadId,
          recipient,
          admin.id!,
          status,
          Date.now() + 86_400_000,
          nowIso,
          nowIso,
        ).lastInsertRowid,
    );
  }

  function seedOpens(projectId: number, leadId: number, enrollmentId: number, openCount: number) {
    const nowIso = new Date().toISOString();
    const tokenHash = `tok-${projectId}-${leadId}-${enrollmentId}-${Math.random()}`;
    instance.db
      .prepare(
        `INSERT INTO funnel_message_opens (token_hash,project_id,lead_id,enrollment_id,step,created_at,first_opened_at,open_count)
         VALUES (?,?,?,?,0,?,?,?)`,
      )
      .run(tokenHash, projectId, leadId, enrollmentId, nowIso, openCount > 0 ? nowIso : null, openCount);
  }

  return {
    ...instance,
    admin,
    assigned,
    outsider,
    p1,
    p2,
    seedFunnel,
    seedEnrollment,
    seedOpens,
    dispose() {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('warm-leads returns unassigned non-archived leads with 2+ opens or COMPLETED sequence and enforces 404 isolation', async () => {
  const f = await createBridgeFixture();
  try {
    const funnel1 = f.seedFunnel(f.p1.id, 'Main Campaign');
    const funnel2 = f.seedFunnel(f.p2.id, 'Other Campaign');

    const createLead = async (projectId: number, payload: object, score: number) => {
      const res = await apiReq(f.admin, 'post', `/projects/${projectId}/leads`, payload);
      assert.equal(res.status, 201, res.text);
      const lead = res.body as Lead;
      f.db
        .prepare("UPDATE leads SET status='QUALIFIED', score=? WHERE id=? AND project_id=?")
        .run(score, lead.id, projectId);
      f.db
        .prepare(
          "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Bridge Admin',?,'person','')",
        )
        .run(projectId, lead.id, new Date().toISOString());
      return lead;
    };

    // 1. Hot opener (3 opens, blank primary phone -> should pick researched_phone)
    const hotOpener = await createLead(
      f.p1.id,
      { name: 'Hot Opener GmbH', city: 'Munich', country: 'DE', contact_name: 'Lukas Weber' },
      88,
    );
    const eHot = f.seedEnrollment(f.p1.id, funnel1, hotOpener.id, 'lukas@hot.example', 'QUEUED');
    f.seedOpens(f.p1.id, hotOpener.id, eHot, 3);
    f.db
      .prepare(
        `INSERT INTO lead_contacts (project_id,lead_id,name,name_key,role,role_category,email,phone,source_url,evidence,created_at,created_by)
         VALUES (?,?,?,'lukasweber','VP Ops','management','lukas@hot.example','+49 89 5550101','https://hot.example/team','Lukas Weber +49 89 5550101',?,?)`,
      )
      .run(f.p1.id, hotOpener.id, 'Lukas Weber', new Date().toISOString(), 'Bridge Admin');

    // 2. Completed sequence (0 opens, has primary phone -> researched_phone stays '')
    const completedLead = await createLead(
      f.p1.id,
      {
        name: 'Silent Completer Ltd',
        city: 'London',
        country: 'UK',
        contact_name: 'Claire Hill',
        contact_phone: '+44 20 7946 0101',
      },
      92,
    );
    f.seedEnrollment(f.p1.id, funnel1, completedLead.id, 'claire@silent.example', 'COMPLETED');

    // 3. Replied lead with 4 opens -> MUST BE EXCLUDED
    const repliedLead = await createLead(f.p1.id, { name: 'Already Replied AG' }, 95);
    const eReplied = f.seedEnrollment(f.p1.id, funnel1, repliedLead.id, 'rep@replied.example', 'REPLIED');
    f.seedOpens(f.p1.id, repliedLead.id, eReplied, 4);
    f.db.prepare("UPDATE leads SET outreach_status='REPLIED' WHERE id=?").run(repliedLead.id);

    // 4. Archived lead with 5 opens -> MUST BE EXCLUDED
    const archivedLead = await createLead(f.p1.id, { name: 'Archived Co' }, 80);
    const eArchived = f.seedEnrollment(f.p1.id, funnel1, archivedLead.id, 'arc@archived.example', 'STOPPED');
    f.seedOpens(f.p1.id, archivedLead.id, eArchived, 5);
    f.db
      .prepare("UPDATE leads SET archived_at=?, archived_reason='Closed' WHERE id=?")
      .run(new Date().toISOString(), archivedLead.id);

    // 5. Already assigned lead with 4 opens -> MUST BE EXCLUDED
    const assignedLead = await createLead(f.p1.id, { name: 'Already Assigned Co' }, 85);
    const eAssigned = f.seedEnrollment(f.p1.id, funnel1, assignedLead.id, 'asg@assigned.example', 'QUEUED');
    f.seedOpens(f.p1.id, assignedLead.id, eAssigned, 4);
    await apiReq(f.admin, 'put', `/projects/${f.p1.id}/leads/${assignedLead.id}/assignment`, {
      account_id: f.assigned.id,
    });

    // 6. Only 1 open, not completed -> MUST BE EXCLUDED
    const oneOpenLead = await createLead(f.p1.id, { name: 'Single Open Co' }, 90);
    const eOne = f.seedEnrollment(f.p1.id, funnel1, oneOpenLead.id, 'one@single.example', 'QUEUED');
    f.seedOpens(f.p1.id, oneOpenLead.id, eOne, 1);

    // 7. Lead in another project with 5 opens -> MUST BE EXCLUDED
    const otherProjLead = await createLead(f.p2.id, { name: 'Other Project Hot Co' }, 99);
    const eOther = f.seedEnrollment(f.p2.id, funnel2, otherProjLead.id, 'other@proj.example', 'QUEUED');
    f.seedOpens(f.p2.id, otherProjLead.id, eOther, 5);

    // Assigned researcher and admin can fetch warm leads
    const res = await apiReq(f.assigned, 'get', `/projects/${f.p1.id}/calls/warm-leads`);
    assert.equal(res.status, 200, res.text);
    const warm = res.body.leads as WarmEmailLead[];
    assert.deepEqual(
      warm.map((l) => l.name),
      ['Hot Opener GmbH', 'Silent Completer Ltd'],
    );
    assert.equal(warm[0].open_count, 3);
    assert.equal(warm[0].reason, 'Opened 3× without replying');
    assert.equal(warm[0].contact_phone, '');
    assert.equal(warm[0].researched_phone, '+49 89 5550101');
    assert.equal(warm[0].score, 88);

    assert.equal(warm[1].open_count, 0);
    assert.equal(warm[1].reason, 'Email sequence completed');
    assert.equal(warm[1].contact_phone, '+44 20 7946 0101');
    assert.equal(warm[1].researched_phone, '');
    assert.equal(warm[1].score, 92);

    // Unassigned researcher gets 404
    const outsiderRes = await apiReq(f.outsider, 'get', `/projects/${f.p1.id}/calls/warm-leads`);
    assert.equal(outsiderRes.status, 404);
  } finally {
    f.dispose();
  }
});

test('decisive call outcomes stop QUEUED/BLOCKED funnels without changing qualification, while NO_ANSWER/CALLBACK leave them running', async () => {
  const f = await createBridgeFixture();
  try {
    const funnel = f.seedFunnel(f.p1.id, 'Follow-up Sequence');

    const setupLeadWithEnrollment = async (name: string, email: string, initialStatus: 'QUEUED' | 'BLOCKED') => {
      const created = await apiReq(f.admin, 'post', `/projects/${f.p1.id}/leads`, { name });
      assert.equal(created.status, 201, created.text);
      const lead = created.body as Lead;
      f.db
        .prepare("UPDATE leads SET status='QUALIFIED', score=84, revision=3 WHERE id=? AND project_id=?")
        .run(lead.id, f.p1.id);
      f.db
        .prepare(
          "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','QUALIFIED',1,'Bridge Admin',?,'person','')",
        )
        .run(f.p1.id, lead.id, new Date().toISOString());
      const enrollmentId = f.seedEnrollment(f.p1.id, funnel, lead.id, email, initialStatus);
      return { leadId: lead.id, enrollmentId };
    };

    const readLeadState = (leadId: number) =>
      f.db
        .prepare('SELECT status, score, revision FROM leads WHERE id=? AND project_id=?')
        .get(leadId, f.p1.id) as { status: string; score: number; revision: number };

    const readEnrollment = (enrollmentId: number) =>
      f.db
        .prepare('SELECT status, stop_cause, reason FROM funnel_enrollments WHERE id=?')
        .get(enrollmentId) as { status: string; stop_cause: string; reason: string };

    // Non-decisive outcomes: NO_ANSWER and CALLBACK must leave QUEUED enrollments running
    const lNoAnswer = await setupLeadWithEnrollment('No Answer Co', 'na@example.com', 'QUEUED');
    const rNa = await apiReq(f.assigned, 'post', `/projects/${f.p1.id}/leads/${lNoAnswer.leadId}/call-status`, {
      outcome: 'NO_ANSWER',
      notes: 'Rang four times',
    });
    assert.equal(rNa.status, 201, rNa.text);
    assert.equal(readEnrollment(lNoAnswer.enrollmentId).status, 'QUEUED');
    assert.deepEqual(readLeadState(lNoAnswer.leadId), { status: 'QUALIFIED', score: 84, revision: 3 });

    const lCallback = await setupLeadWithEnrollment('Callback Co', 'cb@example.com', 'QUEUED');
    const rCb = await apiReq(f.assigned, 'post', `/projects/${f.p1.id}/leads/${lCallback.leadId}/call-status`, {
      outcome: 'CALLBACK',
      notes: 'Call back Thursday',
      next_action_at: '2026-12-10',
    });
    assert.equal(rCb.status, 201, rCb.text);
    assert.equal(readEnrollment(lCallback.enrollmentId).status, 'QUEUED');

    // Decisive outcomes: INTERESTED, MEETING_BOOKED, NOT_INTERESTED must stop QUEUED and BLOCKED
    for (const [outcome, statusInit, email] of [
      ['INTERESTED', 'QUEUED', 'int@example.com'],
      ['MEETING_BOOKED', 'QUEUED', 'meet@example.com'],
      ['NOT_INTERESTED', 'BLOCKED', 'no@example.com'],
    ] as const) {
      const target = await setupLeadWithEnrollment(`${outcome} Co`, email, statusInit);
      const res = await apiReq(
        f.assigned,
        'post',
        `/projects/${f.p1.id}/leads/${target.leadId}/call-status`,
        { outcome, notes: `Logged ${outcome}` },
      );
      assert.equal(res.status, 201, res.text);
      const enrolled = readEnrollment(target.enrollmentId);
      assert.equal(enrolled.status, 'STOPPED', `${outcome} should stop enrollment`);
      assert.equal(enrolled.stop_cause, 'CALL_OUTCOME');
      assert.ok(enrolled.reason.startsWith('Stopped automatically after call outcome: '));
      // Qualification status, score, and lead revision MUST remain untouched!
      assert.deepEqual(readLeadState(target.leadId), { status: 'QUALIFIED', score: 84, revision: 3 });
    }

    // Unrelated lead's QUEUED enrollment is still untouched
    assert.equal(readEnrollment(lNoAnswer.enrollmentId).status, 'QUEUED');
  } finally {
    f.dispose();
  }
});
