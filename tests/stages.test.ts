import { checkedCompany, mailScore } from './company-check-fixture';
import { approveSteps } from './send-gate-fixture';
import { confirmedBatch } from './qualification-mail';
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
import { openDatabase, type DB } from '../server/database';
import { currentStage, markNotAFit, markQualified, moveStage, qualifiesForStage } from '../server/stages';
import { applyStageMigration, planStageMigration } from '../server/stage-migration';
import { allowedStageMoves, stages, type Stage } from '../shared/stages';
import type { Generate } from '../server/ai';
import type { Send } from '../server/email';
import type { ReadInbox } from '../server/imap';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { LeadCrm } from '../shared/crm';
import type { LeadFacetOptions } from '../shared/lead-filters';
import type { TeamActivityRow } from '../shared/team-activity';
import type { FunnelStep } from '../shared/funnels';

const execute = promisify(execFile);

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-stages-admin-2026';
const bdaPassword = 'Disposable-stages-bda-2026';
const salesPassword = 'Disposable-stages-sales-2026';

const noAi: Generate = async () => {
  throw new Error('This test must never call an AI provider.');
};

function makeQualifyAi(decision: 'QUALIFIED' | 'NOT_A_TARGET' = 'QUALIFIED'): Generate {
  return async (_config, system, input) => {
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) return { fields: [], notes: [] };
    const snapshot = (input as { approved_training?: TrainingSnapshot }).approved_training;
    if (!snapshot) return {};
    const isTarget = decision === 'QUALIFIED';
    return {
      decision,
      score: isTarget ? 100 : 0,
      confidence: 95,
      summary: isTarget
        ? 'The company manufactures industrial pumps and buys third-party bearings.'
        : 'The company manufactures bearings as a primary product.',
      criteria: snapshot.rubric.criteria.map((criterion) => ({
        criterion,
        outcome: isTarget ? 'MATCH' : 'NO_MATCH',
        evidence: isTarget
          ? 'The official website states it manufactures industrial pumps.'
          : 'The official website does not state it manufactures pumps.',
        source_ids: ['E2'],
      })),
      exclusions: snapshot.rubric.exclusions.map((criterion) => ({
        criterion,
        outcome: isTarget ? 'NO_MATCH' : 'MATCH',
        ...(!isTarget ? { trigger_quote: 'We manufacture bearings as our primary product.' } : {}),
        evidence: isTarget
          ? 'The official website states it buys third-party bearings.'
          : 'The official website states it manufactures bearings.',
        source_ids: ['E2'],
      })),
      gaps: [],
      next_steps: ['Follow up.'],
    };
  };
}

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

function tempDir(prefix = 'innovista-stages-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

async function createFixture(options?: {
  dataDir?: string;
  origin?: string;
  generate?: Generate;
  competitor?: boolean;
  sendMail?: Send;
  readInbox?: ReadInbox;
  runJobs?: boolean;
}) {
  const dir = options?.dataDir ?? tempDir();
  const origin = options?.origin ?? 'https://stages.example.com';
  const host = origin ? new URL(origin).host : undefined;
  const messages: Parameters<Send>[1][] = [];
  const instance = createApp({
    dataDir: dir,
    origin,
    runJobs: options?.runJobs ?? false,
    haltPollMs: 20,
    stopGraceMs: 2000,
    generate: options?.generate ?? makeQualifyAi('QUALIFIED'),
    fetchWebsite: options?.competitor
      ? async (url) => ({ url, content: 'We manufacture bearings as our primary product.', truncated: false })
      : fetchPumpSite,
    readInbox: options?.readInbox,
    sendMail:
      options?.sendMail ??
      (async (_config, message) => {
        message.beforeSend?.();
        messages.push(message);
      }),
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
      country: 'Germany',
      city: 'Munich',
      industry: 'Industrial Pumps',
      employee_count: '150',
      ...extra,
    });
    assert.equal(res.status, 201, res.text);
    checkedCompany(instance.db, projectId, res.body.id);
    instance.db.prepare('UPDATE leads SET score=85 WHERE project_id=? AND id=?').run(projectId,res.body.id);
    return res.body as Lead;
  }

  /** Directly insert a stage event in tests when setting up starting states like WON / REPLIED / LATER. */
  function seedStage(projectId: number, leadId: number, to: Stage, from = 'NEW') {
    instance.db
      .prepare(
        `INSERT INTO lead_status_events
          (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason)
         VALUES (?,?,?,?,NULL,'IMT',?,'system','')`,
      )
      .run(projectId, leadId, from, to, new Date().toISOString());
  }

  return {
    dir,
    host,
    messages,
    instance,
    app: instance.app,
    db: instance.db,
    adminId,
    admin,
    adminAgent,
    adminCsrf: setup.body.csrf_token as string,
    createUser,
    loginAs,
    createPublishedProject,
    configureMailbox,
    addLead,
    seedStage,
    dispose: (keep = false) => {
      if (instance.db.open) instance.db.close();
      if (!keep) fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function installLegacyEventTable(raw: DB) {
  raw.exec(`
    DROP TABLE lead_status_events;
    CREATE TABLE lead_status_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      from_status TEXT NOT NULL, to_status TEXT NOT NULL,
      created_by_id INTEGER NOT NULL REFERENCES accounts(id),
      created_by TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX lead_status_events_lead ON lead_status_events(project_id, lead_id, id DESC);
  `);
}

/**
 * Seeds a pre-migration database with all 21 cases required by Tests 2 and 3.
 * Removes `meta.imt_stages_v1` so the database is in pre-migration state.
 */
function buildMigrationFixture(dir: string, legacyEvents = false) {
  const { db } = openDatabase(dir);
  if (legacyEvents) installLegacyEventTable(db);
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

  interface CaseSpec {
    key: string;
    pipeline?: string;
    outreach?: string;
    status?: string;
    assigned?: boolean;
    archived?: boolean;
    expectedStage: Stage;
    expectedRule: string;
    expectedReason: string;
    expectedFrom: string;
  }

  const cases: CaseSpec[] = [
    { key: 'pipe-won', pipeline: 'WON', expectedStage: 'WON', expectedRule: 'R1', expectedReason: '', expectedFrom: 'WON' },
    { key: 'pipe-lost', pipeline: 'LOST', expectedStage: 'LOST', expectedRule: 'R2', expectedReason: '', expectedFrom: 'LOST' },
    { key: 'pipe-not-interested', pipeline: 'NOT_INTERESTED', expectedStage: 'LOST', expectedRule: 'R3', expectedReason: 'Not interested', expectedFrom: 'NOT_INTERESTED' },
    { key: 'pipe-proposal-sent', pipeline: 'PROPOSAL_SENT', expectedStage: 'PROPOSAL', expectedRule: 'R4', expectedReason: '', expectedFrom: 'PROPOSAL_SENT' },
    { key: 'pipe-meeting-booked', pipeline: 'MEETING_BOOKED', expectedStage: 'CALL_BOOKED', expectedRule: 'R5', expectedReason: '', expectedFrom: 'MEETING_BOOKED' },
    { key: 'pipe-interested', pipeline: 'INTERESTED', expectedStage: 'REPLIED', expectedRule: 'R6', expectedReason: 'Given to Sales before IMT v2', expectedFrom: 'INTERESTED' },
    { key: 'outreach-interested', outreach: 'INTERESTED', expectedStage: 'REPLIED', expectedRule: 'R6', expectedReason: 'Given to Sales before IMT v2', expectedFrom: 'NEW' },
    { key: 'outreach-converted', outreach: 'CONVERTED', expectedStage: 'REPLIED', expectedRule: 'R7', expectedReason: 'Given to Sales before IMT v2', expectedFrom: 'NEW' },
    { key: 'outreach-replied', outreach: 'REPLIED', expectedStage: 'REPLIED', expectedRule: 'R8', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'pipe-contacted', pipeline: 'CONTACTED', expectedStage: 'CONTACTED', expectedRule: 'R9', expectedReason: '', expectedFrom: 'CONTACTED' },
    { key: 'outreach-contacted', outreach: 'CONTACTED', expectedStage: 'CONTACTED', expectedRule: 'R9', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'outreach-bounced', outreach: 'BOUNCED', expectedStage: 'CONTACTED', expectedRule: 'R9', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'status-not-a-target', status: 'NOT_A_TARGET', expectedStage: 'NOT_A_FIT', expectedRule: 'R10', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'status-disqualified', status: 'DISQUALIFIED', expectedStage: 'NOT_A_FIT', expectedRule: 'R10', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'qualified-not-sent', status: 'QUALIFIED', expectedStage: 'QUALIFIED', expectedRule: 'R11', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'qualified-outreach-contacted', status: 'QUALIFIED', outreach: 'CONTACTED', expectedStage: 'CONTACTED', expectedRule: 'R9', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'needs-review-assigned', status: 'NEEDS_REVIEW', assigned: true, expectedStage: 'ASSIGNED', expectedRule: 'R12', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'unreviewed-assigned', status: 'UNREVIEWED', assigned: true, expectedStage: 'ASSIGNED', expectedRule: 'R12', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'unreviewed-unassigned', status: 'UNREVIEWED', expectedStage: 'NEW', expectedRule: 'R13', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'archived-qualified', status: 'QUALIFIED', archived: true, expectedStage: 'QUALIFIED', expectedRule: 'R11', expectedReason: '', expectedFrom: 'NEW' },
    { key: 'not-a-target-pipe-contacted', status: 'NOT_A_TARGET', pipeline: 'CONTACTED', expectedStage: 'CONTACTED', expectedRule: 'R9', expectedReason: '', expectedFrom: 'CONTACTED' },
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

  // Simulate pre-1.2 database where imt_stages_v1 has not run yet.
  db.prepare("DELETE FROM meta WHERE key='imt_stages_v1'").run();
  return { db, adminId, projectId, cases, leadIds };
}

// ---------------------------------------------------------------------------
// Schema (Test 1)
// ---------------------------------------------------------------------------

test('1. old-shape lead_status_events (created_by_id NOT NULL) is rebuilt cleanly, preserving rows and index; second boot does nothing', () => {
  const dir = tempDir();
  try {
    const first = openDatabase(dir);
    const at = '2026-05-01T10:00:00.000Z';
    const adminId = Number(
      first.db
        .prepare(
          "INSERT INTO accounts (username,name,password_hash,role,active,created_at) VALUES ('s-admin','Schema Admin','scrypt:v1:aa:bb','admin',1,?)",
        )
        .run(at).lastInsertRowid,
    );
    const projectId = Number(
      first.db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Schema Project', at, at).lastInsertRowid,
    );
    const leadId = Number(
      first.db
        .prepare('INSERT INTO leads (project_id,name,name_key,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(projectId, 'Old Shape Co', 'oldshapeco', at, at).lastInsertRowid,
    );
    first.db.close();

    // Put lead_status_events back to the pre-1.2 shape with created_by_id NOT NULL and 3 rows.
    const raw = new Database(path.join(dir, 'innovista.db'));
    installLegacyEventTable(raw);
    const ins = raw.prepare(
      'INSERT INTO lead_status_events (id,project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    ins.run(10, projectId, leadId, 'NEW', 'CONTACTED', adminId, 'Schema Admin', '2026-05-01T10:01:00.000Z');
    ins.run(11, projectId, leadId, 'CONTACTED', 'INTERESTED', adminId, 'Schema Admin', '2026-05-01T10:02:00.000Z');
    ins.run(12, projectId, leadId, 'INTERESTED', 'WON', adminId, 'Schema Admin', '2026-05-01T10:03:00.000Z');
    // Confirm old shape rejects NULL created_by_id.
    assert.throws(
      () => ins.run(13, projectId, leadId, 'WON', 'LOST', null, 'IMT', '2026-05-01T10:04:00.000Z'),
      /NOT NULL/i,
    );
    raw.close();

    // Reopen through openDatabase: table is rebuilt after a snapshot.
    const reopened = openDatabase(dir);
    try {
      const cols = reopened.db
        .prepare("SELECT name, \"notnull\" FROM pragma_table_info('lead_status_events')")
        .all() as Array<{ name: string; notnull: number }>;
      const createdById = cols.find((c) => c.name === 'created_by_id');
      assert.ok(createdById);
      assert.equal(createdById.notnull, 0, 'created_by_id should be nullable after rebuild');
      assert.ok(cols.some((c) => c.name === 'cause'));
      assert.ok(cols.some((c) => c.name === 'reason'));

      const rows = reopened.db
        .prepare('SELECT id,project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason FROM lead_status_events ORDER BY id')
        .all();
      assert.deepEqual(rows, [
        { id: 10, project_id: projectId, lead_id: leadId, from_status: 'NEW', to_status: 'CONTACTED', created_by_id: adminId, created_by: 'Schema Admin', created_at: '2026-05-01T10:01:00.000Z', cause: 'person', reason: '' },
        { id: 11, project_id: projectId, lead_id: leadId, from_status: 'CONTACTED', to_status: 'INTERESTED', created_by_id: adminId, created_by: 'Schema Admin', created_at: '2026-05-01T10:02:00.000Z', cause: 'person', reason: '' },
        { id: 12, project_id: projectId, lead_id: leadId, from_status: 'INTERESTED', to_status: 'WON', created_by_id: adminId, created_by: 'Schema Admin', created_at: '2026-05-01T10:03:00.000Z', cause: 'person', reason: '' },
      ]);

      // NULL created_by_id now works.
      assert.doesNotThrow(() => {
        reopened.db
          .prepare(
            "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,?,?,NULL,'IMT',?,'system','')",
          )
          .run(projectId, leadId, 'WON', 'PROPOSAL', '2026-05-01T10:05:00.000Z');
      });

      const idx = reopened.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='lead_status_events_lead'")
        .get();
      assert.ok(idx, 'lead_status_events_lead index must survive rebuild');
      assert.deepEqual(reopened.db.pragma('foreign_key_check'), []);
    } finally {
      reopened.db.close();
    }

    const backupsAfterFirst = fs.existsSync(path.join(dir, 'backups'))
      ? fs.readdirSync(path.join(dir, 'backups'))
      : [];
    assert.ok(backupsAfterFirst.length >= 1, 'Safety snapshot must be taken before rebuild');

    // Second boot does nothing (no rebuild, no second snapshot).
    const second = openDatabase(dir);
    try {
      const backupsAfterSecond = fs.readdirSync(path.join(dir, 'backups'));
      assert.deepEqual(backupsAfterSecond, backupsAfterFirst);
      const count = (second.db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }).n;
      assert.equal(count, 4);
    } finally {
      second.db.close();
    }
  } finally {
    cleanup(dir);
  }
});

// ---------------------------------------------------------------------------
// Migration (Tests 2-9)
// ---------------------------------------------------------------------------

test('2. planStageMigration returns the exact stage, rule and reason for all 21 cases and exact counts', () => {
  const dir = tempDir();
  const { db, cases, leadIds } = buildMigrationFixture(dir);
  try {
    const plan = planStageMigration(db);
    assert.equal(plan.length, cases.length);
    for (const c of cases) {
      const leadId = leadIds.get(c.key)!;
      const entry = plan.find((row) => row.leadId === leadId);
      assert.ok(entry, `Missing plan entry for ${c.key}`);
      assert.equal(entry.from, c.expectedFrom, `${c.key} from`);
      assert.equal(entry.to, c.expectedStage, `${c.key} to`);
      assert.equal(entry.rule, c.expectedRule, `${c.key} rule`);
      assert.equal(entry.reason, c.expectedReason, `${c.key} reason`);
    }

    const byRule = new Map<string, number>();
    for (const row of plan) byRule.set(row.rule, (byRule.get(row.rule) ?? 0) + 1);
    assert.deepEqual(Object.fromEntries([...byRule.entries()].sort()), {
      R1: 1,
      R10: 2,
      R11: 2,
      R12: 2,
      R13: 1,
      R2: 1,
      R3: 1,
      R4: 1,
      R5: 1,
      R6: 2,
      R7: 1,
      R8: 1,
      R9: 5,
    });
  } finally {
    cleanup(dir, db);
  }
});

test('3. applyStageMigration writes one row per changed lead, leaves earlier history and leads byte-identical', () => {
  const dir = tempDir();
  const { db, cases, leadIds } = buildMigrationFixture(dir);
  try {
    const historyBefore = db.prepare('SELECT * FROM lead_status_events ORDER BY id').all();
    const leadsBefore = db.prepare('SELECT * FROM leads ORDER BY id').all();

    const plan = planStageMigration(db);
    const counts = applyStageMigration(db, plan);

    // Unchanged rows: WON, LOST, pipe-contacted, unreviewed-unassigned, not-a-target-pipe-contacted (5 rows).
    const expectedWritten = cases.filter((c) => c.expectedFrom !== c.expectedStage).length;
    assert.equal(expectedWritten, 16);
    assert.equal(counts.total, cases.length);
    assert.equal(counts.written, expectedWritten);

    // Earlier history rows are byte-identical.
    const earlierAfter = db
      .prepare('SELECT * FROM lead_status_events WHERE id <= ? ORDER BY id')
      .all((historyBefore[historyBefore.length - 1] as { id: number }).id);
    assert.deepEqual(earlierAfter, historyBefore);

    // Leads table is byte-identical.
    const leadsAfter = db.prepare('SELECT * FROM leads ORDER BY id').all();
    assert.deepEqual(leadsAfter, leadsBefore);

    // Migration rows match expectations.
    const migRows = db
      .prepare("SELECT * FROM lead_status_events WHERE cause='migration' ORDER BY id")
      .all() as Array<{
      lead_id: number;
      from_status: string;
      to_status: string;
      created_by_id: number | null;
      created_by: string;
      cause: string;
      reason: string;
    }>;
    assert.equal(migRows.length, expectedWritten);
    for (const row of migRows) {
      assert.equal(row.created_by_id, null);
      assert.equal(row.created_by, 'IMT migration');
      assert.equal(row.cause, 'migration');
      assert.notEqual(row.from_status, row.to_status);
    }

    // Specific reasons for R3, R6, R7.
    const rowFor = (key: string) => migRows.find((r) => r.lead_id === leadIds.get(key));
    assert.equal(rowFor('pipe-not-interested')?.to_status, 'LOST');
    assert.equal(rowFor('pipe-not-interested')?.reason, 'Not interested');
    assert.equal(rowFor('pipe-interested')?.to_status, 'REPLIED');
    assert.equal(rowFor('pipe-interested')?.reason, 'Given to Sales before IMT v2');
    assert.equal(rowFor('outreach-interested')?.to_status, 'REPLIED');
    assert.equal(rowFor('outreach-interested')?.reason, 'Given to Sales before IMT v2');
    assert.equal(rowFor('outreach-converted')?.to_status, 'REPLIED');
    assert.equal(rowFor('outreach-converted')?.reason, 'Given to Sales before IMT v2');

    // Unchanged leads got no migration row.
    for (const key of ['pipe-won', 'pipe-lost', 'pipe-contacted', 'unreviewed-unassigned', 'not-a-target-pipe-contacted']) {
      assert.equal(rowFor(key), undefined, `${key} should not get a migration row`);
    }

    // Meta key set with JSON counts.
    const meta = db.prepare("SELECT value FROM meta WHERE key='imt_stages_v1'").get() as { value: string } | undefined;
    assert.ok(meta);
    assert.equal(JSON.parse(meta.value).written, expectedWritten);
  } finally {
    cleanup(dir, db);
  }
});

test('4. applyStageMigration rolls back completely if the 5th insert throws; no rows written, meta key not set', () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir);
  try {
    const countBefore = (db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }).n;
    db.exec(`
      CREATE TEMP TRIGGER fail_fifth_migration_row BEFORE INSERT ON lead_status_events
      WHEN NEW.cause = 'migration'
        AND (SELECT COUNT(*) FROM lead_status_events WHERE cause='migration') = 4
      BEGIN
        SELECT RAISE(ABORT, 'Injected failure on 5th row');
      END;
    `);
    const plan = planStageMigration(db);
    assert.throws(() => applyStageMigration(db, plan), /Injected failure on 5th row/);

    const countAfter = (db.prepare('SELECT COUNT(*) n FROM lead_status_events').get() as { n: number }).n;
    assert.equal(countAfter, countBefore);
    assert.equal(db.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get(), undefined);
  } finally {
    cleanup(dir, db);
  }
});

// The build context leaves out the Compose files; this repository check runs outside it.
const composePresent = ['prod', 'sandbox'].every((env) => fs.existsSync('docker-compose.' + env + '.yml'));
test('Compose forwards an opt-in stage migration in production and sandbox', {
  skip: !composePresent && 'Compose files are not in the build context',
}, () => {
  for (const env of ['prod', 'sandbox']) {
    const compose = fs.readFileSync('docker-compose.' + env + '.yml', 'utf8');
    assert.match(compose, /^      IMT_STAGE_MIGRATION: \$\{IMT_STAGE_MIGRATION:-\}$/m);
  }
});

test('refusal leaves a pre-upgrade file copy byte-for-byte unchanged', () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir, true);
  const copy = tempDir();
  try {
    db.exec("DROP TABLE assistant_turn_metrics; DELETE FROM meta WHERE key='came_to_us_v1'");
    db.close();
    const file = path.join(copy, 'innovista.db');
    fs.copyFileSync(path.join(dir, 'innovista.db'), file);
    const key = '.innovista-encryption-key';
    if (fs.existsSync(path.join(dir, key)))
      fs.copyFileSync(path.join(dir, key), path.join(copy, key));
    const original = fs.readFileSync(file);
    assert.throws(() => openDatabase(copy), /stage migration has not run/);
    assert.ok(original.equals(fs.readFileSync(file)));
    const check = new Database(file, { readonly: true });
    try {
      assert.equal(
        check.prepare("SELECT 1 FROM sqlite_schema WHERE name='assistant_turn_metrics'").get(),
        undefined,
      );
      assert.equal(check.prepare("SELECT 1 FROM meta WHERE key='came_to_us_v1'").get(), undefined);
    } finally {
      check.close();
    }
  } finally {
    cleanup(copy);
    cleanup(dir);
  }
});

test('5. boot with leads and no IMT_STAGE_MIGRATION throws the required message and writes nothing', () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir);
  const eventsBefore = db.prepare('SELECT * FROM lead_status_events ORDER BY id').all();
  db.close();
  delete process.env.IMT_STAGE_MIGRATION;

  try {
    assert.throws(
      () => createApp({ dataDir: dir, generate: noAi }),
      /The stage migration has not run\. Run `npm run stages:dry-run` and review the counts, then start once with IMT_STAGE_MIGRATION=apply\./,
    );

    const check = new Database(path.join(dir, 'innovista.db'), { readonly: true });
    try {
      assert.deepEqual(check.prepare('SELECT * FROM lead_status_events ORDER BY id').all(), eventsBefore);
      assert.equal(check.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get(), undefined);
    } finally {
      check.close();
    }
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
  } finally {
    cleanup(dir);
  }
});

test('6. boot with IMT_STAGE_MIGRATION=apply writes a readable snapshot, applies once, and second boot is a no-op', () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir);
  db.close();

  process.env.IMT_STAGE_MIGRATION = 'apply';
  try {
    const first = createApp({ dataDir: dir, generate: noAi });
    try {
      const backups = fs
        .readdirSync(path.join(dir, 'backups'))
        .filter((f) => /^before-stage-migration-.*\.db$/.test(f));
      assert.equal(backups.length, 1, `Expected 1 migration snapshot, found ${backups.join(', ')}`);
      const snap = new Database(path.join(dir, 'backups', backups[0]), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        assert.equal(snap.pragma('quick_check', { simple: true }), 'ok');
        assert.equal(snap.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get(), undefined);
      } finally {
        snap.close();
      }
      assert.ok(first.db.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get());
    } finally {
      first.db.close();
    }

    const snapsAfterFirst = fs.readdirSync(path.join(dir, 'backups'));
    const second = createApp({ dataDir: dir, generate: noAi });
    try {
      assert.deepEqual(fs.readdirSync(path.join(dir, 'backups')), snapsAfterFirst);
    } finally {
      second.db.close();
    }
  } finally {
    delete process.env.IMT_STAGE_MIGRATION;
    cleanup(dir);
  }
});

test('7. snapshot failure during IMT_STAGE_MIGRATION=apply stops boot and applies nothing', () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir);
  db.close();

  // Block <dataDir>/backups by placing a regular file there.
  fs.writeFileSync(path.join(dir, 'backups'), 'not-a-directory');
  process.env.IMT_STAGE_MIGRATION = 'apply';
  try {
    assert.throws(() => createApp({ dataDir: dir, generate: noAi }));
    const verify = new Database(path.join(dir, 'innovista.db'), { readonly: true });
    try {
      assert.equal(verify.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get(), undefined);
      const migCount = (
        verify.prepare("SELECT COUNT(*) n FROM lead_status_events WHERE cause='migration'").get() as { n: number }
      ).n;
      assert.equal(migCount, 0);
    } finally {
      verify.close();
    }
  } finally {
    delete process.env.IMT_STAGE_MIGRATION;
    cleanup(dir);
  }
});

test('8. fresh install (no leads) sets meta.imt_stages_v1 with zero counts, no snapshot, no env needed', () => {
  const dir = tempDir();
  delete process.env.IMT_STAGE_MIGRATION;
  const { db } = createApp({ dataDir: dir, generate: noAi });
  try {
    const meta = db.prepare("SELECT value FROM meta WHERE key='imt_stages_v1'").get() as { value: string } | undefined;
    assert.ok(meta, 'meta.imt_stages_v1 should be set on fresh install');
    const parsed = JSON.parse(meta.value) as { total: number; written: number };
    assert.equal(parsed.total, 0);
    assert.equal(parsed.written, 0);
    assert.equal(fs.existsSync(path.join(dir, 'backups')), false);
  } finally {
    cleanup(dir, db);
  }
});

test('9. stages:dry-run prints per-rule counts and leaves the database file completely unchanged', async () => {
  const dir = tempDir();
  const { db } = buildMigrationFixture(dir);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  const dbFile = path.join(dir, 'innovista.db');
  // Remove any leftover wal/shm so size and bytes are exact.
  for (const suffix of ['-wal', '-shm']) fs.rmSync(dbFile + suffix, { force: true });

  const sizeBefore = fs.statSync(dbFile).size;
  const hashBefore = crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex');
  const roBefore = new Database(dbFile, { readonly: true, fileMustExist: true });
  const metaBefore = (roBefore.prepare('SELECT COUNT(*) n FROM meta').get() as { n: number }).n;
  roBefore.close();

  try {
    const { stdout } = await execute(
      process.execPath,
      ['--import', 'tsx', 'scripts/stage-migration.ts', dbFile],
      { env: { ...process.env } },
    );
    assert.match(stdout, /R1\b/);
    assert.match(stdout, /R3\b/);
    assert.match(stdout, /R6\b/);
    assert.match(stdout, /R9\b/);
    assert.match(stdout, /R13\b/);
    assert.match(stdout, /Migration Project/);
    assert.match(stdout, /21/);
    assert.match(stdout, /16/);

    assert.equal(fs.statSync(dbFile).size, sizeBefore);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(dbFile)).digest('hex'), hashBefore);
    const roAfter = new Database(dbFile, { readonly: true, fileMustExist: true });
    try {
      const metaAfter = (roAfter.prepare('SELECT COUNT(*) n FROM meta').get() as { n: number }).n;
      assert.equal(metaAfter, metaBefore);
    } finally {
      roAfter.close();
    }
  } finally {
    cleanup(dir);
  }
});

test('9b. two-project rehearsal reconciles legacy CLI forecast with boot, snapshots and restart', async () => {
  const dir = tempDir();
  const file = path.join(dir, 'innovista.db');
  const backupDir = path.join(dir, 'backups');
  const { db, projectId, leadIds, cases } = buildMigrationFixture(dir, true);
  const history = (conn: DB) =>
    conn
      .prepare(
        'SELECT id,project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at FROM lead_status_events ORDER BY id',
      )
      .all();
  const facts = (conn: DB) =>
    conn
      .prepare(
        'SELECT project_id,id,status,score,revision,assigned_to,outreach_status,archived_at FROM leads ORDER BY project_id,id',
      )
      .all();
  const fingerprint = () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  let connection = db;
  try {
    const at = '2026-06-02T10:00:00.000Z';
    const other = Number(
      db
        .prepare('INSERT INTO projects (name,created_at,updated_at) VALUES (?,?,?)')
        .run('Second Project', at, at).lastInsertRowid,
    );
    const add = db.prepare(
      'INSERT INTO leads (project_id,name,name_key,outreach_status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
    );
    const sent = Number(add.run(other, 'Sent Co', 'sent', 'CONTACTED', at, at).lastInsertRowid);
    const converted = Number(
      add.run(other, 'Converted Co', 'converted', 'CONVERTED', at, at).lastInsertRowid,
    );
    const fresh = Number(add.run(other, 'Fresh Co', 'fresh', 'NOT_CONTACTED', at, at).lastInsertRowid);
    for (const stamp of ['2026-06-03T10:00:00.000Z', at]) {
      db.prepare(
        "INSERT INTO email_messages (project_id,lead_id,to_email,subject,body,status,error,created_by,created_at) VALUES (?,?,'test@sample.example','Subject','Body','SENT','','QA',?)",
      ).run(other, sent, stamp);
    }
    const before = history(db);
    assert.equal(before.length, 8);
    const original = facts(db);
    db.close();
    const digest = fingerprint();
    const { stdout } = await execute(process.execPath, [
      '--import',
      'tsx',
      'scripts/stage-migration.ts',
      file,
    ]);
    assert.equal(fingerprint(), digest);
    assert.match(stdout, /Total leads: 24, rows to write: 18, unchanged: 6/);
    assert.match(stdout, /Legacy Sales hand-offs to create \(BEFORE_V2\): 4/);
    assert.match(stdout, /Brand adoption totals: fixed=1, default_not_fixed=15, untouched=8/);
    assert.match(
      stdout,
      /Migration Project \[mailbox: .*?\]: fixed=0, default_not_fixed=14, untouched=7/,
    );
    assert.match(stdout, /Second Project \[mailbox: .*?\]: fixed=1, default_not_fixed=1, untouched=1/);

    assert.throws(() => openDatabase(dir), /The stage migration has not run/);
    assert.equal(fs.existsSync(backupDir), false);
    process.env.IMT_STAGE_MIGRATION = 'apply';
    connection = openDatabase(dir).db;
    delete process.env.IMT_STAGE_MIGRATION;
    const snapshots = fs.readdirSync(backupDir).sort();
    for (const kind of ['schema', 'migration']) {
      const files = snapshots.filter((name) => name.startsWith('before-stage-' + kind + '-'));
      assert.equal(files.length, 1);
      const snap = new Database(path.join(backupDir, files[0]), { readonly: true, fileMustExist: true });
      try {
        assert.equal(snap.pragma('quick_check', { simple: true }), 'ok');
        assert.deepEqual(snap.pragma('foreign_key_check'), []);
        assert.deepEqual(history(snap), before);
        assert.deepEqual(facts(snap), original);
        assert.equal(snap.prepare("SELECT 1 FROM meta WHERE key='imt_stages_v1'").get(), undefined);
      } finally {
        snap.close();
      }
    }
    const projectReports = stdout
      .split('By project:')[1]
      .split('Total leads:')[0]
      .split(/Project #/)
      .slice(1);
    assert.equal(projectReports.length, 2);
    for (const report of projectReports) {
      const id = Number.parseInt(report, 10);
      const totals: Record<string, number> = {};
      const rows = connection.prepare('SELECT id FROM leads WHERE project_id=?').all(id) as Array<{
        id: number;
      }>;
      for (const lead of rows) {
        const stage = currentStage(connection, id, lead.id);
        totals[stage] = (totals[stage] ?? 0) + 1;
      }
      const preview = [...report.matchAll(/^  ([A-Z_]+) +(\d+)\s*$/gm)].map(([, stage, n]) => [
        stage,
        Number(n),
      ]);
      assert.deepEqual(Object.fromEntries(preview), totals);
    }
    const marker = (key: string) =>
      JSON.parse(
        (connection.prepare('SELECT value FROM meta WHERE key=?').get(key) as { value: string }).value,
      );
    const applied = marker('imt_stages_v1');
    assert.equal(applied.total, 24);
    assert.equal(applied.written, 18);
    assert.equal(applied.handoffs, 4);
    const rules = [...stdout.matchAll(/^(R\d+)\s+\w+\s+(\d+)\s*$/gm)];
    assert.equal(rules.length, 13);
    for (const [, rule, count] of rules) {
      assert.equal(applied.by_rule[rule], Number(count), rule);
    }
    assert.deepEqual(marker('brand_adoption_v1'), { fixed: 1, default_not_fixed: 15, untouched: 8 });
    for (const c of cases) {
      assert.equal(currentStage(connection, projectId, leadIds.get(c.key)!), c.expectedStage, c.key);
    }
    assert.equal(currentStage(connection, other, sent), 'CONTACTED');
    assert.equal(currentStage(connection, other, converted), 'REPLIED');
    assert.equal(currentStage(connection, other, fresh), 'NEW');
    assert.deepEqual(
      connection
        .prepare(
          'SELECT project_id,id AS lead_id,brand_fixed_at FROM leads WHERE brand_fixed_at IS NOT NULL',
        )
        .all(),
      [{ project_id: other, lead_id: sent, brand_fixed_at: at }],
    );
    assert.deepEqual(
      connection
        .prepare(
          'SELECT project_id, count(brand_id) AS branded FROM leads GROUP BY project_id ORDER BY project_id',
        )
        .all(),
      [
        { project_id: projectId, branded: 14 },
        { project_id: other, branded: 2 },
      ],
    );
    const handoffs = () =>
      connection
        .prepare(
          "SELECT project_id,lead_id FROM sales_handoffs WHERE source='BEFORE_V2' ORDER BY project_id,lead_id",
        )
        .all();
    assert.deepEqual(handoffs(), [
      ...['pipe-interested', 'outreach-interested', 'outreach-converted'].map((key) => ({
        project_id: projectId,
        lead_id: leadIds.get(key),
      })),
      { project_id: other, lead_id: converted },
    ]);
    const after = history(connection);
    assert.deepEqual(after.slice(0, before.length), before);
    assert.equal(after.length, before.length + applied.written);
    assert.deepEqual(facts(connection), original);
    const adopted = handoffs();
    connection.close();
    connection = openDatabase(dir).db;
    assert.deepEqual(history(connection), after);
    assert.deepEqual(facts(connection), original);
    assert.deepEqual(handoffs(), adopted);
    assert.deepEqual(marker('imt_stages_v1'), applied);
    assert.deepEqual(fs.readdirSync(backupDir).sort(), snapshots);
    assert.equal(connection.pragma('quick_check', { simple: true }), 'ok');
    assert.deepEqual(connection.pragma('foreign_key_check'), []);
  } finally {
    delete process.env.IMT_STAGE_MIGRATION;
    cleanup(dir, connection);
  }
});

// ---------------------------------------------------------------------------
// Automatic moves & Person-only Qualified / Not a fit (Tests 10-17)
// ---------------------------------------------------------------------------

test('10. assign moves stage to ASSIGNED (cause=system); import with assign_to moves each new lead to ASSIGNED', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Assign Stages');
    const bda = await f.createUser('assign-bda', 'Assign BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Single Assign Co');
    assert.equal(currentStage(f.db, project.id, lead.id), 'NEW');

    const res = await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, {
      account_id: bda.id,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(currentStage(f.db, project.id, lead.id), 'ASSIGNED');
    const ev = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lead.id);
    assert.deepEqual(ev, {
      from_status: 'NEW',
      to_status: 'ASSIGNED',
      created_by_id: null,
      created_by: 'IMT',
      cause: 'system',
    });

    // Import with assign_to sets ASSIGNED for each new lead.
    const csv = Buffer.from(
      'Company Name,Website\nImport One GmbH,https://imp1.example\nImport Two GmbH,https://imp2.example\n',
    );
    const imp = await f.adminAgent
      .post(`/api/projects/${project.id}/leads/import`)
      .set('Host', f.host!)
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', f.adminCsrf)
      .field('assign_to', String(bda.id))
      .attach('file', csv, 'leads.csv');
    assert.equal(imp.status, 200, imp.text);
    assert.equal(imp.body.created_ids.length, 2);
    for (const id of imp.body.created_ids as number[]) {
      assert.equal(currentStage(f.db, project.id, id), 'ASSIGNED');
      const row = f.db
        .prepare('SELECT cause,created_by_id,created_by FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
        .get(id);
      assert.deepEqual(row, { cause: 'system', created_by_id: null, created_by: 'IMT' });
    }
  } finally {
    f.dispose();
  }
});

test('11. AI runs (QUALIFIED or NOT_A_TARGET) and qualification jobs never move the stage', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('AI No Stage Move');
    const bda = await f.createUser('ai-bda', 'AI BDA', 'researcher', bdaPassword, [project.id]);
    const leadNew = await f.addLead(project.id, 'AI New Co');
    const leadAssigned = await f.addLead(project.id, 'AI Assigned Co');
    await f.admin('put', `/projects/${project.id}/leads/${leadAssigned.id}/assignment`, { account_id: bda.id });

    const q1 = await bda.call('post', `/projects/${project.id}/leads/${leadNew.id}/qualify`, {});
    assert.equal(q1.status, 200, q1.text);
    assert.equal(q1.body.result.decision, 'QUALIFIED');
    assert.equal(currentStage(f.db, project.id, leadNew.id), 'NEW');

    const q2 = await bda.call('post', `/projects/${project.id}/leads/${leadAssigned.id}/qualify`, {});
    assert.equal(q2.status, 200, q2.text);
    assert.equal(q2.body.result.decision, 'QUALIFIED');
    assert.equal(currentStage(f.db, project.id, leadAssigned.id), 'ASSIGNED');
  } finally {
    f.dispose();
  }

  const fNot = await createFixture({ generate: makeQualifyAi('NOT_A_TARGET'), competitor: true });
  try {
    const project = await fNot.createPublishedProject('AI Not Target');
    const bda = await fNot.createUser('ai-not-bda', 'AI Not BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await fNot.addLead(project.id, 'Not Target Co');
    await fNot.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });

    const q = await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {});
    assert.equal(q.status, 200, q.text);
    assert.equal(q.body.result.decision, 'NOT_A_TARGET');
    assert.equal(currentStage(fNot.db, project.id, lead.id), 'ASSIGNED');
  } finally {
    fNot.dispose();
  }
});

test('11a. BDA review or by-hand decision setting QUALIFIED moves stage to QUALIFIED with cause=person and team activity counts it', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Person Qualify');
    const bda = await f.createUser('qual-bda', 'Qual BDA', 'researcher', bdaPassword, [project.id]);
    const lReview = await f.addLead(project.id, 'Reviewed Co');
    const lDecision = await f.addLead(project.id, 'Decided Co');
    await f.admin('put', `/projects/${project.id}/leads/${lReview.id}/assignment`, { account_id: bda.id });
    await f.admin('put', `/projects/${project.id}/leads/${lDecision.id}/assignment`, { account_id: bda.id });

    const r1 = await bda.call('post', `/projects/${project.id}/leads/${lReview.id}/qualify`, {});
    assert.equal(r1.status, 200, r1.text);
    const r2 = await bda.call('post', `/projects/${project.id}/leads/${lDecision.id}/qualify`, {});
    assert.equal(r2.status, 200, r2.text);

    // Still ASSIGNED before the person decides.
    assert.equal(currentStage(f.db, project.id, lReview.id), 'ASSIGNED');
    assert.equal(currentStage(f.db, project.id, lDecision.id), 'ASSIGNED');

    // 1. Review route setting QUALIFIED.
    const rev = await bda.call('post', `/projects/${project.id}/leads/${lReview.id}/review`, {
      run_id: r1.body.run_id,
      decision: 'QUALIFIED',
      notes: 'Confirmed strong pump manufacturing fit.',
    });
    assert.equal(rev.status, 200, rev.text);
    assert.equal(currentStage(f.db, project.id, lReview.id), 'QUALIFIED');
    const revEv = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lReview.id);
    assert.deepEqual(revEv, {
      from_status: 'ASSIGNED',
      to_status: 'QUALIFIED',
      created_by_id: bda.id,
      created_by: 'Qual BDA',
      cause: 'person',
    });

    // 2. By-hand decision route setting QUALIFIED.
    const dec = await bda.call('post', `/projects/${project.id}/leads/decision`, {
      ids: [lDecision.id],
      decision: 'QUALIFIED',
    });
    assert.equal(dec.status, 200, dec.text);
    assert.equal(currentStage(f.db, project.id, lDecision.id), 'QUALIFIED');
    const decEv = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lDecision.id);
    assert.deepEqual(decEv, {
      from_status: 'ASSIGNED',
      to_status: 'QUALIFIED',
      created_by_id: bda.id,
      created_by: 'Qual BDA',
      cause: 'person',
    });

    // Team activity counts the 2 person moves for the BDA, and none of the system ASSIGNED moves.
    const act = await f.admin('get', `/admin/team-activity?project_id=${project.id}`);
    assert.equal(act.status, 200, act.text);
    const bdaRow = (act.body as TeamActivityRow[]).find((r) => r.account_id === bda.id);
    assert.ok(bdaRow);
    assert.equal(bdaRow.status_changes, 2);
  } finally {
    f.dispose();
  }
});

test('11e. no AI or job path can qualify: source scan + qualification job behaviour check', async () => {
  const root = process.cwd();
  const scanFiles = [
    'server/qualification-jobs.ts',
    'server/quick-decision.ts',
    'server/lead-research.ts',
    'server/import-screen.ts',
    'server/discovery.ts',
    'server/ai.ts',
    'server/jev.ts',
  ];
  for (const rel of scanFiles) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!/\bmarkQualified\b/.test(src), `${rel} must not reference markQualified`);
    assert.ok(
      !/\bmoveStage\b[^;]*['"]QUALIFIED['"]/.test(src),
      `${rel} must not call moveStage to QUALIFIED`,
    );
  }
  const appSrc = fs.readFileSync(path.join(root, 'server/app.ts'), 'utf8');
  const start = appSrc.indexOf('async function qualifyLead(');
  assert.ok(start > 0, 'Expected qualifyLead in server/app.ts');
  const end = appSrc.indexOf("app.post('/api/projects/:projectId/leads/:leadId/qualify'", start);
  assert.ok(end > start, 'Expected qualify route after qualifyLead');
  const qualifyBody = appSrc.slice(start, end);
  assert.ok(!/\bmarkQualified\b/.test(qualifyBody), 'qualifyLead must not reference markQualified');
  assert.ok(
    !/\bmoveStage\b[^;]*['"]QUALIFIED['"]/.test(qualifyBody),
    'qualifyLead must not call moveStage to QUALIFIED',
  );

  // Behaviour check: qualification job over 3 leads whose fake AI says QUALIFIED leaves stage unchanged.
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED'), runJobs: false });
  try {
    const project = await f.createPublishedProject('Job No Qualify Stage');
    const bda = await f.createUser('job-bda', 'Job BDA', 'researcher', bdaPassword, [project.id]);
    const l1 = await f.addLead(project.id, 'Job Lead 1');
    const l2 = await f.addLead(project.id, 'Job Lead 2');
    const l3 = await f.addLead(project.id, 'Job Lead 3');
    await f.admin('put', `/projects/${project.id}/leads/${l2.id}/assignment`, { account_id: bda.id });

    const started = await bda.call('post', `/projects/${project.id}/qualification-jobs`,
      await confirmedBatch(f.instance, f.messages, bda.call, project.id, 3, {
        scope: 'ids', lead_ids: [l1.id, l2.id, l3.id],
      }),
    );
    assert.equal(started.status, 201, started.text);
    await f.instance.qualificationJobs.drain(project.id);

    for (const [id, expectedStage] of [
      [l1.id, 'NEW'],
      [l2.id, 'ASSIGNED'],
      [l3.id, 'NEW'],
    ] as const) {
      const leadRow = f.db.prepare('SELECT status FROM leads WHERE id=?').get(id) as { status: string };
      assert.equal(leadRow.status, 'QUALIFIED');
      assert.equal(currentStage(f.db, project.id, id), expectedStage);
    }
  } finally {
    f.dispose();
  }
});

test('11b. person Not a fit (decision DISQUALIFIED, review NOT_A_TARGET), no-op past Qualified, AI NOT_A_TARGET moves nothing', async () => {
  const f = await createFixture({ generate: makeQualifyAi('NOT_A_TARGET'), competitor: true });
  try {
    const project = await f.createPublishedProject('Not A Fit');
    const bda = await f.createUser('naf-bda', 'NAF BDA', 'researcher', bdaPassword, [project.id]);

    // 1. Decision DISQUALIFIED on ASSIGNED -> NOT_A_FIT, reason='Not a fit'
    const l1 = await f.addLead(project.id, 'Disqual Co');
    await f.admin('put', `/projects/${project.id}/leads/${l1.id}/assignment`, { account_id: bda.id });
    const d1 = await bda.call('post', `/projects/${project.id}/leads/decision`, {
      ids: [l1.id],
      decision: 'DISQUALIFIED',
    });
    assert.equal(d1.status, 200, d1.text);
    assert.equal(currentStage(f.db, project.id, l1.id), 'NOT_A_FIT');
    const ev1 = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause,reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(l1.id);
    assert.deepEqual(ev1, {
      from_status: 'ASSIGNED',
      to_status: 'NOT_A_FIT',
      created_by_id: bda.id,
      created_by: 'NAF BDA',
      cause: 'person',
      reason: 'Not a fit',
    });

    // 2. Review NOT_A_TARGET with notes "Too small, 3 people" -> NOT_A_FIT with that reason.
    const l2 = await f.addLead(project.id, 'Review Reject Co');
    await f.admin('put', `/projects/${project.id}/leads/${l2.id}/assignment`, { account_id: bda.id });
    const run2 = await bda.call('post', `/projects/${project.id}/leads/${l2.id}/qualify`, {});
    assert.equal(run2.status, 200, run2.text);
    // AI run saved NOT_A_TARGET -> stage still ASSIGNED.
    assert.equal(currentStage(f.db, project.id, l2.id), 'ASSIGNED');
    const rev2 = await bda.call('post', `/projects/${project.id}/leads/${l2.id}/review`, {
      run_id: run2.body.run_id,
      decision: 'NOT_A_TARGET',
      notes: 'Too small, 3 people',
    });
    assert.equal(rev2.status, 200, rev2.text);
    assert.equal(currentStage(f.db, project.id, l2.id), 'NOT_A_FIT');
    const ev2 = f.db
      .prepare('SELECT cause,created_by_id,reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(l2.id);
    assert.deepEqual(ev2, { cause: 'person', created_by_id: bda.id, reason: 'Too small, 3 people' });

    // 3. Same on a CONTACTED lead -> stage unchanged.
    const l3 = await f.addLead(project.id, 'Already Contacted Co');
    f.seedStage(project.id, l3.id, 'CONTACTED');
    const d3 = await bda.call('post', `/projects/${project.id}/leads/decision`, {
      ids: [l3.id],
      decision: 'DISQUALIFIED',
    });
    assert.equal(d3.status, 200, d3.text);
    assert.equal(currentStage(f.db, project.id, l3.id), 'CONTACTED');
  } finally {
    f.dispose();
  }
});

test('11c. markQualified rules: Qualify anyway allowed; no run / stale / NOT_A_FIT refused; CONTACTED no-op', async () => {
  const f = await createFixture({ generate: makeQualifyAi('NOT_A_TARGET'), competitor: true });
  try {
    const project = await f.createPublishedProject('Mark Qualified Rules');
    const bda = await f.createUser('mq-bda', 'MQ BDA', 'researcher', bdaPassword, [project.id]);
    const actor = { id: bda.id, name: bda.name };

    // Direct predicate checks for qualifiesForStage.
    assert.equal(qualifiesForStage({ latest_run_id: 1, stale: false, stage: 'NEW' }), true);
    assert.equal(qualifiesForStage({ latest_run_id: 1, stale: false, stage: 'ASSIGNED' }), true);
    assert.equal(qualifiesForStage({ latest_run_id: null, stale: false, stage: 'ASSIGNED' }), false);
    assert.equal(qualifiesForStage({ latest_run_id: 1, stale: true, stage: 'ASSIGNED' }), false);
    assert.equal(qualifiesForStage({ latest_run_id: 1, stale: false, stage: 'QUALIFIED' }), false);
    assert.equal(qualifiesForStage({ latest_run_id: 1, stale: false, stage: 'NOT_A_FIT' }), false);

    // 1. ASSIGNED lead whose current run said NOT_A_TARGET, after person records QUALIFIED -> allowed!
    const lOverrule = await f.addLead(project.id, 'Overrule Co');
    await f.admin('put', `/projects/${project.id}/leads/${lOverrule.id}/assignment`, { account_id: bda.id });
    const q = await bda.call('post', `/projects/${project.id}/leads/${lOverrule.id}/qualify`, {});
    assert.equal(q.status, 200, q.text);
    assert.equal(q.body.result.decision, 'NOT_A_TARGET');
    f.db.prepare("UPDATE leads SET status='QUALIFIED',reviewed=1 WHERE id=?").run(lOverrule.id);
    const moved = f.db.transaction(() =>
      markQualified(f.db, { projectId: project.id, leadId: lOverrule.id, user: actor }),
    )();
    assert.equal(moved, true);
    assert.equal(currentStage(f.db, project.id, lOverrule.id), 'QUALIFIED');
    const ev = f.db
      .prepare('SELECT cause,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lOverrule.id);
    assert.deepEqual(ev, { cause: 'person', created_by_id: bda.id });

    // 2. Lead with no run -> refused, nothing written.
    const lNoRun = await f.addLead(project.id, 'No Run Co');
    await f.admin('put', `/projects/${project.id}/leads/${lNoRun.id}/assignment`, { account_id: bda.id });
    const beforeNoRun = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lNoRun.id) as { n: number }
    ).n;
    assert.throws(
      () => f.db.transaction(() => markQualified(f.db, { projectId: project.id, leadId: lNoRun.id, user: actor }))(),
      /Run the check first/i,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lNoRun.id) as { n: number }).n,
      beforeNoRun,
    );

    // 3. Lead with stale run -> refused, nothing written.
    const lStale = await f.addLead(project.id, 'Stale Run Co');
    await f.admin('put', `/projects/${project.id}/leads/${lStale.id}/assignment`, { account_id: bda.id });
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lStale.id}/qualify`, {})).status, 200);
    f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=?').run(lStale.id);
    const beforeStale = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lStale.id) as { n: number }
    ).n;
    assert.throws(
      () => f.db.transaction(() => markQualified(f.db, { projectId: project.id, leadId: lStale.id, user: actor }))(),
      /Run the check first/i,
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lStale.id) as { n: number }).n,
      beforeStale,
    );

    // 4. CONTACTED lead -> nothing written (already past Qualified).
    const lContacted = await f.addLead(project.id, 'Contacted Co');
    f.seedStage(project.id, lContacted.id, 'CONTACTED');
    const beforeContacted = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lContacted.id) as { n: number }
    ).n;
    const resContacted = f.db.transaction(() =>
      markQualified(f.db, { projectId: project.id, leadId: lContacted.id, user: actor }),
    )();
    assert.equal(resContacted, false);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lContacted.id) as { n: number }).n,
      beforeContacted,
    );

    // 5. NOT_A_FIT lead -> refused, nothing written.
    const lNaf = await f.addLead(project.id, 'Settled NAF Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lNaf.id}/qualify`, {})).status, 200);
    f.db.transaction(() =>
      markNotAFit(f.db, { projectId: project.id, leadId: lNaf.id, user: actor, reason: 'Nope' }),
    )();
    const beforeNaf = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lNaf.id) as { n: number }
    ).n;
    assert.throws(
      () => f.db.transaction(() => markQualified(f.db, { projectId: project.id, leadId: lNaf.id, user: actor }))(),
    );
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lNaf.id) as { n: number }).n,
      beforeNaf,
    );
  } finally {
    f.dispose();
  }
});

test('11d. migration maps existing QUALIFIED lead with nothing sent to QUALIFIED (R11) with cause=migration', () => {
  const dir = tempDir();
  const { db, leadIds } = buildMigrationFixture(dir);
  try {
    const plan = planStageMigration(db);
    const id = leadIds.get('qualified-not-sent')!;
    const entry = plan.find((r) => r.leadId === id)!;
    assert.equal(entry.rule, 'R11');
    assert.equal(entry.to, 'QUALIFIED');
    applyStageMigration(db, plan);
    const ev = db
      .prepare('SELECT to_status,cause,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(id);
    assert.deepEqual(ev, { to_status: 'QUALIFIED', cause: 'migration', created_by_id: null });
  } finally {
    cleanup(dir, db);
  }
});

test('12. composer send and funnel delivery both advance stage to CONTACTED (cause=system)', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Send Stage');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('send-bda', 'Send BDA', 'researcher', bdaPassword, [project.id]);

    // Composer send.
    const lCompose = await f.addLead(project.id, 'Compose Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lCompose.id}/qualify`, {})).status, 200);
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/decision`, { ids: [lCompose.id], decision: 'QUALIFIED' })).status,
      200,
    );
    assert.equal(currentStage(f.db, project.id, lCompose.id), 'QUALIFIED');
    const lComposeOpen = (await bda.call('get', `/projects/${project.id}/leads/${lCompose.id}`)).body as Lead;
    const sent = await bda.call('post', `/projects/${project.id}/leads/${lCompose.id}/email`, {
      to: lComposeOpen.contact_email,
      subject: 'Hello Compose Co',
      body: 'Hello Elena, would a brief call about industrial pump bearings be helpful?',
    });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(currentStage(f.db, project.id, lCompose.id), 'CONTACTED');
    const cEv = f.db
      .prepare('SELECT from_status,to_status,cause,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lCompose.id);
    assert.deepEqual(cEv, { from_status: 'QUALIFIED', to_status: 'CONTACTED', cause: 'system', created_by_id: null });

    // Funnel delivery.
    const lFunnel = await f.addLead(project.id, 'Funnel Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lFunnel.id}/qualify`, {})).status, 200);
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/decision`, { ids: [lFunnel.id], decision: 'QUALIFIED' })).status,
      200,
    );
    const createdFunnel = await f.admin('post', `/projects/${project.id}/funnels`, {
      name: 'Stage Funnel',
      steps: sampleSteps,
    });
    assert.equal(createdFunnel.status, 201, createdFunnel.text);
    const activated = await f.admin('patch', `/projects/${project.id}/funnels/${createdFunnel.body.id}`, {
      status: 'ACTIVE',
      revision: createdFunnel.body.revision,
    });
    assert.equal(activated.status, 200, activated.text);
    const enrolled = await bda.call('post', `/projects/${project.id}/funnels/${createdFunnel.body.id}/enrollments`, {
      lead_ids: [lFunnel.id],
    });
    assert.equal(enrolled.status, 201, enrolled.text);
    const due = (
      f.db
        .prepare('SELECT next_send_at FROM funnel_enrollments WHERE project_id=? AND lead_id=?')
        .get(project.id, lFunnel.id) as { next_send_at: number }
    ).next_send_at;
    await approveSteps(f.db, f.admin);
    await f.instance.funnels.tick(due);

    assert.equal(currentStage(f.db, project.id, lFunnel.id), 'CONTACTED');
    const fEv = f.db
      .prepare('SELECT from_status,to_status,cause,created_by_id FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lFunnel.id);
    assert.deepEqual(fEv, { from_status: 'QUALIFIED', to_status: 'CONTACTED', cause: 'system', created_by_id: null });
  } finally {
    f.dispose();
  }
});

test('13. logging a call moves QUALIFIED to CONTACTED, and leaves REPLIED unchanged', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Call Stage');
    const bda = await f.createUser('call-bda', 'Call BDA', 'researcher', bdaPassword, [project.id]);
    const lQual = await f.addLead(project.id, 'Qualified Call Co');
    f.seedStage(project.id, lQual.id, 'QUALIFIED');

    const call1 = await bda.call('post', `/projects/${project.id}/leads/${lQual.id}/calls`, {
      outcome: 'CONNECTED',
      notes: 'Spoke with the engineering lead.',
    });
    assert.equal(call1.status, 201, call1.text);
    assert.equal(currentStage(f.db, project.id, lQual.id), 'CONTACTED');

    const lReplied = await f.addLead(project.id, 'Replied Call Co');
    f.seedStage(project.id, lReplied.id, 'REPLIED');
    const countBefore = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lReplied.id) as { n: number }
    ).n;
    const call2 = await bda.call('post', `/projects/${project.id}/leads/${lReplied.id}/call-status`, {
      outcome: 'CALLBACK',
    });
    assert.equal(call2.status, 201, call2.text);
    assert.equal(currentStage(f.db, project.id, lReplied.id), 'REPLIED');
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lReplied.id) as { n: number }).n,
      countBefore,
    );
  } finally {
    f.dispose();
  }
});

test('14. matched reply and person recording INTERESTED / REPLIED advance stage to REPLIED', async () => {
  let inboxMessages: Array<{
    uid: number;
    message_id: string;
    references: string[];
    from_email: string;
    from_name: string;
    to_email: string;
    subject: string;
    body: string;
    received_at: string;
    attachment_count: number;
    notice: string;
  }> = [];
  const f = await createFixture({
    generate: makeQualifyAi('QUALIFIED'),
    readInbox: async () => ({ uid_validity: '1', last_uid: 10, messages: inboxMessages }),
  });
  try {
    const project = await f.createPublishedProject('Reply Stage');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('reply-bda', 'Reply BDA', 'researcher', bdaPassword, [project.id]);

    // 1. Matched incoming reply.
    const lMail = await f.addLead(project.id, 'Reply Mail Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lMail.id}/qualify`, {})).status, 200);
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/decision`, { ids: [lMail.id], decision: 'QUALIFIED' })).status,
      200,
    );
    const lMailOpen = (await bda.call('get', `/projects/${project.id}/leads/${lMail.id}`)).body as Lead;
    const sent = await bda.call('post', `/projects/${project.id}/leads/${lMail.id}/email`, {
      to: lMailOpen.contact_email,
      subject: 'Pump bearings',
      body: 'Hello Elena, would you be open to a short introduction about our bearings?',
    });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(currentStage(f.db, project.id, lMail.id), 'CONTACTED');
    const sentMsg = f.db
      .prepare('SELECT internet_message_id,created_at FROM email_messages WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(lMail.id) as { internet_message_id: string; created_at: string };

    // Enable IMAP settings (using public IP 8.8.8.8 so DNS check passes offline).
    const imapSettings = await f.admin('get', `/projects/${project.id}/mailbox/settings`);
    assert.equal(imapSettings.status, 200);
    const enabled = await f.admin('put', `/projects/${project.id}/mailbox/settings`, {
      host: '8.8.8.8',
      username: 'outreach@example.com',
      password: 'imap-password',
      folder: 'INBOX',
      enabled: true,
      revision: imapSettings.body.revision,
    });
    assert.equal(enabled.status, 200, enabled.text);

    inboxMessages = [
      {
        uid: 10,
        message_id: '<reply-1@pumpworks.example>',
        references: [sentMsg.internet_message_id],
        from_email: lMailOpen.contact_email.toLowerCase(),
        from_name: 'Elena Weber',
        to_email: 'outreach@example.com',
        subject: 'Re: Pump bearings',
        body: 'Thanks for reaching out, let us schedule a conversation next week.',
        received_at: new Date(Date.parse(sentMsg.created_at) + 60_000).toISOString(),
        attachment_count: 0,
        notice: '',
      },
    ];
    const synced = await f.admin('post', `/projects/${project.id}/mailbox/sync`, {});
    assert.equal(synced.status, 200, synced.text);
    assert.equal(currentStage(f.db, project.id, lMail.id), 'REPLIED');

    // 2. Person recording INTERESTED via outreach-events.
    const lInt = await f.addLead(project.id, 'Interested Outcome Co');
    f.seedStage(project.id, lInt.id, 'CONTACTED');
    const rec = await bda.call('post', `/projects/${project.id}/leads/${lInt.id}/outreach-events`, {
      outcome: 'INTERESTED',
      notes: 'Called back and asked for a proposal.',
    });
    assert.equal(rec.status, 201, rec.text);
    assert.equal(currentStage(f.db, project.id, lInt.id), 'REPLIED');
  } finally {
    f.dispose();
  }
});

test('15. never moves backward automatically: re-qualifying CONTACTED stays CONTACTED; releasing owner leaves ASSIGNED', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Never Backward');
    const bda = await f.createUser('nb-bda', 'NB BDA', 'researcher', bdaPassword, [project.id]);

    const lContacted = await f.addLead(project.id, 'Stay Contacted Co');
    f.seedStage(project.id, lContacted.id, 'CONTACTED');
    const q = await bda.call('post', `/projects/${project.id}/leads/${lContacted.id}/qualify`, {});
    assert.equal(q.status, 200, q.text);
    assert.equal(currentStage(f.db, project.id, lContacted.id), 'CONTACTED');

    const lAssigned = await f.addLead(project.id, 'Stay Assigned Co');
    await f.admin('put', `/projects/${project.id}/leads/${lAssigned.id}/assignment`, { account_id: bda.id });
    assert.equal(currentStage(f.db, project.id, lAssigned.id), 'ASSIGNED');
    // Release directly and via role change to Sales.
    const released = await f.admin('put', `/projects/${project.id}/leads/${lAssigned.id}/assignment`, {
      account_id: null,
    });
    assert.equal(released.status, 200, released.text);
    assert.equal(currentStage(f.db, project.id, lAssigned.id), 'ASSIGNED');
  } finally {
    f.dispose();
  }
});

test('16. settled stages (NOT_A_FIT, WON, LOST, LATER) do not move on send, reply, call or assignment', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Settled Stages');
    await f.configureMailbox(project.id);
    const bda = await f.createUser('set-bda', 'Set BDA', 'researcher', bdaPassword, [project.id]);

    for (const settled of ['NOT_A_FIT', 'WON', 'LOST', 'LATER'] as const) {
      const lead = await f.addLead(project.id, `Settled ${settled} Co`);
      f.seedStage(project.id, lead.id, settled);
      const countBefore = (
        f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lead.id) as { n: number }
      ).n;
      const email = (
        f.db.prepare('SELECT contact_email FROM leads WHERE id=?').get(lead.id) as {
          contact_email: string;
        }
      ).contact_email;
      const gated = settled === 'NOT_A_FIT';

      // Assignment.
      assert.equal(
        (await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id })).status,
        200,
      );
      // Call (refused by the qualified gate when NOT_A_FIT; accepted on WON/LOST/LATER).
      assert.equal(
        (await bda.call('post', `/projects/${project.id}/leads/${lead.id}/calls`, { outcome: 'CONNECTED', notes: 'Spoke.' })).status,
        gated ? 409 : 201,
      );
      mailScore(f.db,project.id,lead.id);
      // Email send (refused by the qualified gate when NOT_A_FIT; accepted on WON/LOST/LATER).
      assert.equal(
        (
          await bda.call('post', `/projects/${project.id}/leads/${lead.id}/email`, {
            to: email,
            subject: 'Check in',
            body: 'Hello Elena, following up on our earlier discussion about industrial pumps.',
          })
        ).status,
        gated ? 409 : 201,
      );
      // Reply outcome.
      assert.equal(
        (
          await bda.call('post', `/projects/${project.id}/leads/${lead.id}/outreach-events`, {
            outcome: 'INTERESTED',
            notes: 'They replied positively.',
          })
        ).status,
        201,
      );

      assert.equal(currentStage(f.db, project.id, lead.id), settled);
      assert.equal(
        (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lead.id) as { n: number }).n,
        countBefore,
        `${settled} should not gain any automatic stage events`,
      );
    }
  } finally {
    f.dispose();
  }
});

test('17. stage moves (automatic and manual) never change leads.status, score, revision or reviewed', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Bookkeeping Invariant');
    const bda = await f.createUser('bk-bda', 'BK BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Invariant Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status, 200);
    const snap = () =>
      f.db.prepare('SELECT status,score,revision,reviewed FROM leads WHERE id=?').get(lead.id);
    const before = snap();

    // Automatic move (assign -> ASSIGNED).
    assert.equal(
      (await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id })).status,
      200,
    );
    assert.deepEqual(snap(), before);

    // Manual move (ASSIGNED -> QUALIFIED -> CONTACTED -> REPLIED -> PROPOSAL -> QUALIFIED).
    const url = `/projects/${project.id}/leads/${lead.id}/pipeline-status`;
    for (const [from, status] of [
      ['ASSIGNED', 'QUALIFIED'],
      ['QUALIFIED', 'CONTACTED'],
      ['CONTACTED', 'REPLIED'],
      ['REPLIED', 'PROPOSAL'],
      ['PROPOSAL', 'QUALIFIED'],
    ] as const) {
      const res = await bda.call('put', url, { from, status, reason: 'Testing bookkeeping.' });
      assert.equal(res.status, 200, `${from}->${status}: ${res.text}`);
      assert.deepEqual(snap(), before);
    }
  } finally {
    f.dispose();
  }
});

// ---------------------------------------------------------------------------
// Manual moves (Tests 18-27)
// ---------------------------------------------------------------------------

test('18. manual move from locked stage (ASSIGNED -> CONTACTED) answers 409 "Check and qualify this company first."', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Locked Manual');
    const bda = await f.createUser('lock-bda', 'Lock BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Locked Co');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });

    const res = await bda.call('put', `/projects/${project.id}/leads/${lead.id}/pipeline-status`, {
      from: 'ASSIGNED',
      status: 'CONTACTED',
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.error, 'Check and qualify this company first.');
    assert.equal(currentStage(f.db, project.id, lead.id), 'ASSIGNED');
  } finally {
    f.dispose();
  }
});

test('19. manual move to QUALIFIED requires qualifiesForStage (current check & NEW/ASSIGNED), not only leads.status=QUALIFIED', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Check Required');
    const bda = await f.createUser('chk-bda', 'Chk BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Unchecked Co');
    const url = `/projects/${project.id}/leads/${lead.id}/pipeline-status`;

    // 1. UNREVIEWED, no run -> 409 "Run the check first."
    const refused = await bda.call('put', url, { from: 'NEW', status: 'QUALIFIED' });
    assert.equal(refused.status, 409, refused.text);
    assert.equal(refused.body.error, 'Run the check first.');

    // 2. leads.status='QUALIFIED' with NO run -> still 409 "Run the check first." (Rule 4 tightened).
    f.db.prepare("UPDATE leads SET status='QUALIFIED' WHERE id=?").run(lead.id);
    const noRun = await bda.call('put', url, { from: 'NEW', status: 'QUALIFIED' });
    assert.equal(noRun.status, 409, noRun.text);
    assert.equal(noRun.body.error, 'Run the check first.');
    f.db.prepare("UPDATE leads SET status='UNREVIEWED' WHERE id=?").run(lead.id);

    // 3. Run check, then bump revision so the check is stale -> 409 "Run the check first."
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status, 200);
    f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=?').run(lead.id);
    const staleRes = await bda.call('put', url, { from: 'NEW', status: 'QUALIFIED' });
    assert.equal(staleRes.status, 409, staleRes.text);
    assert.equal(staleRes.body.error, 'Run the check first.');

    // 4. Re-run check so it is current, then NEW -> QUALIFIED succeeds (200).
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status, 200);
    const allowed = await bda.call('put', url, { from: 'NEW', status: 'QUALIFIED' });
    assert.equal(allowed.status, 200, allowed.text);
    assert.equal((allowed.body as LeadCrm).stage, 'QUALIFIED');
    assert.equal((allowed.body as LeadCrm).pipeline_status, 'QUALIFIED');

    // 5. NOT_A_FIT with current run and status='QUALIFIED' -> 409 (qualifiesForStage is false for NOT_A_FIT).
    const lNaf = await f.addLead(project.id, 'NAF Stage Guard Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lNaf.id}/qualify`, {})).status, 200);
    f.seedStage(project.id, lNaf.id, 'NOT_A_FIT');
    const fromNaf = await bda.call('put', `/projects/${project.id}/leads/${lNaf.id}/pipeline-status`, {
      from: 'NOT_A_FIT',
      status: 'QUALIFIED',
    });
    assert.equal(fromNaf.status, 409, fromNaf.text);
    const nafUrl = `/projects/${project.id}/leads/${lNaf.id}/pipeline-status`;
    assert.deepEqual(allowedStageMoves({ ...lNaf, assigned_to: bda.id }, 'NOT_A_FIT', 'researcher'), ['NOT_A_FIT']);
    for (const status of ['NEW', 'ASSIGNED']) {
      const denied = await bda.call('put', nafUrl, { from: 'NOT_A_FIT', status });
      assert.equal(denied.status, 403, denied.text);
      assert.equal(currentStage(f.db, project.id, lNaf.id), 'NOT_A_FIT');
    }
    assert.equal((await f.admin('put', nafUrl, { from: 'NOT_A_FIT', status: 'NEW' })).status, 200);
  } finally {
    f.dispose();
  }
});

test('20. manual move to ASSIGNED with no owner answers 409 "Choose a person first."', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Owner Required');
    const lead = await f.addLead(project.id, 'No Owner Co');
    const res = await f.admin('put', `/projects/${project.id}/leads/${lead.id}/pipeline-status`, {
      from: 'NEW',
      status: 'ASSIGNED',
    });
    assert.equal(res.status, 409, res.text);
    assert.equal(res.body.error, 'Choose a person first.');
  } finally {
    f.dispose();
  }
});

test('21. BDA, Manager and Sales all get 409 on WON, LOST, CALL_BOOKED and LATER via general status route; no row written', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Sales Leads Owned');
    const bda = await f.createUser('sl-bda', 'SL BDA', 'researcher', bdaPassword, [project.id]);
    const sales = await f.createUser('sl-sales', 'SL Sales', 'sales', salesPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Replied Target Co');
    f.seedStage(project.id, lead.id, 'REPLIED');
    const countBefore = (
      f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lead.id) as { n: number }
    ).n;
    const url = `/projects/${project.id}/leads/${lead.id}/pipeline-status`;

    const forbiddenTargets: Array<[Stage, string]> = [
      ['WON', 'Record the deal in Sales leads.'],
      ['LOST', 'Record the deal in Sales leads.'],
      ['CALL_BOOKED', 'Book the call in Sales leads.'],
      ['LATER', 'Use Later in Sales leads, with a date.'],
    ];

    for (const [label, caller] of [
      ['Manager', f.admin],
      ['BDA', bda.call],
      ['Sales', sales.call],
    ] as const) {
      for (const [target, expectedMsg] of forbiddenTargets) {
        const res = await caller('put', url, { from: 'REPLIED', status: target });
        assert.equal(res.status, 409, `${label} -> ${target}: ${res.status} ${res.text}`);
        assert.equal(res.body.error, expectedMsg, `${label} -> ${target}`);
      }
    }

    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE lead_id=?').get(lead.id) as { n: number }).n,
      countBefore,
    );
  } finally {
    f.dispose();
  }
});

test('22. moving back is allowed (CONTACTED -> QUALIFIED with reason; WON -> PROPOSAL by Manager) and logged with person name', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Move Back');
    const bda = await f.createUser('back-bda', 'Back BDA', 'researcher', bdaPassword, [project.id]);

    const l1 = await f.addLead(project.id, 'Step Back Co');
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${l1.id}/qualify`, {})).status, 200);
    f.seedStage(project.id, l1.id, 'CONTACTED');
    const back = await bda.call('put', `/projects/${project.id}/leads/${l1.id}/pipeline-status`, {
      from: 'CONTACTED',
      status: 'QUALIFIED',
      reason: 'Wrong contact emailed, re-checking',
    });
    assert.equal(back.status, 200, back.text);
    const ev1 = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause,reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(l1.id);
    assert.deepEqual(ev1, {
      from_status: 'CONTACTED',
      to_status: 'QUALIFIED',
      created_by_id: bda.id,
      created_by: 'Back BDA',
      cause: 'person',
      reason: 'Wrong contact emailed, re-checking',
    });
    // Audit logs lead.stage_changed without the reason text.
    const auditRow = f.db
      .prepare("SELECT actor,detail FROM audit_events WHERE action='lead.stage_changed' ORDER BY id DESC LIMIT 1")
      .get() as { actor: string; detail: string };
    assert.equal(auditRow.actor, 'Back BDA');
    assert.equal(auditRow.detail, 'Step Back Co: Contacted → Qualified');
    assert.ok(!auditRow.detail.includes('Wrong contact'));

    // WON -> PROPOSAL by Manager.
    const l2 = await f.addLead(project.id, 'Won Reopen Co');
    f.seedStage(project.id, l2.id, 'WON');
    const reopen = await f.admin('put', `/projects/${project.id}/leads/${l2.id}/pipeline-status`, {
      from: 'WON',
      status: 'PROPOSAL',
      reason: 'Contract still under revision',
    });
    assert.equal(reopen.status, 200, reopen.text);
    const ev2 = f.db
      .prepare('SELECT from_status,to_status,created_by_id,created_by,cause,reason FROM lead_status_events WHERE lead_id=? ORDER BY id DESC LIMIT 1')
      .get(l2.id);
    assert.deepEqual(ev2, {
      from_status: 'WON',
      to_status: 'PROPOSAL',
      created_by_id: f.adminId,
      created_by: 'Manager QA',
      cause: 'person',
      reason: 'Contract still under revision',
    });

    // Direct moveStage call inside caller transaction.
    f.db.transaction(() =>
      moveStage(f.db, {
        projectId: project.id,
        leadId: l2.id,
        from: 'PROPOSAL',
        to: 'REPLIED',
        reason: 'Re-scoping offer',
        user: { id: f.adminId, name: 'Manager QA', role: 'admin' },
      }),
    )();
    assert.equal(currentStage(f.db, project.id, l2.id), 'REPLIED');
  } finally {
    f.dispose();
  }
});

test('23. stale from on manual stage move answers 409', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Stale From');
    const lead = await f.addLead(project.id, 'Stale From Co');
    f.seedStage(project.id, lead.id, 'REPLIED');
    const res = await f.admin('put', `/projects/${project.id}/leads/${lead.id}/pipeline-status`, {
      from: 'CONTACTED',
      status: 'PROPOSAL',
    });
    assert.equal(res.status, 409, res.text);
    assert.match(res.body.error, /Replied/);
  } finally {
    f.dispose();
  }
});

test('24. Sales may only move REPLIED or later to PROPOSAL (403 otherwise); BDA may move REPLIED to PROPOSAL', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Role Stage Moves');
    const bda = await f.createUser('r24-bda', 'R24 BDA', 'researcher', bdaPassword, [project.id]);
    const sales = await f.createUser('r24-sales', 'R24 Sales', 'sales', salesPassword, [project.id]);

    // Sales: REPLIED -> PROPOSAL 200.
    const l1 = await f.addLead(project.id, 'Sales Proposal Co');
    f.seedStage(project.id, l1.id, 'REPLIED');
    assert.equal(
      (await sales.call('put', `/projects/${project.id}/leads/${l1.id}/pipeline-status`, { from: 'REPLIED', status: 'PROPOSAL' })).status,
      200,
    );

    // Sales: QUALIFIED -> CONTACTED 403.
    const l2 = await f.addLead(project.id, 'Sales Qual Co');
    f.seedStage(project.id, l2.id, 'QUALIFIED');
    assert.equal(
      (await sales.call('put', `/projects/${project.id}/leads/${l2.id}/pipeline-status`, { from: 'QUALIFIED', status: 'CONTACTED' })).status,
      403,
    );

    // Sales: REPLIED -> QUALIFIED 403.
    const l3 = await f.addLead(project.id, 'Sales Back Co');
    f.seedStage(project.id, l3.id, 'REPLIED');
    assert.equal(
      (await sales.call('put', `/projects/${project.id}/leads/${l3.id}/pipeline-status`, { from: 'REPLIED', status: 'QUALIFIED' })).status,
      403,
    );

    // BDA: REPLIED -> PROPOSAL 200.
    const l4 = await f.addLead(project.id, 'BDA Proposal Co');
    f.seedStage(project.id, l4.id, 'REPLIED');
    assert.equal(
      (await bda.call('put', `/projects/${project.id}/leads/${l4.id}/pipeline-status`, { from: 'REPLIED', status: 'PROPOSAL' })).status,
      200,
    );
  } finally {
    f.dispose();
  }
});

test('24a. migration still writes WON and LOST (R1-R3), with reason="Not interested" on R3; rule 6 is route-only', () => {
  const dir = tempDir();
  const { db, projectId, leadIds } = buildMigrationFixture(dir);
  try {
    const plan = planStageMigration(db);
    applyStageMigration(db, plan);
    assert.equal(currentStage(db, projectId, leadIds.get('pipe-won')!), 'WON');
    assert.equal(currentStage(db, projectId, leadIds.get('pipe-lost')!), 'LOST');
    assert.equal(currentStage(db, projectId, leadIds.get('pipe-not-interested')!), 'LOST');
    const r3 = db
      .prepare("SELECT from_status,to_status,cause,reason FROM lead_status_events WHERE lead_id=? AND cause='migration'")
      .get(leadIds.get('pipe-not-interested')!);
    assert.deepEqual(r3, {
      from_status: 'NOT_INTERESTED',
      to_status: 'LOST',
      cause: 'migration',
      reason: 'Not interested',
    });
  } finally {
    cleanup(dir, db);
  }
});

test('25. team activity counts person moves only (excluding system and migration rows) and breaks down owned across 12 stages', async () => {
  const f = await createFixture({ generate: makeQualifyAi('QUALIFIED') });
  try {
    const project = await f.createPublishedProject('Team Activity Stages');
    const bda = await f.createUser('ta-bda', 'TA BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'TA Co');

    // System move: assign -> ASSIGNED.
    assert.equal(
      (await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id })).status,
      200,
    );
    // Migration row inserted directly.
    f.db
      .prepare(
        "INSERT INTO lead_status_events (project_id,lead_id,from_status,to_status,created_by_id,created_by,created_at,cause,reason) VALUES (?,?,'NEW','ASSIGNED',NULL,'IMT migration',?,'migration','')",
      )
      .run(project.id, lead.id, new Date().toISOString());
    // Person move: qualify via check + decision -> QUALIFIED (1 person move).
    assert.equal((await bda.call('post', `/projects/${project.id}/leads/${lead.id}/qualify`, {})).status, 200);
    assert.equal(
      (await bda.call('post', `/projects/${project.id}/leads/decision`, { ids: [lead.id], decision: 'QUALIFIED' })).status,
      200,
    );
    // Person move: QUALIFIED -> CONTACTED (2nd person move).
    assert.equal(
      (
        await bda.call('put', `/projects/${project.id}/leads/${lead.id}/pipeline-status`, {
          from: 'QUALIFIED',
          status: 'CONTACTED',
        })
      ).status,
      200,
    );

    const res = await f.admin('get', `/admin/team-activity?project_id=${project.id}`);
    assert.equal(res.status, 200, res.text);
    const bdaRow = (res.body as TeamActivityRow[]).find((r) => r.account_id === bda.id)!;
    assert.equal(bdaRow.status_changes, 2, 'Only person moves should be counted');
    assert.deepEqual(Object.keys(bdaRow.owned_by_status).sort(), [...stages].sort());
    assert.equal(bdaRow.owned_by_status.CONTACTED, 1);
    assert.equal(bdaRow.owned_by_status.NEW, 0);
  } finally {
    f.dispose();
  }
});

test('26. lead list filters by stage (with legacy link mapping), lead detail & CSV carry stage, and facet counts match migration plan', async () => {
  const dir = tempDir();
  const { db, projectId } = buildMigrationFixture(dir);
  const plan = planStageMigration(db);
  // Compute expected non-archived counts per stage from plan.
  const archivedIds = new Set(
    (
      db.prepare('SELECT id FROM leads WHERE project_id=? AND archived_at IS NOT NULL').all(projectId) as Array<{
        id: number;
      }>
    ).map((r) => r.id),
  );
  const expectedActiveCounts = Object.fromEntries(stages.map((s) => [s, 0])) as Record<Stage, number>;
  for (const row of plan) {
    if (row.projectId === projectId && !archivedIds.has(row.leadId)) {
      expectedActiveCounts[row.to]++;
    }
  }
  db.close();

  process.env.IMT_STAGE_MIGRATION = 'apply';
  let appDb: DB | undefined;
  try {
    const instance = createApp({ dataDir: dir, generate: noAi });
    appDb = instance.db;

    // Create a session for the seeded admin account.
    const adminRow = appDb
      .prepare("SELECT id FROM accounts WHERE username='mig-admin'")
      .get() as { id: number };
    const token = crypto.randomBytes(32).toString('hex');
    const csrf = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    appDb
      .prepare('INSERT INTO sessions (token_hash,account_id,csrf_token,expires_at) VALUES (?,?,?,?)')
      .run(tokenHash, adminRow.id, csrf, Date.now() + 60 * 60_000);

    const get = (url: string) =>
      request(instance.app)
        .get('/api' + url)
        .set('Cookie', `innovista_session=${token}`);

    // Facet counts match planStageMigration's active counts for every one of the 12 stages.
    const facetsRes = await get(`/projects/${projectId}/lead-facets`);
    assert.equal(facetsRes.status, 200, facetsRes.text);
    const facetOptions = facetsRes.body as LeadFacetOptions;
    assert.ok(Array.isArray(facetOptions.stage), 'Expected stage counts in lead-facets');
    for (const stage of stages) {
      const found = facetOptions.stage.find((s) => s.value === stage);
      assert.equal(found?.count ?? 0, expectedActiveCounts[stage], `Facet count mismatch for ${stage}`);
    }

    // Filtering by each stage returns the exact expected count.
    for (const stage of stages) {
      const listRes = await get(`/projects/${projectId}/leads?page_size=100&lead_status=${stage}`);
      assert.equal(listRes.status, 200, `${stage}: ${listRes.text}`);
      assert.equal(listRes.body.total, expectedActiveCounts[stage], `Filter total mismatch for ${stage}`);
    }

    // Legacy parameter mapping: INTERESTED -> REPLIED, MEETING_BOOKED -> CALL_BOOKED, PROPOSAL_SENT -> PROPOSAL, NOT_INTERESTED -> LOST.
    for (const [legacy, mapped] of [
      ['INTERESTED', 'REPLIED'],
      ['MEETING_BOOKED', 'CALL_BOOKED'],
      ['PROPOSAL_SENT', 'PROPOSAL'],
      ['NOT_INTERESTED', 'LOST'],
    ] as const) {
      const res = await get(`/projects/${projectId}/leads?page_size=100&lead_status=${legacy}`);
      assert.equal(res.status, 200, `${legacy}: ${res.text}`);
      assert.equal(res.body.total, expectedActiveCounts[mapped], `Legacy filter ${legacy} -> ${mapped}`);
    }

    // Lead detail carries stage + stage_changes and pipeline_status + pipeline_changes aliases.
    const repliedList = await get(`/projects/${projectId}/leads?lead_status=REPLIED`);
    const sampleId = repliedList.body.leads[0].id as number;
    const detailRes = await get(`/projects/${projectId}/leads/${sampleId}`);
    assert.equal(detailRes.status, 200, detailRes.text);
    assert.equal(detailRes.body.stage, 'REPLIED');
    assert.equal(detailRes.body.pipeline_status, 'REPLIED');
    assert.deepEqual(detailRes.body.stage_changes, detailRes.body.pipeline_changes);
    assert.ok(detailRes.body.stage_changes.length >= 1);

    // CSV export includes stage column.
    const csvRes = await get(`/projects/${projectId}/leads/export?lead_status=REPLIED`);
    assert.equal(csvRes.status, 200, csvRes.text);
    const lines = csvRes.text.replace(/^\ufeff/, '').split('\r\n').filter(Boolean);
    const header = lines[0].split(',').map((cell) => cell.replace(/"/g, ''));
    const stageIdx = header.indexOf('stage');
    assert.ok(stageIdx >= 0, `Expected stage column in CSV header: ${lines[0]}`);
    const firstRow = lines[1].split(',').map((cell) => cell.replace(/"/g, ''));
    assert.equal(firstRow[stageIdx], 'REPLIED');
  } finally {
    delete process.env.IMT_STAGE_MIGRATION;
    cleanup(dir, appDb);
  }
});

test('27. deleting a project removes all of its lead_status_events (including system/migration NULL created_by_id) cleanly', async () => {
  const f = await createFixture();
  try {
    const project = await f.createPublishedProject('Delete Stages Project');
    const bda = await f.createUser('del-bda', 'Del BDA', 'researcher', bdaPassword, [project.id]);
    const lead = await f.addLead(project.id, 'Doomed Stage Co');
    await f.admin('put', `/projects/${project.id}/leads/${lead.id}/assignment`, { account_id: bda.id });
    assert.ok(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE project_id=?').get(project.id) as { n: number }).n >= 1,
    );

    const del = await f.admin('delete', `/projects/${project.id}`, {
      confirm_name: 'Delete Stages Project',
    });
    assert.equal(del.status, 200, del.text);
    assert.equal(
      (f.db.prepare('SELECT COUNT(*) n FROM lead_status_events WHERE project_id=?').get(project.id) as { n: number }).n,
      0,
    );
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    f.dispose();
  }
});
