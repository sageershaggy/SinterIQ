import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { currentStage } from '../server/stages';
import type { Generate } from '../server/ai';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { Stage } from '../shared/stages';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;

const adminPassword = 'Disposable-check-admin-2026';
const bdaPassword = 'Disposable-check-bda-2026';
const bda2Password = 'Disposable-check-bda2-2026';
const salesPassword = 'Disposable-check-sales-2026';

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

/**
 * Deterministic AI fixture: reads how many criteria should match for each company name from
 * `metByName` (out of 5 criteria → 0, 20, 40, 60, 80 or 100), or defaults to 4/5 (80).
 * Passing `exclude: true` triggers an evidenced exclusion (score 0, NOT_A_TARGET).
 */
function makeCheckAi(
  planByName: Map<string, { met: number; exclude?: boolean }>,
  defaultMet = 4,
): Generate {
  return async (_config, system, input) => {
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) return { fields: [], notes: [] };
    const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
    if (!snapshot) return {};
    const leadInput = (input as { lead?: { name?: string } }).lead;
    const plan = (leadInput?.name ? planByName.get(leadInput.name) : undefined) ?? {
      met: defaultMet,
    };
    const met = Math.max(0, Math.min(snapshot.rubric.criteria.length, plan.met));
    const score = plan.exclude
      ? 0
      : Math.round((met / Math.max(1, snapshot.rubric.criteria.length)) * 100);
    return {
      decision: !plan.exclude && score >= 50 ? 'QUALIFIED' : 'NOT_A_TARGET',
      score,
      confidence: 90,
      summary: `Deterministic check for ${leadInput?.name || 'company'} (${met}/${snapshot.rubric.criteria.length}).`,
      criteria: snapshot.rubric.criteria.map((criterion, index) => ({
        criterion,
        outcome: index < met ? 'MATCH' : 'NO_MATCH',
        evidence:
          index < met
            ? 'The company website confirms this criterion.'
            : 'The company website does not match this criterion.',
        source_ids: ['E2'],
      })),
      exclusions: snapshot.rubric.exclusions.map((criterion) => ({
        criterion,
        outcome: plan.exclude ? 'MATCH' : 'NO_MATCH',
        evidence: plan.exclude
          ? 'The company website confirms this exclusion.'
          : 'The company website does not trigger this exclusion.',
        source_ids: ['E2'],
      })),
      gaps: [],
      next_steps: ['Review the check result.'],
    };
  };
}

const fetchCompanySite = async (url: string) => ({
  url,
  content:
    'Industrial Pumps GmbH manufactures industrial pumps for European factories and buys components from third-party suppliers.',
  truncated: false,
});

async function createFixture(options?: {
  planByName?: Map<string, { met: number; exclude?: boolean }>;
  defaultMet?: number;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-check-'));
  const origin = 'https://check.example.com';
  const host = new URL(origin).host;
  const planByName = options?.planByName ?? new Map();
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: makeCheckAi(planByName, options?.defaultMet ?? 4),
    fetchWebsite: fetchCompanySite,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager Check',
    username: 'manager-check',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const adminId = setup.body.user.id as number;
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  // Create and publish a project with 5 criteria so scores land cleanly at 0/20/40/60/80/100.
  const projRes = await admin('post', '/projects', {
    name: 'Check Project',
    description: 'Pump manufacturers',
    website: 'https://innovista.example',
  });
  assert.equal(projRes.status, 201, projRes.text);
  let project = projRes.body as Project;

  const s1 = await admin('post', `/projects/${project.id}/sources`, {
    revision: project.revision,
    title: 'Training brief',
    content: 'Target industrial pump manufacturers with engineering teams. Exclude bearing makers.',
  });
  assert.equal(s1.status, 201, s1.text);
  project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

  const s2 = await admin('post', `/projects/${project.id}/sources/website`, {
    revision: project.revision,
    url: 'https://innovista.example',
  });
  assert.equal(s2.status, 201, s2.text);
  project = (await admin('get', `/projects/${project.id}`)).body.project as Project;

  const rub = await admin('put', `/projects/${project.id}/training/rubric`, {
    revision: project.revision,
    rubric: {
      summary: 'Target industrial pump manufacturers.',
      criteria: [
        'Manufactures industrial pumps',
        'Sells to businesses',
        'Has engineering team',
        'Operates in target region',
        'Uses third-party components',
      ],
      exclusions: ['Is a bearing manufacturer'],
      questions: [],
    },
  });
  assert.equal(rub.status, 200, rub.text);
  const pub = await admin('post', `/projects/${project.id}/training/publish`, {
    revision: rub.body.revision,
  });
  assert.equal(pub.status, 200, pub.text);
  project = pub.body as Project;

  async function createUser(
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
    password: string,
    projectIds: number[],
  ) {
    const res = await admin('post', '/users', {
      username,
      name,
      role,
      password,
    });
    assert.equal(res.status, 201, res.text);
    const id = res.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', {
      username,
      password,
    });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      name,
      role,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('bda-one', 'BDA One', 'researcher', bdaPassword, [project.id]);
  const bda2 = await createUser('bda-two', 'BDA Two', 'researcher', bda2Password, [project.id]);
  const sales = await createUser('sales-one', 'Sales One', 'sales', salesPassword, [project.id]);

  let seq = 0;
  async function addLead(
    name: string,
    opts?: { assignTo?: number | null; stage?: Stage; email?: string },
  ) {
    seq++;
    const created = await admin('post', `/projects/${project.id}/leads`, {
      name,
      website: `https://company-${seq}.example`,
      country: 'Germany',
      city: 'Munich',
      industry: 'Industrial Pumps',
      employee_count: '120',
      contact_name: 'Elena Bauer',
      contact_role: 'Head of Engineering',
      contact_email: opts?.email ?? `elena-${seq}@company-${seq}.example`,
      contact_phone: '+49 89 123456',
    });
    assert.equal(created.status, 201, created.text);
    const lead = created.body as Lead;
    checkedCompany(instance.db,project.id,lead.id);
    if (opts?.assignTo !== undefined && opts.assignTo !== null) {
      const assigned = await admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, {
        account_id: opts.assignTo,
      });
      assert.equal(assigned.status, 200, assigned.text);
    }
    if (opts?.stage) {
      const prev = currentStage(instance.db, project.id, lead.id);
      if (prev !== opts.stage) {
        instance.db
          .prepare(
            `INSERT INTO lead_status_events
              (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
             VALUES (?,?,?,?,?,?,?,'person','Seeded for test')`,
          )
          .run(project.id, lead.id, prev, opts.stage, adminId, 'Manager Check', new Date().toISOString());
      }
    }
    return (await admin('get', `/projects/${project.id}/leads/${lead.id}`)).body as Lead;
  }

  return {
    ...instance,
    dir,
    adminId,
    admin,
    bda,
    bda2,
    sales,
    project,
    planByName,
    addLead,
    dispose() {
      if (instance.db.open) instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Threshold setting
// ---------------------------------------------------------------------------

test('1. threshold: GET defaults to 70; Manager PUT updates & audits; invalid values 400; BDA/Sales PUT 403', async () => {
  const f = await createFixture();
  try {
    // Any signed-in account can read the threshold; default is 70 when absent.
    for (const [label, caller] of [
      ['Manager', f.admin],
      ['BDA', f.bda.call],
      ['Sales', f.sales.call],
    ] as const) {
      const got = await caller('get', '/settings/qualification');
      assert.equal(got.status, 200, `${label}: ${got.text}`);
      assert.deepEqual(got.body, { qualify_threshold: 70 });
    }

    // Manager updates to 65.
    const saved = await f.admin('put', '/settings/qualification', { qualify_threshold: 65 });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.body, { qualify_threshold: 65 });

    const after = await f.bda.call('get', '/settings/qualification');
    assert.equal(after.status, 200);
    assert.deepEqual(after.body, { qualify_threshold: 65 });

    // Audit recorded exact sentence.
    const auditRow = f.db
      .prepare("SELECT actor,action,detail FROM audit_events WHERE action='settings.updated' ORDER BY id DESC LIMIT 1")
      .get() as { actor: string; action: string; detail: string } | undefined;
    assert.ok(auditRow);
    assert.equal(auditRow.detail, 'Qualifying score set to 65.');

    // Lead detail and list rows carry qualify_threshold so the UI never guesses.
    const lead = await f.addLead('Threshold Co', { assignTo: f.bda.id });
    assert.equal(lead.qualify_threshold, 65);
    const list = await f.bda.call('get', `/projects/${f.project.id}/leads`);
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.leads[0].qualify_threshold, 65);

    // Out-of-range / non-integer / extra keys -> 400.
    for (const bad of [
      { qualify_threshold: 0 },
      { qualify_threshold: 101 },
      { qualify_threshold: 60.5 },
      { qualify_threshold: -1 },
      { qualify_threshold: 65, extra: true },
    ]) {
      const r = await f.admin('put', '/settings/qualification', bad);
      assert.equal(r.status, 400, JSON.stringify(bad) + ' -> ' + r.text);
    }

    // BDA and Sales -> 403 on PUT.
    assert.equal(
      (await f.bda.call('put', '/settings/qualification', { qualify_threshold: 70 })).status,
      403,
    );
    assert.equal(
      (await f.sales.call('put', '/settings/qualification', { qualify_threshold: 70 })).status,
      403,
    );
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 2. Owning BDA check then QUALIFIED
// ---------------------------------------------------------------------------

test('2. owning BDA checks company then marks QUALIFIED; stage & status move; score/run/revision/reviews unchanged', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Owner Pass Co', { assignTo: f.bda.id });
    const check = await f.bda.call('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(check.status, 200, check.text);

    const before = f.db
      .prepare('SELECT score,latest_run_id,revision FROM leads WHERE id=?')
      .get(lead.id) as { score: number; latest_run_id: number; revision: number };
    const reviewsBefore = (
      f.db.prepare('SELECT COUNT(*) n FROM reviews').get() as { n: number }
    ).n;

    const decided = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(decided.status, 200, decided.text);
    assert.equal(decided.body.stage, 'QUALIFIED');
    assert.equal(decided.body.status, 'QUALIFIED');
    assert.equal(decided.body.reviewed, true);
    assert.equal(decided.body.contact_locked, false);

    assert.equal(currentStage(f.db, f.project.id, lead.id), 'QUALIFIED');
    const after = f.db
      .prepare('SELECT status,reviewed,score,latest_run_id,revision FROM leads WHERE id=?')
      .get(lead.id) as {
      status: string;
      reviewed: number;
      score: number;
      latest_run_id: number;
      revision: number;
    };
    assert.equal(after.status, 'QUALIFIED');
    assert.equal(after.reviewed, 1);
    assert.equal(after.score, before.score);
    assert.equal(after.latest_run_id, before.latest_run_id);
    assert.equal(after.revision, before.revision);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM reviews').get() as { n: number }).n,
      reviewsBefore,
    );

    const ev = f.db
      .prepare(
        'SELECT from_status,to_status,created_by_id,created_by,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1',
      )
      .get(lead.id);
    assert.deepEqual(ev, {
      from_status: 'ASSIGNED',
      to_status: 'QUALIFIED',
      created_by_id: f.bda.id,
      created_by: 'BDA One',
      cause: 'person',
    });

    const auditRow = f.db
      .prepare("SELECT actor,detail FROM audit_events WHERE action='lead.checked' ORDER BY id DESC LIMIT 1")
      .get() as { actor: string; detail: string };
    assert.equal(auditRow.actor, 'BDA One');
    assert.equal(auditRow.detail, 'Owner Pass Co: Qualified (score 80, threshold 70)');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 3. QUALIFIED without a run or with a stale run -> 409
// ---------------------------------------------------------------------------

test('3. QUALIFIED without a run answers 409 "Check the company first."; with a stale run also 409', async () => {
  const f = await createFixture();
  try {
    // Score below 50 (NOT_A_TARGET) so editing the lead via PUT marks the run stale; also test
    // staleness from training change on a high-scoring check.
    f.planByName.set('No Check Yet Co', { met: 2 });
    const lead = await f.addLead('No Check Yet Co', { assignTo: f.bda.id });

    // Without a run -> 409 "Check the company first."
    const noRun = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(noRun.status, 409, noRun.text);
    assert.equal(noRun.body.error, 'Check the company first.');

    // Run check, then edit the lead so the check becomes stale -> 409.
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {})).status,
      200,
    );
    const current = (await f.bda.call('get', `/projects/${f.project.id}/leads/${lead.id}`)).body as Lead;
    const edited = await f.bda.call('put', `/projects/${f.project.id}/leads/${lead.id}`, {
      revision: current.revision,
      name: current.name,
      website: current.website,
      country: current.country,
      city: 'Berlin',
      industry: current.industry,
      employee_count: current.employee_count,
      contact_name: current.contact_name,
      contact_role: current.contact_role,
      contact_email: '',
      contact_phone: '',
      notes: 'Edited after check.',
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.body.stale, true);

    const staleRes = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(staleRes.status, 409, staleRes.text);
    assert.equal(staleRes.body.error, 'Check the company first.');
    assert.equal(currentStage(f.db, f.project.id, lead.id), 'ASSIGNED');

    // A high-scoring check that becomes stale when training changes also answers 409.
    const lead2 = await f.addLead('Training Stale Co', { assignTo: f.bda.id });
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${lead2.id}/qualify`, {})).status,
      200,
    );
    const freshProject = (await f.admin('get', `/projects/${f.project.id}`)).body.project as Project;
    assert.equal(
      (
        await f.admin('post', `/projects/${f.project.id}/sources`, {
          revision: freshProject.revision,
          title: 'Updated rubric note',
          content: 'Additional training source invalidating earlier checks.',
        })
      ).status,
      201,
    );
    const staleTraining = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead2.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(staleTraining.status, 409, staleTraining.text);
    assert.equal(staleTraining.body.error, 'Check the company first.');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 4. Score below threshold -> QUALIFIED ("Qualify anyway") allowed & audited
// ---------------------------------------------------------------------------

test('4. score below threshold allows QUALIFIED ("Qualify anyway") and audit notes below the threshold', async () => {
  const f = await createFixture();
  try {
    f.planByName.set('Low Score Co', { met: 2 }); // 2/5 = 40 < 60
    const lead = await f.addLead('Low Score Co', { assignTo: f.bda.id });
    const check = await f.bda.call('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(check.status, 200, check.text);
    assert.equal(check.body.result.score, 40);
    const path = `/projects/${f.project.id}/leads/${lead.id}/check-decision`;
    const decision = {decision:'QUALIFIED', from_stage:'ASSIGNED',run_id:check.body.run_id};
    assert.equal((await f.bda.call('post', path, decision)).status,400);
    assert.equal((await f.bda.call('post', path, {...decision,reason_text:'  '})).status,400);
    const decided = await f.bda.call(
      'post', path,
      { ...decision, reason_text:'Verified dealer application on the supplier page.' },
    );
    assert.equal(decided.status, 200, decided.text);
    assert.equal(decided.body.stage, 'QUALIFIED');
    assert.equal(decided.body.status, 'QUALIFIED');

    const auditRow = f.db
      .prepare("SELECT detail FROM audit_events WHERE action='lead.checked' ORDER BY id DESC LIMIT 1")
      .get() as { detail: string };
    assert.match(auditRow.detail, /below the threshold/);
    assert.equal(auditRow.detail, 'Low Score Co: Qualified below the threshold (score 40, threshold 70)');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 5. NOT_A_FIT without a check and with reason "Too small"
// ---------------------------------------------------------------------------

test('5. NOT_A_FIT without a check and reason "Too small" -> 200, stage NOT_A_FIT, status DISQUALIFIED, stops queued sequences', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Tiny Shop Co', { assignTo: f.bda.id });

    // Seed a queued funnel enrollment as a safety-net check.
    const funnelId = Number(
      f.db
        .prepare(
          `INSERT INTO funnels (project_id,name,audience,steps_json,status,revision,created_at,created_by)
           VALUES (?,'Safety Funnel','','[]','ACTIVE',1,?,'Manager Check')`,
        )
        .run(f.project.id, new Date().toISOString()).lastInsertRowid,
    );
    f.db
      .prepare(
        `INSERT INTO funnel_enrollments
          (project_id,funnel_id,lead_id,recipient,lead_revision,training_version,account_id,created_by,status,next_step,next_send_at,reason,created_at,updated_at)
         VALUES (?,?,?,?,1,1,?,'Manager Check','QUEUED',0,?,'',?,?)`,
      )
      .run(
        f.project.id,
        funnelId,
        lead.id,
        'tiny@company.example',
        f.adminId,
        Date.now() + 60_000,
        new Date().toISOString(),
        new Date().toISOString(),
      );

    const res = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead.id}/check-decision`,
      { decision: 'NOT_A_FIT', from_stage: 'ASSIGNED', reason: 'Too small' },
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.stage, 'NOT_A_FIT');
    assert.equal(res.body.status, 'DISQUALIFIED');
    assert.equal(res.body.reviewed, true);

    assert.equal(currentStage(f.db, f.project.id, lead.id), 'NOT_A_FIT');
    const ev = f.db
      .prepare('SELECT to_status,cause,reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lead.id);
    assert.deepEqual(ev, { to_status: 'NOT_A_FIT', cause: 'person', reason: 'Too small' });

    const enrollment = f.db
      .prepare('SELECT status,reason FROM funnel_enrollments WHERE lead_id=?')
      .get(lead.id) as { status: string; reason: string };
    assert.deepEqual(enrollment, { status: 'STOPPED', reason: 'Marked not a fit.' });
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 6. NOT_A_FIT validation & privacy of Other reason_text
// ---------------------------------------------------------------------------

test('6. NOT_A_FIT requires reason (and reason_text for Other, <= 300); Other text kept in event and absent from audit_events', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Other Reason Co', { assignTo: f.bda.id });
    const url = `/projects/${f.project.id}/leads/${lead.id}/check-decision`;

    // Missing reason -> 400.
    assert.equal(
      (await f.bda.call('post', url, { decision: 'NOT_A_FIT', from_stage: 'ASSIGNED' })).status,
      400,
    );
    // Reason Other with missing or empty reason_text -> 400.
    assert.equal(
      (await f.bda.call('post', url, { decision: 'NOT_A_FIT', from_stage: 'ASSIGNED', reason: 'Other' })).status,
      400,
    );
    assert.equal(
      (
        await f.bda.call('post', url, {
          decision: 'NOT_A_FIT',
          from_stage: 'ASSIGNED',
          reason: 'Other',
          reason_text: '   ',
        })
      ).status,
      400,
    );
    // reason_text over 300 chars -> 400.
    assert.equal(
      (
        await f.bda.call('post', url, {
          decision: 'NOT_A_FIT',
          from_stage: 'ASSIGNED',
          reason: 'Other',
          reason_text: 'x'.repeat(301),
        })
      ).status,
      400,
    );

    // Valid Other reason_text -> 200; stored in event, absent from audit_events.detail.
    const secretNote = 'Spoke with owner Hans privately at trade fair';
    const ok = await f.bda.call('post', url, {
      decision: 'NOT_A_FIT',
      from_stage: 'ASSIGNED',
      reason: 'Other',
      reason_text: secretNote,
    });
    assert.equal(ok.status, 200, ok.text);

    const ev = f.db
      .prepare('SELECT reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lead.id) as { reason: string };
    assert.equal(ev.reason, 'Other: ' + secretNote);

    const auditRows = f.db
      .prepare("SELECT detail FROM audit_events WHERE action='lead.checked' ORDER BY id DESC LIMIT 1")
      .all() as Array<{ detail: string }>;
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].detail, 'Other Reason Co: Not a fit (Other)');
    assert.ok(!auditRows[0].detail.includes(secretNote));
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 7. Stale from_stage -> 409; deciding on a lead already QUALIFIED -> 409
// ---------------------------------------------------------------------------

test('7. stale from_stage answers 409; deciding QUALIFIED on a lead already QUALIFIED answers 409', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Stale Stage Co', { assignTo: f.bda.id });
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {})).status,
      200,
    );
    const url = `/projects/${f.project.id}/leads/${lead.id}/check-decision`;

    // Stale from_stage (lead is ASSIGNED, caller sends NEW) -> 409.
    const stale = await f.bda.call('post', url, { decision: 'QUALIFIED', from_stage: 'NEW' });
    assert.equal(stale.status, 409, stale.text);
    assert.match(stale.body.error, /Someone else changed this company to Assigned/);

    // Qualify it legitimately.
    assert.equal(
      (await f.bda.call('post', url, { decision: 'QUALIFIED', from_stage: 'ASSIGNED' })).status,
      200,
    );

    // Deciding QUALIFIED again on a lead already QUALIFIED -> 409.
    const already = await f.bda.call('post', url, { decision: 'QUALIFIED', from_stage: 'QUALIFIED' });
    assert.equal(already.status, 409, already.text);
    assert.equal(already.body.error, 'This company is already Qualified.');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 8. Ownership & role rules on check-decision + notifications
// ---------------------------------------------------------------------------

test('8. non-owner BDA -> 403; Sales -> 403; Manager on BDA lead -> 200 and notifies owner (BDA does not notify Manager)', async () => {
  const f = await createFixture();
  try {
    const lead1 = await f.addLead('BDA1 Own Co', { assignTo: f.bda.id });
    const lead2 = await f.addLead('Manager Override Co', { assignTo: f.bda.id });
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${lead1.id}/qualify`, {})).status,
      200,
    );
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${lead2.id}/qualify`, {})).status,
      200,
    );

    // BDA2 does not own lead1 -> 403.
    const otherBda = await f.bda2.call(
      'post',
      `/projects/${f.project.id}/leads/${lead1.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(otherBda.status, 403, otherBda.text);
    assert.equal(otherBda.body.error, 'Only the person who has this company, or a Manager, can decide.');

    // Sales -> 403.
    const salesRes = await f.sales.call(
      'post',
      `/projects/${f.project.id}/leads/${lead1.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(salesRes.status, 403, salesRes.text);

    // Clear existing notifications from setup/qualify before testing check-decision notifications.
    f.db.prepare('DELETE FROM notifications').run();

    // BDA decides their own lead -> 200, Manager is NOT notified.
    const bdaOwn = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead1.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(bdaOwn.status, 200, bdaOwn.text);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM notifications WHERE account_id=?').get(f.adminId) as { n: number }).n,
      0,
    );

    // Manager decides on BDA1's lead -> 200, and BDA1 (owner) IS notified.
    const mgrDecide = await f.admin(
      'post',
      `/projects/${f.project.id}/leads/${lead2.id}/check-decision`,
      { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
    );
    assert.equal(mgrDecide.status, 200, mgrDecide.text);
    const ownerNotifs = f.db
      .prepare('SELECT account_id,lead_id,title FROM notifications WHERE lead_id=?')
      .all(lead2.id) as Array<{ account_id: number; lead_id: number; title: string }>;
    assert.equal(ownerNotifs.length, 1);
    assert.equal(ownerNotifs[0].account_id, f.bda.id);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 9. Sales -> 403 on all check/qualify/decision/weekly/reopen routes
// ---------------------------------------------------------------------------

test('9. Sales gets 403 on qualify, research, qualification-jobs, check-decision, qualify-many, not-a-fit and reopen', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Sales Blocked Co', { assignTo: f.bda.id });
    const pid = f.project.id;
    const routes: Array<[Method, string, object?]> = [
      ['post', `/projects/${pid}/leads/${lead.id}/qualify`, {}],
      ['post', `/projects/${pid}/leads/${lead.id}/research`, {}],
      ['post', `/projects/${pid}/qualification-jobs`, { scope: 'ids', lead_ids: [lead.id] }],
      [
        'post',
        `/projects/${pid}/leads/${lead.id}/check-decision`,
        { decision: 'QUALIFIED', from_stage: 'ASSIGNED' },
      ],
      ['post', `/projects/${pid}/leads/qualify-many`, { ids: [lead.id] }],
      ['get', `/projects/${pid}/not-a-fit`],
      ['post', `/projects/${pid}/leads/${lead.id}/reopen`, { from_stage: 'NOT_A_FIT' }],
    ];
    for (const [method, url, body] of routes) {
      const res = await f.sales.call(method, url, body);
      assert.equal(res.status, 403, `${method.toUpperCase()} ${url} -> ${res.status} ${res.text}`);
    }
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 9a–9e. Person-only Qualified & Not a fit across all three routes
// ---------------------------------------------------------------------------

test('9a. AI run returning QUALIFIED leaves stage at ASSIGNED; review, leads/decision and check-decision each move with cause=person', async () => {
  const f = await createFixture();
  try {
    const lReview = await f.addLead('Via Review Co', { assignTo: f.bda.id });
    const lByHand = await f.addLead('Via ByHand Co', { assignTo: f.bda.id });
    const lCheck = await f.addLead('Via CheckDec Co', { assignTo: f.bda.id });

    const r1 = await f.bda.call('post', `/projects/${f.project.id}/leads/${lReview.id}/qualify`, {});
    const r2 = await f.bda.call('post', `/projects/${f.project.id}/leads/${lByHand.id}/qualify`, {});
    const r3 = await f.bda.call('post', `/projects/${f.project.id}/leads/${lCheck.id}/qualify`, {});
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(r1.body.result.decision, 'QUALIFIED');

    // AI run never moves stage from ASSIGNED.
    assert.equal(currentStage(f.db, f.project.id, lReview.id), 'ASSIGNED');
    assert.equal(currentStage(f.db, f.project.id, lByHand.id), 'ASSIGNED');
    assert.equal(currentStage(f.db, f.project.id, lCheck.id), 'ASSIGNED');

    // 1. Review route
    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/${lReview.id}/review`, {
          run_id: r1.body.run_id,
          decision: 'QUALIFIED',
          notes: 'Strong technical fit confirmed by review.',
        })
      ).status,
      200,
    );
    // 2. By-hand decision route
    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/decision`, {
          ids: [lByHand.id],
          decision: 'QUALIFIED',
        })
      ).status,
      200,
    );
    // 3. check-decision route
    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/${lCheck.id}/check-decision`, {
          decision: 'QUALIFIED',
          from_stage: 'ASSIGNED',
        })
      ).status,
      200,
    );

    for (const id of [lReview.id, lByHand.id, lCheck.id]) {
      assert.equal(currentStage(f.db, f.project.id, id), 'QUALIFIED');
      const ev = f.db
        .prepare('SELECT to_status,cause,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
        .get(id);
      assert.deepEqual(ev, { to_status: 'QUALIFIED', cause: 'person', created_by_id: f.bda.id });
    }
  } finally {
    f.dispose();
  }
});

test('9b. by-hand decision: QUALIFIED without check skips (status unchanged); DISQUALIFIED moves ASSIGNED/QUALIFIED to NOT_A_FIT ("Not a fit") and skips CONTACTED', async () => {
  const f = await createFixture();
  try {
    const unchecked = await f.addLead('Unchecked Hand Co', { assignTo: f.bda.id });
    const resUnchecked = await f.bda.call('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [unchecked.id],
      decision: 'QUALIFIED',
    });
    assert.equal(resUnchecked.status, 200, resUnchecked.text);
    assert.deepEqual(resUnchecked.body, { moved: 0, skipped: 1 });
    const uncheckedRow = f.db
      .prepare('SELECT status,reviewed FROM leads WHERE id=?')
      .get(unchecked.id) as { status: string; reviewed: number };
    assert.deepEqual(uncheckedRow, { status: 'UNREVIEWED', reviewed: 0 });
    assert.equal(currentStage(f.db, f.project.id, unchecked.id), 'ASSIGNED');

    const assignedLead = await f.addLead('Assigned Reject Co', { assignTo: f.bda.id });
    const qualifiedLead = await f.addLead('Qualified Reject Co', {
      assignTo: f.bda.id,
      stage: 'QUALIFIED',
    });
    const contactedLead = await f.addLead('Contacted Skip Co', {
      assignTo: f.bda.id,
      stage: 'CONTACTED',
    });

    const disq = await f.bda.call('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [assignedLead.id, qualifiedLead.id, contactedLead.id],
      decision: 'DISQUALIFIED',
    });
    assert.equal(disq.status, 200, disq.text);
    assert.deepEqual(disq.body, { moved: 2, skipped: 1 });

    for (const id of [assignedLead.id, qualifiedLead.id]) {
      assert.equal(currentStage(f.db, f.project.id, id), 'NOT_A_FIT');
      const ev = f.db
        .prepare('SELECT reason,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
        .get(id);
      assert.deepEqual(ev, { reason: 'Not a fit', cause: 'person' });
    }
    assert.equal(currentStage(f.db, f.project.id, contactedLead.id), 'CONTACTED');
  } finally {
    f.dispose();
  }
});

test('9c. review NOT_A_TARGET moves stage to NOT_A_FIT with notes; NEEDS_REVIEW leaves stage unchanged; AI NOT_A_TARGET leaves stage unchanged', async () => {
  const f = await createFixture();
  try {
    f.planByName.set('Review Reject Co', { met: 1 });
    f.planByName.set('Review Hold Co', { met: 1 });
    const lReject = await f.addLead('Review Reject Co', { assignTo: f.bda.id });
    const lHold = await f.addLead('Review Hold Co', { assignTo: f.bda.id });

    const r1 = await f.bda.call('post', `/projects/${f.project.id}/leads/${lReject.id}/qualify`, {});
    const r2 = await f.bda.call('post', `/projects/${f.project.id}/leads/${lHold.id}/qualify`, {});
    assert.equal(r1.body.result.decision, 'NOT_A_TARGET');
    assert.equal(r2.body.result.decision, 'NOT_A_TARGET');
    assert.equal(currentStage(f.db, f.project.id, lReject.id), 'ASSIGNED');
    assert.equal(currentStage(f.db, f.project.id, lHold.id), 'ASSIGNED');

    const revReject = await f.bda.call('post', `/projects/${f.project.id}/leads/${lReject.id}/review`, {
      run_id: r1.body.run_id,
      decision: 'NOT_A_TARGET',
      notes: 'Only sells consumer garden hoses.',
    });
    assert.equal(revReject.status, 200, revReject.text);
    assert.equal(currentStage(f.db, f.project.id, lReject.id), 'NOT_A_FIT');
    const ev = f.db
      .prepare('SELECT reason,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lReject.id);
    assert.deepEqual(ev, { reason: 'Only sells consumer garden hoses.', cause: 'person' });

    const revHold = await f.bda.call('post', `/projects/${f.project.id}/leads/${lHold.id}/review`, {
      run_id: r2.body.run_id,
      decision: 'NEEDS_REVIEW',
      notes: 'Wait for confirmation from product lead.',
    });
    assert.equal(revHold.status, 200, revHold.text);
    assert.equal(currentStage(f.db, f.project.id, lHold.id), 'ASSIGNED');
  } finally {
    f.dispose();
  }
});

test('9d. check-decision NOT_A_FIT on a QUALIFIED lead -> 200, stage NOT_A_FIT', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Qualified Then NAF Co', {
      assignTo: f.bda.id,
      stage: 'QUALIFIED',
    });
    const res = await f.bda.call(
      'post',
      `/projects/${f.project.id}/leads/${lead.id}/check-decision`,
      { decision: 'NOT_A_FIT', from_stage: 'QUALIFIED', reason: 'Already a client' },
    );
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.stage, 'NOT_A_FIT');
    assert.equal(currentStage(f.db, f.project.id, lead.id), 'NOT_A_FIT');
  } finally {
    f.dispose();
  }
});

test('9e. review NOT_A_TARGET with 300-char notes stores first 200 chars; by-hand DISQUALIFIED stores "Not a fit"', async () => {
  const f = await createFixture();
  try {
    const lLong = await f.addLead('Long Notes Co', { assignTo: f.bda.id });
    const run = await f.bda.call('post', `/projects/${f.project.id}/leads/${lLong.id}/qualify`, {});
    assert.equal(run.status, 200);
    const longNotes = 'A'.repeat(200) + 'B'.repeat(100);
    assert.equal(longNotes.length, 300);

    const rev = await f.bda.call('post', `/projects/${f.project.id}/leads/${lLong.id}/review`, {
      run_id: run.body.run_id,
      decision: 'NOT_A_TARGET',
      notes: longNotes,
    });
    assert.equal(rev.status, 200, rev.text);
    const evLong = f.db
      .prepare('SELECT reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lLong.id) as { reason: string };
    assert.equal(evLong.reason, 'A'.repeat(200));

    const lHand = await f.addLead('Hand Default Reason Co', { assignTo: f.bda.id });
    const hand = await f.bda.call('post', `/projects/${f.project.id}/leads/decision`, {
      ids: [lHand.id],
      decision: 'DISQUALIFIED',
    });
    assert.equal(hand.status, 200, hand.text);
    const evHand = f.db
      .prepare('SELECT reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lHand.id) as { reason: string };
    assert.equal(evHand.reason, 'Not a fit');
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 10. qualify-many
// ---------------------------------------------------------------------------

test('10. qualify-many: qualifies eligible checked >= threshold owned leads, returns { qualified, skipped }, 409 when none eligible', async () => {
  const f = await createFixture();
  try {
    f.planByName.set('Bulk High Co', { met: 4 }); // 80 >= 60
    f.planByName.set('Bulk Low Co', { met: 2 }); // 40 < 60
    f.planByName.set('Other Owner High Co', { met: 4 }); // 80 >= 60, owned by bda2

    const high = await f.addLead('Bulk High Co', { assignTo: f.bda.id });
    const low = await f.addLead('Bulk Low Co', { assignTo: f.bda.id });
    const unchecked = await f.addLead('Bulk Unchecked Co', { assignTo: f.bda.id });
    const otherHigh = await f.addLead('Other Owner High Co', { assignTo: f.bda2.id });

    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${high.id}/qualify`, {})).status,
      200,
    );
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${low.id}/qualify`, {})).status,
      200,
    );
    assert.equal(
      (await f.bda2.call('post', `/projects/${f.project.id}/leads/${otherHigh.id}/qualify`, {})).status,
      200,
    );

    // Three leads (one >= threshold, one below, one unchecked) -> { qualified: 1, skipped: 2 }
    const res = await f.bda.call('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [high.id, low.id, unchecked.id],
    });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body, { qualified: 1, skipped: 2 });
    assert.equal(currentStage(f.db, f.project.id, high.id), 'QUALIFIED');
    assert.equal(currentStage(f.db, f.project.id, low.id), 'ASSIGNED');
    assert.equal(currentStage(f.db, f.project.id, unchecked.id), 'ASSIGNED');

    // All ineligible -> 409 with threshold in the message.
    const none = await f.bda.call('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [low.id, unchecked.id],
    });
    assert.equal(none.status, 409, none.text);
    assert.equal(none.body.error, 'None of these is checked with a score of 70 or more.');

    // BDA selecting another BDA's eligible lead skips it (so all ineligible -> 409; or mixed -> skips otherHigh).
    const otherOnly = await f.bda.call('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [otherHigh.id],
    });
    assert.equal(otherOnly.status, 409, otherOnly.text);
    assert.equal(currentStage(f.db, f.project.id, otherHigh.id), 'ASSIGNED');

    // Mixed: another own eligible lead + otherHigh -> qualifies own, skips otherHigh.
    f.planByName.set('Bulk High 2 Co', { met: 4 }); // 80 meets both thresholds
    const high2 = await f.addLead('Bulk High 2 Co', { assignTo: f.bda.id });
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${high2.id}/qualify`, {})).status,
      200,
    );
    const mixed = await f.bda.call('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [high2.id, otherHigh.id],
    });
    assert.equal(mixed.status, 200, mixed.text);
    assert.deepEqual(mixed.body, { qualified: 1, skipped: 1 });
    assert.equal(currentStage(f.db, f.project.id, high2.id), 'QUALIFIED');
    assert.equal(currentStage(f.db, f.project.id, otherHigh.id), 'ASSIGNED');

    // Manager can qualify BDA2's lead.
    const mgr = await f.admin('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [otherHigh.id],
    });
    assert.equal(mgr.status, 200, mgr.text);
    assert.deepEqual(mgr.body, { qualified: 1, skipped: 0 });
    assert.equal(currentStage(f.db, f.project.id, otherHigh.id), 'QUALIFIED');

    // Nonexistent ids in project -> 404.
    const missing = await f.admin('post', `/projects/${f.project.id}/leads/qualify-many`, {
      ids: [999999],
    });
    assert.equal(missing.status, 404, missing.text);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 11. Weekly Not a fit list
// ---------------------------------------------------------------------------

test('11. weekly not-a-fit list respects days window; BDA and Sales get 403', async () => {
  const f = await createFixture();
  try {
    const recent = await f.addLead('Recent NAF Co', { assignTo: f.bda.id });
    const old = await f.addLead('Old NAF Co', { assignTo: f.bda.id });

    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/${recent.id}/check-decision`, {
          decision: 'NOT_A_FIT',
          from_stage: 'ASSIGNED',
          reason: 'Wrong country',
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/${old.id}/check-decision`, {
          decision: 'NOT_A_FIT',
          from_stage: 'ASSIGNED',
          reason: 'Too small',
        })
      ).status,
      200,
    );

    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    f.db
      .prepare("UPDATE lead_status_events SET created_at=? WHERE lead_id=? AND to_status='NOT_A_FIT'")
      .run(threeDaysAgo, recent.id);
    f.db
      .prepare("UPDATE lead_status_events SET created_at=? WHERE lead_id=? AND to_status='NOT_A_FIT'")
      .run(tenDaysAgo, old.id);

    const week = await f.admin('get', `/projects/${f.project.id}/not-a-fit?days=7`);
    assert.equal(week.status, 200, week.text);
    assert.equal(week.body.length, 1);
    assert.deepEqual(week.body[0], {
      lead_id: recent.id,
      name: 'Recent NAF Co',
      reason: 'Wrong country',
      decided_by: 'BDA One',
      decided_at: threeDaysAgo,
      score: null,
    });

    const twoWeeks = await f.admin('get', `/projects/${f.project.id}/not-a-fit?days=14`);
    assert.equal(twoWeeks.status, 200, twoWeeks.text);
    assert.equal(twoWeeks.body.length, 2);

    // BDA and Sales -> 403.
    assert.equal((await f.bda.call('get', `/projects/${f.project.id}/not-a-fit?days=7`)).status, 403);
    assert.equal((await f.sales.call('get', `/projects/${f.project.id}/not-a-fit?days=7`)).status, 403);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 12. Reopen (Manager only)
// ---------------------------------------------------------------------------

test('12. reopen: Manager moves NOT_A_FIT back to ASSIGNED (owned) or NEW (unowned) & restores status; BDA -> 403; non-NOT_A_FIT -> 409', async () => {
  const f = await createFixture();
  try {
    // Lead 1: owned + checked (AI decision QUALIFIED), then marked NOT_A_FIT.
    const owned = await f.addLead('Reopen Owned Co', { assignTo: f.bda.id });
    assert.equal(
      (await f.bda.call('post', `/projects/${f.project.id}/leads/${owned.id}/qualify`, {})).status,
      200,
    );
    const reject = (reason_text?: string) =>
      f.bda.call('post', `/projects/${f.project.id}/leads/${owned.id}/check-decision`, {
        decision: 'NOT_A_FIT',
        from_stage: 'ASSIGNED',
        reason: 'No clear problem',
        reason_text,
      });
    assert.equal((await reject()).status, 400);
    assert.equal((await reject('The company already resolved the problem.')).status, 200);

    // BDA cannot reopen -> 403.
    assert.equal(
      (
        await f.bda.call('post', `/projects/${f.project.id}/leads/${owned.id}/reopen`, {
          from_stage: 'NOT_A_FIT',
        })
      ).status,
      403,
    );

    // Manager reopens owned lead -> stage ASSIGNED, status restored to QUALIFIED (latest run's decision), reviewed=0.
    const reopenedOwned = await f.admin(
      'post',
      `/projects/${f.project.id}/leads/${owned.id}/reopen`,
      { from_stage: 'NOT_A_FIT' },
    );
    assert.equal(reopenedOwned.status, 200, reopenedOwned.text);
    assert.equal(reopenedOwned.body.stage, 'ASSIGNED');
    assert.equal(reopenedOwned.body.status, 'QUALIFIED');
    assert.equal(reopenedOwned.body.reviewed, false);
    const ev1 = f.db
      .prepare('SELECT from_status,to_status,cause,reason,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(owned.id);
    assert.deepEqual(ev1, {
      from_status: 'NOT_A_FIT',
      to_status: 'ASSIGNED',
      cause: 'person',
      reason: 'Reopened',
      created_by_id: f.adminId,
    });

    // Reopening a lead not in NOT_A_FIT -> 409.
    const again = await f.admin(
      'post',
      `/projects/${f.project.id}/leads/${owned.id}/reopen`,
      { from_stage: 'NOT_A_FIT' },
    );
    assert.equal(again.status, 409, again.text);

    // Lead 2: unowned, no run, marked NOT_A_FIT by Manager -> reopened to NEW, status UNREVIEWED, reviewed=0.
    const unowned = await f.addLead('Reopen Unowned Co');
    assert.equal(
      (
        await f.admin('post', `/projects/${f.project.id}/leads/${unowned.id}/check-decision`, {
          decision: 'NOT_A_FIT',
          from_stage: 'NEW',
          reason: 'Wrong country',
        })
      ).status,
      200,
    );
    const reopenedUnowned = await f.admin(
      'post',
      `/projects/${f.project.id}/leads/${unowned.id}/reopen`,
      { from_stage: 'NOT_A_FIT' },
    );
    assert.equal(reopenedUnowned.status, 200, reopenedUnowned.text);
    assert.equal(reopenedUnowned.body.stage, 'NEW');
    assert.equal(reopenedUnowned.body.status, 'UNREVIEWED');
    assert.equal(reopenedUnowned.body.reviewed, false);

    // Neither reopened company appears in the weekly Not a fit list any more.
    const week = await f.admin('get', `/projects/${f.project.id}/not-a-fit?days=7`);
    assert.equal(week.status, 200);
    assert.deepEqual(week.body, []);
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// 15. AI decision is unchanged by qualify_threshold
// ---------------------------------------------------------------------------

test('15. qualify_threshold=80 does not change the AI server decision: a run scoring 60 needs client review', async () => {
  const f = await createFixture();
  try {
    assert.equal(
      (await f.admin('put', '/settings/qualification', { qualify_threshold: 80 })).status,
      200,
    );
    f.planByName.set('Sixty Score Co', { met: 3 }); // 3/5 = 60
    const lead = await f.addLead('Sixty Score Co', { assignTo: f.bda.id });
    const run = await f.bda.call('post', `/projects/${f.project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(run.status, 200, run.text);
    assert.equal(run.body.result.score, 60);
    assert.equal(run.body.result.decision, 'NEEDS_REVIEW');
    // Stage remains ASSIGNED until a person decides.
    assert.equal(currentStage(f.db, f.project.id, lead.id), 'ASSIGNED');
  } finally {
    f.dispose();
  }
});

test('Guided research holds outreach, preserves the AI check, and leaves the queue after a decision', async () => {
  const f = await createFixture();
  try {
    const lead = await f.addLead('Research Request Co', { assignTo: f.bda.id });
    const root = '/projects/' + f.project.id;
    const path = root + '/leads/' + lead.id;
    const check = await f.bda.call('post', path + '/qualify', {});
    assert.equal(check.status, 200, check.text);
    const body = { from_stage:'ASSIGNED', run_id:check.body.run_id,decision:'NEEDS_REVIEW',reason_text:'Check the dealer application page.' };
    const request = (extra:Record<string,unknown>) => f.bda.call('post',path+'/check-decision',{...body,...extra});
    const queue = async () => {
      const res = await f.bda.call('get', root + '/leads?status=RESEARCH_QUEUE');
      assert.equal(res.status,200,res.text);
      return res.body.leads.map((l:Lead)=>l.id);
    };
    assert.deepEqual(await queue(),[]);
    assert.equal((await request({reason_text:' '})).status,400);
    assert.equal((await request({run_id:body.run_id+1})).status,409);
    assert.equal((await f.bda2.call('post',path+'/check-decision',body)).status,403);
    assert.equal((await f.sales.call('post',path+'/check-decision',body)).status,403);
    const saved=await request({});
    assert.equal(saved.status,200,saved.text);
    assert.equal(saved.body.stage,'ASSIGNED');
    assert.equal(saved.body.score,check.body.result.score);
    assert.equal(saved.body.contact_locked,true);
    assert.deepEqual(await queue(),[lead.id]);
    assert.equal((await f.bda.call('get',root+'/decision-insights')).status,403);
    const final = await request({decision:'NOT_A_FIT',reason:'Wrong use case',reason_text:'Insurance claims only.'});
    assert.equal(final.status,200,final.text);
    assert.equal(final.body.stage,'NOT_A_FIT');
    assert.deepEqual(await queue(),[]);
    const stored=await f.admin('get',path);
    assert.equal(stored.body.reviews[0].notes,'Wrong use case: Insurance claims only.');
    assert.equal(stored.body.reviews[1].notes,body.reason_text);
    const stats=await f.admin('get',root+'/decision-insights');
    assert.deepEqual(stats.body,[{recommendation:check.body.result.decision,choice:'NOT_A_TARGET',total:1}]);
  } finally { f.dispose(); }
});
