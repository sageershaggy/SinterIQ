import { checkedCompany } from './company-check-fixture';
import { approvedDelivery, confirmAddress, approveSteps } from './send-gate-fixture';
import { seesHiddenContacts } from '../server/contact-privacy';
import { unzipSync, strFromU8 } from 'fflate';
import { exportAll } from '../server/workspace-export';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { getEmailConfig, type Send } from '../server/email';
import { createOutreach } from '../server/outreach';
import { advanceStage, currentStage, moveSalesStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Stage } from '../shared/stages';
import type { FunnelStep } from '../shared/funnels';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { CallQueue } from '../shared/calls';
import type { LeadContact } from '../shared/research';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const GATE_MSG = 'Check and qualify this company first.';
const NOT_A_FIT_MSG = 'This company was marked not a fit.';

const adminPassword = 'Disposable-gate-admin-2026';
const bdaPassword = 'Disposable-gate-bda-2026';

const sampleSteps: FunnelStep[] = [
  {
    delay_days: 0,
    subject: 'Hello {{company}}',
    body: 'Hello, could our industrial services help {{company}}? Best regards, {{sender_name}}.',
  },
  {
    delay_days: 3,
    subject: 'Following up',
    body: 'Following up on our introduction for {{company}}. Would a short call be useful?',
  },
];

const qualifyAi: Generate = async (_config, system, input) => {
  if (system.includes('candidate official website domains')) return { domains: [] };
  if (system.includes('extract company facts')) return { fields: [], notes: [] };
  if (system.includes('cold outreach emails') || system.includes('edit short business outreach')) {
    return {
      subject: 'Pump line idea',
      html: '<p>Hi {{contact_first_name|there}}, noticed {{company}} manufactures pumps.</p>',
      notes: 'Used company evidence.',
    };
  }
  const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
  if (!snapshot) return {};
  return {
    decision: 'QUALIFIED',
    score: 95,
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
    next_steps: ['Reach out to engineering.'],
  };
};

const fetchPumpSite = async (url: string) => ({
  url,
  content:
    'Pump Works GmbH manufactures industrial pumps with an in-house engineering team. It buys third-party bearings and does not manufacture bearings.',
  truncated: false,
});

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

function tempDir(prefix = 'innovista-gate-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface SeededLead {
  id: number;
  name: string;
  contact_email: string;
  contact_phone: string;
  contact_name: string;
  contact_role: string;
  stage: Stage;
}

async function createFixture(options?: {
  generate?: Generate;
  sendMail?: Send;
}) {
  const dir = tempDir();
  const origin = 'https://gate.example.com';
  const host = new URL(origin).host;
  const messages: Parameters<Send>[1][] = [];
  const defaultSendMail: Send = async (_config, message) => {
    message.beforeSend?.();
    messages.push(message);
  };
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: options?.generate ?? qualifyAi,
    fetchWebsite: fetchPumpSite,
    sendMail: options?.sendMail ?? defaultSendMail,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager Gate',
    username: 'manager-gate',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  // Create published project.
  const pRes = await admin('post', '/projects', {
    name: 'Gate Project',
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
  const sourceId = s1.body.id as number;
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
  project = pub.body as Project;

  // Configure project mailbox with copy_to.
  const mb = await admin('put', `/projects/${project.id}/mailbox/email`, {
    host: '8.8.8.8',
    port: 587,
    username: 'outreach@gate-sender.example',
    password: 'fake-smtp-password',
    from_email: 'outreach@gate-sender.example',
    from_name: 'Gate Outreach',
    signature: 'Gate Outreach Team',
    copy_to: 'copy@gate-sender.example',
  });
  assert.equal(mb.status, 200, mb.text);

  // Create BDA user assigned to project.
  const bdaCreated = await admin('post', '/users', {
    username: 'bda-gate',
    name: 'BDA Gate',
    password: bdaPassword,
    role: 'researcher',
  });
  assert.equal(bdaCreated.status, 201, bdaCreated.text);
  const bdaId = bdaCreated.body.id as number;
  assert.equal(
    (await admin('put', `/users/${bdaId}/projects`, { project_ids: [project.id] })).status,
    200,
  );
  const bdaAgent = request.agent(instance.app);
  const bdaLogin = await makeCaller(bdaAgent, '', host)('post', '/auth/login', {
    username: 'bda-gate',
    password: bdaPassword,
  });
  assert.equal(bdaLogin.status, 200, bdaLogin.text);
  const bda = makeCaller(bdaAgent, bdaLogin.body.csrf_token, host);

  // Create and activate funnel.
  const fRes = await admin('post', `/projects/${project.id}/funnels`, {
    name: 'Gate Active Funnel',
    steps: sampleSteps,
  });
  assert.equal(fRes.status, 201, fRes.text);
  const funnelId = fRes.body.id as number;
  const fAct = await admin('patch', `/projects/${project.id}/funnels/${funnelId}`, {
    status: 'ACTIVE',
    revision: fRes.body.revision,
  });
  assert.equal(fAct.status, 200, fAct.text);

  let leadSeq = 0;

  function setStageDirect(leadId: number, stage: Stage, from: Stage = 'NEW') {
    if (stage === 'NEW') return;
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,?,?,?,'person','')`,
      )
      .run(project.id, leadId, from, stage, adminId, 'Manager Gate', new Date().toISOString());
  }

  function makeQualificationCurrent(leadId: number, score = 95) {
    const leadRow = instance.db
      .prepare('SELECT revision FROM leads WHERE id=? AND project_id=?')
      .get(leadId, project.id) as { revision: number };
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          project.id,
          leadId,
          project.active_version,
          leadRow.revision,
          JSON.stringify({
            decision: 'QUALIFIED',
            score,
            confidence: 95,
            summary: 'Matches pump manufacturing criteria.',
            criteria: [],
            exclusions: [],
            gaps: [],
            next_steps: [],
            outreach: {
              contact_name: '',
              contact_role: '',
              contact_source_ids: [],
              why_qualified: 'Manufactures industrial pumps.',
              call_script: '',
            },
          }),
          '[]',
          'gemini',
          'test-model',
          new Date().toISOString(),
          'Manager Gate',
        ).lastInsertRowid,
    );
    instance.db
      .prepare(
        `UPDATE leads SET status='QUALIFIED',score=?,confidence=95,latest_run_id=?,training_version=?,qualified_revision=?,reviewed=1
         WHERE id=? AND project_id=?`,
      )
      .run(score, runId, project.active_version, leadRow.revision, leadId, project.id);
    return runId;
  }

  async function seedLead(
    stage: Stage,
    opts?: {
      name?: string;
      email?: string;
      phone?: string;
      assignedTo?: number | null;
      qualifyRow?: boolean;
    },
  ): Promise<SeededLead> {
    leadSeq++;
    const name = opts?.name ?? `Stage ${stage} Co ${leadSeq}`;
    const contact_email = opts?.email ?? `lead-${stage.toLowerCase()}-${leadSeq}@company.example`;
    const contact_phone = opts?.phone ?? `+49 89 555${String(leadSeq).padStart(4, '0')}`;
    const contact_name = `Elena ${stage} ${leadSeq}`;
    const contact_role = 'Head of Engineering';
    const created = await admin('post', `/projects/${project.id}/leads`, {
      name,
      website: `https://company-${leadSeq}.example`,
      country: 'Germany',
      city: 'Munich',
      industry: 'Industrial Pumps',
      employee_count: '150',
      contact_name,
      contact_role,
      contact_email,
      contact_phone,
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (opts?.assignedTo !== undefined && opts.assignedTo !== null) {
      instance.db
        .prepare('UPDATE leads SET assigned_to=?,assigned_at=? WHERE id=? AND project_id=?')
        .run(opts.assignedTo, new Date().toISOString(), id, project.id);
    }
    const shouldQualify =
      opts?.qualifyRow ?? (stage === 'QUALIFIED' || stage === 'CONTACTED' || stage === 'REPLIED');
    if (shouldQualify) makeQualificationCurrent(id);
    if (shouldQualify) confirmAddress(instance.db, project.id, id);
    setStageDirect(id, stage);
    return { id, name, contact_email, contact_phone, contact_name, contact_role, stage };
  }

  return {
    dir,
    origin,
    host,
    messages,
    instance,
    app: instance.app,
    db: instance.db,
    secrets: instance.secrets,
    project,
    sourceId,
    funnelId,
    adminId,
    admin,
    bdaId,
    bda,
    seedLead,
    setStageDirect,
    makeQualificationCurrent,
    dispose: () => cleanup(dir, instance.db),
  };
}

// ---------------------------------------------------------------------------
// Sends (Tests 1-10)
// ---------------------------------------------------------------------------

test('manual and automatic replies cannot unlock a company, even with a current check', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const projectId = f.project.id;
  for (const stage of ['NEW', 'ASSIGNED', 'NOT_A_FIT'] as const) {
    const { id: leadId } = await f.seedLead(stage, { qualifyRow: stage === 'ASSIGNED' });
    const base = '/projects/' + projectId + '/leads/' + leadId;
    for (const outcome of ['REPLIED', 'INTERESTED']) {
      const res = await f.bda('post', base + '/outreach-events', { outcome, notes: 'Asked for details' });
      assert.equal(res.status, 201, res.text);
    }
    for (const to of ['QUALIFIED', 'CONTACTED', 'REPLIED', 'AUDIT_SENT'] as const)
      assert.equal(advanceStage(f.db, { projectId, leadId, to }), false);
    assert.throws(() => moveSalesStage(f.db, {
      projectId, leadId, from: stage, to: 'PROPOSAL', user: { id: f.adminId, name: 'Manager' },
    }), { status: 409 });
    const { body } = await f.bda('get', base);
    assert.equal(body.stage, stage);
    assert.equal((await f.bda('get', base + '/email/draft')).status, 409);
    assert.equal((await f.bda('post', base + '/calls', { outcome: 'CONNECTED', notes: 'Spoke.' })).status, 409);
  }
});

test('archived companies and projects refuse every outreach outcome without side effects', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const { id } = await f.seedLead('QUALIFIED');
  const path = '/projects/' + f.project.id + '/leads/' + id + '/outreach-events';
  const state = () => ({
    lead: f.db.prepare('SELECT outreach_status FROM leads WHERE project_id=? AND id=?').get(f.project.id, id),
    stage: currentStage(f.db, f.project.id, id),
    events: f.db.prepare('SELECT count(*) FROM outreach_events').pluck().get(),
    audits: f.db.prepare('SELECT count(*) FROM audit_events').pluck().get(),
  });
  for (const project of [false, true]) {
    f.db.prepare('UPDATE leads SET archived_at=? WHERE project_id=? AND id=?')
      .run(project ? null : '2026-12-18', f.project.id, id);
    if (project) f.db.prepare("UPDATE projects SET archived_at='2026-12-18' WHERE id=?").run(f.project.id);
    const before = state();
    for (const outcome of ['REPLIED', 'INTERESTED', 'STOPPED', 'CONVERTED', 'UNSUBSCRIBED']) {
      const res = await f.admin('post', path, { outcome, notes: 'QA response' });
      assert.equal(res.status, 409, res.text);
      assert.deepEqual(state(), before);
    }
  }
});

test('1. POST .../leads/:id/email refuses NEW, ASSIGNED, NOT_A_FIT with exact 409 messages and sends nothing', async () => {
  const f = await createFixture();
  try {
    const cases: Array<[Stage, string]> = [
      ['NEW', GATE_MSG],
      ['ASSIGNED', GATE_MSG],
      ['NOT_A_FIT', NOT_A_FIT_MSG],
    ];
    for (const [stage, expected] of cases) {
      const lead = await f.seedLead(stage, { assignedTo: stage === 'ASSIGNED' ? f.bdaId : null });
      const res = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
        to: lead.contact_email,
        subject: 'Hello from BDA',
        body: 'Hello Elena, we wanted to discuss industrial pump solutions for your team.',
      });
      assert.equal(res.status, 409, `${stage}: expected 409, got ${res.status} (${res.text})`);
      assert.equal(res.body.error, expected, `${stage}: wrong error message`);
    }
    assert.equal(f.messages.length, 0);
    const deliveries = (
      f.db
        .prepare("SELECT COUNT(*) n FROM email_deliveries WHERE status IN ('SENT','SENDING')")
        .get() as { n: number }
    ).n;
    assert.equal(deliveries, 0);
  } finally {
    f.dispose();
  }
});

test('2. Manager also gets 409 on POST .../leads/:id/email for NEW, ASSIGNED, NOT_A_FIT', async () => {
  const f = await createFixture();
  try {
    const cases: Array<[Stage, string]> = [
      ['NEW', GATE_MSG],
      ['ASSIGNED', GATE_MSG],
      ['NOT_A_FIT', NOT_A_FIT_MSG],
    ];
    for (const [stage, expected] of cases) {
      const lead = await f.seedLead(stage, { assignedTo: stage === 'ASSIGNED' ? f.adminId : null });
      const res = await f.admin('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
        to: lead.contact_email,
        subject: 'Hello from Manager',
        body: 'Hello Elena, we wanted to discuss industrial pump solutions for your team.',
      });
      assert.equal(res.status, 409, `${stage}: expected 409, got ${res.status} (${res.text})`);
      assert.equal(res.body.error, expected);
    }
    assert.equal(f.messages.length, 0);
    const deliveries = (
      f.db
        .prepare("SELECT COUNT(*) n FROM email_deliveries WHERE status IN ('SENT','SENDING')")
        .get() as { n: number }
    ).n;
    assert.equal(deliveries, 0);
  } finally {
    f.dispose();
  }
});

test('3. POST .../leads/:id/email succeeds (201) for QUALIFIED, CONTACTED and REPLIED', async () => {
  const f = await createFixture();
  try {
    for (const stage of ['QUALIFIED', 'CONTACTED', 'REPLIED'] as Stage[]) {
      const lead = await f.seedLead(stage);
      const res = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
        to: lead.contact_email,
        subject: `Hello ${stage}`,
        body: 'Hello Elena, we noticed your pump manufacturing line and would like to connect.',
      });
      assert.equal(res.status, 201, `${stage}: expected 201, got ${res.status} (${res.text})`);
    }
    assert.equal(f.messages.length, 3);
  } finally {
    f.dispose();
  }
});

test('4. calling outreach.send directly for an ASSIGNED lead throws 409 and logs a FAILED email_messages row', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    const sent: unknown[] = [];
    const directOutreach = createOutreach(
      f.db,
      async (_cfg, msg) => {
        msg.beforeSend?.();
        sent.push(msg);
      },
      f.origin,
    );
    const config = getEmailConfig(f.db, f.secrets, f.project.id);
    await assert.rejects(
      () =>
        directOutreach.send({
          projectId: f.project.id,
          leadId: lead.id,
          actor: 'BDA Gate',
          config,
          to: lead.contact_email,
          subject: 'Direct send attempt',
          text: 'Hello directly bypassing composer.',
          html: '<p>Hello directly bypassing composer.</p>',
        }),
      (err: unknown) => {
        const e = err as { status?: number; message?: string };
        assert.equal(e.status, 409);
        assert.equal(e.message, GATE_MSG);
        return true;
      },
    );
    assert.equal(sent.length, 0);
    const failedRow = f.db
      .prepare('SELECT status,error FROM email_messages WHERE project_id=? AND lead_id=? ORDER BY id DESC LIMIT 1')
      .get(f.project.id, lead.id) as { status: string; error: string } | undefined;
    assert.ok(failedRow, 'Expected FAILED row in email_messages');
    assert.equal(failedRow.status, 'FAILED');
    assert.equal(failedRow.error, GATE_MSG);
    const deliveries = (
      f.db
        .prepare("SELECT COUNT(*) n FROM email_deliveries WHERE lead_id=? AND status IN ('SENT','SENDING')")
        .get(lead.id) as { n: number }
    ).n;
    assert.equal(deliveries, 0);
  } finally {
    f.dispose();
  }
});

test('5. composer draft, preview, improve and draft-ai routes answer 409 on an ASSIGNED lead', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    const base = `/projects/${f.project.id}/leads/${lead.id}/email`;
    const checks: Array<[Method, string, object?]> = [
      ['get', `${base}/draft`],
      ['delete', `${base}/draft`],
      ['put', `${base}/draft`, { revision: 0, to: lead.contact_email, subject: 'Hi', preview_text: '', html: '<p>Hi</p>' }],
      ['post', `${base}/preview`, { subject: 'Hi', html: '<p>Hello</p>' }],
      ['post', `${base}/improve`, { subject: 'Hi', html: '<p>Hello there, checking in.</p>' }],
      ['post', `${base}/draft-ai`, { angle: 'intro' }],
    ];
    for (const [method, url, body] of checks) {
      const res = await f.bda(method, url, body);
      assert.equal(res.status, 409, `${method.toUpperCase()} ${url}: got ${res.status} (${res.text})`);
      assert.equal(res.body.error, GATE_MSG);
    }
  } finally {
    f.dispose();
  }
});

test('6. draft-ai batch with QUALIFIED and ASSIGNED leads returns 200, skips ASSIGNED with gate message, generates QUALIFIED', async () => {
  const aiCalls: unknown[] = [];
  const trackingAi: Generate = async (cfg, sys, inp) => {
    aiCalls.push(inp);
    return qualifyAi(cfg, sys, inp, { op: 'diagnostic' });
  };
  const f = await createFixture({ generate: trackingAi });
  try {
    const qualified = await f.seedLead('QUALIFIED');
    const assigned = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    aiCalls.length = 0;

    const res = await f.bda('post', `/projects/${f.project.id}/email/draft-ai/batch`, {
      lead_ids: [qualified.id, assigned.id],
      angle: 'intro',
    });
    assert.equal(res.status, 200, res.text);
    const drafts = res.body.drafts as Array<{
      lead_id: number;
      status: string;
      reason?: string;
      error?: string;
      to: string;
      contacts: unknown[];
      subject: string;
      html: string;
    }>;
    assert.equal(drafts.length, 2);

    const assignedItem = drafts.find((d) => d.lead_id === assigned.id)!;
    assert.equal(assignedItem.status, 'skipped');
    assert.equal(assignedItem.reason, GATE_MSG);
    assert.equal(assignedItem.to, '');
    assert.deepEqual(assignedItem.contacts, []);

    const qualifiedItem = drafts.find((d) => d.lead_id === qualified.id)!;
    assert.equal(qualifiedItem.status, 'generated');
    assert.ok(qualifiedItem.subject.length > 0);
    assert.ok(qualifiedItem.html.length > 0);
    assert.equal(aiCalls.length, 1, 'Fake AI should only be called for the QUALIFIED lead');
  } finally {
    f.dispose();
  }
});

test('7. funnel enrollment refuses ASSIGNED (409) and allows QUALIFIED (201)', async () => {
  const f = await createFixture();
  try {
    const assigned = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId, qualifyRow: true });
    const qualified = await f.seedLead('QUALIFIED');

    const bad = await f.bda('post', `/projects/${f.project.id}/funnels/${f.funnelId}/enrollments`, {
      lead_ids: [assigned.id],
    });
    assert.equal(bad.status, 409, bad.text);
    assert.equal(bad.body.error, GATE_MSG);

    const badPreview = await f.bda(
      'post',
      `/projects/${f.project.id}/funnels/${f.funnelId}/preview`,
      { lead_id: assigned.id, step: 0 },
    );
    assert.equal(badPreview.status, 409, badPreview.text);
    assert.equal(badPreview.body.error, GATE_MSG);

    const ok = await f.bda('post', `/projects/${f.project.id}/funnels/${f.funnelId}/enrollments`, {
      lead_ids: [qualified.id],
    });
    assert.equal(ok.status, 201, ok.text);
    assert.equal(ok.body.enrolled, 1);
  } finally {
    f.dispose();
  }
});

test('8. enrolling a QUALIFIED lead then moving it back to ASSIGNED makes funnel tick BLOCK with the gate message', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('QUALIFIED', { assignedTo: f.bdaId });
    const enrolled = await f.bda(
      'post',
      `/projects/${f.project.id}/funnels/${f.funnelId}/enrollments`,
      { lead_ids: [lead.id] },
    );
    assert.equal(enrolled.status, 201, enrolled.text);

    await approveSteps(f.db, f.admin);
    // Move back to ASSIGNED by hand (task 1.2 allows a person to move back).
    const movedBack = await f.bda(
      'put',
      `/projects/${f.project.id}/leads/${lead.id}/pipeline-status`,
      { from: 'QUALIFIED', status: 'ASSIGNED', reason: 'Rechecking fit' },
    );
    assert.equal(movedBack.status, 200, movedBack.text);

    const due = (
      f.db
        .prepare('SELECT next_send_at FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
        .get(f.project.id, lead.id) as { next_send_at: number }
    ).next_send_at;
    await f.instance.funnels.tick(due);

    assert.equal(f.messages.length, 0);
    const row = f.db
      .prepare('SELECT status,reason FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
      .get(f.project.id, lead.id) as { status: string; reason: string };
    assert.equal(row.status, 'BLOCKED');
    assert.equal(row.reason, GATE_MSG);
  } finally {
    f.dispose();
  }
});

test('9. campaign started from the composer (funnel_id) for an ASSIGNED lead answers 409, sends nothing and creates no enrollment', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId, qualifyRow: true });
    const res = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/email`, {
      to: lead.contact_email,
      subject: 'Campaign opener',
      body: 'Hello Elena, we wanted to share an industrial pump case study with your team.',
      funnel_id: f.funnelId,
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.error, GATE_MSG);
    assert.equal(f.messages.length, 0);
    const enrollments = (
      f.db
        .prepare('SELECT COUNT(*) n FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
        .get(f.project.id, lead.id) as { n: number }
    ).n;
    assert.equal(enrollments, 0);
  } finally {
    f.dispose();
  }
});

test('10. race: moving the stage back in beforeSend refuses outreach.send and sends nothing', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('QUALIFIED', { assignedTo: f.bdaId });
    const sent: unknown[] = [];
    const directOutreach = createOutreach(
      f.db,
      async (_cfg, msg) => {
        msg.beforeSend?.();
        sent.push(msg);
      },
      f.origin,
    );
    const config = getEmailConfig(f.db, f.secrets, f.project.id);
    let moved = false;
    await assert.rejects(
      () =>
        directOutreach.send(approvedDelivery(f.db, {
          projectId: f.project.id,
          leadId: lead.id,
          actor: 'BDA Gate',
          config,
          to: lead.contact_email,
          subject: 'Race test',
          text: 'Hello race test message body.',
          html: '<p>Hello race test message body.</p>',
          beforeSend: () => {
            if (!moved) {
              moved = true;
              f.setStageDirect(lead.id, 'ASSIGNED', 'QUALIFIED');
            }
          },
        })),
      (err: unknown) => {
        const e = err as { status?: number; message?: string };
        assert.equal(e.status, 409);
        assert.equal(e.message, GATE_MSG);
        return true;
      },
    );
    assert.equal(sent.length, 0);
    const deliveries = (
      f.db
        .prepare("SELECT COUNT(*) n FROM email_deliveries WHERE lead_id=? AND status IN ('SENT','SENDING')")
        .get(lead.id) as { n: number }
    ).n;
    assert.equal(deliveries, 0);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Calls (Tests 11-12)
// ---------------------------------------------------------------------------

test('11. POST .../calls and POST .../call-status refuse NEW, ASSIGNED and NOT_A_FIT with 409 and write no call_logs row', async () => {
  const f = await createFixture();
  try {
    const cases: Array<[Stage, string]> = [
      ['NEW', GATE_MSG],
      ['ASSIGNED', GATE_MSG],
      ['NOT_A_FIT', NOT_A_FIT_MSG],
    ];
    for (const [stage, expected] of cases) {
      const lead = await f.seedLead(stage, { assignedTo: f.bdaId });
      for (const caller of [f.bda, f.admin]) {
        const r1 = await caller('post', `/projects/${f.project.id}/leads/${lead.id}/calls`, {
          outcome: 'CONNECTED',
          notes: 'Tried calling.',
        });
        assert.equal(r1.status, 409, `calls ${stage}: got ${r1.status} (${r1.text})`);
        assert.equal(r1.body.error, expected);

        const r2 = await caller('post', `/projects/${f.project.id}/leads/${lead.id}/call-status`, {
          outcome: 'NO_ANSWER',
          notes: 'No answer.',
        });
        assert.equal(r2.status, 409, `call-status ${stage}: got ${r2.status} (${r2.text})`);
        assert.equal(r2.body.error, expected);
      }
      const logs = (
        f.db
          .prepare('SELECT COUNT(*) n FROM call_logs WHERE project_id=? AND lead_id=?')
          .get(f.project.id, lead.id) as { n: number }
      ).n;
      assert.equal(logs, 0);
    }
  } finally {
    f.dispose();
  }
});

test('a Manager and a BDA see the contacts of a company nobody may contact yet, and can empty them', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId, email: 'early@company-9.co.uk', phone: '+44 20 7946 0911' });
    const path = `/projects/${f.project.id}/leads/${lead.id}`;
    const person = await f.admin('post', path + '/contacts', { name: 'Early Person', email: 'person@company-9.co.uk' });
    assert.equal(person.status, 201, person.text);
    const email = (list: LeadContact[]) => list.find((one) => one.name === 'Early Person')!.email;
    for (const [caller, sees] of [[f.admin, true], [f.bda, true]] as const) {
      const list = (await caller('get', `/projects/${f.project.id}/leads`)).body.leads as Lead[];
      assert.equal(list.find((one) => one.id === lead.id)!.contact_email, sees ? 'early@company-9.co.uk' : '');
      assert.equal(email((await caller('get', path + '/contacts')).body), sees ? 'person@company-9.co.uk' : '');
      assert.equal(email((await caller('get', path + '/research-profile')).body.contacts), sees ? 'person@company-9.co.uk' : '');
      // Seeing is not contacting.
      assert.equal((await caller('get', path + '/email/draft')).status, 409);
      assert.equal((await caller('post', path + '/calls', { outcome: 'CONNECTED', notes: 'Spoke.' })).status, 409);
      assert.ok(!(await caller('get', `/projects/${f.project.id}/leads/export`)).text.includes('early@company-9.co.uk'));
    }
    assert.equal(seesHiddenContacts({ user: { role: 'admin' }, viewAs: { role: 'researcher' } }), true);
    assert.equal(seesHiddenContacts({ user: { role: 'admin' }, viewAs: { role: 'sales' } }), false);
    assert.equal(seesHiddenContacts({ user: { role: 'sales' } }), false);
    const read = () => f.db.prepare('SELECT contact_email FROM leads WHERE id=?').pluck().get(lead.id);
    const save = async (caller: typeof f.admin, shown: object) => {
      const { revision, name, website, country, city, industry, employee_count, contact_name, contact_role } =
        (await caller('get', path)).body as Lead;
      const res = await caller('put', path, {
        revision, name, website, country, city, industry, employee_count, contact_name, contact_role,
        contact_email: '', contact_phone: '', notes: '', shown,
      });
      assert.equal(res.status, 200, res.text);
    };
    await save(f.admin, {});
    assert.equal(read(), 'early@company-9.co.uk', 'a tab from before the change had empty boxes');
    await save(f.bda, {});
    assert.equal(read(), 'early@company-9.co.uk', 'the same for a BDA');
    await save(f.admin, { contacts_visible: true, contact_email: '', contact_phone: '' });
    assert.equal(read(), 'early@company-9.co.uk', 'filled while the form was open');
    await save(f.admin, { contacts_visible: true, contact_email: 'early@company-9.co.uk' });
    assert.equal(read(), '');
  } finally {
    f.dispose();
  }
});

test('12. logging a call on a QUALIFIED lead succeeds (201) and moves stage to CONTACTED', async () => {
  const f = await createFixture();
  try {
    const lead1 = await f.seedLead('QUALIFIED', { assignedTo: f.bdaId });
    const r1 = await f.bda('post', `/projects/${f.project.id}/leads/${lead1.id}/calls`, {
      outcome: 'CONNECTED',
      notes: 'Spoke with head of engineering.',
    });
    assert.equal(r1.status, 201, r1.text);
    assert.equal(currentStage(f.db, f.project.id, lead1.id), 'CONTACTED');

    const lead2 = await f.seedLead('QUALIFIED', { assignedTo: f.bdaId });
    const r2 = await f.bda('post', `/projects/${f.project.id}/leads/${lead2.id}/call-status`, {
      outcome: 'CALLBACK',
      notes: 'Call back tomorrow.',
    });
    assert.equal(r2.status, 201, r2.text);
    assert.equal(currentStage(f.db, f.project.id, lead2.id), 'CONTACTED');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Reveal / Redaction (Tests 13-20)
// ---------------------------------------------------------------------------

test('13. GET .../leads/:id shows email and phone of an ASSIGNED lead to its BDA and to a Manager', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    const saved = f.db.prepare('SELECT contact_email,contact_phone FROM leads WHERE id=?')
      .get(lead.id) as Pick<Lead, 'contact_email' | 'contact_phone'>;
    for (const [caller, sees] of [[f.bda, true], [f.admin, true]] as const) {
      const res = await caller('get', `/projects/${f.project.id}/leads/${lead.id}`);
      assert.equal(res.status, 200, res.text);
      const body = res.body as Lead;
      assert.equal(body.contact_email, sees ? saved.contact_email : '');
      assert.equal(body.contact_phone, sees ? saved.contact_phone : '');
      assert.equal(body.contact_locked, !sees);
      assert.equal(body.has_contact_email, true);
      assert.equal(body.has_contact_phone, true);
      assert.equal(body.contact_name, lead.contact_name);
      assert.equal(body.contact_role, lead.contact_role);
    }
  } finally {
    f.dispose();
  }
});

async function salesCaller(f: Awaited<ReturnType<typeof createFixture>>) {
  const user = await f.admin('post', '/users', { username: 'sales-gate', name: 'Sales Gate', password: bdaPassword, role: 'sales' });
  assert.equal(user.status, 201, user.text);
  assert.equal((await f.admin('put', `/users/${user.body.id}/projects`, { project_ids: [f.project.id] })).status, 200);
  const agent = request.agent(f.app);
  const host = new URL(f.origin).host;
  const login = await makeCaller(agent, '', host)('post', '/auth/login', { username: 'sales-gate', password: bdaPassword });
  assert.equal(login.status, 200, login.text);
  return { sales: makeCaller(agent, login.body.csrf_token, host), salesId: user.body.id };
}

test('Sales CRM reads the company only within its project', async (t) => {
  const f = await createFixture();
  try {
    const { sales } = await salesCaller(f);
    const lead = await f.seedLead('NEW');
    const trace = t.mock.method(f.db, 'prepare');
    const res = await sales('get', `/projects/${f.project.id}/leads/${lead.id}/crm`);
    assert.equal(res.status, 200);
    const queries = trace.mock.calls.map(({ arguments: args }) => String(args[0]));
    const reads = queries.filter((sql) => /FROM leads\b(?: l)? WHERE [^)]*\bid\s*=\s*\?/i.test(sql));
    assert.ok(reads.length);
    for (const sql of reads) assert.match(sql, /project_id\s*=\s*\?/i);
  } finally {
    f.dispose();
  }
});

test('no-person-yet shows the saved contact to Managers, BDAs and View as BDA while keeping the action gate', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const lead = await f.seedLead('NEW');
  const path = '/projects/' + f.project.id + '/no-person-yet';
  async function check(caller: Caller) {
    const { body } = await caller('get', path).expect(200);
    const row = body.leads.find((item: Lead) => item.id === lead.id);
    assert.equal(row.contact_email, lead.contact_email);
    assert.equal(row.contact_phone, lead.contact_phone);
    assert.equal(row.contact_locked, true);
  }
  await check(f.admin);
  await check(f.bda);
  await f.admin('post', '/admin/view-as', { account_id: f.bdaId }).expect(200);
  await check(f.admin);
});

test('grouped Sales filter labels cannot expose a locked street in an encoded URL', async (t) => {
  const f = await createFixture();
  t.after(f.dispose);
  const { sales } = await salesCaller(f);
  const lead = await f.seedLead('ASSIGNED');
  const path = '/projects/' + f.project.id + '/lead-facets';
  const map = 'https://firm.example/?q=42+Foundry%20Lane';
  f.db.prepare('UPDATE leads SET address=?,industry=?,channel=?,lane=? WHERE project_id=? AND id=?')
    .run('42 Foundry Lane', map, map, 'Tools', f.project.id, lead.id);
  assert.ok((await f.bda('get', path).expect(200)).text.includes(map));
  const hidden = await sales('get', path).expect(200);
  assert.doesNotMatch(hidden.text, /Foundry/);
  assert.match(hidden.text, /Tools/);
  f.setStageDirect(lead.id, 'QUALIFIED', 'ASSIGNED');
  const visible = await sales('get', path).expect(200);
  assert.equal(visible.body.industry[0].value, map);
  assert.equal(visible.body.channel[0].value, map);
});

test('locked exports retain individual LinkedIn profiles and screen each other link before joining', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('NEW');
    const project = f.project.id;
    const personal = ['https://www.linkedin.com/in/jane-doe', 'https://de.linkedin.com/in/max-muster/'];
    const business = 'https://www.linkedin.com/company/private-firm';
    const link = 'https://firm.example/?phone=212+-+555+-+0149';
    f.db.prepare('UPDATE leads SET company_linkedin=? WHERE project_id=? AND id=?')
      .run(business, project, lead.id);
    const add = f.db.prepare('INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,' +
      "email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by) VALUES(?,?,?,?,'CEO','management'," +
      "'','',?,?,'website','',?,'Manager')");
    const tracked = 'https://www.linkedin.com/in/carol-smith/';
    for (const [i, url] of [...personal, tracked + '?utm_source=share', business, link, 'https://linkedin.com/in/jane%40private.example',
      'https://linkedin.com/in/2125550149', personal[0] + '?phone=2125550149'].entries()) {
      add.run(project, lead.id, 'Person ' + i, 'person ' + i, url, link, new Date().toISOString());
    }
    const base = '/projects/' + project + '/leads/export';
    const csv = await f.admin('get', base);
    const contacts = await f.admin('get', base + '?mode=contacts');
    const archive = exportAll(f.db, f.dir);
    const zip = unzipSync(fs.readFileSync(path.join(f.dir, 'exports', archive.file_name)));
    const files = [csv.text, contacts.text, strFromU8(zip['lead_contacts.csv'])];
    assert.deepEqual(files.map((text) => personal.every((url) => text.includes(url))), [true, true, true]);
    assert.ok(csv.text.includes(personal.join('; ')));
    for (const text of files) {
      assert.ok(text.includes(tracked));
      assert.doesNotMatch(text, /utm_source/);
    }
    for (const text of files) assert.doesNotMatch(text, /private-firm|212\+|2125550149|private\.example/);
  } finally {
    f.dispose();
  }
});

test('Sales routes and exports keep locked company details out of every returned field', async () => {
  const f = await createFixture();
  try {
    const { sales, salesId } = await salesCaller(f);
    const project = f.project.id;
    const root = `/projects/${project}`;
    const email = 'private@locked.example';
    const phone = '2125550149';
    const link = 'https://firm.example/?phone=212+-+555+-+0149';
    const secret = `Ask ${email} or call ${phone} via ${link}`;
    const lead = await f.seedLead('NEW', { email, phone });
    const address = '908 Locked Lane';
    const map = 'https://firm.example/?address=908+Locked+Lane';
    const linkedin = 'https://www.linkedin.com/company/locked-inc';
    const leadPath = '/leads/' + lead.id;
    const at = new Date().toISOString();
    const db = f.db;
    db.prepare('UPDATE leads SET address=?,company_linkedin=?,city=? WHERE project_id=? AND id=?')
      .run(address, linkedin, address + ' ' + linkedin, project, lead.id);
    db.prepare("INSERT INTO assistant_members(project_id,account_id,added_by,added_at) VALUES(?,?,'Manager',?)").run(project, salesId, at);
    db.prepare(`UPDATE leads SET notes=?,legacy_json=?,list_data=?,industry=?,sales_next_step=?
      WHERE project_id=? AND id=?`).run(secret + ' ' + map, JSON.stringify({ raw: email }),
        JSON.stringify({ Desk: secret, [email]: 'header' }), secret, secret, project, lead.id);
    db.prepare(`INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category,
      email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
      VALUES(?,?,'Sam','sam','CEO','management',?,?,?,?,'website',?,?,'Manager')`)
      .run(project, lead.id, email, phone, 'https://firm.example/' + encodeURIComponent(email) + '?phone=212+555+0149',
        'https://firm.example/' + email + '?phone=212%2B555%2B0149', secret, at);
    db.prepare("INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category," +
      "email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by) " +
      "VALUES(?,?,'Max','max','CEO','management','','',?,?,'website','',?,'Manager')")
      .run(project, lead.id, link, link, at);
    db.prepare("INSERT INTO lead_contacts(project_id,lead_id,name,name_key,role,role_category," +
      "email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by) " +
      "VALUES(?,?,'Jo','jo','CEO','management','','',?,?,'website','',?,'Manager')")
      .run(project, lead.id, map, map, at);
    db.prepare("INSERT INTO lead_intake(project_id,lead_id,how,detail,created_at) VALUES(?,?,'PHONE',?,?)")
      .run(project, lead.id, secret, at);
    db.prepare(`INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,
      from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at)
      VALUES('box','v',1,'message','[]',?,'Sam','to@example.com','Hi',?,?,?,?,?)`)
      .run(email, secret, at, project, lead.id, at);
    db.prepare(`INSERT INTO sales_handoffs(project_id,lead_id,note,source,owner_id,given_by,given_at)
      VALUES(?,?,?,'NOTE',?,'Manager',?)`).run(project, lead.id, secret, salesId, at);
    const call = db.prepare(`INSERT INTO sales_calls(project_id,lead_id,scheduled_at,channel,caller_id,created_by_id,created_by,created_at)
      VALUES(?,?,?,'PHONE',?,?,'Manager',?)`).run(project, lead.id, at, salesId, f.adminId, at).lastInsertRowid;
    const campaign = db.prepare(`INSERT INTO campaigns(project_id,name,channel,brand_id,service,lane,consent_text,
      token_hash,token_enc,created_by_id,created_by,created_at,updated_at)
      VALUES(?,'Winter','web',1,'Service','lane','','hash','token',?,'Manager',?,?)`)
      .run(project, f.adminId, at, at).lastInsertRowid;
    db.prepare(`INSERT INTO campaign_members(project_id,campaign_id,lead_id,added_at,updated_at)
      VALUES(?,?,?,?,?)`).run(project, campaign, lead.id, at, at);
    const template = db.prepare(`INSERT INTO project_email_templates(project_id,name,category,description,
      subject,preview_text,blocks_json,html,created_by,created_at,status,availability)
      VALUES(?,'Hello','Sales','','Hi','','[]','<p>{{industry}}</p>','Manager',?,'APPROVED','project')`)
      .run(project, at).lastInsertRowid;
    db.prepare(`INSERT INTO notifications(account_id,project_id,lead_id,kind,title,created_at)
      VALUES(?,?,?,'call',?,?)`).run(salesId, project, lead.id, secret, at);
    const hidden = /private(?:@|%40)locked|2125550149|212(?:\+|%2b)555|212\+-\+555|legacy_json|908 locked lane|908\+locked\+lane|locked-inc/i;
    const failures: string[] = [];
    function check(route: string, res: request.Response, status = 200) {
      if (res.status !== status) failures.push(route + ' ' + res.status + ' ' + res.text?.slice(0, 100));
      else if (hidden.test(res.text)) failures.push(route);
    }
    for (const route of ['/calls', '/call-status']) {
      check(route, await sales('post', root + leadPath + route, { outcome: 'NO_ANSWER', notes: secret }), 409);
    }
    check('next step', await sales('patch', root + leadPath + '/sales-next-step', { sales_next_step: secret + ' later' }));
    const deal = await sales('get', root + leadPath + '/deal-fields');
    check('edit deal', await sales('patch', root + leadPath + '/deal-fields', {
      sales_next_step: secret, updated_at: deal.body.updated_at,
    }));
    const task = await sales('post', root + '/my-tasks', { title: secret, lead_id: lead.id });
    check('POST task', task, 201);
    const taskUrl = root + '/my-tasks/' + task.body.id;
    check('PATCH task', await sales('patch', taskUrl, { title: secret + ' again' }));
    check('complete', await sales('post', taskUrl + '/complete', {}));
    check('reopen', await sales('post', taskUrl + '/reopen', {}));
    const comment = await sales('post', root + leadPath + '/comments', { body: secret });
    check('POST comment', comment, 201);
    const commentUrl = root + leadPath + '/comments/' + comment.body.comments[0].id;
    check('PUT comment', await sales('put', commentUrl, { body: secret + ' again' }));
    const routes = [
      ...['', '/crm', '/contacts', '/research-profile', '/intake', '/incoming', '/handoff',
        '/tasks', '/sales', '/campaigns', '/audit', '/video', '/intro-videos',
        '/dna', '/dna/sources', '/dna/changes', '/dna/progress', '/whatsapp', '/deal-fields',
        '/ai-cost', '/contact-plan', '/brand-suggestion'].map((suffix) => leadPath + suffix),
      '', '/leads', '/leads?q=Stage', '/leads/check-duplicate?website=https://company-1.example',
      '/pipeline-board?details=1', '/pipeline-summary', '/lead-facets', '/calls?assignee=all',
      '/sales', '/sales/reasons-summary', '/my-tasks', '/today', '/scorecard', '/changes',
      '/revenue/deals?from=2026-12-01&to=2026-12-31&outcome=WON',
      '/assistant/threads', '/assistant/actions', '/assistant/brief', '/assistant/suggestions', '/nba?type=company&id=' + lead.id,
      '/campaigns', ...['', '/members', '/payback', '/leads', '/form-stats'].map((s) => '/campaigns/' + campaign + s),
      `/templates/${template}/preview?lead_id=${lead.id}`, `/sales/calls/${call}/invite.ics`,
    ];
    for (const route of routes) check(route, await sales('get', root + route));
    check('prefill', await sales('get', root + leadPath + '/video/prefill'), 403);
    check('notifications', await sales('get', '/notifications'));
    check('DELETE comment', await sales('delete', commentUrl));
    check('POST lead', await sales('post', root + '/leads', { name: 'Other Ltd', notes: secret }), 201);
    for (const query of ['', '?mode=contacts']) {
      const route = '/leads/export' + query;
      check(route, await f.admin('get', root + route));
    }
    const archive = exportAll(db, f.dir);
    const zip = unzipSync(fs.readFileSync(path.join(f.dir, 'exports', archive.file_name)));
    for (const [name, data] of Object.entries(zip)) {
      if (hidden.test(strFromU8(data))) failures.push(name);
    }
    assert.deepEqual(failures, []);
    for (const caller of [f.admin, f.bda]) {
      assert.ok((await caller('get', root + leadPath + '/contacts')).text.includes(map));
      for (const route of ['/leads', leadPath + '/contacts', leadPath + '/research-profile'])
        assert.ok((await caller('get', root + route)).text.includes(email));
    }
    assert.equal((await f.admin('post', '/admin/view-as', { account_id: salesId })).status, 200);
    assert.doesNotMatch((await f.admin('get', root + '/leads')).text, hidden);
    f.setStageDirect(lead.id, 'QUALIFIED');
    assert.ok((await sales('get', root + leadPath + '/contacts')).text.includes(map));
    for (const route of ['/leads', leadPath, leadPath + '/contacts', leadPath + '/research-profile', leadPath + '/intake']) {
      const seen = await sales('get', root + route);
      assert.ok(seen.text.includes(email), route);
      assert.doesNotMatch(seen.text, /legacy_json/);
    }
  } finally {
    f.dispose();
  }
});

test('Sales cannot recover a locked task title from its history or by detaching the task', async () => {
  const f = await createFixture();
  try {
    const { sales, salesId } = await salesCaller(f);
    const { db, project } = f;
    const root = '/projects/' + project.id;
    const lead = await f.seedLead('NEW');
    const title = 'Ask task@locked.example or call 2125550149';
    const task = await f.admin('post', root + '/my-tasks', { owner_id: salesId, lead_id: lead.id, title });
    assert.equal(task.status, 201);
    const at = new Date().toISOString();
    const thread = '12345678-1234-1234-1234-123456789abc';
    const card = '98765432-1234-1234-1234-123456789abc';
    db.prepare("INSERT INTO assistant_members(project_id,account_id,added_by,added_at) VALUES(?,?,'Manager',?)")
      .run(project.id, salesId, at);
    db.prepare(`INSERT INTO assistant_threads(id,project_id,account_id,role,title,created_at,updated_at)
      VALUES(?,?,?,'sales','Complete task',?,?)`).run(thread, project.id, salesId, at, at);
    db.prepare('UPDATE leads SET name=? WHERE project_id=? AND id=?').run(title, project.id, lead.id);
    const created = db.prepare('SELECT created_at FROM leads WHERE project_id=? AND id=?').pluck().get(project.id, lead.id);
    const message = db.prepare(`INSERT INTO assistant_messages(project_id,thread_id,author,content,skill,config_key,created_at)
      VALUES(?,?,'assistant','Please confirm','tasks','test',?)`).run(project.id, thread, at).lastInsertRowid;
    db.prepare('UPDATE assistant_messages SET links_json=? WHERE project_id=? AND id=?')
      .run(JSON.stringify([{ view: 'leads', company_id: lead.id, company_created_at: created }]), project.id, message);
    db.prepare(`INSERT INTO assistant_turns(project_id,account_id,role,client_turn_id,thread_id,message_id,created_at)
      VALUES(?,?,'sales','task-turn',?,?,?)`).run(project.id, salesId, thread, message, at);
    const plan = { kind: 'task_done', title: 'Complete', request: { kind: 'task_done', task_id: task.body.id },
      rows: [{ id: task.body.id, name: title, before: 'Open', after: 'Done' }] };
    db.prepare(`INSERT INTO assistant_actions(id,project_id,thread_id,message_id,account_id,kind,plan_json,status,expires_at,created_at)
      VALUES(?,?,?,?,?,'task_done',?,'waiting',?,?)`)
      .run(card, project.id, thread, message, salesId, JSON.stringify(plan), Date.now() + 60000, at);
    const leaked: string[] = [];
    for (const route of ['/actions', '/actions/' + card, '/threads/' + thread, '/turns/task-turn']) {
      const res = await sales('get', root + '/assistant' + route);
      assert.equal(res.status, 200, res.text);
      assert.match(res.text, /task_done/);
      if (/task@locked|2125550149/.test(res.text)) leaked.push(route);
    }
    const move = await sales('patch', root + '/my-tasks/' + task.body.id, { lead_id: null });
    if (/task@locked|2125550149/.test(move.text)) leaked.push('unlink');
    assert.deepEqual(leaked, []);
    assert.equal(move.status, 409);
    f.setStageDirect(lead.id, 'QUALIFIED');
    assert.match((await sales('get', root + '/assistant/actions/' + card)).text, /task@locked/);
  } finally {
    f.dispose();
  }
});

test('Sales finds no contact detail anywhere in a company that is not Qualified yet', async () => {
  const f = await createFixture();
  try {
    const email = 'early@company-9.co.uk';
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId, email, phone: '+44 20 7946 0911' });
    const path = `/projects/${f.project.id}/leads/${lead.id}`;
    const { sales } = await salesCaller(f);

    const secret = `Write to ${email} or old@elsewhere.example, phone 02079460911.`;
    const at = new Date().toISOString();
    const run = f.db.prepare('SELECT id FROM qualification_runs WHERE lead_id=?').pluck();
    if (!run.get(lead.id)) f.makeQualificationCurrent(lead.id);
    f.db.prepare('UPDATE qualification_runs SET evidence_json=? WHERE lead_id=?').run(
      JSON.stringify([{ id: 'E1', kind: 'website', title: 'Home', url: 'https://company-9.example/', content: 'Makes pumps. ' + secret, captured_at: at }]),
      lead.id,
    );
    f.db.prepare("INSERT INTO email_messages(project_id,lead_id,to_email,subject,body,status,created_by,created_at) VALUES(?,?,?,'Hello',?,'SENT','Manager Gate',?)")
      .run(f.project.id, lead.id, email, secret, at);
    f.db.prepare("INSERT INTO outreach_events(project_id,lead_id,outcome,notes,created_by,created_at) VALUES(?,?,'BOUNCED',?,'Manager Gate',?)")
      .run(f.project.id, lead.id, secret, at);
    f.db.prepare("INSERT INTO lead_field_history(project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by) VALUES(?,?,'city','Bonn','Munich','research',?,'https://company-9.example/',?,'Manager Gate')")
      .run(f.project.id, lead.id, secret, at);
    const said = await sales('post', path + '/comments', { body: secret });
    assert.equal(said.status, 201);
    assert.doesNotMatch(said.text, /early@|7946\s?0911/);
    f.db.prepare("UPDATE leads SET notes=?,list_data=?,address='Munich' WHERE id=?").run(secret, JSON.stringify({ Desk: secret }), lead.id);

    const hidden = /early@|old@elsewhere|7946\s?0911/;
    for (const url of [path, path + '/research-profile', path + '/crm']) {
      const seen = await sales('get', url);
      assert.equal(seen.status, 200, seen.text);
      assert.doesNotMatch(seen.text, hidden, url);
      for (const caller of [f.admin, f.bda]) assert.match((await caller('get', url)).text, hidden, url);
    }
    const { body } = await sales('get', path);
    assert.equal(body.contact_locked, true);
    assert.match(body.runs[0].evidence[0].content, /^Makes pumps\. Write to \[redacted\]/);
    assert.deepEqual([body.city, body.contact_name, body.runs[0].evidence[0].captured_at], ['Munich', lead.contact_name, at]);
    assert.equal(body.comments[0].can_edit, false);

    f.setStageDirect(lead.id, 'QUALIFIED', 'ASSIGNED');
    const open = await sales('get', path);
    assert.equal(open.body.contact_email, email);
    assert.match(open.body.runs[0].evidence[0].content, hidden);
    assert.equal(open.body.comments[0].can_edit, true);
  } finally {
    f.dispose();
  }
});

test('14. creation, assignment and list use the viewer role for locked contacts', async () => {
  const f = await createFixture();
  try {
    const { sales } = await salesCaller(f);
    const root = `/projects/${f.project.id}/leads`;
    const input = {
      name: 'Fresh Redacted GmbH',
      website: 'https://fresh-redacted.example',
      contact_name: 'Marcus Klein',
      contact_role: 'CTO',
      contact_email: 'marcus@fresh-redacted.example',
      contact_phone: '+49 30 987654',
    };
    for (const caller of [f.admin, f.bda]) {
      const result = await caller('post', root, { ...input, name: input.name + (caller === f.admin ? ' A' : ' B'), website: '' });
      assert.equal(result.status, 201, result.text);
      assert.equal(result.body.contact_email, input.contact_email);
      assert.equal(result.body.contact_phone, input.contact_phone);
      assert.equal(result.body.contact_locked, false);
      assert.equal(result.body.has_contact_email, true);
      assert.equal(result.body.has_contact_phone, true);
      assert.equal(result.body.contact_name, input.contact_name);
    }
    const created = await sales('post', root, input);
    assert.equal(created.status, 201, created.text);
    const createdLead = created.body as Lead;
    assert.equal(createdLead.contact_email, '');
    assert.equal(createdLead.contact_phone, '');
    assert.equal(createdLead.contact_locked, true);
    assert.equal(createdLead.has_contact_email, true);
    assert.equal(createdLead.has_contact_phone, true);
    assert.equal(createdLead.contact_name, 'Marcus Klein');

    const assigned = await f.admin(
      'put',
      `/projects/${f.project.id}/leads/${createdLead.id}/assignment`,
      { account_id: f.bdaId },
    );
    assert.equal(assigned.status, 200, assigned.text);
    assert.equal(assigned.body.contact_email, input.contact_email);
    assert.equal(assigned.body.contact_phone, input.contact_phone);
    assert.equal(assigned.body.contact_locked, false);
    const assignedLead = (await sales('get', root + '/' + createdLead.id)).body as Lead;
    assert.equal(assignedLead.contact_email, '');
    assert.equal(assignedLead.contact_phone, '');
    assert.equal(assignedLead.contact_locked, true);
    assert.equal(assignedLead.has_contact_email, true);
    assert.equal(assignedLead.has_contact_phone, true);
    assert.equal(assignedLead.contact_name, 'Marcus Klein');

    const list = await f.bda('get', `/projects/${f.project.id}/leads`);
    assert.equal(list.status, 200, list.text);
    const found = (list.body.leads as Lead[]).find((l) => l.id === createdLead.id);
    assert.ok(found);
    assert.equal(found.contact_email, 'marcus@fresh-redacted.example');
    assert.equal(found.contact_phone, '+49 30 987654');
    assert.equal(found.contact_locked, false);
    assert.equal(found.has_contact_email, true);
    assert.equal(found.has_contact_phone, true);
    assert.equal(found.contact_name, 'Marcus Klein');
  } finally {
    f.dispose();
  }
});

test('15. GET .../leads/:id/contacts shows a BDA email and phone on a locked lead', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    f.db
      .prepare(
        `INSERT INTO lead_contacts
          (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'Clara Schulz',
        'clara schulz',
        'VP Operations',
        'management',
        'clara.schulz@locked-co.example',
        '+49 40 223344',
        '',
        'https://company-1.example/team',
        'website',
        'Clara Schulz, VP Operations (clara.schulz@locked-co.example, +49 40 223344).',
        new Date().toISOString(),
        'Manager Gate',
      );

    const res = await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}/contacts`);
    assert.equal(res.status, 200, res.text);
    const contacts = res.body as Array<LeadContact & { locked?: boolean }>;
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].name, 'Clara Schulz');
    assert.equal(contacts[0].email, 'clara.schulz@locked-co.example');
    assert.equal(contacts[0].phone, '+49 40 223344');
    assert.ok(!contacts[0].locked);
  } finally {
    f.dispose();
  }
});

test('16. CSV exports (leads and mode=contacts) omit all locked lead emails and phones', async () => {
  const f = await createFixture();
  try {
    const locked = await f.seedLead('ASSIGNED', {
      assignedTo: f.bdaId,
      email: 'secret-locked-primary@export.example',
      phone: '+49 89 901122',
    });
    const open = await f.seedLead('QUALIFIED', {
      email: 'visible-open-primary@export.example',
      phone: '+49 89 334455',
    });
    const insertContact = f.db.prepare(
      `INSERT INTO lead_contacts
        (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    insertContact.run(
      f.project.id,
      locked.id,
      'Locked Person',
      'locked person',
      'Director',
      'management',
      'secret-locked-contact@export.example',
      '+49 89 909988',
      '',
      'https://company-1.example/team',
      'website',
      'Locked Person at secret-locked-contact@export.example',
      new Date().toISOString(),
      'Manager Gate',
    );
    insertContact.run(
      f.project.id,
      open.id,
      'Open Person',
      'open person',
      'Director',
      'management',
      'visible-open-contact@export.example',
      '+49 89 445566',
      '',
      'https://company-2.example/team',
      'website',
      'Open Person at visible-open-contact@export.example',
      new Date().toISOString(),
      'Manager Gate',
    );

    for (const query of ['', '?mode=contacts']) {
      const res = await f.admin('get', `/projects/${f.project.id}/leads/export${query}`);
      assert.equal(res.status, 200, res.text);
      assert.ok(!res.text.includes('secret-locked-primary@export.example'), `leaked primary email in ${query}`);
      assert.ok(!res.text.includes('+49 89 901122'), `leaked primary phone in ${query}`);
      assert.ok(!res.text.includes('secret-locked-contact@export.example'), `leaked contact email in ${query}`);
      assert.ok(!res.text.includes('+49 89 909988'), `leaked contact phone in ${query}`);
      assert.ok(res.text.includes('visible-open-primary@export.example'), `missing open primary email in ${query}`);
      assert.ok(res.text.includes('+49 89 334455'), `missing open primary phone in ${query}`);
    }
  } finally {
    f.dispose();
  }
});

test('17. Calls keeps calling locked while showing contact details only to Managers and BDAs', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', { assignedTo: f.bdaId });
    const { sales, salesId } = await salesCaller(f);
    const root = '/projects/' + f.project.id;
    async function check(caller: typeof f.admin, sees: boolean, assignee = 'all') {
      const res = await caller('get', root + '/calls?assignee=' + assignee);
      assert.equal(res.status, 200, res.text);
      const row = (res.body as CallQueue).rows.find((r) => r.lead_id === lead.id);
      assert.ok(row, 'Expected assigned lead in Calls queue');
      assert.equal(row.contact_phone, sees ? lead.contact_phone : '');
      assert.equal(row.contact_email, sees ? lead.contact_email : '');
      assert.equal(row.locked, true);
      assert.equal(row.contact_name, lead.contact_name);
      assert.equal(row.has_contact_phone, true);
      assert.equal(row.has_contact_email, true);
    }
    await check(sales, false);
    await check(f.bda, true, 'me');
    await check(f.admin, true);
    for (const caller of [f.bda, f.admin]) {
      assert.equal((await caller('post', root + '/leads/' + lead.id + '/call-status', { outcome: 'NO_ANSWER' })).status, 409);
    }
    for (const account_id of [f.bdaId, salesId]) {
      assert.equal((await f.admin('post', '/admin/view-as', { account_id })).status, 200);
      await check(f.admin, account_id === f.bdaId);
    }
  } finally {
    f.dispose();
  }
});

test('18. a QUALIFIED lead shows its email and phone in all endpoints', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('QUALIFIED', { assignedTo: f.bdaId });
    f.db
      .prepare(
        `INSERT INTO lead_contacts
          (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'Open Contact',
        'open contact',
        'Engineering Lead',
        'engineering',
        'open-contact@company.example',
        '+49 89 777000',
        '',
        'https://company-1.example/team',
        'website',
        'Open Contact (open-contact@company.example, +49 89 777000).',
        new Date().toISOString(),
        'Manager Gate',
      );

    // GET /leads/:id
    const detail = (await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}`)).body as Lead;
    assert.equal(detail.contact_email, lead.contact_email);
    assert.equal(detail.contact_phone, lead.contact_phone);
    assert.equal(detail.contact_locked, false);

    // GET /leads
    const list = (await f.bda('get', `/projects/${f.project.id}/leads`)).body.leads as Lead[];
    const row = list.find((l) => l.id === lead.id)!;
    assert.equal(row.contact_email, lead.contact_email);
    assert.equal(row.contact_phone, lead.contact_phone);
    assert.equal(row.contact_locked, false);

    // PUT /assignment
    const assignRes = await f.admin(
      'put',
      `/projects/${f.project.id}/leads/${lead.id}/assignment`,
      { account_id: f.bdaId },
    );
    assert.equal(assignRes.status, 200, assignRes.text);
    assert.equal(assignRes.body.contact_email, lead.contact_email);
    assert.equal(assignRes.body.contact_phone, lead.contact_phone);
    assert.equal(assignRes.body.contact_locked, false);

    // GET /contacts
    const contacts = (
      await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}/contacts`)
    ).body as Array<LeadContact & { locked?: boolean }>;
    assert.equal(contacts[0].email, 'open-contact@company.example');
    assert.equal(contacts[0].phone, '+49 89 777000');
    assert.equal(contacts[0].locked, false);

    // Exports
    for (const q of ['', '?mode=contacts']) {
      const exp = await f.admin('get', `/projects/${f.project.id}/leads/export${q}`);
      assert.equal(exp.status, 200);
      assert.ok(exp.text.includes(lead.contact_email));
      assert.ok(exp.text.includes(lead.contact_phone));
      assert.ok(exp.text.includes('open-contact@company.example'));
      assert.ok(exp.text.includes('+49 89 777000'));
    }

    // Calls queue
    const calls = (await f.bda('get', `/projects/${f.project.id}/calls?assignee=me`))
      .body as CallQueue;
    const callRow = calls.rows.find((r) => r.lead_id === lead.id)!;
    assert.equal(callRow.contact_email, lead.contact_email);
    assert.equal(callRow.contact_phone, lead.contact_phone);
    assert.equal((callRow as { locked?: boolean }).locked, false);
  } finally {
    f.dispose();
  }
});

test('19. PUT .../leads/:id on a locked lead keeps email/phone when an older form sends blanks, replaces on non-empty, DELETE /contact erases', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('ASSIGNED', {
      assignedTo: f.bdaId,
      email: 'kept-secret@example.com',
      phone: '+49 89 112233',
    });

    const first = (await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}`)).body as Lead;
    assert.equal(first.contact_email, 'kept-secret@example.com');
    assert.equal(first.contact_phone, '+49 89 112233');

    // A form that never said it showed the values (a tab from before the change) keeps them.
    const editBlank = await f.bda('put', `/projects/${f.project.id}/leads/${lead.id}`, {
      revision: first.revision,
      name: lead.name,
      website: first.website,
      country: first.country,
      city: 'Berlin',
      industry: first.industry,
      employee_count: first.employee_count,
      contact_name: first.contact_name,
      contact_role: first.contact_role,
      contact_email: '',
      contact_phone: '',
      notes: 'Updated city only.',
    });
    assert.equal(editBlank.status, 200, editBlank.text);
    assert.equal(editBlank.body.contact_email, 'kept-secret@example.com');
    assert.equal(editBlank.body.contact_phone, '+49 89 112233');
    assert.equal(editBlank.body.contact_locked, false);
    assert.equal(editBlank.body.has_contact_email, true);
    assert.equal(editBlank.body.has_contact_phone, true);

    const dbAfterBlank = f.db
      .prepare('SELECT contact_email,contact_phone FROM leads WHERE id=?')
      .get(lead.id) as { contact_email: string; contact_phone: string };
    assert.equal(dbAfterBlank.contact_email, 'kept-secret@example.com');
    assert.equal(dbAfterBlank.contact_phone, '+49 89 112233');

    // Submitting a new non-empty value replaces the stored value.
    const editNew = await f.bda('put', `/projects/${f.project.id}/leads/${lead.id}`, {
      revision: editBlank.body.revision,
      name: lead.name,
      website: first.website,
      country: first.country,
      city: 'Berlin',
      industry: first.industry,
      employee_count: first.employee_count,
      contact_name: first.contact_name,
      contact_role: first.contact_role,
      contact_email: 'corrected@example.com',
      contact_phone: '+49 89 445566',
      notes: 'Corrected contact.',
    });
    assert.equal(editNew.status, 200, editNew.text);
    assert.equal(editNew.body.contact_email, 'corrected@example.com');
    assert.equal(editNew.body.contact_phone, '+49 89 445566');
    assert.equal(editNew.body.contact_locked, false);
    assert.equal(editNew.body.has_contact_email, true);
    assert.equal(editNew.body.has_contact_phone, true);

    const dbAfterNew = f.db
      .prepare('SELECT contact_email,contact_phone FROM leads WHERE id=?')
      .get(lead.id) as { contact_email: string; contact_phone: string };
    assert.equal(dbAfterNew.contact_email, 'corrected@example.com');
    assert.equal(dbAfterNew.contact_phone, '+49 89 445566');

    // Explicit DELETE /contact erases stored contact details.
    const del = await f.bda('delete', `/projects/${f.project.id}/leads/${lead.id}/contact`);
    assert.equal(del.status, 200, del.text);
    assert.equal(del.body.has_contact_email, false);
    assert.equal(del.body.has_contact_phone, false);

    const dbAfterDel = f.db
      .prepare('SELECT contact_email,contact_phone FROM leads WHERE id=?')
      .get(lead.id) as { contact_email: string; contact_phone: string };
    assert.equal(dbAfterDel.contact_email, '');
    assert.equal(dbAfterDel.contact_phone, '');
  } finally {
    f.dispose();
  }
});

test('20. AI qualification keeps the company closed for contact until a person marks the company qualified', async () => {
  const f = await createFixture();
  try {
    const lead = await f.seedLead('NEW', {
      email: 'ai-wait@example.com',
      phone: '+49 89 654321',
      qualifyRow: false,
    });

    const ran = await f.bda('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(ran.status, 200, ran.text);

    // AI saved status=QUALIFIED, but stage is still NEW (locked).
    const beforeDecision = (
      await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(beforeDecision.status, 'QUALIFIED');
    assert.equal(beforeDecision.stage, 'NEW');
    assert.equal(beforeDecision.contact_email, 'ai-wait@example.com', 'a BDA sees it');
    assert.equal((await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}/email/draft`)).status, 409);
    assert.equal(beforeDecision.has_contact_email, true);
    assert.equal(beforeDecision.has_contact_phone, true);

    assert.equal(beforeDecision.company_check?.checked, false);
    // Person marks it qualified via the by-hand decision route.
    const decided = await f.bda('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [lead.id],
      decision: 'QUALIFIED',
    });
    assert.equal(decided.status, 200, decided.text);
    assert.deepEqual(decided.body, { moved: 1, skipped: 0 });

    const afterDecision = (
      await f.bda('get', `/projects/${f.project.id}/leads/${lead.id}`)
    ).body as Lead;
    assert.equal(afterDecision.stage, 'QUALIFIED');
    assert.equal(afterDecision.contact_email, 'ai-wait@example.com');
    assert.equal(afterDecision.contact_phone, '+49 89 654321');
    assert.equal(afterDecision.contact_locked, false);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// No bypass (Test 21)
// ---------------------------------------------------------------------------

test('21. router walk: company records and Calls show Managers and BDAs the permitted locked details', async () => {
  const f = await createFixture();
  try {
    const primaryEmail = 'locked-router-primary@secret-gate.example';
    const contactEmail = 'locked-router-contact@secret-gate.example';
    const lead = await f.seedLead('ASSIGNED', {
      assignedTo: f.bdaId,
      email: primaryEmail,
      phone: '+49 89 777111',
      qualifyRow: true, // AI-qualified high fit, still locked stage ASSIGNED (tests analytics/conversion too)
    });
    const companyDetails = [
      'office@secret-gate.example',
      '+49 89 771923',
      'https://www.linkedin.com/company/secret-gate',
      '927 Secret Gate Lane',
    ];
    f.db.prepare(
      'UPDATE leads SET company_email=?,company_phone=?,company_linkedin=?,address=? WHERE project_id=? AND id=?',
    ).run(...companyDetails, f.project.id, lead.id);
    companyDetails.push('website@secret-gate.example');
    f.db.prepare('INSERT INTO lead_website_emails(project_id,lead_id,email,found_at) VALUES(?,?,?,?)')
      .run(f.project.id, lead.id, 'website@secret-gate.example', new Date().toISOString());
    const contactId = Number(
      f.db
        .prepare(
          `INSERT INTO lead_contacts
            (project_id,lead_id,name,name_key,role,role_category,email,phone,profile_url,source_url,source_kind,evidence,created_at,created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          f.project.id,
          lead.id,
          'Secret Contact',
          'secret contact',
          'CEO',
          'management',
          contactEmail,
          '+49 89 777222',
          '',
          'https://company-1.example/team',
          'website',
          `Contact Secret Contact at ${contactEmail} or +49 89 777222.`,
          new Date().toISOString(),
          'Manager Gate',
        ).lastInsertRowid,
    );
    // Also seed a research citation & pass referencing contact_email to ensure research-profile and research-log don't leak it.
    const ts = new Date().toISOString();
    f.db
      .prepare(
        `INSERT INTO lead_research_citations (project_id,lead_id,field,value,evidence,source_url,source_kind,created_at,created_by)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'contact_name',
        'Secret Contact',
        `Secret Contact, CEO, ${contactEmail}.`,
        'https://company-1.example/contact',
        'website',
        ts,
        'Manager Gate',
      );
    f.db
      .prepare(
        `INSERT INTO research_log_passes (project_id,lead_id,website,discovered,tried_json,applied_json,notes_json,refused_count,created_at,created_by)
         VALUES (?,?,?,0,'[]',?,'[]',0,?,?)`,
      )
      .run(
        f.project.id,
        lead.id,
        'https://company-1.example',
        JSON.stringify(['contact_email']),
        ts,
        'Manager Gate',
      );

    type StackLayer = {
      route?: { path: string | string[]; methods: Record<string, boolean> };
      handle?: { stack?: StackLayer[] };
    };
    const getRoutes: string[] = [];
    const walk = (stack: StackLayer[]) => {
      for (const layer of stack) {
        if (layer.route) {
          const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
          if (layer.route.methods.get) {
            for (const routePath of paths) {
              if (
                routePath === '/api/projects/:projectId' ||
                routePath.startsWith('/api/projects/:projectId/')
              ) {
                getRoutes.push(routePath);
              }
            }
          }
        } else if (layer.handle?.stack) {
          walk(layer.handle.stack);
        }
      }
    };
    const router = (f.app as unknown as { router: { stack: StackLayer[] } }).router;
    assert.ok(Array.isArray(router?.stack), 'Expected Express 5 app.router.stack');
    walk(router.stack);
    assert.ok(getRoutes.length >= 25, `Expected >= 25 GET project routes, found ${getRoutes.length}`);

    const urlsToCheck: string[] = [];
    for (const routePath of getRoutes) {
      const filled = routePath
        .slice('/api'.length)
        .replace(':projectId', String(f.project.id))
        .replace(':leadId', String(lead.id))
        .replace(':contactId', String(contactId))
        .replace(':funnelId', String(f.funnelId))
        .replace(':sourceId', String(f.sourceId))
        .replace(':version', String(f.project.active_version || 1))
        .replace(/:[A-Za-z0-9_]+/g, '1');
      urlsToCheck.push(filled);
      if (routePath === '/api/projects/:projectId/leads/export') {
        urlsToCheck.push(`${filled}?mode=contacts`);
      } else if (routePath === '/api/projects/:projectId/mailbox') {
        for (const folder of ['inbox', 'outbox', 'sent', 'drafts']) {
          urlsToCheck.push(`${filled}?folder=${folder}`);
        }
      } else if (routePath === '/api/projects/:projectId/calls') {
        urlsToCheck.push(`${filled}?assignee=all`);
      } else if (routePath === '/api/projects/:projectId/research-log') {
        urlsToCheck.push(`${filled}?lead_id=${lead.id}`);
      }
    }

    const record = `/projects/${f.project.id}/leads`;
    const forTeam = [record, `${record}/${lead.id}`, `${record}/${lead.id}/contacts`, `${record}/${lead.id}/research-profile`];
    for (const url of forTeam) {
      assert.ok(urlsToCheck.includes(url), url);
      for (const caller of [f.admin, f.bda]) assert.match((await caller('get', url)).text, /@secret-gate\.example/, url);
    }
    for (const [caller, url] of [
      ...urlsToCheck.filter((url) => !forTeam.includes(url)).map((url) => [f.admin, url] as const),
      ...urlsToCheck.filter((url) => !forTeam.includes(url)).map((url) => [f.bda, url] as const),
    ]) {
      const res = await caller('get', url);
      const rawBody =
        typeof res.text === 'string'
          ? res.text
          : Buffer.isBuffer(res.body)
            ? res.body.toString('utf8')
            : JSON.stringify(res.body ?? '');
      const bodyText = rawBody.toLowerCase();
      for (const value of companyDetails) {
        assert.ok(!bodyText.includes(value.toLowerCase()), `Locked company detail leaked by GET ${url}`);
      }
      if (url === `/projects/${f.project.id}/calls` || url === `/projects/${f.project.id}/calls?assignee=all`) {
        assert.equal(res.status, 200);
        assert.ok(bodyText.includes(primaryEmail), url);
        assert.ok(bodyText.includes(lead.contact_phone), url);
      } else {
        assert.ok(
          !bodyText.includes(primaryEmail),
          `Locked primary email leaked by GET ${url} (status ${res.status}): ${rawBody.slice(0, 300)}`,
        );
      }
      assert.ok(
        !bodyText.includes(contactEmail),
        `Locked contact email leaked by GET ${url} (status ${res.status}): ${rawBody.slice(0, 300)}`,
      );
    }
  } finally {
    f.dispose();
  }
});

test('22. qualification allows a decision without a company check but sending still requires one', async () => {
  const f = await createFixture();
  try {
    const passLead = await f.seedLead('ASSIGNED', {
      assignedTo: f.bdaId,
      email: 'pass-check@example.com',
      qualifyRow: false,
    });
    const failLead = await f.seedLead('ASSIGNED', {
      assignedTo: f.bdaId,
      email: 'fail-check@example.com',
      qualifyRow: false,
    });

    // Run check on passLead and mark QUALIFIED through check-decision.
    assert.equal(
      (await f.bda('post', `/projects/${f.project.id}/leads/${passLead.id}/qualify`, {})).status,
      200,
    );
    const qualified = await f.bda(
      'post',
      `/projects/${f.project.id}/leads/${passLead.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(qualified.status, 200, qualified.text);

    const base = `/projects/${f.project.id}/leads/${passLead.id}`;
    await f.bda('post', base + '/send-gate', {
      action: 'address',
      email: passLead.contact_email,
      note: 'Confirmed by phone.',
    }).expect(200);
    const message = {
      to: passLead.contact_email,
      subject: 'Hello after check-decision',
      body: 'Hello Elena, we checked your company and would like to discuss pump solutions.',
    };
    const refused = await f.bda('post', base + '/email', message).expect(409);
    assert.match(refused.body.error, /Company check required/);
    assert.equal(f.messages.length, 0);

    checkedCompany(f.db, f.project.id, passLead.id, [passLead.contact_email]);
    const sent = await f.bda('post', base + '/email', message);
    assert.equal(sent.status, 201, sent.text);
    assert.equal(f.messages.length, 1);

    // Mark failLead NOT_A_FIT through check-decision -> sending answers 409 NOT_A_FIT_MSG.
    const notFit = await f.bda(
      'post',
      `/projects/${f.project.id}/leads/${failLead.id}/check-decision`,
      { decision: 'NOT_A_FIT', from_stage: 'ASSIGNED', reason: 'Too small' },
    );
    assert.equal(notFit.status, 200, notFit.text);
    const blocked = await f.bda('post', `/projects/${f.project.id}/leads/${failLead.id}/email`, {
      to: failLead.contact_email,
      subject: 'Should be refused',
      body: 'Hello Elena, this message must be refused by the qualified gate.',
    });
    assert.equal(blocked.status, 409, blocked.text);
    assert.equal(blocked.body.error, NOT_A_FIT_MSG);
    assert.equal(f.messages.length, 1);
  } finally {
    f.dispose();
  }
});
