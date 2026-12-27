import { checkedCompany } from './company-check-fixture';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import type { Generate } from '../server/ai';
import type { fetchWebsite } from '../server/network';
import type { DnaFact } from '../shared/dna';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
type Caller = (method: Method, url: string, body?: object) => request.Test;

function makeCaller(agent: ReturnType<typeof request.agent>, csrf: string): Caller {
  return (method, url, body) => {
    const req = agent[method]('/api' + url)
      .set('Host', 'dna-tabs.example.com')
      .set('X-Requested-With', 'Innovista')
      .set('X-CSRF-Token', csrf);
    return body === undefined ? req : req.send(body);
  };
}

async function setupFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-company-dna-'));
  let aiCalls = 0;
  let fetchCalls = 0;

  const noAi: Generate = async () => {
    aiCalls++;
    throw new Error('company-dna route must never call AI');
  };
  const throwingFetch: typeof fetchWebsite = async () => {
    fetchCalls++;
    throw new Error('company-dna route must never fetch network');
  };

  const instance = createApp({
    dataDir: dir,
    origin: 'https://dna-tabs.example.com',
    generate: noAi,
    fetchWebsite: throwingFetch,
    runJobs: false,
  });

  const adminAgent = request.agent(instance.app);
  const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
    name: 'Sageer Manager',
    username: 'dna-tabs-admin',
    password: 'Disposable-dna-tabs-admin-2026!',
  });
  assert.equal(setup.status, 201, setup.text);
  const admin = makeCaller(adminAgent, setup.body.csrf_token as string);

  async function createUser(
    username: string,
    name: string,
    role: 'admin' | 'researcher' | 'sales',
    projectIds: number[],
  ) {
    const password = `Disposable-${username}-2026!`;
    const created = await admin('post', '/users', { username, name, password, role });
    assert.equal(created.status, 201, created.text);
    const id = created.body.id as number;
    if (projectIds.length) {
      const assigned = await admin('put', `/users/${id}/projects`, { project_ids: projectIds });
      assert.equal(assigned.status, 200, assigned.text);
    }
    const agent = request.agent(instance.app);
    const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
    assert.equal(login.status, 200, login.text);
    return {
      id,
      agent,
      call: makeCaller(agent, login.body.csrf_token as string),
    };
  }

  const p1Res = await admin('post', '/projects', {
    name: 'Industrial Alpha',
    description: 'B2B industrial equipment',
    website: 'https://innovista.example',
  });
  assert.equal(p1Res.status, 201, p1Res.text);
  const project1Id = p1Res.body.id as number;

  const p2Res = await admin('post', '/projects', {
    name: 'Hidden Beta',
    description: 'Other project',
    website: 'https://other.example',
  });
  assert.equal(p2Res.status, 201, p2Res.text);
  const project2Id = p2Res.body.id as number;

  // Publish training v1 for project1 with service categories and criteria.
  const stamp = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const rubric = {
    summary: 'Find industrial valve manufacturers with an engineering director or purchasing lead.',
    criteria: ['Manufactures industrial valves', 'Sells to B2B enterprise plants'],
    exclusions: ['Is a pure consumer retailer'],
    questions: [],
    categories: [
      { name: 'Website redesign', description: 'Needs modern product catalog and quote form.' },
      { name: 'Lead generation', description: 'B2B outbound growth.' },
    ],
  };
  instance.db
    .prepare(
      'INSERT INTO sources (project_id,kind,title,url,content,sha256,created_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run(
      project1Id,
      'website',
      'Innovista',
      'https://innovista.example/',
      'Innovista industrial marketing services.',
      hash('Innovista industrial marketing services.'),
      stamp,
    );
  instance.db
    .prepare(
      'INSERT INTO training_versions (project_id,version,revision,snapshot_json,created_at,created_by) VALUES (?,1,1,?,?,?)',
    )
    .run(
      project1Id,
      JSON.stringify({
        project: {
          name: 'Industrial Alpha',
          description: 'B2B industrial equipment',
          website: 'https://innovista.example',
        },
        rubric,
        sources: [],
      }),
      stamp,
      'Sageer Manager',
    );
  instance.db
    .prepare(
      'UPDATE projects SET rubric_json=?,revision=1,trained_revision=1,active_version=1 WHERE id=?',
    )
    .run(JSON.stringify(rubric), project1Id);

  const memberBda = await createUser('dna-tabs-bda', 'Shahmin BDA', 'researcher', [project1Id]);
  const memberSales = await createUser('dna-tabs-sales', 'Omar Sales', 'sales', [project1Id]);
  const outsider = await createUser('dna-tabs-outsider', 'Outsider BDA', 'researcher', [project2Id]);

  /** Creates a rich fixture company with field history, list_data, current run, and accepted signal. */
  async function createRichLead() {
    const created = await admin('post', `/projects/${project1Id}/leads`, {
      name: 'Kestrel Valves GmbH',
      website: 'https://kestrel-valves.example',
      country: 'Germany',
      city: 'Munich',
      industry: 'Industrial valves',
      employee_count: '180',
      contact_name: 'Hannah Weber',
      contact_role: 'Head of Engineering',
      contact_email: 'hannah.weber@kestrel-valves.example',
      contact_phone: '+49 89 5550192',
    });
    assert.equal(created.status, 201, created.text);
    const leadId = created.body.id as number;

    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const oneDayAgo = new Date(Date.now() - 86_400_000).toISOString();

    // Add list_data pairs
    instance.db
      .prepare('UPDATE leads SET list_data=?, created_at=? WHERE id=? AND project_id=?')
      .run(
        JSON.stringify({ Event: 'Hannover Messe 2026', Tier: 'Enterprise' }),
        threeDaysAgo,
        leadId,
        project1Id,
      );

    // Replace field history with explicit import, person, and research entries.
    instance.db
      .prepare('DELETE FROM lead_field_history WHERE project_id=? AND lead_id=?')
      .run(project1Id, leadId);
    const insertHistory = instance.db.prepare(
      `INSERT INTO lead_field_history
        (project_id,lead_id,field,previous_value,new_value,origin,evidence,source_url,changed_at,changed_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    );
    insertHistory.run(
      project1Id,
      leadId,
      'country',
      '',
      'Germany',
      'import',
      '',
      '',
      threeDaysAgo,
      'Sageer Manager',
    );
    insertHistory.run(
      project1Id,
      leadId,
      'city',
      '',
      'Munich',
      'person',
      '',
      '',
      twoDaysAgo,
      'Shahmin BDA',
    );
    insertHistory.run(
      project1Id,
      leadId,
      'industry',
      'Manufacturing',
      'Industrial valves',
      'research',
      'Kestrel Valves GmbH manufactures industrial valves for municipal water plants.',
      'https://kestrel-valves.example/about',
      oneDayAgo,
      'Sageer Manager',
    );
    insertHistory.run(
      project1Id,
      leadId,
      'employee_count',
      '',
      '180',
      'research',
      'Our Munich plant employs 180 specialists.',
      'https://kestrel-valves.example/about',
      oneDayAgo,
      'Sageer Manager',
    );

    // Insert a current qualification run with 2 MATCH criteria, 1 gap, 1 blocker, site_health, opportunity, service_fit, outreach.
    const evidence = [
      {
        id: 'E1',
        kind: 'lead_record',
        title: 'User-provided lead record (unverified)',
        url: '',
        captured_at: oneDayAgo,
        content: '{"name":"Kestrel Valves GmbH"}',
      },
      {
        id: 'E2',
        kind: 'website',
        title: 'kestrel-valves.example/products',
        url: 'https://kestrel-valves.example/products',
        captured_at: oneDayAgo,
        content: 'Industrial high-pressure valves sold directly to European water utilities.',
      },
      {
        id: 'E3',
        kind: 'site_health',
        title: 'Website health',
        url: 'https://kestrel-valves.example/',
        captured_at: oneDayAgo,
        content: 'No online booking or quote form detected.\nHome page loaded slowly (4.2 s).',
      },
    ];
    const result = {
      decision: 'QUALIFIED',
      score: 85,
      confidence: 90,
      summary: 'Strong fit for industrial valve manufacturers.',
      criteria: [
        {
          criterion: 'Manufactures industrial valves',
          outcome: 'MATCH',
          evidence: 'Manufactures high-pressure industrial valves in Munich.',
          source_ids: ['E2'],
        },
        {
          criterion: 'Sells to B2B enterprise plants',
          outcome: 'MATCH',
          evidence: 'Supplies municipal water utilities across Europe.',
          source_ids: ['E2'],
        },
      ],
      exclusions: [
        {
          criterion: 'Is a pure consumer retailer',
          outcome: 'NO_MATCH',
          evidence: 'Sells B2B to utilities.',
          source_ids: ['E2'],
        },
      ],
      gaps: ['Annual procurement volume is not published on the website.'],
      blockers: ['Distributor list for France needs confirmation.'],
      next_steps: ['Confirm European distributor coverage.'],
      opportunity: {
        summary: 'Modernise the quote request workflow and launch targeted utility outreach.',
        source_ids: ['E2', 'E3'],
      },
      service_fit: [
        {
          category: 'Lead generation',
          fit: 'POSSIBLE',
          reason: 'Expanding across European utilities.',
          source_ids: ['E2'],
        },
        {
          category: 'Website redesign',
          fit: 'GOOD',
          reason: 'No online booking or quote form on the current site.',
          source_ids: ['E3'],
        },
      ],
      outreach: {
        contact_name: 'Hannah Weber',
        contact_role: 'Head of Engineering',
        contact_source_ids: ['E2'],
        why_qualified: 'Direct B2B industrial valve builder with clear web quote gap.',
        call_script: 'Hi Hannah, noticed Kestrel Valves serves European utilities.',
      },
    };
    const runId = Number(
      instance.db
        .prepare(
          `INSERT INTO qualification_runs
            (project_id,lead_id,training_version,lead_revision,result_json,evidence_json,provider,model,created_at,created_by)
           VALUES (?,?,1,1,?,?,'test','test-model',?,'Sageer Manager')`,
        )
        .run(project1Id, leadId, JSON.stringify(result), JSON.stringify(evidence), oneDayAgo)
        .lastInsertRowid,
    );
    instance.db
      .prepare(
        `UPDATE leads
         SET status='QUALIFIED', score=85, confidence=90, latest_run_id=?, training_version=1, qualified_revision=revision,
             service_fit=?
         WHERE id=? AND project_id=?`,
      )
      .run(
        runId,
        JSON.stringify([
          { category: 'Website redesign', fit: 'GOOD' },
          { category: 'Lead generation', fit: 'POSSIBLE' },
        ]),
        leadId,
        project1Id,
      );

    // Insert an accepted signal linked to this lead.
    instance.db
      .prepare(
        `INSERT INTO signals
          (project_id,source,url,title,posted_at,captured_at,text,company_name,company_website,quote,status,lead_id,created_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,'ACCEPTED',?,?)`,
      )
      .run(
        project1Id,
        'indeed',
        'https://jobs.example/kestrel-sales-engineer',
        'Technical Sales Engineer — DACH',
        oneDayAgo,
        oneDayAgo,
        'Kestrel Valves GmbH is hiring a Technical Sales Engineer to expand direct utility accounts.',
        'Kestrel Valves GmbH',
        'https://kestrel-valves.example',
        'hiring a Technical Sales Engineer to expand direct utility accounts',
        leadId,
        'Sageer Manager',
      );

    return { leadId, runId };
  }

  return {
    ...instance,
    dir,
    admin,
    project1Id,
    project2Id,
    memberBda,
    memberSales,
    outsider,
    createRichLead,
    getAiCalls: () => aiCalls,
    getFetchCalls: () => fetchCalls,
    cleanup: () => {
      instance.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function assertEveryFactHasSourceAndDate(facts: Record<string, DnaFact[]>) {
  for (const [section, items] of Object.entries(facts)) {
    assert.ok(Array.isArray(items), `section "${section}" should be an array`);
    for (const fact of items) {
      assert.ok(
        typeof fact.text === 'string' && fact.text.trim().length > 0,
        `${section}: fact.text must be non-empty`,
      );
      assert.ok(
        typeof fact.source_label === 'string' && fact.source_label.trim().length > 0,
        `${section}: fact "${fact.text}" must have non-empty source_label`,
      );
      assert.ok(
        typeof fact.date === 'string' && !Number.isNaN(Date.parse(fact.date)),
        `${section}: fact "${fact.text}" must have valid ISO date, got "${fact.date}"`,
      );
    }
  }
}

test('4. GET /dna returns 200 for project members, 404 for non-member / wrong project / unknown id, and 401 without session', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();
  const otherLead = await ws.admin('post', `/projects/${ws.project2Id}/leads`, {
    name: 'Beta Secret Co',
  });
  assert.equal(otherLead.status, 201, otherLead.text);
  const otherLeadId = otherLead.body.id as number;

  // Unauthenticated -> 401 (with valid same-origin request metadata so host/origin checks pass)
  await request(ws.app)
    .get(`/api/projects/${ws.project1Id}/leads/${leadId}/dna`)
    .set('Host', 'dna-tabs.example.com')
    .set('Origin', 'https://dna-tabs.example.com')
    .set('X-Requested-With', 'Innovista')
    .expect(401);

  // Members (Manager, assigned BDA, assigned Sales) -> 200
  for (const caller of [ws.admin, ws.memberBda.call, ws.memberSales.call]) {
    const res = await caller('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
    assert.equal(res.status, 200, res.text);
    assert.equal(typeof res.body.ready, 'boolean');
    assert.equal(res.body.score, 85);
    assert.ok(res.body.facts && typeof res.body.facts === 'object');
  }

  // Non-member -> 404
  const nonMemberRes = await ws.outsider.call(
    'get',
    `/projects/${ws.project1Id}/leads/${leadId}/dna`,
  );
  assert.equal(nonMemberRes.status, 404);

  // Another project's lead id -> 404
  const wrongProjectRes = await ws.admin(
    'get',
    `/projects/${ws.project1Id}/leads/${otherLeadId}/dna`,
  );
  assert.equal(wrongProjectRes.status, 404);

  // Unknown lead id -> 404
  const unknownRes = await ws.admin('get', `/projects/${ws.project1Id}/leads/999999/dna`);
  assert.equal(unknownRes.status, 404);
});

test('5. Each of the 5 DNA sections holds the expected facts with non-empty source_label and valid ISO date', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();
  const res = await ws.memberBda.call('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.stale, false);

  const facts = res.body.facts as Record<string, DnaFact[]>;
  assertEveryFactHasSourceAndDate(facts);

  // Who they are: industry (research), city+country (person/import), employee_count (research), website, list_data
  const whoText = facts.who_they_are.map((f) => f.text).join('\n');
  assert.ok(whoText.includes('Industrial valves'));
  assert.ok(whoText.includes('Munich') && whoText.includes('Germany'));
  assert.ok(whoText.includes('180'));
  assert.ok(whoText.includes('https://kestrel-valves.example'));
  assert.ok(whoText.includes('Hannover Messe 2026'));
  assert.ok(facts.who_they_are.some((f) => f.source_label.includes('Verified by research')));
  assert.ok(facts.who_they_are.some((f) => f.source_label.includes('Entered by Shahmin BDA')));
  assert.ok(facts.who_they_are.some((f) => f.source_label === 'Your lead list'));

  // How they sell: 2 MATCH criteria, roles_sought, accepted signal
  const sellText = facts.how_they_sell.map((f) => f.text).join('\n');
  assert.ok(sellText.includes('Manufactures industrial valves'));
  assert.ok(sellText.includes('Sells to B2B enterprise plants'));
  assert.ok(sellText.includes('Technical Sales Engineer'));
  assert.ok(
    facts.how_they_sell.some((f) => f.source_url === 'https://jobs.example/kestrel-sales-engineer'),
  );

  // What is weak: blocker, gap, site_health observations
  const weakText = facts.what_is_weak.map((f) => f.text).join('\n');
  assert.ok(weakText.includes('Distributor list for France needs confirmation.'));
  assert.ok(weakText.includes('Annual procurement volume is not published'));
  assert.ok(weakText.includes('No online booking or quote form detected.'));

  // What changed: recent research/person field history rows (not import)
  const changedText = facts.what_changed.map((f) => f.text).join('\n');
  assert.ok(changedText.includes('Industrial valves'));
  assert.ok(changedText.includes('Munich'));
  assert.ok(!facts.what_changed.some((f) => f.text.includes('Germany')));

  // What to offer: opportunity, service_fit (GOOD first), why_qualified, person to speak to (name+role only)
  const offerTexts = facts.what_to_offer.map((f) => f.text);
  const offerJoined = offerTexts.join('\n');
  assert.ok(offerJoined.includes('Modernise the quote request workflow'));
  assert.ok(offerJoined.includes('Website redesign'));
  assert.ok(offerJoined.includes('Lead generation'));
  assert.ok(
    offerJoined.indexOf('Website redesign') < offerJoined.indexOf('Lead generation'),
    'GOOD service_fit must come before POSSIBLE',
  );
  assert.ok(offerJoined.includes('Direct B2B industrial valve builder'));
  assert.ok(offerJoined.includes('Hannah Weber'));
  assert.ok(offerJoined.includes('Head of Engineering'));
});

test('6. Stale run flags stale: true; a company with no run populates only Who they are and What changed', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();
  // Bump lead revision so latest_run becomes stale.
  ws.db.prepare('UPDATE leads SET revision = revision + 1 WHERE id=?').run(leadId);

  const staleRes = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(staleRes.status, 200, staleRes.text);
  assert.equal(staleRes.body.stale, true);
  assert.ok(
    (staleRes.body.facts.what_is_weak as DnaFact[]).every((f) => f.stale === true),
    'Stale run facts must carry stale: true',
  );
  assert.ok(
    (staleRes.body.facts.what_to_offer as DnaFact[]).every((f) => f.stale === true),
    'Stale what_to_offer facts must carry stale: true',
  );

  // Fresh company with NO qualification run
  const bareLead = await ws.admin('post', `/projects/${ws.project1Id}/leads`, {
    name: 'No Run Yet GmbH',
    industry: 'Robotics',
    country: 'Austria',
  });
  assert.equal(bareLead.status, 201, bareLead.text);
  const bareRes = await ws.admin(
    'get',
    `/projects/${ws.project1Id}/leads/${bareLead.body.id}/dna`,
  );
  assert.equal(bareRes.status, 200, bareRes.text);
  assert.equal(bareRes.body.stale, false);
  assert.ok(bareRes.body.facts.who_they_are.length > 0);
  assert.ok(bareRes.body.facts.what_changed.length > 0);
  assert.deepEqual(bareRes.body.facts.how_they_sell, []);
  assert.deepEqual(bareRes.body.facts.what_is_weak, []);
  assert.deepEqual(bareRes.body.facts.what_to_offer, []);
  assertEveryFactHasSourceAndDate(bareRes.body.facts);
});

test('7. Before and after Qualified, DNA never contains contact email or phone; ready flips from false to true on qualification', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();

  // Stage is NEW (before Qualified) -> ready: false, no email or phone anywhere in response.
  const beforeRes = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(beforeRes.status, 200, beforeRes.text);
  assert.equal(beforeRes.body.ready, false);
  assert.ok(!beforeRes.text.includes('hannah.weber@kestrel-valves.example'));
  assert.ok(!beforeRes.text.includes('5550192'));
  assert.ok(beforeRes.text.includes('Hannah Weber'));
  assert.ok(beforeRes.text.includes('Head of Engineering'));

  checkedCompany(ws.db,ws.project1Id,leadId);
  // Qualify via check-decision (task 1.3) -> ready: true, still no email or phone.
  const qualRes = await ws.admin(
    'post',
    `/projects/${ws.project1Id}/leads/${leadId}/check-decision`,
    { decision: 'QUALIFIED', from_stage: 'NEW' },
  );
  assert.equal(qualRes.status, 200, qualRes.text);

  const afterRes = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(afterRes.status, 200, afterRes.text);
  assert.equal(afterRes.body.ready, true);
  assert.ok(!afterRes.text.includes('hannah.weber@kestrel-valves.example'));
  assert.ok(!afterRes.text.includes('5550192'));
  assert.deepEqual(afterRes.body.facts, beforeRes.body.facts);
});

test('8. GET /dna writes nothing to any database table and makes zero AI or network calls', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();

  const tableCounts = () => {
    const tables = ws.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    const counts: Record<string, number> = {};
    for (const { name } of tables) {
      counts[name] = (
        ws.db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c: number }
      ).c;
    }
    return counts;
  };

  const before = tableCounts();
  const res = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(res.status, 200, res.text);
  const after = tableCounts();

  assert.deepEqual(after, before, 'GET /dna must not write to any table');
  assert.equal(ws.getAiCalls(), 0, 'GET /dna must never call AI');
  assert.equal(ws.getFetchCalls(), 0, 'GET /dna must never fetch the network');
});

test('9. Erasing a contact from the company removes them from the DNA response', async (t) => {
  const ws = await setupFixture();
  t.after(() => ws.cleanup());

  const { leadId } = await ws.createRichLead();

  const before = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(before.status, 200, before.text);
  assert.ok(before.text.includes('Hannah Weber'));

  const erased = await ws.admin('delete', `/projects/${ws.project1Id}/leads/${leadId}/contact`);
  assert.equal(erased.status, 200, erased.text);

  const after = await ws.admin('get', `/projects/${ws.project1Id}/leads/${leadId}/dna`);
  assert.equal(after.status, 200, after.text);
  assert.ok(!after.text.includes('Hannah Weber'), 'Erased contact name must disappear from DNA');
  assert.ok(
    !after.text.includes('Head of Engineering'),
    'Erased contact role must disappear from DNA',
  );
  assert.ok(!after.text.includes('hannah.weber@kestrel-valves.example'));
  assert.ok(!after.text.includes('5550192'));
});
