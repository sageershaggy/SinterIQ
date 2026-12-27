import { checkedCompany } from './company-check-fixture';
import { confirmedBatch, type TestMessage } from './qualification-mail';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { nameKey, now, type DB } from '../server/database';
import type { Generate } from '../server/ai';
import type { Lead, Project, TrainingSnapshot } from '../shared/types';
import type { Stage } from '../shared/stages';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-ruleapp-admin-2026';
const bdaPassword = 'Disposable-ruleapp-bda-2026';
const salesPassword = 'Disposable-ruleapp-sales-2026';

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

function tempDir(prefix = 'innovista-rule-approval-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

const baseRubric = {
  summary: 'Find industrial pump manufacturers with engineering teams.',
  criteria: ['Manufactures industrial pumps.', 'Has an in-house engineering team.'],
  exclusions: ['Direct bearing competitor.'],
  questions: [],
};

interface SeedSuggestionInput {
  kind?: 'CRITERION' | 'EXCLUSION';
  basis?: 'WON_VS_LOST' | 'REPLIED_VS_NOT_A_FIT';
  feature_key: string;
  rule_text: string;
  status?: 'PENDING' | 'APPROVED' | 'DISMISSED' | 'STALE';
  project_revision?: number;
}

function insertSuggestion(db: DB, projectId: number, input: SeedSuggestionInput): number {
  const ts = now();
  return Number(
    db
      .prepare(
        `INSERT INTO rule_suggestions
          (project_id, kind, basis, feature_key, rule_text,
           with_positive, total_positive, with_negative, total_negative,
           lead_ids_json, status, project_revision, computed_at)
         VALUES (?, ?, ?, ?, ?, 7, 8, 1, 10, '{"positive":[],"negative":[]}', ?, ?, ?)`,
      )
      .run(
        projectId,
        input.kind ?? 'CRITERION',
        input.basis ?? 'WON_VS_LOST',
        input.feature_key,
        input.rule_text,
        input.status ?? 'PENDING',
        input.project_revision ?? 1,
        ts,
      ).lastInsertRowid,
  );
}

interface SeedRunLeadInput {
  name: string;
  website?: string;
  status?: Lead['status'];
  stage?: Stage;
  stages?: Stage[];
  trainingVersion?: number | null;
  qualifiedRevision?: number | null;
  leadRevision?: number;
  archived?: boolean;
  withRun?: boolean;
  inputTokens?: number | null;
  outputTokens?: number | null;
  model?: string;
  runDecision?: 'QUALIFIED' | 'NOT_A_TARGET' | 'NEEDS_REVIEW';
  reviewed?: boolean;
}

function seedLeadWithRun(db: DB, projectId: number, input: SeedRunLeadInput): number {
  const ts = now();
  const rev = input.leadRevision ?? 1;
  const leadId = Number(
    db
      .prepare(
        `INSERT INTO leads
          (project_id, name, name_key, website, website_key, status, score, confidence,
           revision, training_version, qualified_revision, reviewed, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectId,
        input.name,
        nameKey(input.name) || 'lead',
        input.website ?? '',
        '',
        input.status ?? (input.withRun === false ? 'UNREVIEWED' : 'QUALIFIED'),
        input.withRun === false ? null : 80,
        input.withRun === false ? null : 90,
        rev,
        input.withRun === false ? null : (input.trainingVersion ?? 1),
        input.withRun === false ? null : (input.qualifiedRevision ?? rev),
        input.reviewed ? 1 : 0,
        input.archived ? ts : null,
        ts,
        ts,
      ).lastInsertRowid,
  );

  if (input.withRun !== false) {
    const version = input.trainingVersion ?? 1;
    // Ensure referenced training_versions row exists for FK integrity.
    db.prepare(
      `INSERT OR IGNORE INTO training_versions
        (project_id, version, revision, snapshot_json, created_at, created_by)
       VALUES (?, ?, 1, '{}', ?, 'Manager QA')`,
    ).run(projectId, version, ts);

    const decision = input.runDecision ?? 'QUALIFIED';
    const runId = Number(
      db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id, lead_id, training_version, lead_revision, result_json, evidence_json,
             provider, model, created_at, created_by, input_tokens, output_tokens)
           VALUES (?, ?, ?, ?, ?, '[]', 'gemini', ?, ?, 'Manager QA', ?, ?)`,
        )
        .run(
          projectId,
          leadId,
          version,
          input.qualifiedRevision ?? rev,
          JSON.stringify({ decision, score: decision === 'QUALIFIED' ? 85 : 0 }),
          input.model ?? 'gemini-2.5-flash',
          ts,
          input.inputTokens ?? null,
          input.outputTokens ?? null,
        ).lastInsertRowid,
    );
    db.prepare('UPDATE leads SET latest_run_id=? WHERE project_id=? AND id=?').run(
      runId,
      projectId,
      leadId,
    );
  }

  const stageSeq: Stage[] = input.stages ?? (input.stage ? [input.stage] : []);
  let prev: Stage = 'NEW';
  for (const s of stageSeq) {
    db.prepare(
      `INSERT INTO lead_status_events
        (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, ?, ?, NULL, 'Manager QA', ?, 'person', '')`,
    ).run(projectId, leadId, prev, s, ts);
    prev = s;
  }

  return leadId;
}

async function createFixture(options: { forceDecision?: 'QUALIFIED' | 'NOT_A_TARGET' } = {}) {
  const dir = tempDir();
  const origin = 'https://approval.example.com';
  const host = new URL(origin).host;
  let aiDecision: 'QUALIFIED' | 'NOT_A_TARGET' = options.forceDecision ?? 'QUALIFIED';

  const generate: Generate = async (_config, system, input, opts) => {
    if (system.includes('candidate official website domains')) return { domains: [] };
    if (system.includes('extract company facts')) return { fields: [], notes: [] };
    opts?.onUsage?.({ input_tokens: 4000, output_tokens: 800 });
    const { approved_training: snapshot } = input as {
      approved_training: TrainingSnapshot;
      lead: { name: string };
    };
    const isTarget = aiDecision === 'QUALIFIED';
    return {
      decision: aiDecision,
      score: isTarget ? 100 : 0,
      confidence: 90,
      summary: isTarget
        ? 'Meets all criteria with website evidence.'
        : 'Meets an exclusion on the updated rubric.',
      criteria: snapshot.rubric.criteria.map((criterion) => ({
        criterion,
        outcome: isTarget ? 'MATCH' : 'NO_MATCH',
        evidence: 'Confirmed on company website.',
        source_ids: ['E2'],
      })),
      exclusions: snapshot.rubric.exclusions.map((criterion) => ({
        criterion,
        outcome: !isTarget && criterion.includes('retail') ? 'MATCH' : 'NO_MATCH',
        ...(!isTarget && criterion.includes('retail') ? { trigger_quote: 'We operate in the retail industry.' } : {}),
        evidence: !isTarget && criterion.includes('retail') ? 'The company operates in retail.' : 'No exclusion met.',
        source_ids: ['E2'],
      })),
      gaps: [],
      next_steps: ['Follow up.'],
      outreach: {
        contact_name: '',
        contact_role: '',
        contact_source_ids: [],
        why_qualified: isTarget ? 'Strong industrial pump fit.' : '',
        call_script: isTarget ? 'Ask about engineering capacity.' : '',
      },
    };
  };

  const messages: TestMessage[] = [];
  const instance = createApp({
    sendMail: async (_config, message) => { messages.push(message); },
    dataDir: dir,
    origin,
    runJobs: false,
    generate,
    fetchWebsite: async (url) => ({
      url,
      content: 'Industrial pump manufacturer with in-house engineering team. We operate in the retail industry. ' + url,
      truncated: false,
      links: [],
    }),
  });
  const { app, db, qualificationJobs } = instance;

  const adminAgent = request.agent(app);
  const setup = await makeCaller(adminAgent, '', host)('post', '/auth/setup', {
    name: 'Manager QA',
    username: 'manager-qa',
    password: adminPassword,
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token, host);

  async function createUser(
    name: string,
    username: string,
    password: string,
    role: 'researcher' | 'sales',
  ) {
    const created = await admin('post', '/users', { name, username, password, role });
    assert.equal(created.status, 201, created.text);
    const agent = request.agent(app);
    const login = await makeCaller(agent, '', host)('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id: created.body.id as number,
      call: makeCaller(agent, login.body.csrf_token, host),
    };
  }

  const bda = await createUser('BDA One', 'bda-one', bdaPassword, 'researcher');
  const outsiderBda = await createUser('Outsider BDA', 'outsider-bda', bdaPassword, 'researcher');
  const sales = await createUser('Sales One', 'sales-one', salesPassword, 'sales');

  async function createPublishedProject(name: string, rubric = baseRubric): Promise<Project> {
    const pRes = await admin('post', '/projects', {
      name,
      description: name + ' desc',
      website: 'https://example.org',
    });
    assert.equal(pRes.status, 201, pRes.text);
    const id = pRes.body.id as number;

    const getP = async () => (await admin('get', `/projects/${id}`)).body.project as Project;
    const note = await admin('post', `/projects/${id}/sources`, {
      revision: (await getP()).revision,
      title: 'Brief',
      content:
        'Target industrial pump manufacturers with engineering teams and exclude bearing makers.',
    });
    assert.equal(note.status, 201, note.text);
    const site = await admin('post', `/projects/${id}/sources/website`, {
      revision: (await getP()).revision,
      url: 'https://example.org',
    });
    assert.equal(site.status, 201, site.text);
    const rub = await admin('put', `/projects/${id}/training/rubric`, {
      revision: (await getP()).revision,
      rubric,
    });
    assert.equal(rub.status, 200, rub.text);
    const pub = await admin('post', `/projects/${id}/training/publish`, {
      revision: rub.body.revision,
    });
    assert.equal(pub.status, 200, pub.text);
    return pub.body as Project;
  }

  const project = await createPublishedProject('Project Alpha');
  const otherProject = await createPublishedProject('Project Beta');

  const assignBda = await admin('put', `/users/${bda.id}/projects`, {
    project_ids: [project.id],
  });
  assert.equal(assignBda.status, 200, assignBda.text);
  const assignSales = await admin('put', `/users/${sales.id}/projects`, {
    project_ids: [project.id],
  });
  assert.equal(assignSales.status, 200, assignSales.text);

  return {
    app,
    db,
    messages,
    secrets: instance.secrets,
    dir,
    admin,
    bda,
    outsiderBda,
    sales,
    project,
    otherProject,
    qualificationJobs,
    setAiDecision: (d: 'QUALIFIED' | 'NOT_A_TARGET') => {
      aiDecision = d;
    },
    getProject: async (id = project.id) =>
      (await admin('get', `/projects/${id}`)).body.project as Project,
  };
}

test('1. Approve 3 pending suggestions: rubric gains 3 sentences, revision +1, rows APPROVED, active_version unchanged', async () => {
  const f = await createFixture();
  try {
    const before = await f.getProject();
    const s1 = insertSuggestion(f.db, before.id, {
      kind: 'CRITERION',
      feature_key: 'industry:dental clinic',
      rule_text: 'The company works in the dental clinic industry.',
    });
    const s2 = insertSuggestion(f.db, before.id, {
      kind: 'CRITERION',
      feature_key: 'country:uae',
      rule_text: 'The company is based in UAE.',
    });
    const s3 = insertSuggestion(f.db, before.id, {
      kind: 'EXCLUSION',
      feature_key: 'band:1-10',
      rule_text: 'The company has 1-10 employees.',
    });

    const res = await f.admin('post', `/projects/${before.id}/training/suggestions/approve`, {
      ids: [s1, s2, s3],
      revision: before.revision,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.approved, 3);
    assert.deepEqual(res.body.skipped, []);

    const after = res.body.project as Project;
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.active_version, before.active_version);
    assert.equal(after.trained_revision, before.trained_revision);
    assert.ok(after.rubric.criteria.includes('The company works in the dental clinic industry.'));
    assert.ok(after.rubric.criteria.includes('The company is based in UAE.'));
    assert.ok(after.rubric.exclusions.includes('The company has 1-10 employees.'));

    const rows = f.db
      .prepare(
        'SELECT id, status, decided_by, decided_at, approved_revision FROM rule_suggestions WHERE project_id=? AND id IN (?,?,?) ORDER BY id',
      )
      .all(before.id, s1, s2, s3) as Array<{
      id: number;
      status: string;
      decided_by: string | null;
      decided_at: string | null;
      approved_revision: number | null;
    }>;
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.status, 'APPROVED');
      assert.equal(row.decided_by, 'Manager QA');
      assert.ok(row.decided_at);
      assert.equal(row.approved_revision, after.revision);
    }

    // Audit recorded with count breakdown and NO rule text.
    const auditRow = f.db
      .prepare(
        "SELECT detail FROM audit_events WHERE project_id=? AND action='training.suggestions_approved' ORDER BY id DESC LIMIT 1",
      )
      .get(before.id) as { detail: string } | undefined;
    assert.ok(auditRow, 'expected training.suggestions_approved audit row');
    assert.match(auditRow.detail, /3 rules \(2 criteria, 1 exclusion\)/);
    assert.ok(!auditRow.detail.includes('dental clinic'));
    assert.ok(!auditRow.detail.includes('1-10 employees'));
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('2. Stale revision -> 409 nothing changes; cross-project id in batch -> 404 nothing approved', async () => {
  const f = await createFixture();
  try {
    const before = await f.getProject();
    const s1 = insertSuggestion(f.db, before.id, {
      feature_key: 'industry:medtech',
      rule_text: 'The company works in the medtech industry.',
    });
    const otherSug = insertSuggestion(f.db, f.otherProject.id, {
      feature_key: 'industry:aerospace',
      rule_text: 'The company works in the aerospace industry.',
    });

    // Stale revision -> 409.
    const staleRes = await f.admin('post', `/projects/${before.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: before.revision + 99,
    });
    assert.equal(staleRes.status, 409, staleRes.text);
    assert.match(staleRes.body.error, /changed in another session/i);

    // Non-pending suggestion alongside a pending one -> 404 for whole batch.
    const dismissedSug = insertSuggestion(f.db, before.id, {
      feature_key: 'industry:mining',
      rule_text: 'The company works in the mining industry.',
      status: 'DISMISSED',
    });
    const nonPendingRes = await f.admin(
      'post',
      `/projects/${before.id}/training/suggestions/approve`,
      { ids: [s1, dismissedSug], revision: before.revision },
    );
    assert.equal(nonPendingRes.status, 404, nonPendingRes.text);

    // Cross-project id alongside valid id -> 404 for whole batch.
    const crossRes = await f.admin('post', `/projects/${before.id}/training/suggestions/approve`, {
      ids: [s1, otherSug],
      revision: before.revision,
    });
    assert.equal(crossRes.status, 404, crossRes.text);

    // Nothing changed on project or suggestions.
    const after = await f.getProject();
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.rubric, before.rubric);
    const row1 = f.db
      .prepare('SELECT status, approved_revision FROM rule_suggestions WHERE id=?')
      .get(s1) as { status: string; approved_revision: number | null };
    assert.equal(row1.status, 'PENDING');
    assert.equal(row1.approved_revision, null);
    const rowOther = f.db
      .prepare('SELECT status FROM rule_suggestions WHERE id=?')
      .get(otherSug) as { status: string };
    assert.equal(rowOther.status, 'PENDING');
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('3. Batch exceeding 20 criteria -> 409 with clear message and nothing changes', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    // Fill rubric to 19 criteria.
    const nineteen = Array.from({ length: 19 }, (_, i) => `Existing criterion ${i + 1}.`);
    const saveRes = await f.admin('put', `/projects/${p.id}/training/rubric`, {
      revision: p.revision,
      rubric: { ...p.rubric, criteria: nineteen },
    });
    assert.equal(saveRes.status, 200, saveRes.text);
    const revBefore = saveRes.body.revision as number;

    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:robotics',
      rule_text: 'The company works in the robotics industry.',
    });
    const s2 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:optics',
      rule_text: 'The company works in the optics industry.',
    });

    // 19 + 2 = 21 criteria -> 409.
    const overRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1, s2],
      revision: revBefore,
    });
    assert.equal(overRes.status, 409, overRes.text);
    assert.equal(
      overRes.body.error,
      'The rubric can hold 20 criteria. Remove 1 before approving these.',
    );

    const after = await f.getProject();
    assert.equal(after.revision, revBefore);
    assert.equal(after.rubric.criteria.length, 19);
    const pendingCount = (
      f.db
        .prepare("SELECT COUNT(*) n FROM rule_suggestions WHERE project_id=? AND status='PENDING'")
        .get(p.id) as { n: number }
    ).n;
    assert.equal(pendingCount, 2);

    // Exclusions limit (20) is enforced the same way.
    const twentyExcl = Array.from({ length: 20 }, (_, i) => `Existing exclusion ${i + 1}.`);
    const saveExcl = await f.admin('put', `/projects/${p.id}/training/rubric`, {
      revision: after.revision,
      rubric: { ...after.rubric, exclusions: twentyExcl },
    });
    assert.equal(saveExcl.status, 200, saveExcl.text);
    const e1 = insertSuggestion(f.db, p.id, {
      kind: 'EXCLUSION',
      feature_key: 'industry:gambling',
      rule_text: 'The company works in the gambling industry.',
    });
    const overExcl = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [e1],
      revision: saveExcl.body.revision,
    });
    assert.equal(overExcl.status, 409, overExcl.text);
    assert.equal(
      overExcl.body.error,
      'The rubric can hold 20 exclusions. Remove 1 before approving these.',
    );
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('4. Duplicate of an existing criterion is listed in skipped and added once', async () => {
  const f = await createFixture();
  try {
    const before = await f.getProject();
    // Matches existing criterion 'Manufactures industrial pumps.' ignoring case and spacing.
    const dupSug = insertSuggestion(f.db, before.id, {
      kind: 'CRITERION',
      feature_key: 'industry:pumps',
      rule_text: '  MANUFACTURES   industrial pumps. ',
    });
    const freshSug = insertSuggestion(f.db, before.id, {
      kind: 'CRITERION',
      feature_key: 'country:germany',
      rule_text: 'The company is based in Germany.',
    });
    // Also duplicate of freshSug from second basis in same batch.
    const batchDupSug = insertSuggestion(f.db, before.id, {
      kind: 'CRITERION',
      basis: 'REPLIED_VS_NOT_A_FIT',
      feature_key: 'country:germany',
      rule_text: 'the company is based in   germany.',
    });

    const res = await f.admin('post', `/projects/${before.id}/training/suggestions/approve`, {
      ids: [dupSug, freshSug, batchDupSug],
      revision: before.revision,
    });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.approved, 1);
    assert.equal(res.body.skipped.length, 2);
    const skippedIds = res.body.skipped.map((s: { id: number }) => s.id);
    assert.ok(skippedIds.includes(dupSug));
    assert.ok(skippedIds.includes(batchDupSug));

    const criteria = (res.body.project as Project).rubric.criteria;
    assert.equal(
      criteria.filter((c) => c.toLowerCase().includes('manufactures')).length,
      1,
    );
    assert.equal(
      criteria.filter((c) => c.toLowerCase().includes('germany')).length,
      1,
    );
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('5. Roles: BDA can edit and publish but cannot approve or read impact, Sales denied; admin 200; outsider researcher 404', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:biotech',
      rule_text: 'The company works in the biotech industry.',
    });

    // Assigned researcher cannot approve batches or read impact.
    assert.equal(
      (
        await f.bda.call('post', `/projects/${p.id}/training/suggestions/approve`, {
          ids: [s1],
          revision: p.revision,
        })
      ).status,
      403,
    );
    assert.equal((await f.bda.call('get', `/projects/${p.id}/training/impact`)).status, 403);
    // Sales -> 403 on approve, impact, rubric PUT, publish.
    assert.equal(
      (
        await f.sales.call('post', `/projects/${p.id}/training/suggestions/approve`, {
          ids: [s1],
          revision: p.revision,
        })
      ).status,
      403,
    );
    assert.equal((await f.sales.call('get', `/projects/${p.id}/training/impact`)).status, 403);
    assert.equal(
      (
        await f.sales.call('put', `/projects/${p.id}/training/rubric`, {
          revision: p.revision,
          rubric: p.rubric,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.sales.call('post', `/projects/${p.id}/training/publish`, {
          revision: p.revision,
        })
      ).status,
      403,
    );

    // Unassigned researcher -> 404 on approve, impact, rubric PUT, publish.
    assert.equal(
      (
        await f.outsiderBda.call('post', `/projects/${p.id}/training/suggestions/approve`, {
          ids: [s1],
          revision: p.revision,
        })
      ).status,
      404,
    );
    assert.equal(
      (await f.outsiderBda.call('get', `/projects/${p.id}/training/impact`)).status,
      404,
    );
    assert.equal(
      (
        await f.outsiderBda.call('put', `/projects/${p.id}/training/rubric`, {
          revision: p.revision,
          rubric: p.rubric,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await f.outsiderBda.call('post', `/projects/${p.id}/training/publish`, {
          revision: p.revision,
        })
      ).status,
      404,
    );

    // Admin in View-as mode -> 403 on approve, rubric PUT and publish (read-only).
    const startViewAs = await f.admin('post', '/admin/view-as', { account_id: f.bda.id });
    assert.equal(startViewAs.status, 200, startViewAs.text);
    assert.equal(
      (
        await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
          ids: [s1],
          revision: p.revision,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.admin('put', `/projects/${p.id}/training/rubric`, {
          revision: p.revision,
          rubric: p.rubric,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.admin('post', `/projects/${p.id}/training/publish`, {
          revision: p.revision,
        })
      ).status,
      403,
    );
    const stopViewAs = await f.admin('delete', '/admin/view-as');
    assert.equal(stopViewAs.status, 200, stopViewAs.text);

    // Admin -> 200 on approve, impact, publish.
    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);
    const impRes = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(impRes.status, 200, impRes.text);
    const pubRes = await f.admin('post', `/projects/${p.id}/training/publish`, {
      revision: appRes.body.project.revision,
    });
    assert.equal(pubRes.status, 200, pubRes.text);

    const live = await f.getProject();
    const draft = await f.bda.call('put', '/projects/' + p.id + '/training/rubric', {
      revision: live.revision,
      rubric: { ...live.rubric, criteria: [...live.rubric.criteria, 'Provides cloud services.'] },
    });
    assert.equal(draft.status, 200, draft.text);
    assert.equal(draft.body.revision, live.revision + 1);
    const published = await f.bda.call('post', '/projects/' + p.id + '/training/publish', {
      revision: draft.body.revision,
    });
    assert.equal(published.status, 200, published.text);
    assert.equal(published.body.active_version, live.active_version! + 1);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('6. Impact numbers: 6 current, 3 old version, 1 raw, 1 archived, 1 disqualified -> 6 will_become_out_of_date, 3 already_out_of_date', async () => {
  const f = await createFixture();
  try {
    // Publish v2 so we have an older version (v1) and an active version (v2).
    const p1 = await f.getProject();
    const rub2 = await f.admin('put', `/projects/${p1.id}/training/rubric`, {
      revision: p1.revision,
      rubric: { ...p1.rubric, criteria: [...p1.rubric.criteria, 'Exports internationally.'] },
    });
    assert.equal(rub2.status, 200, rub2.text);
    const pub2 = await f.admin('post', `/projects/${p1.id}/training/publish`, {
      revision: rub2.body.revision,
    });
    assert.equal(pub2.status, 200, pub2.text);
    const activeVersion = pub2.body.active_version as number;
    assert.equal(activeVersion, 2);

    // 6 on active version & current revision (2 of them past Qualified: CONTACTED, WON).
    for (let i = 1; i <= 4; i++) {
      seedLeadWithRun(f.db, p1.id, {
        name: `Current Qualified ${i}`,
        trainingVersion: activeVersion,
        stage: 'QUALIFIED',
      });
    }
    seedLeadWithRun(f.db, p1.id, {
      name: 'Current Contacted',
      trainingVersion: activeVersion,
      stage: 'CONTACTED',
    });
    seedLeadWithRun(f.db, p1.id, {
      name: 'Current Won',
      trainingVersion: activeVersion,
      stage: 'WON',
    });

    // 3 on old version (1 of them REPLIED -> also counts in past_qualified).
    for (let i = 1; i <= 2; i++) {
      seedLeadWithRun(f.db, p1.id, {
        name: `Old Version ${i}`,
        trainingVersion: 1,
        stage: 'NEW',
      });
    }
    seedLeadWithRun(f.db, p1.id, {
      name: 'Old Version Replied',
      trainingVersion: 1,
      stage: 'REPLIED',
    });

    // 1 raw (no run), 1 archived (with run), 1 disqualified (with run) -> none counted.
    seedLeadWithRun(f.db, p1.id, { name: 'Raw Lead', withRun: false });
    seedLeadWithRun(f.db, p1.id, {
      name: 'Archived Lead',
      trainingVersion: activeVersion,
      archived: true,
      stage: 'CONTACTED',
    });
    seedLeadWithRun(f.db, p1.id, {
      name: 'Disqualified Lead',
      trainingVersion: activeVersion,
      status: 'DISQUALIFIED',
      stage: 'CONTACTED',
    });

    const res = await f.admin('get', `/projects/${p1.id}/training/impact`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.will_become_out_of_date, 6);
    assert.equal(res.body.already_out_of_date, 3);
    assert.equal(res.body.past_qualified, 3);
    assert.equal(res.body.estimate.runs, 9);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('7. Impact with unpublished draft rules gives the same will_become_out_of_date as before approving', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    for (let i = 1; i <= 5; i++) {
      seedLeadWithRun(f.db, p.id, {
        name: `Current Co ${i}`,
        trainingVersion: p.active_version!,
      });
    }
    const beforeImpact = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(beforeImpact.status, 200, beforeImpact.text);
    assert.equal(beforeImpact.body.will_become_out_of_date, 5);
    assert.equal(beforeImpact.body.already_out_of_date, 0);

    // Approve a pending suggestion so project has unpublished draft changes (revision != trained_revision).
    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:solar',
      rule_text: 'The company works in the solar industry.',
    });
    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);
    assert.notEqual(appRes.body.project.revision, appRes.body.project.trained_revision);

    const afterImpact = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(afterImpact.status, 200, afterImpact.text);
    assert.equal(afterImpact.body.will_become_out_of_date, 5);
    assert.equal(afterImpact.body.already_out_of_date, 0);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('8. Estimate: null tokens/cost when unrecorded; exact average with 4 runs; exact USD with price entry', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    // Seed 2 leads whose runs have NO token counts recorded.
    seedLeadWithRun(f.db, p.id, {
      name: 'No Tokens 1',
      trainingVersion: p.active_version!,
      inputTokens: null,
      outputTokens: null,
    });
    seedLeadWithRun(f.db, p.id, {
      name: 'No Tokens 2',
      trainingVersion: p.active_version!,
      inputTokens: null,
      outputTokens: null,
    });

    const noTok = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(noTok.status, 200, noTok.text);
    assert.deepEqual(noTok.body.estimate, {
      runs: 2,
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
    });

    // Seed 4 leads with known token counts:
    // input: 1000, 2000, 3000, 4000 -> avg 2500
    // output: 200, 400, 600, 800 -> avg 500
    // Total leads with runs = 6 -> est input = 15,000, est output = 3,000.
    const samples = [
      { inTok: 1000, outTok: 200 },
      { inTok: 2000, outTok: 400 },
      { inTok: 3000, outTok: 600 },
      { inTok: 4000, outTok: 800 },
    ];
    for (let i = 0; i < samples.length; i++) {
      seedLeadWithRun(f.db, p.id, {
        name: `Token Co ${i + 1}`,
        trainingVersion: p.active_version!,
        inputTokens: samples[i].inTok,
        outputTokens: samples[i].outTok,
        model: 'gemini-2.5-flash',
      });
    }

    // Without price table entry -> exact tokens, null cost.
    const noPrice = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(noPrice.status, 200, noPrice.text);
    assert.deepEqual(noPrice.body.estimate, {
      runs: 6,
      input_tokens: 15000,
      output_tokens: 3000,
      cost_usd: null,
    });

    // Set price table via 4.5 route: in_per_m = 2.0, out_per_m = 10.0
    // Hand calc: 15,000 * 2.0 / 1,000,000 + 3,000 * 10.0 / 1,000,000 = 0.03 + 0.03 = 0.06 USD.
    const priceRes = await f.admin('put', '/settings/ai-cost/prices', {
      prices: { 'gemini-2.5-flash': { in_per_m: 2.0, out_per_m: 10.0 } },
    });
    assert.equal(priceRes.status, 200, priceRes.text);

    const withPrice = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(withPrice.status, 200, withPrice.text);
    assert.deepEqual(withPrice.body.estimate, {
      runs: 6,
      input_tokens: 15000,
      output_tokens: 3000,
      cost_usd: 0.06,
    });
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('9. criteria_before / criteria_after and rules_added match the published vs draft rubric counts', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    assert.equal(p.rubric.criteria.length, 2);
    assert.equal(p.rubric.exclusions.length, 1);

    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:automotive',
      rule_text: 'The company works in the automotive industry.',
    });
    const s2 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'country:france',
      rule_text: 'The company is based in France.',
    });
    const s3 = insertSuggestion(f.db, p.id, {
      kind: 'EXCLUSION',
      feature_key: 'band:1-10',
      rule_text: 'The company has 1-10 employees.',
    });

    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1, s2, s3],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);

    const imp = await f.admin('get', `/projects/${p.id}/training/impact`);
    assert.equal(imp.status, 200, imp.text);
    assert.equal(imp.body.criteria_before, 2);
    assert.equal(imp.body.criteria_after, 4);
    assert.deepEqual(imp.body.rules_added, { criteria: 2, exclusions: 1 });
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('10. Publish after approving writes training_versions + training_version_rules once, none repeated on next publish', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:pharma',
      rule_text: 'The company works in the pharma industry.',
    });
    const s2 = insertSuggestion(f.db, p.id, {
      kind: 'EXCLUSION',
      feature_key: 'band:1-10',
      rule_text: 'The company has 1-10 employees.',
    });

    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1, s2],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);

    const pub2 = await f.admin('post', `/projects/${p.id}/training/publish`, {
      revision: appRes.body.project.revision,
    });
    assert.equal(pub2.status, 200, pub2.text);
    assert.equal(pub2.body.active_version, 2);

    const v2Rules = f.db
      .prepare(
        'SELECT version, suggestion_id, kind, rule_text FROM training_version_rules WHERE project_id=? AND version=2 ORDER BY suggestion_id',
      )
      .all(p.id) as Array<{
      version: number;
      suggestion_id: number;
      kind: string;
      rule_text: string;
    }>;
    assert.deepEqual(v2Rules, [
      {
        version: 2,
        suggestion_id: s1,
        kind: 'CRITERION',
        rule_text: 'The company works in the pharma industry.',
      },
      {
        version: 2,
        suggestion_id: s2,
        kind: 'EXCLUSION',
        rule_text: 'The company has 1-10 employees.',
      },
    ]);

    // Project endpoint & version endpoint expose added_rules for version history.
    const projRes = await f.admin('get', `/projects/${p.id}`);
    assert.equal(projRes.status, 200, projRes.text);
    const v2Meta = projRes.body.versions.find((v: { version: number }) => v.version === 2);
    assert.equal(v2Meta.added_rules.length, 2);

    // Edit rubric manually and publish v3 -> none of v2's suggestions repeated!
    const editRes = await f.admin('put', `/projects/${p.id}/training/rubric`, {
      revision: pub2.body.revision,
      rubric: { ...pub2.body.rubric, summary: 'Updated business summary for v3.' },
    });
    assert.equal(editRes.status, 200, editRes.text);
    const pub3 = await f.admin('post', `/projects/${p.id}/training/publish`, {
      revision: editRes.body.revision,
    });
    assert.equal(pub3.status, 200, pub3.text);
    assert.equal(pub3.body.active_version, 3);

    const v3Rules = f.db
      .prepare('SELECT * FROM training_version_rules WHERE project_id=? AND version=3')
      .all(p.id);
    assert.equal(v3Rules.length, 0);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('11. Requalify after publish: POST qualification-jobs scope=stale covers will_become + already_out_of_date; researcher 403', async () => {
  const f = await createFixture();
  try {
    // Publish v2 so we can seed leads on v2 and v1.
    const p1 = await f.getProject();
    const rub2 = await f.admin('put', `/projects/${p1.id}/training/rubric`, {
      revision: p1.revision,
      rubric: { ...p1.rubric, criteria: [...p1.rubric.criteria, 'Has ISO 9001 certification.'] },
    });
    assert.equal(rub2.status, 200, rub2.text);
    const pub2 = await f.admin('post', `/projects/${p1.id}/training/publish`, {
      revision: rub2.body.revision,
    });
    assert.equal(pub2.status, 200, pub2.text);

    // 4 current (v2), 2 old (v1), 1 raw, 1 archived, 1 disqualified.
    for (let i = 1; i <= 4; i++) {
      seedLeadWithRun(f.db, p1.id, {
        name: `V2 Co ${i}`,
        website: `https://v2co${i}.example`,
        trainingVersion: 2,
      });
    }
    for (let i = 1; i <= 2; i++) {
      seedLeadWithRun(f.db, p1.id, {
        name: `V1 Co ${i}`,
        website: `https://v1co${i}.example`,
        trainingVersion: 1,
      });
    }
    seedLeadWithRun(f.db, p1.id, { name: 'Raw Co', withRun: false });
    seedLeadWithRun(f.db, p1.id, { name: 'Archived Co', trainingVersion: 2, archived: true });
    seedLeadWithRun(f.db, p1.id, {
      name: 'Disqualified Co',
      trainingVersion: 2,
      status: 'DISQUALIFIED',
    });

    // Approve a suggestion, check impact, then publish v3.
    const s1 = insertSuggestion(f.db, p1.id, {
      kind: 'CRITERION',
      feature_key: 'country:uk',
      rule_text: 'The company is based in UK.',
    });
    const appRes = await f.admin('post', `/projects/${p1.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: pub2.body.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);

    const impRes = await f.admin('get', `/projects/${p1.id}/training/impact`);
    assert.equal(impRes.status, 200, impRes.text);
    const expectedTotal =
      (impRes.body.will_become_out_of_date as number) +
      (impRes.body.already_out_of_date as number);
    assert.equal(expectedTotal, 6);

    const pub3 = await f.admin('post', `/projects/${p1.id}/training/publish`, {
      revision: appRes.body.project.revision,
    });
    assert.equal(pub3.status, 200, pub3.text);

    // Researcher gets 403 on project-wide stale job.
    const bdaJob = await f.bda.call('post', `/projects/${p1.id}/qualification-jobs`, {
      scope: 'stale',
    });
    assert.equal(bdaJob.status, 403, bdaJob.text);

    // Admin starts stale job -> total matches impact sum.
    const jobRes = await f.admin('post', `/projects/${p1.id}/qualification-jobs`,
      await confirmedBatch(f, f.messages, f.admin, p1.id, expectedTotal, { scope: 'stale' }),
    );
    assert.equal(jobRes.status, 201, jobRes.text);
    assert.equal(jobRes.body.job.total, expectedTotal);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('12. Stage safety: Contacted/Qualified company requalified as NOT_A_TARGET keeps stage and shows flag; New company unaffected', async () => {
  const f = await createFixture({ forceDecision: 'QUALIFIED' });
  try {
    const p = await f.getProject();

    // Create 3 leads with websites and qualify all 3 under v1 -> QUALIFIED.
    const makeLead = async (name: string, website: string) => {
      const res = await f.admin('post', `/projects/${p.id}/leads`, { name, website });
      assert.equal(res.status, 201, res.text);
      const lead = res.body as Lead;
      const q = await f.admin('post', `/projects/${p.id}/leads/${lead.id}/qualify`, {});
      assert.equal(q.status, 200, q.text);
      assert.equal(q.body.result.decision, 'QUALIFIED');
      return lead;
    };

    const contactedLead = await makeLead('Contacted Pump Co', 'https://contacted-pump.example');
    const qualifiedLead = await makeLead('Qualified Pump Co', 'https://qualified-pump.example');
    const newLead = await makeLead('New Pump Co', 'https://new-pump.example');

    for (const lead of [contactedLead, qualifiedLead]) checkedCompany(f.db,p.id,lead.id);
    // Move contactedLead to QUALIFIED then CONTACTED; move qualifiedLead to QUALIFIED; leave newLead at NEW.
    let mv = await f.admin('put', `/projects/${p.id}/leads/${contactedLead.id}/pipeline-status`, {
      from: 'NEW',
      status: 'QUALIFIED',
    });
    assert.equal(mv.status, 200, mv.text);
    mv = await f.admin('put', `/projects/${p.id}/leads/${contactedLead.id}/pipeline-status`, {
      from: 'QUALIFIED',
      status: 'CONTACTED',
    });
    assert.equal(mv.status, 200, mv.text);

    mv = await f.admin('put', `/projects/${p.id}/leads/${qualifiedLead.id}/pipeline-status`, {
      from: 'NEW',
      status: 'QUALIFIED',
    });
    assert.equal(mv.status, 200, mv.text);

    // Approve a new rule and publish v2.
    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'EXCLUSION',
      feature_key: 'industry:retail',
      rule_text: 'The company works in the retail industry.',
    });
    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);
    const pub2 = await f.admin('post', `/projects/${p.id}/training/publish`, {
      revision: appRes.body.project.revision,
    });
    assert.equal(pub2.status, 200, pub2.text);

    // Now the AI returns NOT_A_TARGET on v2! Requalify via qualification job.
    f.setAiDecision('NOT_A_TARGET');
    const startJob = await f.admin('post', `/projects/${p.id}/qualification-jobs`,
      await confirmedBatch(f, f.messages, f.admin, p.id, 3, { scope: 'stale' }),
    );
    assert.equal(startJob.status, 201, startJob.text);
    await f.qualificationJobs.drain(p.id);

    // Check Contacted company: keeps CONTACTED stage, shows flag!
    const contactedAfter = await f.admin('get', `/projects/${p.id}/leads/${contactedLead.id}`);
    assert.equal(contactedAfter.status, 200, contactedAfter.text);
    assert.equal(contactedAfter.body.stage, 'CONTACTED');
    assert.equal(contactedAfter.body.status, 'NOT_A_TARGET');
    assert.equal(contactedAfter.body.result_changed_after_retraining, true);

    // Check Qualified company: keeps QUALIFIED stage, shows flag!
    const qualifiedAfter = await f.admin('get', `/projects/${p.id}/leads/${qualifiedLead.id}`);
    assert.equal(qualifiedAfter.status, 200, qualifiedAfter.text);
    assert.equal(qualifiedAfter.body.stage, 'QUALIFIED');
    assert.equal(qualifiedAfter.body.status, 'NOT_A_TARGET');
    assert.equal(qualifiedAfter.body.result_changed_after_retraining, true);

    // Check New company: keeps NEW stage, flag is false!
    const newAfter = await f.admin('get', `/projects/${p.id}/leads/${newLead.id}`);
    assert.equal(newAfter.status, 200, newAfter.text);
    assert.equal(newAfter.body.stage, 'NEW');
    assert.equal(newAfter.body.status, 'NOT_A_TARGET');
    assert.equal(newAfter.body.result_changed_after_retraining, false);

    // Lead list also exposes the exact same flags.
    const listRes = await f.admin('get', `/projects/${p.id}/leads`);
    assert.equal(listRes.status, 200, listRes.text);
    const byId = new Map<number, Lead>(
      (listRes.body.leads as Lead[]).map((l) => [l.id, l]),
    );
    assert.equal(byId.get(contactedLead.id)?.result_changed_after_retraining, true);
    assert.equal(byId.get(qualifiedLead.id)?.result_changed_after_retraining, true);
    assert.equal(byId.get(newLead.id)?.result_changed_after_retraining, false);

    // Resolving the outreach hold clears the flag while keeping stage Contacted.
    const kept = await f.admin(
      'post',
      `/projects/${p.id}/leads/${contactedLead.id}/outreach-hold`,
      { run_id: contactedAfter.body.latest_run_id, action: 'keep' },
    );
    assert.equal(kept.status, 200, kept.text);
    const reviewRes = await f.admin('get', `/projects/${p.id}/leads/${contactedLead.id}`);
    assert.equal(reviewRes.body.stage, 'CONTACTED');
    assert.equal(reviewRes.body.result_changed_after_retraining, false);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('13. Approving never writes to qualification_runs, reviews or lead statuses', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    seedLeadWithRun(f.db, p.id, {
      name: 'Untouched Lead 1',
      trainingVersion: p.active_version!,
      status: 'QUALIFIED',
    });
    seedLeadWithRun(f.db, p.id, {
      name: 'Untouched Lead 2',
      trainingVersion: p.active_version!,
      status: 'NEEDS_REVIEW',
    });

    const runsBefore = (
      f.db.prepare('SELECT COUNT(*) n FROM qualification_runs').get() as { n: number }
    ).n;
    const reviewsBefore = (
      f.db.prepare('SELECT COUNT(*) n FROM reviews').get() as { n: number }
    ).n;
    const statusesBefore = f.db
      .prepare('SELECT id, status, score, latest_run_id FROM leads WHERE project_id=? ORDER BY id')
      .all(p.id);

    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:energy',
      rule_text: 'The company works in the energy industry.',
    });
    const res = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: p.revision,
    });
    assert.equal(res.status, 200, res.text);

    const runsAfter = (
      f.db.prepare('SELECT COUNT(*) n FROM qualification_runs').get() as { n: number }
    ).n;
    const reviewsAfter = (
      f.db.prepare('SELECT COUNT(*) n FROM reviews').get() as { n: number }
    ).n;
    const statusesAfter = f.db
      .prepare('SELECT id, status, score, latest_run_id FROM leads WHERE project_id=? ORDER BY id')
      .all(p.id);

    assert.equal(runsAfter, runsBefore);
    assert.equal(reviewsAfter, reviewsBefore);
    assert.deepEqual(statusesAfter, statusesBefore);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('14. Project deletion removes training_version_rules and rule_suggestions with clean foreign_key_check', async () => {
  const f = await createFixture();
  try {
    const p = await f.getProject();
    const s1 = insertSuggestion(f.db, p.id, {
      kind: 'CRITERION',
      feature_key: 'industry:marine',
      rule_text: 'The company works in the marine industry.',
    });
    const otherSug = insertSuggestion(f.db, f.otherProject.id, {
      kind: 'CRITERION',
      feature_key: 'industry:marine',
      rule_text: 'The company works in the marine industry.',
    });

    const appRes = await f.admin('post', `/projects/${p.id}/training/suggestions/approve`, {
      ids: [s1],
      revision: p.revision,
    });
    assert.equal(appRes.status, 200, appRes.text);
    const pubRes = await f.admin('post', `/projects/${p.id}/training/publish`, {
      revision: appRes.body.project.revision,
    });
    assert.equal(pubRes.status, 200, pubRes.text);

    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM training_version_rules WHERE project_id=?')
          .get(p.id) as { n: number }
      ).n,
      1,
    );

    const del = await f.admin('delete', `/projects/${p.id}`, { confirm_name: p.name });
    assert.equal(del.status, 200, del.text);

    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM training_version_rules WHERE project_id=?')
          .get(p.id) as { n: number }
      ).n,
      0,
    );
    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM rule_suggestions WHERE project_id=?')
          .get(p.id) as { n: number }
      ).n,
      0,
    );
    // Other project's suggestion stays untouched.
    assert.equal(
      (
        f.db
          .prepare('SELECT COUNT(*) n FROM rule_suggestions WHERE id=?')
          .get(otherSug) as { n: number }
      ).n,
      1,
    );
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    cleanup(f.dir, f.db);
  }
});
