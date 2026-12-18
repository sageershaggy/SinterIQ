import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionCard } from '../src/assistant/ActionCard';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash } from '../server/database';
import { saveAiPriceTable } from '../server/ai-cost';
import { getMonthlyUsage, setMonthlyCap } from '../server/api-usage';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { usedThisMonth, reserve } from '../server/assistant/budget';
import { recordFieldChanges } from '../server/field-history';

const base = '/api/projects/1/assistant';
const at = '2026-12-18T01:00:00Z';
const evidence = 'Acme Pumps Ltd provides pump repairs in France.';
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
    pause: Promise.resolve(),
    prompts: [] as string[],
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
        url: 'https://' + name + '.example/about',
        content: 'Call +971 555 777 1234',
      }));
    },
    fetchWebsite: async (url) => ({
      url,
      content: evidence + ' Nora Swift xyz@example.org +971 555 777 1234',
      truncated: false,
    }),
    converse: async (_, input) => {
      state.prompts.push(JSON.stringify(input));
      const last = input.messages.at(-1)!;
      const usage = { input_tokens: 10, output_tokens: 5 };
      if (!input.tools.length) {
        state.reads++;
        state.mid();
        return {
          content: JSON.stringify({
            fields: [
              { field: 'country', value: 'France', evidence },
              { field: 'industry', value: 'Mining', evidence },
              { field: 'services', value: 'pump repairs', evidence },
            ],
          }),
          tool_calls: [],
          usage: { input_tokens: 8000, output_tokens: 750 },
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
        text: kind === 'find' ? 'Find companies like this' : 'Fill missing details',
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
  return { app, db, state, ask, confirm };
}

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
  const result = await confirm(a.id, { selected: [3], qualify: true }).expect(200);
  assert.equal(result.body.action.status, 'done');
  assert.equal(result.body.action.company.imported.created_ids.length, 1);
  assert.ok(result.body.action.company.imported.qualify_warning);
  await confirm(a.id, { selected: [3] }).expect(200);
  assert.equal(db.prepare('SELECT count(*) FROM leads WHERE project_id=1').pluck().get(), 2);
  assert.equal(state.calls, 1);
  assert.doesNotMatch(state.prompts.join(''), /Paris|private-note|Nora Swift/);
});

test('fill previews only supported details, charges the displayed estimate, and writes provenance once', async (t) => {
  const { db, state, ask, confirm } = await fixture(t);
  const a = await ask('fill');
  const before = usedThisMonth(db, state.now);
  const b = (await confirm(a.id).expect(200)).body.action;
  assert.equal(usedThisMonth(db, state.now) - before, a.company.tokens);
  assert.equal(a.company.ai_micros, 9500);
  assert.equal(b.company.actual_micros, a.company.ai_micros);
  const html = renderToStaticMarkup(
    createElement(ActionCard, { action: b, base, onChanged: () => {} }),
  );
  assert.match(html, /Empty .* France/);
  assert.match(html, /href="https:\/\/acme.example"/);
  assert.match(html, /Confirm updates/);
  assert.equal(
    db.prepare('SELECT cost_micros FROM ai_usage_events ORDER BY id DESC LIMIT 1').pluck().get(),
    a.company.ai_micros,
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
  await confirm(a.id, { apply: true }).expect(200);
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
  await confirm(a.id, { apply: true }, 1).expect(409);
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
  await confirm(a.id, { apply: true }).expect(200);
  assert.deepEqual(
    db.prepare('SELECT country FROM leads WHERE project_id=1 ORDER BY id').pluck().all(),
    ['Spain', 'France'],
  );
});
