import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { nameKey, now, type DB } from '../server/database';
import type { Generate } from '../server/ai';
import {
  CRITERION_SHARE,
  EXCLUSION_SHARE,
  LIFT,
  MIN_PER_SIDE,
  MIN_WITH,
  employeeBand,
  featuresOf,
} from '../shared/rule-suggestions';
import type { Stage } from '../shared/stages';

process.env.GEMINI_API_KEY = '';
process.env.LLM_API_KEY = '';
process.env.OPENAI_API_KEY = '';
delete process.env.INNOVISTA_SETUP_TOKEN;
delete process.env.IMT_STAGE_MIGRATION;

const adminPassword = 'Disposable-rulesug-admin-2026';
const bdaPassword = 'Disposable-rulesug-bda-2026';
const salesPassword = 'Disposable-rulesug-sales-2026';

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

function tempDir(prefix = 'innovista-rule-suggestions-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir: string, db?: { open: boolean; close: () => void }) {
  if (db?.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface LeadSeed {
  name: string;
  country?: string;
  industry?: string;
  employee_count?: string;
  service_fit?: Array<{ category: string; fit: 'GOOD' | 'POSSIBLE' }>;
  stages: Stage[];
  archived?: boolean;
  siteHealthLines?: string[];
}

function seedLead(db: DB, projectId: number, seed: LeadSeed): number {
  const ts = now();
  const leadId = Number(
    db
      .prepare(
        `INSERT INTO leads
          (project_id, name, name_key, website, website_key, country, industry, employee_count,
           service_fit, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectId,
        seed.name,
        nameKey(seed.name) || 'lead',
        seed.country ?? '',
        seed.industry ?? '',
        seed.employee_count ?? '',
        JSON.stringify(seed.service_fit ?? []),
        seed.archived ? ts : null,
        ts,
        ts,
      ).lastInsertRowid,
  );

  let prev: Stage = 'NEW';
  for (const stage of seed.stages) {
    db.prepare(
      `INSERT INTO lead_status_events
        (project_id, lead_id, from_status, to_status, created_by_id, created_by, created_at, cause, reason)
       VALUES (?, ?, ?, ?, NULL, 'IMT', ?, 'person', '')`,
    ).run(projectId, leadId, prev, stage, ts);
    prev = stage;
  }

  if (seed.siteHealthLines && seed.siteHealthLines.length > 0) {
    const versionRow = db
      .prepare('SELECT version FROM training_versions WHERE project_id=? ORDER BY version DESC LIMIT 1')
      .get(projectId) as { version: number } | undefined;
    let version = versionRow?.version;
    if (!version) {
      version = 1;
      db.prepare(
        `INSERT INTO training_versions (project_id, version, revision, snapshot_json, created_at, created_by)
         VALUES (?, 1, 1, '{}', ?, 'Manager QA')`,
      ).run(projectId, ts);
    }
    const evidence = [
      {
        id: 'E1',
        kind: 'site_health',
        title: 'Website health',
        url: 'https://example.com',
        captured_at: ts,
        content: seed.siteHealthLines.join('\n'),
      },
    ];
    const runId = Number(
      db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id, lead_id, training_version, lead_revision, result_json, evidence_json,
             provider, model, created_at, created_by)
           VALUES (?, ?, ?, 1, '{}', ?, 'test', 'test', ?, 'Manager QA')`,
        )
        .run(projectId, leadId, version, JSON.stringify(evidence), ts).lastInsertRowid,
    );
    db.prepare('UPDATE leads SET latest_run_id=? WHERE project_id=? AND id=?').run(
      runId,
      projectId,
      leadId,
    );
  }

  return leadId;
}

async function createFixture() {
  const dir = tempDir();
  const origin = 'https://suggestions.example.com';
  const host = new URL(origin).host;
  let aiCalls = 0;
  const noAi: Generate = async () => {
    aiCalls += 1;
    throw new Error('This suite must never call a provider.');
  };
  const instance = createApp({ dataDir: dir, origin, generate: noAi });
  const { app, db } = instance;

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

  const p1Res = await admin('post', '/projects', {
    name: 'Project Alpha',
    description: 'Alpha',
  });
  assert.equal(p1Res.status, 201, p1Res.text);
  const projectId = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', {
    name: 'Project Beta',
    description: 'Beta',
  });
  assert.equal(p2Res.status, 201, p2Res.text);
  const otherProjectId = p2Res.body.id as number;

  const assignP1 = await admin('put', `/users/${bda.id}/projects`, { project_ids: [projectId] });
  assert.equal(assignP1.status, 200, assignP1.text);
  const assignSales = await admin('put', `/users/${sales.id}/projects`, {
    project_ids: [projectId],
  });
  assert.equal(assignSales.status, 200, assignSales.text);

  return {
    app,
    db,
    dir,
    admin,
    bda,
    outsiderBda,
    sales,
    projectId,
    otherProjectId,
    getAiCalls: () => aiCalls,
  };
}

test('1. 8 WON and 12 LOST with 7/8 WON and 1/12 LOST dental clinic yields one PENDING CRITERION', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 7; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'Dental Clinic',
        stages: ['WON'],
      });
    }
    seedLead(f.db, f.projectId, {
      name: 'Won Other',
      industry: 'logistics',
      stages: ['WON'],
    });
    seedLead(f.db, f.projectId, {
      name: 'Lost Clinic 1',
      industry: 'dental clinic',
      stages: ['LOST'],
    });
    for (let i = 2; i <= 12; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Other ${i}`,
        industry: `other sector ${i}`,
        stages: ['LOST'],
      });
    }

    const beforeRubric = (
      f.db.prepare('SELECT rubric_json FROM projects WHERE id=?').get(f.projectId) as {
        rubric_json: string;
      }
    ).rubric_json;

    const res = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.bases[0].basis, 'WON_VS_LOST');
    assert.equal(res.body.bases[0].positive, 8);
    assert.equal(res.body.bases[0].negative, 12);
    assert.equal(res.body.bases[0].ready, true);
    assert.equal(res.body.bases[0].need_per_side, MIN_PER_SIDE);

    assert.equal(res.body.items.length, 1);
    const item = res.body.items[0];
    assert.equal(item.kind, 'CRITERION');
    assert.equal(item.basis, 'WON_VS_LOST');
    assert.equal(item.status, 'PENDING');
    assert.equal(item.with_positive, 7);
    assert.equal(item.total_positive, 8);
    assert.equal(item.with_negative, 1);
    assert.equal(item.total_negative, 12);
    assert.equal(item.rule_text, 'The company works in the dental clinic industry.');
    assert.equal(item.companies.positive.length, 7);
    assert.equal(item.companies.negative.length, 1);
    assert.equal(item.companies.negative[0].name, 'Lost Clinic 1');

    const dbRow = f.db
      .prepare('SELECT feature_key, status FROM rule_suggestions WHERE project_id=? AND id=?')
      .get(f.projectId, item.id) as { feature_key: string; status: string };
    assert.equal(dbRow.feature_key, 'industry:dental clinic');
    assert.equal(dbRow.status, 'PENDING');

    // Suggestion never mutates the rubric.
    const afterRubric = (
      f.db.prepare('SELECT rubric_json FROM projects WHERE id=?').get(f.projectId) as {
        rubric_json: string;
      }
    ).rubric_json;
    assert.equal(afterRubric, beforeRubric);
    assert.equal(f.getAiCalls(), 0);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('2. A feature on 3 companies in all (below MIN_WITH) yields nothing', async () => {
  const f = await createFixture();
  try {
    assert.equal(MIN_WITH, 4);
    assert.equal(CRITERION_SHARE, 0.7);
    assert.equal(LIFT, 2);
    assert.equal(EXCLUSION_SHARE, 0.85);

    for (let i = 1; i <= 3; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Rare ${i}`,
        industry: 'rare niche',
        stages: ['WON'],
      });
    }
    for (let i = 4; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Blank ${i}`,
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Blank ${i}`,
        stages: ['LOST'],
      });
    }

    const res = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.bases[0].ready, true);
    assert.deepEqual(res.body.items, []);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('3. 4 WON and 20 LOST: bases[0].ready=false, items=[], counts shown', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 4; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 20; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Co ${i}`,
        industry: 'logistics',
        stages: ['LOST'],
      });
    }

    const res = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.bases[0], {
      basis: 'WON_VS_LOST',
      positive: 4,
      negative: 20,
      ready: false,
      need_per_side: 5,
    });
    assert.deepEqual(res.body.items, []);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('4. Exclusion: 6/12 negatives and 0/8 positives yields EXCLUSION; 1/8 positives (0.125) does not', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 8; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Co ${i}`,
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Retail ${i}`,
        industry: 'small retail',
        stages: ['LOST'],
      });
    }
    for (let i = 7; i <= 12; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Other ${i}`,
        stages: ['LOST'],
      });
    }

    const res1 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res1.status, 200, res1.text);
    assert.equal(res1.body.items.length, 1);
    assert.equal(res1.body.items[0].kind, 'EXCLUSION');
    assert.equal(res1.body.items[0].with_positive, 0);
    assert.equal(res1.body.items[0].with_negative, 6);
    assert.equal(res1.body.items[0].rule_text, 'The company works in the small retail industry.');

    // Give 1 of the 8 WON leads the same industry -> positive rate 1/8 = 0.125 > 0.1 -> no longer passes.
    f.db
      .prepare("UPDATE leads SET industry='small retail' WHERE project_id=? AND name='Won Co 1'")
      .run(f.projectId);

    const res2 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res2.status, 200, res2.text);
    assert.deepEqual(res2.body.items, []);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('5. Band parsing: "50-100" -> 11-50, "1,200+" -> 1000+, "n/a" -> none', () => {
  assert.equal(employeeBand('50-100'), '11-50');
  assert.equal(employeeBand('1,200+'), '1000+');
  assert.equal(employeeBand('n/a'), null);
  assert.equal(employeeBand(''), null);
  assert.equal(employeeBand('0'), null);
  assert.equal(employeeBand('1'), '1-10');
  assert.equal(employeeBand('10'), '1-10');
  assert.equal(employeeBand('11'), '11-50');
  assert.equal(employeeBand('51'), '51-200');
  assert.equal(employeeBand('200'), '51-200');
  assert.equal(employeeBand('201'), '201-1000');
  assert.equal(employeeBand('1000'), '201-1000');
  assert.equal(employeeBand('1001'), '1000+');

  const f1 = featuresOf(
    { country: ' UAE ', industry: 'Dental Clinic', employee_count: '50-100', service_fit: '[]' },
    [],
  );
  assert.ok(f1.has('band:11-50'));
  assert.ok(f1.has('country:uae'));
  assert.ok(f1.has('industry:dental clinic'));

  const f2 = featuresOf(
    { country: '', industry: 'ab', employee_count: 'n/a', service_fit: '[]' },
    [],
  );
  assert.equal(f2.size, 0);
});

test('6. REPLIED_VS_NOT_A_FIT: Replied then LOST is positive; NOT_A_FIT is negative; CONTACTED is neither', async () => {
  const f = await createFixture();
  try {
    // 5 companies that reached Replied (one later LOST, one archived) -> all positive.
    seedLead(f.db, f.projectId, {
      name: 'Replied Then Lost',
      country: 'United Arab Emirates',
      stages: ['CONTACTED', 'REPLIED', 'LOST'],
    });
    for (let i = 2; i <= 5; i++) {
      seedLead(f.db, f.projectId, {
        name: `Replied Co ${i}`,
        country: 'United Arab Emirates',
        stages: ['REPLIED'],
        archived: i === 5,
      });
    }
    // 5 NOT_A_FIT companies -> negative.
    for (let i = 1; i <= 5; i++) {
      seedLead(f.db, f.projectId, {
        name: `Not Fit Co ${i}`,
        country: 'Germany',
        stages: ['NOT_A_FIT'],
      });
    }
    // 3 CONTACTED-only companies -> in neither group.
    for (let i = 1; i <= 3; i++) {
      seedLead(f.db, f.projectId, {
        name: `Contacted Only ${i}`,
        country: 'United Arab Emirates',
        stages: ['CONTACTED'],
      });
    }

    const res = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res.status, 200, res.text);
    const basis2 = res.body.bases.find(
      (b: { basis: string }) => b.basis === 'REPLIED_VS_NOT_A_FIT',
    );
    assert.deepEqual(basis2, {
      basis: 'REPLIED_VS_NOT_A_FIT',
      positive: 5,
      negative: 5,
      ready: true,
      need_per_side: 5,
    });
    const item = res.body.items.find(
      (x: { basis: string; kind: string }) =>
        x.basis === 'REPLIED_VS_NOT_A_FIT' && x.kind === 'CRITERION',
    );
    assert.ok(item, 'expected CRITERION suggestion for UAE on REPLIED_VS_NOT_A_FIT');
    assert.equal(item.with_positive, 5);
    assert.equal(item.total_positive, 5);
    assert.equal(item.with_negative, 0);
    assert.equal(item.total_negative, 5);
    assert.equal(item.rule_text, 'The company is based in United Arab Emirates.');
    const positiveNames = item.companies.positive.map((c: { name: string }) => c.name);
    assert.ok(positiveNames.includes('Replied Then Lost'));
    assert.ok(positiveNames.includes('Replied Co 5'));
    assert.ok(!positiveNames.includes('Contacted Only 1'));
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('7. Rule already in rubric (different case/spacing) is skipped; approved feature_key is not suggested again', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 7; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        country: 'United Arab Emirates',
        stages: ['WON'],
      });
    }
    seedLead(f.db, f.projectId, {
      name: 'Won Plain',
      stages: ['WON'],
    });
    for (let i = 1; i <= 8; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Co ${i}`,
        stages: ['LOST'],
      });
    }

    // Put the dental clinic sentence in the rubric with different case and extra spaces.
    const project = f.db
      .prepare('SELECT revision, rubric_json FROM projects WHERE id=?')
      .get(f.projectId) as { revision: number; rubric_json: string };
    const rubric = JSON.parse(project.rubric_json);
    rubric.criteria = ['  THE COMPANY   works in the DENTAL clinic industry.  '];
    f.db
      .prepare('UPDATE projects SET rubric_json=?, revision=revision+1 WHERE id=?')
      .run(JSON.stringify(rubric), f.projectId);

    // Mark country:united arab emirates as already APPROVED.
    f.db
      .prepare(
        `INSERT INTO rule_suggestions
          (project_id, kind, basis, feature_key, rule_text, with_positive, total_positive,
           with_negative, total_negative, lead_ids_json, status, project_revision, computed_at,
           decided_by, decided_at, approved_revision)
         VALUES (?, 'CRITERION', 'WON_VS_LOST', 'country:united arab emirates',
                 'The company is based in United Arab Emirates.', 6, 8, 0, 8,
                 '{"positive":[],"negative":[]}', 'APPROVED', 1, ?, 'Manager QA', ?, 2)`,
      )
      .run(f.projectId, now(), now());

    const res = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual(res.body.items, []);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('8. Refresh twice adds no rows; changed data updates counts; failing pending row becomes STALE', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Other ${i}`,
        stages: ['LOST'],
      });
    }

    const r1 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.body.items.length, 1);
    const id1 = r1.body.items[0].id as number;
    assert.equal(r1.body.items[0].with_positive, 6);
    assert.equal(r1.body.items[0].total_positive, 6);

    // Second refresh with identical data adds no rows and keeps same id.
    const r2 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r2.status, 200, r2.text);
    assert.equal(r2.body.items.length, 1);
    assert.equal(r2.body.items[0].id, id1);
    const countAfter2 = (
      f.db
        .prepare('SELECT COUNT(*) n FROM rule_suggestions WHERE project_id=?')
        .get(f.projectId) as { n: number }
    ).n;
    assert.equal(countAfter2, 1);

    // Add 1 more WON dental clinic -> counts update on the same PENDING row.
    seedLead(f.db, f.projectId, {
      name: 'Won Clinic 7',
      industry: 'dental clinic',
      stages: ['WON'],
    });
    const r3 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r3.status, 200, r3.text);
    assert.equal(r3.body.items.length, 1);
    assert.equal(r3.body.items[0].id, id1);
    assert.equal(r3.body.items[0].with_positive, 7);
    assert.equal(r3.body.items[0].total_positive, 7);

    // Add 6 LOST dental clinics so share drops below 0.7 -> row becomes STALE.
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['LOST'],
      });
    }
    const r4 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r4.status, 200, r4.text);
    assert.deepEqual(r4.body.items, []);
    const staleRow = f.db
      .prepare('SELECT status FROM rule_suggestions WHERE project_id=? AND id=?')
      .get(f.projectId, id1) as { status: string };
    assert.equal(staleRow.status, 'STALE');
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('9. Dismissed with 20 companies stays dismissed at 25 and reopens as PENDING at 30', async () => {
  const f = await createFixture();
  try {
    // 8 WON (7 dental clinic) + 12 LOST (1 dental clinic) = 20 total.
    for (let i = 1; i <= 7; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    seedLead(f.db, f.projectId, { name: 'Won Plain', stages: ['WON'] });
    seedLead(f.db, f.projectId, {
      name: 'Lost Clinic 1',
      industry: 'dental clinic',
      stages: ['LOST'],
    });
    for (let i = 2; i <= 12; i++) {
      seedLead(f.db, f.projectId, { name: `Lost Plain ${i}`, stages: ['LOST'] });
    }

    const r1 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r1.body.items.length, 1);
    const firstId = r1.body.items[0].id as number;

    const dis = await f.admin(
      'post',
      `/projects/${f.projectId}/training/suggestions/${firstId}/dismiss`,
    );
    assert.equal(dis.status, 200, dis.text);

    // Dismissing again or editing a dismissed suggestion is 409.
    const disAgain = await f.admin(
      'post',
      `/projects/${f.projectId}/training/suggestions/${firstId}/dismiss`,
    );
    assert.equal(disAgain.status, 409);
    const editDis = await f.admin('put', `/projects/${f.projectId}/training/suggestions/${firstId}`, {
      rule_text: 'Updated sentence.',
    });
    assert.equal(editDis.status, 409);

    const dismissedRow = f.db
      .prepare('SELECT status, dismissed_total, decided_by FROM rule_suggestions WHERE project_id=? AND id=?')
      .get(f.projectId, firstId) as {
      status: string;
      dismissed_total: number;
      decided_by: string;
    };
    assert.equal(dismissedRow.status, 'DISMISSED');
    assert.equal(dismissedRow.dismissed_total, 20);
    assert.equal(dismissedRow.decided_by, 'Manager QA');

    // Audit event recorded.
    const auditRow = f.db
      .prepare("SELECT action FROM audit_events WHERE project_id=? AND action='training.suggestion_dismissed'")
      .get(f.projectId) as { action: string } | undefined;
    assert.ok(auditRow, 'expected training.suggestion_dismissed audit event');

    // Add 5 more companies -> total 25 (< 30): stays dismissed.
    for (let i = 1; i <= 3; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Extra ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 2; i++) {
      seedLead(f.db, f.projectId, { name: `Lost Extra ${i}`, stages: ['LOST'] });
    }
    const r25 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r25.status, 200, r25.text);
    assert.deepEqual(r25.body.items, []);

    // Add 5 more companies -> total 30 (>= 20 * 1.5): reopens as new PENDING row.
    for (let i = 4; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Extra ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 3; i <= 4; i++) {
      seedLead(f.db, f.projectId, { name: `Lost Extra ${i}`, stages: ['LOST'] });
    }
    const r30 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r30.status, 200, r30.text);
    assert.equal(r30.body.items.length, 1);
    assert.notEqual(r30.body.items[0].id, firstId);
    assert.equal(r30.body.items[0].status, 'PENDING');
    assert.equal(r30.body.items[0].total_positive + r30.body.items[0].total_negative, 30);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('10. Access: BDA 200 GET / 403 write; Sales 403 all; outsider BDA 404 all; cross-project id 404', async () => {
  const f = await createFixture();
  try {
    // Seed passing suggestions in both project 1 and project 2.
    for (const pid of [f.projectId, f.otherProjectId]) {
      for (let i = 1; i <= 6; i++) {
        seedLead(f.db, pid, {
          name: `P${pid} Won ${i}`,
          industry: 'dental clinic',
          stages: ['WON'],
        });
      }
      for (let i = 1; i <= 6; i++) {
        seedLead(f.db, pid, {
          name: `P${pid} Lost ${i}`,
          stages: ['LOST'],
        });
      }
    }

    const r1 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(r1.status, 200, r1.text);
    const p1SugId = r1.body.items[0].id as number;

    const r2 = await f.admin('post', `/projects/${f.otherProjectId}/training/suggestions/refresh`);
    assert.equal(r2.status, 200, r2.text);
    const p2SugId = r2.body.items[0].id as number;

    // Assigned BDA: 200 on GET, 403 on refresh, PUT, dismiss.
    assert.equal(
      (await f.bda.call('get', `/projects/${f.projectId}/training/suggestions`)).status,
      200,
    );
    assert.equal(
      (await f.bda.call('post', `/projects/${f.projectId}/training/suggestions/refresh`)).status,
      403,
    );
    assert.equal(
      (
        await f.bda.call('put', `/projects/${f.projectId}/training/suggestions/${p1SugId}`, {
          rule_text: 'Edited by BDA.',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.bda.call(
          'post',
          `/projects/${f.projectId}/training/suggestions/${p1SugId}/dismiss`,
        )
      ).status,
      403,
    );

    // Sales: 403 on everything.
    assert.equal(
      (await f.sales.call('get', `/projects/${f.projectId}/training/suggestions`)).status,
      403,
    );
    assert.equal(
      (await f.sales.call('post', `/projects/${f.projectId}/training/suggestions/refresh`)).status,
      403,
    );
    assert.equal(
      (
        await f.sales.call('put', `/projects/${f.projectId}/training/suggestions/${p1SugId}`, {
          rule_text: 'Edited by Sales.',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.sales.call(
          'post',
          `/projects/${f.projectId}/training/suggestions/${p1SugId}/dismiss`,
        )
      ).status,
      403,
    );

    // Outsider BDA (not on project): 404 on all four routes.
    assert.equal(
      (await f.outsiderBda.call('get', `/projects/${f.projectId}/training/suggestions`)).status,
      404,
    );
    assert.equal(
      (await f.outsiderBda.call('post', `/projects/${f.projectId}/training/suggestions/refresh`))
        .status,
      404,
    );
    assert.equal(
      (
        await f.outsiderBda.call(
          'put',
          `/projects/${f.projectId}/training/suggestions/${p1SugId}`,
          { rule_text: 'Outsider edit.' },
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await f.outsiderBda.call(
          'post',
          `/projects/${f.projectId}/training/suggestions/${p1SugId}/dismiss`,
        )
      ).status,
      404,
    );

    // Cross-project suggestion id: project 2's suggestion used under project 1 is 404.
    assert.equal(
      (
        await f.admin('put', `/projects/${f.projectId}/training/suggestions/${p2SugId}`, {
          rule_text: 'Cross project edit.',
        })
      ).status,
      404,
    );
    assert.equal(
      (await f.admin('post', `/projects/${f.projectId}/training/suggestions/${p2SugId}/dismiss`))
        .status,
      404,
    );
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('11. GET names come only from this project leads; deleted lead id is omitted', async () => {
  const f = await createFixture();
  try {
    const wonIds: number[] = [];
    for (let i = 1; i <= 6; i++) {
      wonIds.push(
        seedLead(f.db, f.projectId, {
          name: `Won Clinic ${i}`,
          industry: 'dental clinic',
          stages: ['WON'],
        }),
      );
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Co ${i}`,
        stages: ['LOST'],
      });
    }
    const otherLeadId = seedLead(f.db, f.otherProjectId, {
      name: 'Secret Other Project Company',
      industry: 'dental clinic',
      stages: ['WON'],
    });

    const ref = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(ref.status, 200, ref.text);
    const sugId = ref.body.items[0].id as number;

    // Delete one lead from project 1, and inject other project's lead id into lead_ids_json.
    const deletedId = wonIds[0];
    f.db.prepare('DELETE FROM lead_status_events WHERE project_id=? AND lead_id=?').run(
      f.projectId,
      deletedId,
    );
    f.db.prepare('DELETE FROM leads WHERE project_id=? AND id=?').run(f.projectId, deletedId);

    f.db
      .prepare('UPDATE rule_suggestions SET lead_ids_json=? WHERE project_id=? AND id=?')
      .run(
        JSON.stringify({ positive: [deletedId, otherLeadId, ...wonIds.slice(1)], negative: [] }),
        f.projectId,
        sugId,
      );

    const getRes = await f.admin('get', `/projects/${f.projectId}/training/suggestions`);
    assert.equal(getRes.status, 200, getRes.text);
    const companies = getRes.body.items[0].companies.positive as Array<{ id: number; name: string }>;
    assert.equal(companies.length, 5);
    assert.ok(!companies.some((c) => c.id === deletedId));
    assert.ok(!companies.some((c) => c.id === otherLeadId));
    assert.ok(!companies.some((c) => c.name === 'Secret Other Project Company'));
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('12. Project deletion removes rule_suggestions rows and foreign_key_check is clean', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost Co ${i}`,
        stages: ['LOST'],
      });
    }

    const ref = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(ref.status, 200, ref.text);
    assert.equal(ref.body.items.length, 1);

    const del = await f.admin('delete', `/projects/${f.projectId}`, {
      confirm_name: 'Project Alpha',
    });
    assert.equal(del.status, 200, del.text);

    const remaining = (
      f.db
        .prepare('SELECT COUNT(*) n FROM rule_suggestions WHERE project_id=?')
        .get(f.projectId) as { n: number }
    ).n;
    assert.equal(remaining, 0);
    assert.deepEqual(f.db.pragma('foreign_key_check'), []);
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('13. No AI: generate is never called and server/rule-suggestions.ts does not import server/ai', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        service_fit: [{ category: 'Website development', fit: 'GOOD' }],
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, { name: `Lost Co ${i}`, stages: ['LOST'] });
    }

    const ref = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(ref.status, 200, ref.text);
    assert.equal(f.getAiCalls(), 0);

    const modulePath = path.resolve(process.cwd(), 'server', 'rule-suggestions.ts');
    const source = fs.readFileSync(modulePath, 'utf8');
    assert.ok(
      !/from\s+['"]\.\/ai['"]|import\s*\(\s*['"]\.\/ai['"]\s*\)/.test(source),
      'server/rule-suggestions.ts must not import server/ai',
    );
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('14. PUT with 900-char or multi-line rule_text is 400; valid edit updates rule_text', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won Clinic ${i}`,
        industry: 'dental clinic',
        stages: ['WON'],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, { name: `Lost Co ${i}`, stages: ['LOST'] });
    }

    const ref = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(ref.status, 200, ref.text);
    const sugId = ref.body.items[0].id as number;

    const tooLong = await f.admin('put', `/projects/${f.projectId}/training/suggestions/${sugId}`, {
      rule_text: 'A'.repeat(900),
    });
    assert.equal(tooLong.status, 400);

    const multiLine = await f.admin(
      'put',
      `/projects/${f.projectId}/training/suggestions/${sugId}`,
      { rule_text: 'Line one\nLine two' },
    );
    assert.equal(multiLine.status, 400);

    const empty = await f.admin('put', `/projects/${f.projectId}/training/suggestions/${sugId}`, {
      rule_text: '   ',
    });
    assert.equal(empty.status, 400);

    const valid = await f.admin('put', `/projects/${f.projectId}/training/suggestions/${sugId}`, {
      rule_text: 'The company operates a multi-chair dental clinic.',
    });
    assert.equal(valid.status, 200, valid.text);
    assert.equal(valid.body.rule_text, 'The company operates a multi-chair dental clinic.');

    // Subsequent refresh keeps the edited rule_text.
    const ref2 = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(ref2.status, 200, ref2.text);
    assert.equal(
      ref2.body.items[0].rule_text,
      'The company operates a multi-chair dental clinic.',
    );
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('15. Site health features are read only when weak_site_opportunity is enabled and digits are stripped', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Won OldSite ${i}`,
        stages: ['WON'],
        siteHealthLines: [`The newest copyright year on the home page is ${2015 + i}.`],
      });
    }
    for (let i = 1; i <= 6; i++) {
      seedLead(f.db, f.projectId, {
        name: `Lost FreshSite ${i}`,
        stages: ['LOST'],
      });
    }

    // Disabled by default -> no site_health suggestion.
    const offRes = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(offRes.status, 200, offRes.text);
    assert.deepEqual(offRes.body.items, []);

    // Enable weak_site_opportunity -> all 6 copyright years collapse into one health feature.
    f.db
      .prepare('UPDATE projects SET weak_site_opportunity=1 WHERE id=?')
      .run(f.projectId);
    const onRes = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(onRes.status, 200, onRes.text);
    assert.equal(onRes.body.items.length, 1);
    assert.equal(onRes.body.items[0].kind, 'CRITERION');
    assert.equal(onRes.body.items[0].with_positive, 6);
    assert.ok(onRes.body.items[0].rule_text.startsWith("The company's website shows:"));
    assert.ok(!/\d/.test(onRes.body.items[0].rule_text));
  } finally {
    cleanup(f.dir, f.db);
  }
});

test('16. Refresh endpoint is rate-limited to 10 per 15 minutes per account', async () => {
  const f = await createFixture();
  try {
    for (let i = 1; i <= 10; i++) {
      const r = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
      assert.equal(r.status, 200, `call ${i}: ${r.text}`);
    }
    const eleventh = await f.admin('post', `/projects/${f.projectId}/training/suggestions/refresh`);
    assert.equal(eleventh.status, 429);
  } finally {
    cleanup(f.dir, f.db);
  }
});
