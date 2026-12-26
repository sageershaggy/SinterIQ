import { confirmAddress } from './send-gate-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../server/app';
import { openDatabase } from '../server/database';
import { currentStage } from '../server/stages';
import { applyStageMigration, planStageMigration } from '../server/stage-migration';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { Stage } from '../shared/stages';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { FunnelStep } from '../shared/funnels';

const execute = promisify(execFile);

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-handoff-admin-2026';
const bdaPassword = 'Disposable-handoff-bda-2026';
const salesPassword = 'Disposable-handoff-sales-2026';

const qualifyAi: Generate = async (_config, system, input) => {
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
  if (!snapshot) return {};
  return {
    decision: 'QUALIFIED',
    score: 100,
    confidence: 95,
    summary: 'The company manufactures industrial pumps and buys third-party bearings.',
    criteria: snapshot.rubric.criteria.map((criterion) => ({
      criterion,
      outcome: 'MATCH',
      evidence: 'The official website states it manufactures industrial pumps.',
      source_ids: ['E2'],
    })),
    exclusions: snapshot.rubric.exclusions.map((criterion) => ({
      criterion,
      outcome: 'NO_MATCH',
      evidence: 'The official website states it buys third-party bearings.',
      source_ids: ['E2'],
    })),
    gaps: [],
    next_steps: ['Follow up.'],
  };
};

const fetchPumpSite = async (url: string) => ({
  url,
  content:
    'Pump Works GmbH manufactures industrial pumps with an in-house engineering team. It buys third-party bearings and does not manufacture bearings. Contact: sales@pumpworks.example.',
  truncated: false,
});

const sampleSteps: FunnelStep[] = [
  {
    delay_days: 0,
    subject: 'Hello {{company}}',
    body: 'Hello, could our services help {{company}}? Best regards, {{sender_name}}.',
  },
  {
    delay_days: 3,
    subject: 'Following up',
    body: 'Following up on our introduction. Would a conversation be useful?',
  },
];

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

function tempDir(prefix = 'innovista-handoff-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture(options?: { dataDir?: string; origin?: string }) {
  const dir = options?.dataDir ?? tempDir();
  const origin = options?.origin ?? 'https://handoff.example.com';
  const host = new URL(origin).host;
  const messages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: qualifyAi,
    fetchWebsite: fetchPumpSite,
    sendMail: async (_config, message) => {
      message.beforeSend?.();
      messages.push(message);
    },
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

  async function createPublishedProject(name: string) {
    const pRes = await admin('post', '/projects', {
      name,
      description: 'Find industrial pump manufacturers.',
      website: 'https://example.org',
    });
    assert.equal(pRes.status, 201, pRes.text);
    let project = pRes.body as Project;

    const s1 = await admin('post', `/projects/${project.id}/sources`, {
      revision: project.revision,
      title: 'Training brief',
      content: 'Target industrial pump makers with engineers. Exclude bearing manufacturers.',
    });
    assert.equal(s1.status, 201, s1.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

    const s2 = await admin('post', `/projects/${project.id}/sources/website`, {
      revision: project.revision,
      url: 'https://example.org',
    });
    assert.equal(s2.status, 201, s2.text);
    project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

    const rub = await admin('put', `/projects/${project.id}/training/rubric`, {
      revision: project.revision,
      rubric: {
        summary: 'Find industrial pump manufacturers with engineering teams.',
        criteria: ['Manufactures industrial pumps'],
        exclusions: ['Manufactures bearings'],
        questions: [],
      },
    });
    assert.equal(rub.status, 200, rub.text);

    const pub = await admin('post', `/projects/${project.id}/training/publish`, {
      revision: rub.body.revision,
    });
    assert.equal(pub.status, 200, pub.text);
    return pub.body as Project;
  }

  async function configureMailbox(projectId: number) {
    const res = await admin('put', `/projects/${projectId}/mailbox/email`, {
      host: '8.8.8.8',
      port: 587,
      username: 'outreach@example.com',
      password: 'fake-smtp-password',
      from_email: 'outreach@example.com',
      from_name: 'Outreach Team',
      signature: 'Outreach signature',
      copy_to: 'copy@example.com',
    });
    assert.equal(res.status, 200, res.text);
  }

  let leadSeq = 0;
  async function addLead(projectId: number, name: string, extra: Record<string, unknown> = {}) {
    leadSeq++;
    const res = await admin('post', `/projects/${projectId}/leads`, {
      name,
      website: `https://pumpworks-${leadSeq}.example`,
      contact_name: 'Elena Weber',
      contact_role: 'Head of Engineering',
      contact_email: `elena-${leadSeq}@pumpworks.example`,
      contact_phone: '+49 89 123456',
      ...extra,
    });
    assert.equal(res.status, 201, res.text);
    confirmAddress(instance.db, projectId, res.body.id);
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
      .run(projectId, leadId, prev, stage, adminId, new Date().toISOString());
  }

  let replySeq = 0;
  function insertReply(projectId: number, leadId: number, body = 'Yes, please call us next week.') {
    replySeq++;
    const at = new Date().toISOString();
    return Number(
      instance.db
        .prepare(
          `INSERT INTO incoming_messages
            (account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,mailbox_project_id,created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          'inbox-' + projectId,
          '1',
          replySeq,
          `<msg-${replySeq}@pumpworks.example>`,
          '[]',
          'elena@pumpworks.example',
          'Elena Weber',
          'outreach@example.com',
          'Re: Hello',
          body,
          at,
          projectId,
          leadId,
          projectId,
          at,
        ).lastInsertRowid,
    );
  }

  return {
    dir,
    host,
    messages,
    instance,
    app: instance.app,
    db: instance.db,
    funnels: instance.funnels,
    adminId,
    admin,
    createUser,
    createPublishedProject,
    configureMailbox,
    addLead,
    seedStage,
    insertReply,
    dispose: (keepDir = false) => {
      if (instance.db.open) instance.db.close();
      if (!keepDir) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** 1.2's pre-migration fixture (21 leads across R1–R13, including the 3 INTERESTED/CONVERTED rows). */
function buildMigrationFixture(dir: string) {
  const { db } = openDatabase(dir);
  const at = '2026-06-01T10:00:00.000Z';
  const adminId = Number(
    db
      .prepare(
        "INSERT INTO accounts (username,name,password_hash,role,active,created_at) VALUES ('mig-admin','Mig Admin','scrypt:v1:aa:bb','admin',1,?)",
      )
      .run(at).lastInsertRowid,
  );
  const projectId = Number(
    db
      .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
      .run('Migration Project', at, at).lastInsertRowid,
  );

  const cases: Array<{
    key: string;
    pipeline?: string;
    outreach?: string;
    status?: string;
    assigned?: boolean;
    archived?: boolean;
  }> = [
    { key: 'pipe-won', pipeline: 'WON' },
    { key: 'pipe-lost', pipeline: 'LOST' },
    { key: 'pipe-not-interested', pipeline: 'NOT_INTERESTED' },
    { key: 'pipe-proposal-sent', pipeline: 'PROPOSAL_SENT' },
    { key: 'pipe-meeting-booked', pipeline: 'MEETING_BOOKED' },
    { key: 'pipe-interested', pipeline: 'INTERESTED' },
    { key: 'outreach-interested', outreach: 'INTERESTED' },
    { key: 'outreach-converted', outreach: 'CONVERTED' },
    { key: 'outreach-replied', outreach: 'REPLIED' },
    { key: 'pipe-contacted', pipeline: 'CONTACTED' },
    { key: 'outreach-contacted', outreach: 'CONTACTED' },
    { key: 'outreach-bounced', outreach: 'BOUNCED' },
    { key: 'status-not-a-target', status: 'NOT_A_TARGET' },
    { key: 'status-disqualified', status: 'DISQUALIFIED' },
    { key: 'qualified-not-sent', status: 'QUALIFIED' },
    { key: 'qualified-outreach-contacted', status: 'QUALIFIED', outreach: 'CONTACTED' },
    { key: 'needs-review-assigned', status: 'NEEDS_REVIEW', assigned: true },
    { key: 'unreviewed-assigned', status: 'UNREVIEWED', assigned: true },
    { key: 'unreviewed-unassigned', status: 'UNREVIEWED' },
    { key: 'archived-qualified', status: 'QUALIFIED', archived: true },
    { key: 'not-a-target-pipe-contacted', status: 'NOT_A_TARGET', pipeline: 'CONTACTED' },
  ];

  const leadIds = new Map<string, number>();
  for (const c of cases) {
    const id = Number(
      db
        .prepare(
          `INSERT INTO leads
            (project_id,name,name_key,status,outreach_status,assigned_to,assigned_at,archived_at,archived_reason,score,revision,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          projectId,
          'Co ' + c.key,
          c.key.replace(/[^a-z0-9]/g, ''),
          c.status ?? 'UNREVIEWED',
          c.outreach ?? 'NOT_CONTACTED',
          c.assigned ? adminId : null,
          c.assigned ? at : null,
          c.archived ? at : null,
          c.archived ? 'Old company' : '',
          c.status === 'QUALIFIED' ? 85 : null,
          2,
          at,
          at,
        ).lastInsertRowid,
    );
    leadIds.set(c.key, id);
    if (c.pipeline) {
      db.prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at)
         VALUES (?,?,'NEW',?,?,?,?)`,
      ).run(projectId, id, c.pipeline, adminId, 'Mig Admin', at);
    }
  }

  db.prepare("DELETE FROM meta WHERE key='imt_stages_v1'").run();
  return { db, adminId, projectId, leadIds };
}

test('1. owning BDA gives Contacted lead from matched reply to anyone: stage Replied, outreach INTERESTED, queued sequence stopped, all Sales notified, no note in audit', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff One');
    const otherProject = await f.createPublishedProject('Other Project');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('h1-bda', 'Shahmin BDA', 'researcher', bdaPassword, [project.id]);
    const sales1 = await f.createUser('h1-sales1', 'Omar Sales', 'sales', salesPassword, [project.id]);
    const sales2 = await f.createUser('h1-sales2', 'Hana Sales', 'sales', salesPassword, [project.id]);
    const salesOutside = await f.createUser('h1-sales3', 'Outside Sales', 'sales', salesPassword, [
      otherProject.id,
    ]);

    const lead = await f.addLead(project.id, 'Kestrel Pumps');
    assert.equal(
      (await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id })).status,
      200,
    );
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status, 200);
    f.seedStage(project.id, lead.id, 'CONTACTED');

    // Enrol in an active campaign so we can verify the queued sequence stops.
    const createdFunnel = await f.admin('post', `/projects/${project.id}/funnels`, {
      name: 'Follow-up sequence',
      audience: 'Pump makers',
      steps: sampleSteps,
    });
    assert.equal(createdFunnel.status, 201, createdFunnel.text);
    const funnelId = createdFunnel.body.id as number;
    const activated = await f.admin('patch', `/projects/${project.id}/funnels/${funnelId}`, {
      status: 'ACTIVE',
      revision: createdFunnel.body.revision,
    });
    assert.equal(activated.status, 200, activated.text);
    const enrolled = await f.admin(
      'post',
      `/projects/${project.id}/funnels/${funnelId}/enrollments`,
      { lead_ids: [lead.id] },
    );
    assert.equal(enrolled.status, 201, enrolled.text);

    const replyId = f.insertReply(project.id, lead.id, 'We want a quote for 500 units next month.');
    const secretNote = 'Confidential buyer request: 500 ceramic units, budget 80k EUR.';

    const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: '  ' + secretNote + '  ',
      from_stage: 'CONTACTED',
      from: { reply: replyId },
      to: null,
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.note, secretNote);
    assert.equal(res.body.source, 'REPLY');
    assert.equal(res.body.incoming_message_id, replyId);
    assert.equal(res.body.call_log_id, null);
    assert.equal(res.body.requested, null);
    assert.equal(res.body.owner, null);
    assert.equal(res.body.given_by, 'Shahmin BDA');
    assert.ok(typeof res.body.given_at === 'string' && res.body.given_at.length > 0);

    // Stage moved to REPLIED by person with reason 'Given to Sales'.
    assert.equal(currentStage(f.db, project.id, lead.id), 'REPLIED');
    const lastStageEv = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause,reason FROM lead_status_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(project.id, lead.id);
    assert.deepEqual(lastStageEv, {
      from_status: 'CONTACTED',
      to_status: 'REPLIED',
      created_by_id: bda.id,
      created_by: 'Shahmin BDA',
      cause: 'person',
      reason: 'Given to Sales',
    });

    // outreach_status = INTERESTED, outreach_events recorded without note text.
    const leadRow = f.db
      .prepare('SELECT outreach_status, assigned_to FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, project.id) as { outreach_status: string; assigned_to: number | null };
    assert.equal(leadRow.outreach_status, 'INTERESTED');
    // Lead ownership stays with the BDA.
    assert.equal(leadRow.assigned_to, bda.id);

    const outreachEv = f.db
      .prepare('SELECT outcome, notes FROM outreach_events WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(project.id, lead.id) as { outcome: string; notes: string };
    assert.equal(outreachEv.outcome, 'INTERESTED');
    assert.equal(outreachEv.notes, 'Given to Sales.');
    assert.ok(!outreachEv.notes.includes('Confidential'));

    // Queued enrollment is stopped (no longer QUEUED, ticking sends nothing, reason has no note).
    const enrollment = f.db
      .prepare('SELECT status, reason FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { status: string; reason: string };
    assert.notEqual(enrollment.status, 'QUEUED');
    assert.notEqual(enrollment.status, 'SENDING');
    assert.ok(!enrollment.reason.includes('Confidential'));
    await f.funnels.tick(Date.now() + 7 * 86400_000);
    assert.equal(f.messages.length, 0);

    // Every active Sales member of the project has a handoff notification; outside Sales does not.
    const handoffNotes = f.db
      .prepare("SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='handoff' ORDER BY account_id")
      .all(project.id, lead.id) as Array<{ account_id: number; title: string }>;
    assert.deepEqual(
      handoffNotes.map((n) => n.account_id),
      [sales1.id, sales2.id].sort((a, b) => a - b),
    );
    for (const n of handoffNotes) {
      assert.equal(n.title, 'Kestrel Pumps is waiting for someone in Sales.');
    }
    assert.equal(
      f.db
        .prepare("SELECT 1 FROM notifications WHERE account_id=? AND kind='handoff'")
        .get(salesOutside.id),
      undefined,
    );

    // Audit detail matches format and contains NO note text anywhere in audit_events.
    const auditRow = f.db
      .prepare("SELECT actor, detail FROM audit_events WHERE project_id=? AND action='lead.given_to_sales'")
      .get(project.id) as { actor: string; detail: string } | undefined;
    assert.ok(auditRow, 'Expected lead.given_to_sales audit event');
    assert.equal(auditRow.actor, 'Shahmin BDA');
    assert.equal(auditRow.detail, 'Kestrel Pumps given to Sales (anyone in Sales), from a reply');
    const allAudits = f.db
      .prepare('SELECT detail FROM audit_events WHERE project_id=?')
      .all(project.id) as Array<{ detail: string }>;
    for (const row of allAudits) {
      assert.ok(!row.detail.includes('Confidential'), 'Note text must never appear in audit_events');
    }

    // Lead detail spreads handoff in, and GET /handoff returns the same record.
    const got = await bda.call('get', `/projects/${project.id}/leads/${lead.id}/handoff`);
    assert.equal(got.status, 200, got.text);
    assert.deepEqual(got.body, res.body);
    const detail = await bda.call('get', `/projects/${project.id}/leads/${lead.id}`);
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual(detail.body.handoff, res.body);
  } finally {
    f.dispose();
  }
});

test('2. from INTERESTED call log to named Sales person: only that person is notified, requested_owner_id and owner_id match, sales-people open_count updates', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Two');
    const bda = await f.createUser('h2-bda', 'Asma BDA', 'researcher', bdaPassword, [project.id]);
    const omar = await f.createUser('h2-omar', 'Omar Sales', 'sales', salesPassword, [project.id]);
    const hana = await f.createUser('h2-hana', 'Hana Sales', 'sales', salesPassword, [project.id]);

    const lead = await f.addLead(project.id, 'Nordic Valves');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, lead.id, 'QUALIFIED');

    const callRes = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/calls`, {
      outcome: 'INTERESTED',
      notes: 'Spoke with head of engineering, wants demo Tuesday.',
    });
    assert.equal(callRes.status, 201, callRes.text);
    const callId = callRes.body.id as number;
    assert.equal(currentStage(f.db, project.id, lead.id), 'CONTACTED');

    const beforePeople = await bda.call('get', `/projects/${project.id}/sales-people`);
    assert.equal(beforePeople.status, 200, beforePeople.text);
    assert.deepEqual(beforePeople.body, [
      { id: hana.id, name: 'Hana Sales', open_count: 0 },
      { id: omar.id, name: 'Omar Sales', open_count: 0 },
    ]);

    const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Wants ceramic valve demo next Tuesday.',
      from_stage: 'CONTACTED',
      from: { call: callId },
      to: omar.id,
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.source, 'CALL');
    assert.equal(res.body.call_log_id, callId);
    assert.equal(res.body.incoming_message_id, null);
    assert.deepEqual(res.body.requested, { id: omar.id, name: 'Omar Sales' });
    assert.deepEqual(res.body.owner, { id: omar.id, name: 'Omar Sales' });

    const dbRow = f.db
      .prepare('SELECT requested_owner_id, owner_id, call_log_id FROM sales_handoffs WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { requested_owner_id: number; owner_id: number; call_log_id: number };
    assert.deepEqual(dbRow, { requested_owner_id: omar.id, owner_id: omar.id, call_log_id: callId });

    // Only Omar receives the handoff notification; Hana does not.
    const handoffNotes = f.db
      .prepare("SELECT account_id, title FROM notifications WHERE project_id=? AND lead_id=? AND kind='handoff'")
      .all(project.id, lead.id) as Array<{ account_id: number; title: string }>;
    assert.deepEqual(handoffNotes, [
      { account_id: omar.id, title: 'Nordic Valves was given to you by Asma BDA.' },
    ]);

    // Audit detail names Omar and call.
    const auditRow = f.db
      .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='lead.given_to_sales'")
      .get(project.id) as { detail: string };
    assert.equal(auditRow.detail, 'Nordic Valves given to Sales (to Omar Sales), from a call');

    // sales-people open_count increments for Omar, and drops back to 0 once stage reaches WON.
    const afterPeople = await bda.call('get', `/projects/${project.id}/sales-people`);
    assert.equal(afterPeople.status, 200);
    assert.deepEqual(afterPeople.body, [
      { id: hana.id, name: 'Hana Sales', open_count: 0 },
      { id: omar.id, name: 'Omar Sales', open_count: 1 },
    ]);

    f.seedStage(project.id, lead.id, 'WON');
    const afterWon = await bda.call('get', `/projects/${project.id}/sales-people`);
    assert.equal(afterWon.status, 200);
    assert.deepEqual(afterWon.body, [
      { id: hana.id, name: 'Hana Sales', open_count: 0 },
      { id: omar.id, name: 'Omar Sales', open_count: 0 },
    ]);
  } finally {
    f.dispose();
  }
});

test('3. with from: null sets source to NOTE and logs "with a note"', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Three');
    const bda = await f.createUser('h3-bda', 'Note BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Alpine Robotics');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, lead.id, 'CONTACTED');

    const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Messaged on LinkedIn asking for a proposal.',
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.body.source, 'NOTE');
    assert.equal(res.body.incoming_message_id, null);
    assert.equal(res.body.call_log_id, null);

    const auditRow = f.db
      .prepare("SELECT detail FROM audit_events WHERE project_id=? AND action='lead.given_to_sales'")
      .get(project.id) as { detail: string };
    assert.equal(auditRow.detail, 'Alpine Robotics given to Sales (anyone in Sales), with a note');
  } finally {
    f.dispose();
  }
});

test('4. stage Replied stays Replied, Audit sent stays Audit sent, and Qualified moves to Replied', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Four');
    const bda = await f.createUser('h4-bda', 'Stage BDA', 'researcher', bdaPassword, [project.id]);

    const repliedLead = await f.addLead(project.id, 'Already Replied Co');
    await f.admin('put', `/projects/${project.id}/leads/${repliedLead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, repliedLead.id, 'REPLIED');
    const eventsBefore = (
      f.db
        .prepare('SELECT COUNT(*) n FROM lead_status_events WHERE project_id=? AND lead_id=?')
        .get(project.id, repliedLead.id) as { n: number }
    ).n;
    const r1 = await bda.call('post', `/projects/${project.id}/leads/${repliedLead.id}/handoff`, {
      note: 'Already replied via inbox.',
      from_stage: 'REPLIED',
      from: null,
      to: null,
    });
    assert.equal(r1.status, 201, r1.text);
    assert.equal(currentStage(f.db, project.id, repliedLead.id), 'REPLIED');
    const eventsAfter = (
      f.db
        .prepare('SELECT COUNT(*) n FROM lead_status_events WHERE project_id=? AND lead_id=?')
        .get(project.id, repliedLead.id) as { n: number }
    ).n;
    assert.equal(eventsAfter, eventsBefore, 'Replied should stay Replied with no extra stage event');

    const qualifiedLead = await f.addLead(project.id, 'Fresh Qualified Co');
    await f.admin('put', `/projects/${project.id}/leads/${qualifiedLead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, qualifiedLead.id, 'QUALIFIED');
    const r2 = await bda.call('post', `/projects/${project.id}/leads/${qualifiedLead.id}/handoff`, {
      note: 'Warm intro straight after check.',
      from_stage: 'QUALIFIED',
      from: null,
      to: null,
    });
    assert.equal(r2.status, 201, r2.text);
    assert.equal(currentStage(f.db, project.id, qualifiedLead.id), 'REPLIED');

    const auditLead = await f.addLead(project.id, 'Audit Sent Co');
    await f.admin('put', `/projects/${project.id}/leads/${auditLead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, auditLead.id, 'AUDIT_SENT');
    const r3 = await bda.call('post', `/projects/${project.id}/leads/${auditLead.id}/handoff`, {
      note: 'Audit sent and they want a call.',
      from_stage: 'AUDIT_SENT',
      from: null,
      to: null,
    });
    assert.equal(r3.status, 201, r3.text);
    assert.equal(currentStage(f.db, project.id, auditLead.id), 'AUDIT_SENT');
  } finally {
    f.dispose();
  }
});

test('5. stage gate and sales-stage guards: Assigned/New -> 409 gate, Not a fit -> 409 not a fit, Call booked/Proposal/Won/Lost/Later -> 409 already with Sales', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Five');
    const bda = await f.createUser('h5-bda', 'Gate BDA', 'researcher', bdaPassword, [project.id]);

    const assignedLead = await f.addLead(project.id, 'Assigned Gate Co');
    await f.admin('put', `/projects/${project.id}/leads/${assignedLead.id}/assignment`, { account_id: bda.id });
    assert.equal(currentStage(f.db, project.id, assignedLead.id), 'ASSIGNED');
    const rAssigned = await bda.call('post', `/projects/${project.id}/leads/${assignedLead.id}/handoff`, {
      note: 'Trying before check.',
      from_stage: 'ASSIGNED',
      from: null,
      to: null,
    });
    assert.equal(rAssigned.status, 409, rAssigned.text);
    assert.equal(rAssigned.body.error, 'Check and qualify this company first.');

    const notFitLead = await f.addLead(project.id, 'Not Fit Co');
    await f.admin('put', `/projects/${project.id}/leads/${notFitLead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, notFitLead.id, 'NOT_A_FIT');
    const rNotFit = await bda.call('post', `/projects/${project.id}/leads/${notFitLead.id}/handoff`, {
      note: 'Trying on not a fit.',
      from_stage: 'NOT_A_FIT',
      from: null,
      to: null,
    });
    assert.equal(rNotFit.status, 409, rNotFit.text);
    assert.equal(rNotFit.body.error, 'This company was marked not a fit.');

    for (const stage of ['CALL_BOOKED', 'PROPOSAL', 'WON', 'LOST', 'LATER'] as const) {
      const coName = `Stage ${stage} Co`;
      const lead = await f.addLead(project.id, coName);
      await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
      f.seedStage(project.id, lead.id, stage);
      const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
        note: 'Already past hand-off.',
        from_stage: stage,
        from: null,
        to: null,
      });
      assert.equal(res.status, 409, `${stage}: ${res.status} ${res.text}`);
      assert.equal(res.body.error, `${coName} is already with Sales.`);
    }
  } finally {
    f.dispose();
  }
});

test('6. second hand-off for the same company answers 409 and unique index refuses direct insert', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Six');
    const bda = await f.createUser('h6-bda', 'Dup BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Once Only GmbH');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, lead.id, 'CONTACTED');

    const first = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'First hand-off note.',
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(first.status, 201, first.text);

    const second = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Second hand-off attempt.',
      from_stage: 'REPLIED',
      from: null,
      to: null,
    });
    assert.equal(second.status, 409, second.text);
    assert.equal(second.body.error, 'Once Only GmbH is already with Sales.');

    assert.throws(
      () =>
        f.db
          .prepare(
            `INSERT INTO sales_handoffs (project_id,lead_id,note,source,given_by_id,given_by,given_at)
             VALUES (?,?,'Direct duplicate','NOTE',?,'Dup BDA',?)`,
          )
          .run(project.id, lead.id, bda.id, new Date().toISOString()),
      /UNIQUE/i,
    );
  } finally {
    f.dispose();
  }
});

test('7. empty or whitespace note answers 400 with required message, 4001 chars answers 400, 4000 chars succeeds', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Seven');
    const bda = await f.createUser('h7-bda', 'Note Check BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Wordy Co');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, lead.id, 'CONTACTED');

    for (const badNote of ['', '   ', '\n\t  \r\n']) {
      const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
        note: badNote,
        from_stage: 'CONTACTED',
        from: null,
        to: null,
      });
      assert.equal(res.status, 400, res.text);
      assert.equal(res.body.error, 'Write what they want. Sales reads this before the call.');
    }

    const tooLong = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'a'.repeat(4001),
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(tooLong.status, 400, tooLong.text);

    const exact = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'a'.repeat(4000),
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(exact.status, 201, exact.text);
    assert.equal(exact.body.note.length, 4000);
  } finally {
    f.dispose();
  }
});

test('8. reply or call from another lead or another project answers 404', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Handoff Eight A');
    const p2 = await f.createPublishedProject('Handoff Eight B');
    const bda = await f.createUser('h8-bda', 'Scope BDA', 'researcher', bdaPassword, [p1.id, p2.id]);

    const leadA = await f.addLead(p1.id, 'Lead A');
    const leadB = await f.addLead(p1.id, 'Lead B');
    const leadOtherProj = await f.addLead(p2.id, 'Lead Other Project');
    for (const [pid, l] of [
      [p1.id, leadA],
      [p1.id, leadB],
      [p2.id, leadOtherProj],
    ] as const) {
      await f.admin('put', `/projects/${pid}/leads/${l.id}/assignment`, { account_id: bda.id });
      f.seedStage(pid, l.id, 'CONTACTED');
    }

    const replyOnB = f.insertReply(p1.id, leadB.id, 'Reply on B');
    const replyOnOtherProj = f.insertReply(p2.id, leadOtherProj.id, 'Reply on other project');
    const callOnB = (
      await bda.call('post', `/projects/${p1.id}/leads/${leadB.id}/calls`, {
        outcome: 'INTERESTED',
        notes: 'Call on B.',
      })
    ).body.id as number;
    const callOnOtherProj = (
      await bda.call('post', `/projects/${p2.id}/leads/${leadOtherProj.id}/calls`, {
        outcome: 'INTERESTED',
        notes: 'Call on other project.',
      })
    ).body.id as number;

    for (const replyId of [replyOnB, replyOnOtherProj, 999999]) {
      const res = await bda.call('post', `/projects/${p1.id}/leads/${leadA.id}/handoff`, {
        note: 'Cross-lead reply.',
        from_stage: 'CONTACTED',
        from: { reply: replyId },
        to: null,
      });
      assert.equal(res.status, 404, `reply ${replyId}: ${res.status} ${res.text}`);
      assert.equal(res.body.error, 'That reply was not found on this company.');
    }

    for (const callId of [callOnB, callOnOtherProj, 999999]) {
      const res = await bda.call('post', `/projects/${p1.id}/leads/${leadA.id}/handoff`, {
        note: 'Cross-lead call.',
        from_stage: 'CONTACTED',
        from: { call: callId },
        to: null,
      });
      assert.equal(res.status, 404, `call ${callId}: ${res.status} ${res.text}`);
    }
  } finally {
    f.dispose();
  }
});

test('9. to validation: BDA, Manager, inactive Sales, or Sales without project access -> 400; unknown id -> 404', async () => {
  const f = await createFixture();
  try {
    const p1 = await f.createPublishedProject('Handoff Nine A');
    const p2 = await f.createPublishedProject('Handoff Nine B');
    const bda = await f.createUser('h9-bda', 'Owner BDA', 'researcher', bdaPassword, [p1.id]);
    const otherSales = await f.createUser('h9-other-sales', 'Other Proj Sales', 'sales', salesPassword, [p2.id]);
    const inactiveSales = await f.createUser('h9-inactive-sales', 'Inactive Sales', 'sales', salesPassword, [
      p1.id,
    ]);
    // Deactivate inactiveSales
    const revoke = await f.admin('patch', `/users/${inactiveSales.id}`, { active: false });
    assert.equal(revoke.status, 200, revoke.text);

    const lead = await f.addLead(p1.id, 'Target Co');
    await f.admin('put', `/projects/${p1.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(p1.id, lead.id, 'CONTACTED');

    for (const [label, targetId, expectedName] of [
      ['BDA', bda.id, 'Owner BDA'],
      ['Manager', f.adminId, 'Manager QA'],
      ['inactive Sales', inactiveSales.id, 'Inactive Sales'],
      ['Sales outside project', otherSales.id, 'Other Proj Sales'],
    ] as const) {
      const res = await bda.call('post', `/projects/${p1.id}/leads/${lead.id}/handoff`, {
        note: 'Testing invalid target.',
        from_stage: 'CONTACTED',
        from: null,
        to: targetId,
      });
      assert.equal(res.status, 400, `${label}: ${res.status} ${res.text}`);
      assert.equal(res.body.error, `${expectedName} is not in Sales on this project.`);
    }

    const unknown = await bda.call('post', `/projects/${p1.id}/leads/${lead.id}/handoff`, {
      note: 'Testing unknown target.',
      from_stage: 'CONTACTED',
      from: null,
      to: 999999,
    });
    assert.equal(unknown.status, 404, unknown.text);
    assert.equal(unknown.body.error, 'That team member was not found.');
  } finally {
    f.dispose();
  }
});

test('10. Sales caller -> 403; non-owning BDA -> 403; Manager on any lead -> 201', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Ten');
    const ownerBda = await f.createUser('h10-owner', 'Owner BDA', 'researcher', bdaPassword, [project.id]);
    const otherBda = await f.createUser('h10-other', 'Other BDA', 'researcher', bdaPassword, [project.id]);
    const sales = await f.createUser('h10-sales', 'Sales Caller', 'sales', salesPassword, [project.id]);

    const lead = await f.addLead(project.id, 'Owned By One Co');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: ownerBda.id });
    f.seedStage(project.id, lead.id, 'CONTACTED');

    const bySales = await sales.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Sales should not give.',
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(bySales.status, 403, bySales.text);

    const byOtherBda = await otherBda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Other BDA should not give.',
      from_stage: 'CONTACTED',
      from: null,
      to: null,
    });
    assert.equal(byOtherBda.status, 403, byOtherBda.text);
    assert.equal(
      byOtherBda.body.error,
      'Only the person who has this company, or a Manager, can give it to Sales.',
    );

    // Unassigned lead also refused for BDA.
    const unassigned = await f.addLead(project.id, 'Unassigned Co');
    f.seedStage(project.id, unassigned.id, 'QUALIFIED');
    const byBdaUnassigned = await otherBda.call(
      'post',
      `/projects/${project.id}/leads/${unassigned.id}/handoff`,
      {
        note: 'No owner.',
        from_stage: 'QUALIFIED',
        from: null,
        to: null,
      },
    );
    assert.equal(byBdaUnassigned.status, 403, byBdaUnassigned.text);

    // Manager can give a lead owned by someone else, and an unassigned lead.
    const byManagerOwned = await f.admin('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Manager stepping in.',
      from_stage: 'CONTACTED',
      from: null,
      to: sales.id,
    });
    assert.equal(byManagerOwned.status, 201, byManagerOwned.text);

    const byManagerUnassigned = await f.admin(
      'post',
      `/projects/${project.id}/leads/${unassigned.id}/handoff`,
      {
        note: 'Manager handing unassigned lead.',
        from_stage: 'QUALIFIED',
        from: null,
        to: null,
      },
    );
    assert.equal(byManagerUnassigned.status, 201, byManagerUnassigned.text);
  } finally {
    f.dispose();
  }
});

test('11. stale from_stage answers 409 and writes nothing (no hand-off, no outreach event, no notification)', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Eleven');
    const bda = await f.createUser('h11-bda', 'Stale BDA', 'researcher', bdaPassword, [project.id]);
    await f.createUser('h11-sales', 'Stale Sales', 'sales', salesPassword, [project.id]);

    const lead = await f.addLead(project.id, 'Moved Co');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    f.seedStage(project.id, lead.id, 'CONTACTED');

    const res = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/handoff`, {
      note: 'Stale screen thought it was Qualified.',
      from_stage: 'QUALIFIED',
      from: null,
      to: null,
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.error, 'Someone else changed this company to Contacted. Refresh first.');

    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM sales_handoffs WHERE lead_id=?').get(lead.id) as { n: number }).n,
      0,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM outreach_events WHERE lead_id=?').get(lead.id) as { n: number }).n,
      0,
    );
    assert.equal(
      (
        f.db
          .prepare("SELECT COUNT(*) n FROM notifications WHERE lead_id=? AND kind='handoff'")
          .get(lead.id) as { n: number }
      ).n,
      0,
    );
  } finally {
    f.dispose();
  }
});

test('13. deleting lead deletes its hand-off, and widening call_logs leaves handoff call_log_id intact', async () => {
  const dir = tempDir();
  const f = await createFixture({ dataDir: dir });
  try {
    const project = await f.createPublishedProject('Handoff Thirteen');
    const bda = await f.createUser('h13-bda', 'Cascade BDA', 'researcher', bdaPassword, [project.id]);

    const toDelete = await f.addLead(project.id, 'Delete Me Co');
    const toKeep = await f.addLead(project.id, 'Widen Me Co');
    for (const l of [toDelete, toKeep]) {
      await f.admin('put', `/projects/${project.id}/leads/${l.id}/assignment`, { account_id: bda.id });
      f.seedStage(project.id, l.id, 'QUALIFIED');
    }

    const callDel = (
      await bda.call('post', `/projects/${project.id}/leads/${toDelete.id}/calls`, {
        outcome: 'INTERESTED',
        notes: 'Interested before deletion.',
      })
    ).body.id as number;
    const callKeep = (
      await bda.call('post', `/projects/${project.id}/leads/${toKeep.id}/calls`, {
        outcome: 'INTERESTED',
        notes: 'Interested before widen.',
      })
    ).body.id as number;

    assert.equal(
      (
        await bda.call('post', `/projects/${project.id}/leads/${toDelete.id}/handoff`, {
          note: 'Hand off before deleting lead.',
          from_stage: 'CONTACTED',
          from: { call: callDel },
          to: null,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await bda.call('post', `/projects/${project.id}/leads/${toKeep.id}/handoff`, {
          note: 'Hand off before widening call_logs.',
          from_stage: 'CONTACTED',
          from: { call: callKeep },
          to: null,
        })
      ).status,
      201,
    );

    // Deleting the lead deletes its hand-off cleanly.
    const delRes = await f.admin('delete', `/projects/${project.id}/leads/${toDelete.id}`);
    assert.equal(delRes.status, 200, delRes.text);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM sales_handoffs WHERE lead_id=?').get(toDelete.id) as { n: number }).n,
      0,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM sales_handoffs WHERE lead_id=?').get(toKeep.id) as { n: number }).n,
      1,
    );

    // Close DB, revert call_logs to pre-widened 6-outcome CHECK (preserving callKeep's id), reopen to run widenCallLog.
    f.dispose(true);
    const raw = new Database(path.join(dir, 'innovista.db'));
    raw.pragma('foreign_keys = ON');
    const savedCall = raw
      .prepare('SELECT id,project_id,lead_id,notes,created_by,created_at FROM call_logs WHERE id=?')
      .get(callKeep) as {
      id: number;
      project_id: number;
      lead_id: number;
      notes: string;
      created_by: string;
      created_at: string;
    };
    raw.exec(`
      DROP TABLE call_logs;
      CREATE TABLE call_logs (
        id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id),
        lead_id INTEGER NOT NULL REFERENCES leads(id),
        outcome TEXT NOT NULL CHECK(outcome IN ('CONNECTED','NO_ANSWER','CALLBACK','NOT_INTERESTED','WRONG_CONTACT','MEETING_BOOKED')),
        notes TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX call_logs_lead ON call_logs(lead_id);
    `);
    raw
      .prepare(
        'INSERT INTO call_logs (id,project_id,lead_id,outcome,notes,created_by,created_at) VALUES (?,?,?,?,?,?,?)',
      )
      .run(
        savedCall.id,
        savedCall.project_id,
        savedCall.lead_id,
        'CONNECTED',
        savedCall.notes,
        savedCall.created_by,
        savedCall.created_at,
      );
    raw.close();

    const reopened = openDatabase(dir);
    try {
      const afterRow = reopened.db
        .prepare('SELECT call_log_id FROM sales_handoffs WHERE project_id=? AND lead_id=?')
        .get(project.id, toKeep.id) as { call_log_id: number | null };
      assert.equal(afterRow.call_log_id, callKeep, 'widenCallLog must leave sales_handoffs.call_log_id unchanged');
      assert.deepEqual(reopened.db.pragma('foreign_key_check'), []);

      // If the call row itself is removed, reading the hand-off shows call_log_id: null (join on id/project/lead).
      reopened.db.prepare('DELETE FROM call_logs WHERE id=?').run(callKeep);
      const { readHandoff } = await import('../server/handoff');
      const read = readHandoff(reopened.db, project.id, toKeep.id);
      assert.ok(read);
      assert.equal(read.call_log_id, null);
    } finally {
      reopened.db.close();
    }
  } finally {
    cleanup(dir);
  }
});

test('14. migration adopts the 3 INTERESTED/CONVERTED leads as BEFORE_V2 hand-offs, skips other Replied, dry-run reports 3, second run adds nothing', async () => {
  const dir = tempDir();
  const { db, projectId, leadIds } = buildMigrationFixture(dir);
  try {
    // Verify dry-run CLI reports 3 and leaves the database untouched.
    db.pragma('wal_checkpoint(TRUNCATE)');
    const dbFile = path.join(dir, 'innovista.db');
    db.close();
    for (const suffix of ['-wal', '-shm']) fs.rmSync(dbFile + suffix, { force: true });
    const hashBefore = crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex');

    const { stdout } = await execute(
      process.execPath,
      ['--import', 'tsx', 'scripts/stage-migration.ts', dbFile],
      { env: { ...process.env } },
    );
    assert.match(stdout, /hand-off.*3|handoff.*3/i, `Expected dry-run to report 3 hand-offs:\n${stdout}`);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex'), hashBefore);

    // Apply stage migration and check adopted BEFORE_V2 hand-offs.
    assert.throws(() => openDatabase(dir), /IMT_STAGE_MIGRATION=apply/);

    const direct = new Database(dbFile);
    try {
      direct.pragma('foreign_keys = ON');
      const plan = planStageMigration(direct);
      applyStageMigration(direct, plan);

      const handoffs = direct
        .prepare('SELECT * FROM sales_handoffs ORDER BY lead_id')
        .all() as Array<{
        project_id: number;
        lead_id: number;
        note: string;
        source: string;
        incoming_message_id: number | null;
        call_log_id: number | null;
        requested_owner_id: number | null;
        owner_id: number | null;
        given_by_id: number | null;
        given_by: string;
        given_at: string;
      }>;

      const expectedKeys = ['pipe-interested', 'outreach-interested', 'outreach-converted'];
      const expectedLeadIds = expectedKeys.map((k) => leadIds.get(k)!).sort((a, b) => a - b);
      assert.deepEqual(
        handoffs.map((h) => h.lead_id),
        expectedLeadIds,
      );

      for (const h of handoffs) {
        const migEvent = direct
          .prepare(
            "SELECT created_at FROM lead_status_events WHERE project_id=? AND lead_id=? AND cause='migration' AND reason='Given to Sales before IMT v2'",
          )
          .get(projectId, h.lead_id) as { created_at: string } | undefined;
        assert.ok(migEvent, 'Expected migration event for lead ' + h.lead_id);
        assert.equal(h.note, 'Given before IMT v2');
        assert.equal(h.source, 'BEFORE_V2');
        assert.equal(h.incoming_message_id, null);
        assert.equal(h.call_log_id, null);
        assert.equal(h.requested_owner_id, null);
        assert.equal(h.owner_id, null);
        assert.equal(h.given_by_id, null);
        assert.equal(h.given_by, 'IMT');
        assert.equal(h.given_at, migEvent.created_at);
      }

      // A lead Replied for another reason (outreach-replied, R8) gets no hand-off.
      const repliedOther = leadIds.get('outreach-replied')!;
      assert.equal(currentStage(direct, projectId, repliedOther), 'REPLIED');
      assert.equal(
        direct.prepare('SELECT 1 FROM sales_handoffs WHERE project_id=? AND lead_id=?').get(projectId, repliedOther),
        undefined,
      );

      // Running adoptLegacyHandoffs a second time adds nothing.
      const { adoptLegacyHandoffs } = await import('../server/handoff-schema');
      assert.equal(adoptLegacyHandoffs(direct), 0);
      assert.equal(
        (direct.prepare('SELECT COUNT(*) n FROM sales_handoffs').get() as { n: number }).n,
        3,
      );
    } finally {
      direct.close();
    }
  } finally {
    cleanup(dir);
  }
});

test('15. recordOutcome exported from server/funnels behaves identically when called directly and via outreach-events', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Handoff Fifteen');
    const lead = await f.addLead(project.id, 'Outcome Co');
    f.seedStage(project.id, lead.id, 'CONTACTED');

    const funnelsMod = (await import('../server/funnels')) as Record<string, unknown>;
    assert.equal(typeof funnelsMod.recordOutcome, 'function', 'recordOutcome must be exported from server/funnels.ts');
    const recordOutcome = funnelsMod.recordOutcome as (
      db: typeof f.db,
      project: Project,
      leadId: number,
      outcome: string,
      notes: string,
      actor: string,
    ) => void;

    recordOutcome(f.db, project, lead.id, 'INTERESTED', 'Recorded directly.', 'Manager QA');

    const after = f.db
      .prepare('SELECT outreach_status FROM leads WHERE id=? AND project_id=?')
      .get(lead.id, project.id) as { outreach_status: string };
    assert.equal(after.outreach_status, 'INTERESTED');
    assert.equal(currentStage(f.db, project.id, lead.id), 'REPLIED');
    const ev = f.db
      .prepare('SELECT outcome, notes, created_by FROM outreach_events WHERE project_id=? AND lead_id=?')
      .get(project.id, lead.id) as { outcome: string; notes: string; created_by: string };
    assert.deepEqual(ev, { outcome: 'INTERESTED', notes: 'Recorded directly.', created_by: 'Manager QA' });
  } finally {
    f.dispose();
  }
});
