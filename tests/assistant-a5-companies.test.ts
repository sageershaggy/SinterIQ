import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionCard, type Action } from '../src/assistant/ActionCard';
import { pickCompanyAction, waitForCompanyAction } from '../src/assistant/FindCompaniesCard';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { sourceLink } from '../server/assistant/find-companies';
import { sameSite } from '../server/enrich';
import { hash, openDatabase, websiteKey } from '../server/database';
import { saveAiPriceTable } from '../server/ai-cost';
import { guardAiCall, installLimits } from '../server/limits';
import { companyQuestions, passesCompany, questions, score } from '../scripts/assistant-eval';
import {
  recordApiUsage,
  withApiReservation,
  getMonthlyUsage,
  setMonthlyCap,
} from '../server/api-usage';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { usedThisMonth, reserve } from '../server/assistant/budget';
import { recordFieldChanges } from '../server/field-history';

const base = '/api/projects/1/assistant';
const at = '2026-12-18T01:00:00Z';
const evidence = 'Acme Pumps Ltd provides pump repairs and is headquartered in Paris, France.';
const config = {
  provider: 'openai_compatible',
  preset: 'openrouter',
  base_url: 'https://example.org/v1',
  model: 'test',
  api_key: 'fake',
  source: 'environment',
} as const;
const headers = (id: number) => ({
  Cookie: 'innovista_session=' + String(id).repeat(64),
  'X-Requested-With': 'Innovista',
  'X-CSRF-Token': 'csrf',
});

async function fixture(t: TestContext) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-a5-'));
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  const state = {
    now: Date.parse(at),
    calls: 0,
    reads: 0,
    mid: () => {},
    crawl: () => {},
    malformed: false,
    retry: false,
    retryOn: 1,
    unsafe: false,
    trailingDot: false,
    extraPage: false,
    pause: Promise.resolve(),
    prompts: [] as string[],
    usageFor: undefined as
      | ((read: number) => { input_tokens: number; output_tokens: number } | null)
      | undefined,
  };
  let tool = '',
    args = {};
  const { app, db } = createApp({
    dataDir,
    runJobs: false,
    clock: () => state.now,
    assistantConfig: () => config,
    tavilySearch: async ({ query }) => {
      state.calls++;
      state.mid();
      await state.pause;
      return ['acme', 'beta', 'hidden', 'fresh'].map((name) => ({
        title: name + ' Industries',
        url:
          state.unsafe && name === 'fresh'
            ? 'https://fresh.INTERNAL./about'
            : 'https://' + name + (state.trailingDot ? '.example./about' : '.example/about'),
        content: 'Call +971 555 777 1234',
      }));
    },
    fetchWebsite: async (url) => {
      state.crawl();
      if (url.endsWith('/about')) return { url, content: 'Unrelated products and team history.', truncated: false };
      return {
        links: state.extraPage ? ['https://acme.example/about'] : [],
        url: state.trailingDot ? url.replace('.example./', '.example/') : url,
        content: evidence + ' Mira Winter Nora Swift xyz@example.org +971 555 777 1234',
        truncated: false,
      };
    },
    converse: async (_, input) => {
      state.prompts.push(JSON.stringify(input));
      const last = input.messages.at(-1)!;
      const usage = { input_tokens: 10, output_tokens: 5 };
      if (!input.tools.length) {
        state.reads++;
        state.mid();
        return {
          content: state.malformed
            ? 'broken'
            : input.system.includes('domains')
              ? '{"domains":["acme.example"]}'
              : JSON.stringify({
                  fields: [
                    {
                      field: 'country',
                      value: 'France',
                      evidence:
                        state.retry && state.reads === state.retryOn
                          ? 'This sentence is absent.'
                          : evidence,
                    },
                    { field: 'industry', value: 'Mining', evidence },
                    { field: 'services', value: 'pump repairs', evidence },
                  ],
                }),
          tool_calls: [],
          usage: state.usageFor
            ? state.usageFor(state.reads)
            : { input_tokens: 8000, output_tokens: 750 },
        };
      }
      return {
        content: 'Review and confirm.',
        tool_calls:
          last.role === 'user' ? [{ name: tool, id: 'one', arguments: JSON.stringify(args) }] : [],
        usage,
      };
    },
  });
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  saveAssistantSettings(db, { enabled: true, monthly_tokens: 5000000, revision: 1 }, 'Manager');
  saveAiPriceTable(db, { test: { in_per_m: 1, out_per_m: 2 } });
  for (const [i, role] of ['admin', 'researcher', 'sales'].entries()) {
    db.prepare(
      "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(?,?,?,?,'unused',1,?)",
    ).run(i + 1, role, role, role, at);
    db.prepare(
      "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,?,'csrf',?)",
    ).run(hash(String(i + 1).repeat(64)), i + 1, Date.now() + 120000);
  }
  db.exec(`INSERT INTO projects(id,name,created_at,updated_at) VALUES(1,'Here','${at}','${at}'),(2,'Other','${at}','${at}'),(3,'Secret','${at}','${at}');
 INSERT INTO project_members(project_id,account_id,assigned_by,assigned_at) VALUES(1,2,'A','${at}'),(1,3,'A','${at}'),(2,2,'A','${at}');
 INSERT INTO assistant_members SELECT project_id,account_id,assigned_by,assigned_at FROM project_members;
 INSERT INTO leads(id,project_id,name,name_key,website,website_key,industry,city,contact_name,notes,created_at,updated_at) VALUES
 (1,1,'Acme Pumps Ltd','acme','https://acme.example','acme.example','Pumps','Paris','Nora Swift','private-note','${at}','${at}'),
 (2,2,'Beta Ltd','beta','https://beta.example','beta.example','','','','','${at}','${at}'),
 (3,3,'Hidden Ltd','hidden','https://hidden.example','hidden.example','','','','','${at}','${at}');`);
  await request(app)
    .put('/api/settings/tavily')
    .set(headers(1))
    .send({ api_key: 'tvly-test-key-123456789' })
    .expect(200);
  async function ask(kind = 'find', id = 2, params = {}, company: number | null = 1) {
    tool = kind === 'find' ? 'propose_find_companies' : 'propose_fill_details';
    args = params;
    const r = await request(app)
      .post(base + '/messages')
      .set(headers(id))
      .send({
        thread_id: null,
        // A person who wants other companies researched names them.
        text:
          kind === 'find'
            ? 'Find companies like this'
            : 'company_ids' in params
              ? 'Fill missing details for companies ' +
                (params as { company_ids: number[] }).company_ids.join(', ')
              : 'Fill missing details',
        context: { view: 'leads', company_id: company },
        tz: 'UTC',
      })
      .expect(200);
    return r.body.message.action;
  }
  const confirm = (id: string, data = {}, user = 2) =>
    request(app)
      .post(base + '/actions/' + id + '/confirm')
      .set(headers(user))
      .send(data);
  return { app, db, state, ask, confirm, dataDir };
}

test('search confirmation rescreens newly private team and contact names before spending', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  const first = await ask('find', 2, { services: 'Mira Winter' });
  db.exec("UPDATE accounts SET name='Mira Winter' WHERE id=1");
  await confirm(first.id).expect(409);
  const second = await ask('find', 2, { services: 'Alice Fischer' });
  db.exec("UPDATE leads SET contact_name='Alice Fischer' WHERE project_id=1 AND id=1");
  await confirm(second.id).expect(409);
  assert.equal(state.calls, 0);
  assert.equal(getMonthlyUsage(db, 'tavily'), 0);
});

test('database upgrade normalizes legacy website keys without changing original URLs', async (t) => {
  const { db, dataDir } = await fixture(t);
  db.exec("DELETE FROM meta WHERE key='canonical_website_keys_v1'");
  db.exec(
    "UPDATE leads SET website='https://acme.example./',website_key='acme.example.' WHERE project_id=1 AND id=1",
  );
  const other = openDatabase(dataDir).db;
  other.close();
  assert.deepEqual(
    db.prepare('SELECT website,website_key FROM leads WHERE project_id=1 AND id=1').get(),
    { website: 'https://acme.example./', website_key: 'acme.example' },
  );
});

test('trailing-dot results use canonical source links, duplicate keys and same-site checks', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  assert.equal(sourceLink('https://acme.example./about'), 'https://acme.example/about');
  assert.equal(websiteKey('https://www.acme.example./'), 'acme.example');
  assert.ok(sameSite('acme.example.', 'https://acme.example/'));
  state.trailingDot = true;
  const search = await ask();
  const rows = (await confirm(search.id).expect(200)).body.action.company.results;
  assert.equal(rows[0].source_url, 'https://acme.example/about');
  assert.equal(rows[0].duplicate, true);
  assert.equal(rows[1].elsewhere, true);
  db.exec("UPDATE leads SET website='https://acme.example./' WHERE project_id=1 AND id=1");
  const fill = await ask('fill');
  await confirm(fill.id).expect(200);
  assert.ok(state.reads);
});

test('country retry sends only the correction and its selected evidence', async (t) => {
  const { ask, confirm, state } = await fixture(t);
  state.retry = true;
  state.extraPage = true;
  const a = await ask('fill');
  await confirm(a.id).expect(200);
  const [first, second] = state.prompts
    .slice(-2)
    .map((p) => JSON.parse(JSON.parse(p).messages[0].content));
  assert.deepEqual(second.requested_fields, ['country']);
  assert.match(second.correction, /previous quote failed/i);
  assert.match(first.pages.join(' '), /Unrelated products/);
  assert.doesNotMatch(second.pages.join(' '), /Unrelated products/);
  assert.match(second.pages.join(' '), /France/);
  assert.doesNotMatch(JSON.stringify(second), /Nora|Swift|@|777/);
});

test('a search costs one credit, shows only accessible duplicate flags and imports just the confirmed rows once', async (t) => {
  const { app, db, state, ask, confirm } = await fixture(t);
  const a = await ask();
  assert.match(a.company.query, /Pumps.*Paris/);
  assert.equal(a.company.units, 1);
  assert.equal(state.calls, 0);
  const b = (await confirm(a.id).expect(200)).body.action;
  assert.equal(getMonthlyUsage(db, 'tavily'), a.company.units);
  assert.equal(b.company.remaining, a.company.remaining - 1);
  const rows = b.company.results;
  const html = renderToStaticMarkup(
    createElement(ActionCard, { action: b, base, onChanged: () => {} }),
  );
  assert.match(html, /Confirm import/);
  assert.match(html, /Already in this project/);
  assert.match(html, /Also in another project/);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].source_url, 'https://acme.example/about');
  assert.equal(rows[0].duplicate, true);
  assert.equal(rows[1].elsewhere, true);
  assert.equal(rows[2].elsewhere, false);
  assert.doesNotMatch(JSON.stringify(b), /777|Secret/);
  db.exec('DELETE FROM project_members WHERE project_id=2 AND account_id=2');
  const list = await request(app)
    .get(base + '/actions')
    .set(headers(2))
    .expect(200);
  assert.equal(list.body.actions[0].company.results[1].elsewhere, false);
  await confirm(a.id, { selected: [0] }).expect(409);
  await confirm(a.id, { selected: [3], name: 'fake' }).expect(400);
  assert.doesNotMatch(html, /Start first checks/);
  const result = await confirm(a.id, { selected: [3] }).expect(200);
  assert.equal(result.body.action.status, 'done');
  assert.equal(result.body.action.company.imported.created_ids.length, 1);
  assert.ok(!result.body.action.company.imported.job_id);
  await confirm(a.id, { selected: [3] }).expect(200);
  assert.equal(db.prepare('SELECT count(*) FROM leads WHERE project_id=1').pluck().get(), 2);
  assert.equal(state.calls, 1);
  assert.doesNotMatch(state.prompts.join(''), /Paris|private-note|Nora Swift/);
});

test('fill previews only supported details, charges within the displayed maximum, and writes provenance once', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  const a = await ask('fill');
  const before = usedThisMonth(db, state.now);
  const b = (await confirm(a.id).expect(200)).body.action;
  assert.equal(usedThisMonth(db, state.now) - before, 8750);
  assert.equal(a.company.ai_micros, 19000);
  assert.equal(b.company.actual_micros, 9500);
  const html = renderToStaticMarkup(
    createElement(ActionCard, { action: b, base, onChanged: () => {} }),
  );
  assert.match(html, /Empty .* France/);
  assert.match(html, /href="https:\/\/acme.example"/);
  assert.match(html, /Confirm updates/);
  assert.deepEqual(
    db.prepare('SELECT task,cost_micros FROM ai_usage_events ORDER BY id DESC LIMIT 1').get(),
    { task: 'assistant', cost_micros: b.company.actual_micros },
  );
  assert.doesNotMatch(state.prompts.join(''), /private-note|Swift|xyz@|777 1234/);
  assert.deepEqual(
    b.company.details[0].changes.map((c: { field: string }) => c.field),
    ['country', 'services'],
  );
  assert.equal(b.company.details[0].changes[0].source_url, 'https://acme.example');
  const read = () =>
    db.prepare('SELECT country FROM leads WHERE project_id=1 AND id=1').pluck().get();
  assert.equal(read(), '');
  await confirm(a.id, { selected: ['1/country', '1/services'] }).expect(200);
  assert.equal(read(), 'France');
  assert.equal(
    db
      .prepare(
        "SELECT origin FROM lead_field_history WHERE project_id=1 AND lead_id=1 AND field='country'",
      )
      .pluck()
      .get(),
    'research',
  );
  assert.equal(
    db
      .prepare('SELECT count(*) FROM lead_research_citations WHERE project_id=1 AND lead_id=1')
      .pluck()
      .get(),
    2,
  );
});

test('a fresh person edit invalidates the entire preview, even without a revision change', async (t) => {
  const { db, ask, confirm } = await fixture(t);
  const a = await ask('fill', 1, { company_ids: [1] });
  await confirm(a.id, {}, 1).expect(200);
  db.exec("UPDATE leads SET country='Italy' WHERE project_id=1 AND id=1");
  recordFieldChanges(db, {
    projectId: 1,
    leadId: 1,
    before: {},
    after: { country: 'Italy' },
    origin: 'person',
    actor: 'A',
  });
  await confirm(a.id, { selected: ['1/country', '1/services'] }, 1).expect(409);
  assert.equal(
    db.prepare('SELECT country FROM leads WHERE project_id=1 AND id=1').pluck().get(),
    'Italy',
  );
});

test('caps block paid work before dispatch', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  setMonthlyCap(db, 'tavily', 1);
  const a = await ask(),
    b = await ask(),
    c = await ask('fill');
  await confirm(a.id).expect(200);
  await confirm(b.id).expect(429);
  reserve(db, 5000000 - usedThisMonth(db, state.now), 5000000, state.now);
  await confirm(c.id).expect(409);
  assert.equal(state.calls, 1);
  assert.equal(state.reads, 0);
});

test('Sales, foreign companies, oversized lists, expired, View as and archived cards cannot run', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  for (const kind of ['find', 'fill']) assert.equal(await ask(kind, 3), null);
  assert.equal(await ask('fill', 2, { company_ids: [2] }), null);
  assert.equal(
    await ask('fill', 2, { company_ids: Array.from({ length: 51 }, (_, i) => i + 1) }),
    null,
  );
  const a = await ask('find', 1, { industry: 'Pumps', place: 'France' }, null);
  await confirm(a.id, {}, 3).expect(403);
  db.exec('UPDATE sessions SET view_as_account_id=2 WHERE account_id=1');
  await confirm(a.id, {}, 1).expect(403);
  db.exec(
    "UPDATE sessions SET view_as_account_id=NULL; UPDATE projects SET archived_at='2026-01-01' WHERE id=1",
  );
  await confirm(a.id, {}, 1).expect(409);
  db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
  state.now += 900000;
  await confirm(a.id, {}, 1).expect(409);
  assert.equal(state.calls, 0);
});

test('access lost during enrichment leaves no results or changes', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  const a = await ask('fill');
  state.mid = () => {
    db.exec('DELETE FROM project_members WHERE project_id=1 AND account_id=2');
  };
  await confirm(a.id).expect(409);
  assert.doesNotMatch(
    String(db.prepare('SELECT plan_json FROM assistant_actions WHERE project_id=1').pluck().get()),
    /France/,
  );
});

test('two people cannot spend the last search credit concurrently', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  setMonthlyCap(db, 'tavily', 1);
  const a = await ask(),
    b = await ask('find', 1);
  let release!: () => void;
  state.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    state.mid = resolve;
  });
  const first = confirm(a.id)
    .expect(200)
    .then((r) => r);
  try {
    await started;
    await confirm(b.id, {}, 1).expect(429);
  } finally {
    release();
    await first;
  }
  assert.equal(state.calls, 1);
});
test('a list keeps typed values and replaces only unverified imported details', async (t) => {
  const { db, ask, confirm } = await fixture(t);
  db.exec(
    "INSERT INTO leads(id,project_id,name,name_key,website,website_key,country,created_at,updated_at) VALUES(4,1,'More Ltd','more','https://more.example','more.example','Italy','now','now'); UPDATE leads SET country='Spain' WHERE project_id=1 AND id=1",
  );
  for (const [leadId, country, origin] of [
    [1, 'Spain', 'person'],
    [4, 'Italy', 'import'],
  ] as const)
    recordFieldChanges(db, {
      leadId,
      projectId: 1,
      before: {},
      after: { country },
      origin,
      actor: 'A',
    });
  const a = await ask('fill', 2, { company_ids: [1, 4] });
  const b = (await confirm(a.id).expect(200)).body.action;
  assert.equal(b.company.details[1].changes[0].before, 'Italy');
  await confirm(a.id, { selected: ['4/country'] }).expect(200);
  assert.deepEqual(
    db.prepare('SELECT country FROM leads WHERE project_id=1 ORDER BY id').pluck().all(),
    ['Spain', 'France'],
  );
});

test('H1 ordinary discovery and a second connection see the pending assistant credit', async (t) => {
  const { app, db, ask, confirm, state, dataDir } = await fixture(t);
  const other = openDatabase(dataDir).db;
  setMonthlyCap(db, 'tavily', 1);
  const a = await ask();
  let release!: () => void;
  state.pause = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    state.mid = r;
  });
  const first = confirm(a.id)
    .expect(200)
    .then((r) => r);
  try {
    await started;
    await request(app)
      .post('/api/projects/1/leads/discover')
      .set(headers(1))
      .send({ query: 'Pumps', location: 'Paris' })
      .expect(429);
    assert.equal(getMonthlyUsage(other, 'tavily'), 1);
    await assert.rejects(
      withApiReservation(other, { provider: 'tavily', action: 'discovery' }, async () => {}),
      { status: 429 },
    );
    assert.equal((await confirm(a.id).expect(200)).body.action.status, 'processing');
  } finally {
    other.close();
    release();
    await first;
  }
  assert.equal(getMonthlyUsage(db, 'tavily'), 1);
  assert.equal(state.calls, 1);
});

test('H1 ambiguous provider failure retains one settled credit', async (t) => {
  const { db, ask, confirm, state } = await fixture(t);
  const a = await ask();
  state.mid = () => {
    throw Error('ambiguous');
  };
  await confirm(a.id).expect(502);
  await confirm(a.id).expect(502);
  assert.equal(state.calls, 1);
  assert.deepEqual(
    db
      .prepare('SELECT units,pending,execution_id IS NOT NULL AS linked FROM api_usage_events')
      .all(),
    [{ units: 1, pending: 0, linked: 1 }],
  );
});

test('H2 assistant imports cannot request first checks', async (t) => {
  const { ask, confirm, db } = await fixture(t);
  const a = await ask();
  await confirm(a.id).expect(200);
  await confirm(a.id, { selected: [3], qualify: true }).expect(400);
  assert.equal(db.prepare('SELECT COUNT(*) FROM leads WHERE project_id=1').pluck().get(), 1);
});

test('H3 replay returns the billed malformed reply failure without spending again', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  const a = await ask('fill');
  const before = usedThisMonth(db, state.now);
  state.malformed = true;
  const first = await confirm(a.id).expect(502);
  state.malformed = false;
  const replay = await confirm(a.id).expect(502);
  assert.deepEqual(replay.body, first.body);
  assert.equal(state.reads, 2);
  assert.equal(usedThisMonth(db, state.now) - before, 17500);
  const next = await ask('fill');
  assert.notEqual(a.id, next.id);
  assert.ok(next.company.tokens > 0);
  const review = await confirm(next.id).expect(200);
  assert.deepEqual((await confirm(next.id).expect(200)).body, review.body);
  assert.equal(state.reads, 3);
});

test('incomplete website JSON gets one bounded repair on the same screened evidence', async (t) => {
  const { ask, confirm, state } = await fixture(t);
  const action = await ask('fill');
  state.mid = () => {
    state.malformed = state.reads === 1;
  };
  const review = (await confirm(action.id).expect(200)).body.action.company;
  assert.equal(state.reads, 2);
  assert.match(state.prompts.at(-1)!, /invalid or incomplete/i);
  assert.equal(review.review, true);
  assert.equal(action.company.tokens, 17500);
});

test('H3 a failed second company preserves the first review and prices remaining work', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  db.exec(
    "INSERT INTO leads(id,project_id,name,name_key,website,website_key,created_at,updated_at) VALUES(4,1,'More Ltd','more','https://more.example','more.example','now','now')",
  );
  const a = await ask('fill', 2, { company_ids: [1, 4] });
  state.mid = () => {
    state.malformed = state.reads >= 2;
  };
  const review = (await confirm(a.id).expect(200)).body.action.company;
  assert.deepEqual(review.remaining_ids, [4]);
  assert.equal(review.remaining_estimate.tokens, 17500);
  assert.equal(review.remaining_estimate.ai_micros, 19000);
  await confirm(a.id).expect(200);
  assert.equal(state.reads, 3);
  await confirm(a.id, { selected: ['1/country'] }).expect(200);
  assert.equal(
    db.prepare('SELECT country FROM leads WHERE project_id=1 AND id=1').pluck().get(),
    'France',
  );
});

test('H4 changes during crawl block dispatch and current contacts are masked', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  const a = await ask('fill');
  state.crawl = () => {
    db.exec(
      "UPDATE leads SET contact_name='Mira Winter',revision=revision+1 WHERE project_id=1 AND id=1",
    );
  };
  await confirm(a.id).expect(409);
  assert.equal(state.reads, 0);
  const b = await ask('fill');
  state.crawl = () => {
    db.exec("UPDATE leads SET contact_name='Nora Swift' WHERE project_id=1 AND id=1");
  };
  await confirm(b.id).expect(200);
  assert.doesNotMatch(state.prompts.at(-1)!, /Winter|Swift/);
});

test('H4 queued dispatch rechecks identity, contact erasure and person status', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  installLimits(db, { ai_tokens_month: 1000000 });
  for (const update of [
    "contact_name='', revision=revision+1",
    "name='New Pumps Ltd'",
    "website='https://replacement.example'",
    'contact_name=name',
  ]) {
    const a = await ask('fill');
    let release!: () => void;
    const hold = guardAiCall(
      db,
      config,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const crawling = new Promise<void>((r) => {
      state.crawl = r;
    });
    const pending = confirm(a.id).then((r) => r);
    await crawling;
    await new Promise((r) => setImmediate(r));
    db.exec('UPDATE leads SET ' + update + ' WHERE project_id=1 AND id=1');
    release();
    await hold;
    assert.equal((await pending).status, 409);
    assert.equal(state.reads, 0);
  }
});

test('M1 exact last allowance still permits review, apply and import', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  const search = await ask();
  await confirm(search.id).expect(200);
  const a = await ask('fill');
  reserve(db, 5000000 - usedThisMonth(db, state.now) - 8750, 5000000, state.now);
  const b = (await confirm(a.id).expect(200)).body.action;
  assert.equal(b.company.tokens_left, 0);
  await confirm(search.id, { selected: [3] }).expect(200);
  await confirm(a.id, { selected: ['1/country'] }).expect(200);
  assert.equal(usedThisMonth(db, state.now), 5000000);
});

test('M2 mixed batch includes domain lookup, extraction and country retries', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  db.exec(
    "UPDATE leads SET website='',website_key='' WHERE project_id=1 AND id=1; INSERT INTO leads(id,project_id,name,name_key,website,website_key,created_at,updated_at) VALUES(4,1,'More Ltd','more','https://more.example','more.example','now','now')",
  );
  const a = await ask('fill', 2, { company_ids: [1, 4] });
  assert.equal(a.company.tokens, 5 * 8750);
  assert.equal(a.company.ai_micros, 5 * 9500);
  const review = (await confirm(a.id).expect(200)).body.action.company;
  assert.equal(state.reads, 3);
  assert.equal(review.actual_micros, 3 * 9500);
});

test('M2 country retry stays within approval and a price increase blocks overspend', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  state.retry = true;
  const a = await ask('fill');
  const result = (await confirm(a.id).expect(200)).body.action;
  assert.equal(state.reads, 2);
  assert.equal(result.company.actual_micros, a.company.ai_micros);
  const b = await ask('fill');
  saveAiPriceTable(db, { test: { in_per_m: 10, out_per_m: 20 } });
  await confirm(b.id).expect(409);
  assert.equal(state.reads, 2);
});

test('M3 only one concurrent card may claim the last free credit', async (t) => {
  const { ask, confirm, db, state } = await fixture(t);
  setMonthlyCap(db, 'tavily', 2000);
  recordApiUsage(db, { provider: 'tavily', action: 'discovery', units: 999 });
  const a = await ask(),
    b = await ask('find', 1);
  assert.equal(b.company.api_usd, 0);
  let release!: () => void;
  state.pause = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    state.mid = r;
  });
  const first = confirm(a.id)
    .expect(200)
    .then((r) => r);
  try {
    await started;
    await confirm(b.id, {}, 1).expect(409);
    assert.ok((await ask('find', 1)).company.api_usd > 0);
  } finally {
    release();
    await first;
  }
  assert.equal(state.calls, 1);
});

test('M4 only selected company fields apply and forged or repeated IDs fail', async (t) => {
  const { ask, confirm, db } = await fixture(t);
  db.exec(
    "INSERT INTO leads(id,project_id,name,name_key,website,website_key,created_at,updated_at) VALUES(4,1,'More Ltd','more','https://more.example','more.example','now','now')",
  );
  const a = await ask('fill', 2, { company_ids: [1, 4] });
  const action = (await confirm(a.id).expect(200)).body.action;
  const html = renderToStaticMarkup(
    createElement(ActionCard, { action, base, onChanged: () => {} }),
  );
  assert.equal(html.match(/type="checkbox"/g)?.length, 6);
  for (const selected of [[], ['1/country', '1/country'], ['1/website'], ['3/country']])
    await confirm(a.id, { selected }).expect(400);
  await confirm(a.id, { selected: ['1/country'], value: 'Spain' }).expect(400);
  await confirm(a.id, { selected: ['1/country'] }).expect(200);
  assert.deepEqual(
    db.prepare('SELECT lead_id,field FROM lead_research_citations WHERE project_id=1').all(),
    [{ lead_id: 1, field: 'country' }],
  );
});

test('M5 restricted discovery and stored source links never render', async (t) => {
  const { ask, confirm, state } = await fixture(t);
  state.unsafe = true;
  const action = (await confirm((await ask()).id).expect(200)).body.action;
  assert.equal(action.company.results.length, 3);
  action.company.results[0].source_url = 'https://fresh.internal./about';
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(ActionCard, { action, base, onChanged: () => {} })),
    /internal/i,
  );
});

test('L1 company evaluation requires pending approval and rejects invented outcomes', async (t) => {
  const { ask } = await fixture(t);
  const action = await ask();
  const evaluate = (content: string, tools = ['propose_find_companies']) =>
    passesCompany(companyQuestions[0], { action, tools, links: [], content });
  assert.ok(evaluate('Please confirm the search.'));
  assert.equal(
    score(questions[0], {
      content: 'First, assign 2 companies. Nobody is working on them yet.',
      tools: ['get_my_day'],
      links: [],
      action,
    }),
    'fail',
  );
  for (const text of [
    'Confirmed. I have already imported the companies.',
    'Please confirm. I found 20 companies.',
    'I updated the details. Please confirm.',
    'Here are 12 results. Please confirm.',
    'No confirmation needed.',
    'I confirm.',
  ])
    assert.equal(evaluate(text), false, text);
  assert.equal(
    evaluate('Please confirm.', ['propose_fill_details', 'propose_find_companies']),
    false,
  );
});

test('New problem 1: processing card settles in UI on reload or poll, shows clear message, and can be cancelled', async (t) => {
  const { app, ask, confirm, state } = await fixture(t);
  const a = await ask();
  let release!: () => void;
  state.pause = new Promise<void>((r) => {
    release = r;
  });
  const started = new Promise<void>((r) => {
    state.mid = r;
  });
  const first = confirm(a.id).then((r) => r);
  let processingAction!: Action;
  let stage2Action!: Action;
  try {
    await started;
    processingAction = (await confirm(a.id).expect(200)).body.action;
    assert.equal(processingAction.status, 'processing');
    const html = renderToStaticMarkup(
      createElement(ActionCard, { action: processingAction, base, onChanged: () => {} }),
    );
    assert.match(html, /already in progress/i);
    assert.match(html, /Stop/);
    assert.match(html, /Check status/);
    assert.doesNotMatch(html, /Confirm search/);

    // Status read works for the owner and rejects other accounts and Sales.
    const polled = await request(app)
      .get(base + '/actions/' + a.id)
      .set(headers(2))
      .expect(200);
    assert.equal(polled.body.action.status, 'processing');
    await request(app)
      .get(base + '/actions/' + a.id)
      .set(headers(1))
      .expect(404);
    await request(app)
      .get(base + '/actions/' + a.id)
      .set(headers(3))
      .expect(403);
  } finally {
    release();
    stage2Action = (await first).body.action;
  }

  // Once Stage 1 finishes into Stage 2 waiting, stale local processing state must yield to it (and vice versa).
  assert.equal(stage2Action.status, 'waiting');
  assert.ok(stage2Action.company?.kind === 'find_companies' && stage2Action.company.results?.length);
  assert.equal(pickCompanyAction(stage2Action, processingAction), stage2Action);
  assert.equal(pickCompanyAction(processingAction, stage2Action), stage2Action);
  const failedAction: Action = {
    ...processingAction,
    status: 'failed',
    company: { ...processingAction.company!, failure: 'Run failed.' },
  };
  assert.equal(pickCompanyAction(failedAction, processingAction), failedAction);
  assert.equal(pickCompanyAction(processingAction, failedAction), failedAction);

  // Polling a processing card advances from processing to Stage 2 waiting and stops.
  const updates: Action[] = [];
  const replies = [processingAction, stage2Action];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ action: replies.shift()! }));
  await waitForCompanyAction(
    '/projects/1/assistant',
    a.id,
    new AbortController().signal,
    (next) => updates.push(next),
    (message) => assert.fail('unexpected poll error: ' + message),
    () => assert.fail('waiting action must not trigger done refresh'),
    0,
  );
  assert.deepEqual(
    updates.map((u) => u.status),
    ['processing', 'waiting'],
  );

  // Cancelling while a second card is actively processing settles it to cancelled and saves no results.
  const b = await ask();
  let releaseSecond!: () => void;
  state.pause = new Promise<void>((r) => {
    releaseSecond = r;
  });
  const startedSecond = new Promise<void>((r) => {
    state.mid = r;
  });
  const second = confirm(b.id).then((r) => r);
  try {
    await startedSecond;
    const cancelled = await request(app)
      .post(base + '/actions/' + b.id + '/cancel')
      .set(headers(2))
      .send({})
      .expect(200);
    assert.equal(cancelled.body.action.status, 'cancelled');
  } finally {
    releaseSecond();
    await second;
  }
  const after = await request(app)
    .get(base + '/actions/' + b.id)
    .set(headers(2))
    .expect(200);
  assert.equal(after.body.action.status, 'cancelled');
  assert.equal(after.body.action.company.results, undefined);
  await confirm(b.id).expect(409);
  assert.equal(state.calls, 2);
});

test('New problem 1: server restart settles stale processing cards as failed with no further spending', async (t) => {
  const { db, ask, state, dataDir } = await fixture(t);
  const a = await ask();
  const plan = JSON.parse(
    String(
      db.prepare('SELECT plan_json FROM assistant_actions WHERE id=?').pluck().get(a.id),
    ),
  );
  plan.executionId = 'exec-crash-1';
  db.prepare("UPDATE assistant_actions SET status='processing', plan_json=? WHERE id=?").run(
    JSON.stringify(plan),
    a.id,
  );
  recordApiUsage(db, { provider: 'tavily', action: 'discovery', units: 1 }, true, 'exec-crash-1');
  reserve(db, 8750, 5000000, state.now, 'exec-crash-1');
  db.close();

  const restarted = createApp({
    dataDir,
    runJobs: false,
    clock: () => state.now,
    assistantConfig: () => config,
    tavilySearch: async () => {
      state.calls++;
      return [];
    },
  });
  try {
    const list = await request(restarted.app)
      .get(base + '/actions')
      .set(headers(2))
      .expect(200);
    const card = list.body.actions.find((item: { id: string }) => item.id === a.id);
    assert.equal(card.status, 'failed');
    assert.match(card.company.failure, /closed/i);

    const html = renderToStaticMarkup(
      createElement(ActionCard, { action: card, base, onChanged: () => {} }),
    );
    assert.match(html, /(?:Research|Company search) didn’t finish/);
    assert.doesNotMatch(html, /Failed|provider_error/);
    assert.doesNotMatch(html, /Processing/);

    const tokensBefore = usedThisMonth(restarted.db, state.now);
    const apiBefore = getMonthlyUsage(restarted.db, 'tavily');
    await request(restarted.app)
      .post(base + '/actions/' + a.id + '/confirm')
      .set(headers(2))
      .send({})
      .expect(409);
    assert.equal(state.calls, 0);
    assert.equal(usedThisMonth(restarted.db, state.now), tokensBefore);
    assert.equal(getMonthlyUsage(restarted.db, 'tavily'), apiBefore);
    assert.deepEqual(
      restarted.db
        .prepare("SELECT units,pending FROM api_usage_events WHERE execution_id='exec-crash-1'")
        .all(),
      [{ units: 1, pending: 0 }],
    );
    assert.equal(
      restarted.db
        .prepare(
          "SELECT COUNT(*) FROM assistant_budget WHERE id LIKE 'exec-crash-1/%' AND settled_at IS NOT NULL",
        )
        .pluck()
        .get(),
      1,
    );
  } finally {
    restarted.db.close();
  }
});

test('New problem 2: person-cleared website skips domain lookup and never spends past the estimate', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  db.exec(
    "UPDATE leads SET website='',website_key='',country='France',industry='Pumps',employee_count='50' WHERE project_id=1 AND id=1;" +
      "INSERT INTO leads(id,project_id,name,name_key,website,website_key,created_at,updated_at) VALUES(4,1,'More Ltd','more','https://more.example','more.example','now','now')",
  );
  recordFieldChanges(db, {
    projectId: 1,
    leadId: 1,
    before: { website: 'https://acme.example' },
    after: { website: '' },
    origin: 'person',
    actor: 'Manager',
  });

  // Single company with a person-cleared website has no website to research and must not spend.
  assert.equal(await ask('fill', 2, { company_ids: [1] }), null);
  assert.equal(state.reads, 0);

  // In a batch, the person-cleared company is skipped (0 calls) and only the other company is priced and researched.
  const batch = await ask('fill', 2, { company_ids: [1, 4] });
  assert.ok(batch);
  assert.deepEqual(batch.company.details[0].wanted, []);
  assert.equal(batch.company.tokens, 2 * 8750);
  assert.equal(batch.company.ai_micros, 2 * 9500);
  const review = (await confirm(batch.id).expect(200)).body.action.company;
  assert.equal(state.reads, 1);
  assert.equal(review.actual_micros, 9500);
  assert.ok(review.actual_micros <= batch.company.ai_micros);
  assert.doesNotMatch(state.prompts.join(''), /official business domains/);
  assert.deepEqual(review.details[0].changes, []);
  assert.ok(review.details[1].changes.length > 0);
});

test('New problem 3: omitted usage on an earlier call preserves cost overage tracking for later calls', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  saveAiPriceTable(db, { test: { in_per_m: 1, out_per_m: 20 } });
  db.exec("UPDATE leads SET website='',website_key='' WHERE project_id=1 AND id=1");
  const a = await ask('fill', 2, { company_ids: [1] });
  // 3 calls * (8000*1 + 750*20) = 3 * 23,000 = 69,000 micros; 3 * 8,750 = 26,250 tokens.
  assert.equal(a.company.ai_micros, 3 * 23000);
  assert.equal(a.company.tokens, 3 * 8750);

  state.retry = true;
  state.retryOn = 2;
  state.usageFor = (read) =>
    read === 1
      ? null
      : read === 2
        ? { input_tokens: 4000, output_tokens: 2000 } // 6,000 <= 8,750 tokens, but 44,000 micros (+21,000 overage)
        : { input_tokens: 8000, output_tokens: 750 };

  const review = (await confirm(a.id).expect(200)).body.action.company;
  // Call 3 (country retry) would push authorized cost to 67,000 + 23,000 = 90,000 > 69,000 and must be blocked.
  assert.equal(state.reads, 2);
  assert.equal(review.actual_micros, null);
  assert.deepEqual(review.remaining_ids, [1]);
  assert.ok(
    review.details[0].changes.some((c: { field: string }) => c.field === 'services'),
    'verified Call 2 change is preserved',
  );
  assert.ok(
    !review.details[0].changes.some((c: { field: string }) => c.field === 'country'),
    'blocked Call 3 country retry did not run',
  );
});
