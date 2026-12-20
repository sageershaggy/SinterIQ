import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { hash, now } from '../server/database';
import { saveProjectAi } from '../server/project-ai';
import { resolveProjectAi, routeForDispatch } from '../server/ai-task-config';
import { AiUnavailable, dispatchContext, jobToken } from '../server/ai-dispatch';
import { traceDecisions, traceWebSearch } from '../server/operations';
import { createWebSearch } from '../server/web-search';
import { searchGooglePlaces, type GooglePlacesSearchFn } from '../server/google-places';
import { meteredGenerate } from '../server/ai-cost';
import { getMonthlyUsage, recordApiUsage, setMonthlyCap, withApiReservation } from '../server/api-usage';
import { reserve, settle, usedThisMonth } from '../server/assistant/budget';
import { configKey } from '../server/assistant/settings';
import { localConfig, evaluate, paidOptions } from '../scripts/assistant-eval';
import { researchSearch } from '../server/research-settings';

const actor = { role: 'admin' as const, id: 1, name: 'Manager' };
const client = (id: number) => 'client-generation-secret-' + id;
const tavily = 'client-tavily-secret-01';
const places = 'client-places-secret-01';
const headers = {
  Cookie: 'innovista_session=' + '1'.repeat(64),
  'X-Requested-With': 'Innovista',
  'X-CSRF-Token': 'csrf',
};
const discovery = { query: 'pumps', location: 'Paris', max_results: 20, check_site_health: false };
const chat = {
  thread_id: null,
  text: 'Find companies like this',
  context: { view: 'leads', company_id: null },
  tz: 'UTC',
};
function fixture(t: TestContext, googlePlacesSearch?: GooglePlacesSearchFn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-client-'));
  Object.assign(process.env, {
    IMT_FUNDING_MODE: 'strict',
    IMT_ASSISTANT_CHAT: '1',
    LLM_API_KEY: 'workspace-env-secret',
    OPENROUTER_API_KEY: 'workspace-openrouter',
    TAVILY_API_KEY: 'workspace-tavily',
    GOOGLE_PLACES_API_KEY: 'workspace-places',
  });
  const sent: string[] = [];
  const record = (key: string) => {
    sent.push(key);
    return [];
  };
  const appState = createApp({
    dataDir,
    runJobs: false,
    fetchWebsite: async (url) => ({ url, content: 'Pumps', truncated: false, links: [] }),
    fetchText: async () => '',
    generate: async (config) => record(config.api_key),
    converse: async (config, input) => {
      record(config.api_key);
      return {
        content: 'Review the companies.',
        usage: { input_tokens: 20, output_tokens: 5 },
        tool_calls:
          input.messages.at(-1)?.role === 'user'
            ? [
                {
                  id: '1',
                  name: 'propose_find_companies',
                  arguments: JSON.stringify({ industry: 'pumps', place: 'Paris' }),
                },
              ]
            : [],
      };
    },
    tavilySearch: async (p) => record(p.apiKey),
    googlePlacesSearch: googlePlacesSearch ?? (async (p) => record(p.apiKey)),
    createDecision: async (p) => {
      record(p.apiKey);
      throw Error('Unexpected Jev');
    },
    webSearch: async (p) => record(p.apiKey),
    listModels: async (p) => {
      record(p.api_key);
      return { ok: true, models: [] };
    },
  });
  const { db, secrets, app } = appState;
  t.after(() => {
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  db.prepare(
    "INSERT INTO accounts(id,username,name,role,password_hash,password_set,created_at) VALUES(1,'manager','Manager','admin','unused',1,?)",
  ).run(now());
  db.prepare(
    "INSERT INTO sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,1,'csrf',?)",
  ).run(hash('1'.repeat(64)), Date.now() + 3600000);
  db.prepare("INSERT INTO settings(key,value) VALUES('api_key',?)").run(
    secrets.encrypt('workspace-saved-secret'),
  );
  const uid = (id: number) =>
    String(db.prepare('SELECT ai_uid FROM projects WHERE id=?').pluck().get(id));
  for (const id of [1, 2, 3, 4]) {
    db.prepare(
      'INSERT INTO projects(id,name,active_version,trained_revision,created_at,updated_at) VALUES(?,?,1,1,?,?)',
    ).run(id, 'Project ' + id, now(), now());
    db.prepare(
      "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(?,1,1,?,?,'Manager')",
    ).run(
      id,
      JSON.stringify({
        rubric: { summary: 'Pumps', criteria: ['Pumps'], exclusions: [], questions: [] },
        sources: [],
      }),
      now(),
    );
    if (id < 3)
      saveProjectAi(
        db,
        secrets,
        id,
        {
          source: 'project_key',
          revision: 0,
          preset: 'openai',
          provider: 'openai_compatible',
          model: 'shared-model',
          api_key: client(id),
          assistant_enabled: true,
          ...(id === 1 && { tavily_key: tavily, places_key: places }),
        },
        actor,
      );
  }
  process.env.IMT_INHOUSE_PROJECTS = uid(4);
  const get = (route: string) =>
    request(app)
      .get('/api/' + route)
      .set(headers);
  const post = (id: number, route: string) =>
    request(app)
      .post('/api/projects/' + id + '/' + route)
      .set(headers);
  return { ...appState, post, get, uid, sent, dataDir };
}

test('same model, two projects, distinct bound keys across all operations and no null attribution', async (t) => {
  const { db, secrets, sent } = fixture(t);
  const calls = [
    ['qualification', 'qualification'],
    ['qualification', 'research'],
    ['screening', 'screening'],
    ['dna', 'dna'],
    ['dna', 'training'],
    ['writing', 'reply'],
    ['screening', 'reply'],
    ['writing', 'video'],
    ['writing', 'writing'],
    ['screening', 'discovery'],
  ] as const;
  for (const [task, op] of calls) {
    for (const id of [1, 2]) {
      const route = routeForDispatch(db, secrets, task, id, op);
      assert.equal(route.kind, 'api');
      const invoke = (projectId: number | null) =>
        meteredGenerate(db, async (c) => sent.push(c.api_key), {
          feature: 'other',
          task,
          projectId,
          op,
        })(route.config, '', {}, { op });
      await invoke(id);
      await assert.rejects(invoke(null), AiUnavailable);
      assert.equal(sent.pop(), client(id));
    }
    assert.equal(resolveProjectAi(db, secrets, task, 3, op).ok, false);
    assert.equal(resolveProjectAi(db, secrets, task, null, op).ok, false);
  }
  assert.deepEqual(sent, []);
});

test('keyless client previews, impact, onboarding and Assistant return status and make zero provider calls', async (t) => {
  const { post, get, sent } = fixture(t);
  const status = await get('projects/3/leads/discover/status').expect(200);
  assert.equal(status.body.tavily.configured, false);
  assert.equal(status.body.google_places.configured, false);
  assert.equal((await get('projects/3/assistant/status').expect(200)).body.ready, false);
  await get('projects/3/training/impact').expect(200);
  await get('workspace/onboarding').expect(200);
  await post(3, 'leads/import/preview')
    .attach('file', Buffer.from('Company,Website\nPumps,pumps.example\n'), 'pumps.csv')
    .expect(200);
  await post(3, 'assistant/messages').send(chat).expect(409);
  await post(3, 'quick-decisions')
    .send({ lead_ids: [1] })
    .expect(409);
  for (const mode of ['web_services', 'website_design'])
    await post(3, 'leads/discover')
      .send({ ...discovery, mode })
      .expect(409);
  await post(3, 'signals').send({
    url: 'https://example.org/job',
    title: 'Wanted',
    text: 'Need to buy pumps for industry.',
  });
  assert.deepEqual(sent, []);
});

test('OpenRouter search and decisions refuse client and in-house project keys before dispatch', async (t) => {
  const { db, uid } = fixture(t);
  process.env.IMT_INHOUSE_PROJECTS = [uid(2), uid(4)].join(',');
  const unexpected = async () => assert.fail('Unexpected provider call');
  const search = createWebSearch(unexpected);
  const traced = traceWebSearch(unexpected);
  const decide = traceDecisions(unexpected);
  for (const id of [1, 2]) {
    const input = { dispatch: dispatchContext(db, id, 'search'), apiKey: 'fake', query: 'pumps' };
    await assert.rejects(search(input), { code: 'not_allowed' });
    await assert.rejects(traced(input), { code: 'not_allowed' });
    const dispatch = dispatchContext(db, id, 'decisions');
    assert.equal(dispatch.funding, 'workspace');
    await assert.rejects(decide({ dispatch, apiKey: 'fake', state: '', questions: {} }), {
      code: 'not_allowed',
    });
  }
  const allowed = traceWebSearch(async () => []);
  for (const dispatch of [dispatchContext(db, 4, 'search'), dispatchContext(db, null, 'diagnostic')])
    assert.deepEqual(await allowed({ dispatch, apiKey: 'fake', query: 'pumps' }), []);
});

test('search reservations release unsent requests and charge only attempted Places pages', async (t) => {
  let requests = 0;
  t.after(() => { delete process.env.IMT_AI_SUSPENDED; });
  const { db, post } = fixture(t, (params) =>
    searchGooglePlaces(params, async (url) => {
      requests++;
      process.env.IMT_AI_SUSPENDED = '1';
      return { url, status: 200, contentType: 'application/json', text: '{"nextPageToken":"more"}' };
    }),
  );
  const token = jobToken();
  const dispatch = dispatchContext(db, 4, 'search', token);
  token.cancelled = true;
  const event = { provider: 'openrouter_web', action: 'discovery', projectId: 4 } as const;
  await assert.rejects(
    withApiReservation(db, event, () =>
      traceWebSearch(async () => assert.fail('Cancelled'))({ dispatch, apiKey: 'fake', query: 'pumps' }),
    ),
    { code: 'cancelled' },
  );
  assert.equal(db.prepare('SELECT count(*) FROM api_usage_events').pluck().get(), 0);
  await post(1, 'leads/discover')
    .send({ ...discovery, mode: 'website_design', max_results: 60 })
    .expect(409);
  assert.equal(requests, 1);
  assert.deepEqual(
    db.prepare('SELECT funding, units, pending FROM api_usage_events WHERE project_id=1').all(),
    [{ funding: 'project', units: 1, pending: 0 }],
  );
});

test('unavailable discovery status keeps the in-house and client search ledgers separate', async (t) => {
  const { db, get } = fixture(t);
  setMonthlyCap(db, 'tavily', 10);
  recordApiUsage(db, { provider: 'tavily', action: 'test', units: 3 });
  recordApiUsage(db, { provider: 'tavily', action: 'test', funding: 'project', projectId: 1 });
  const check = async () => {
    for (const [id, used, cap] of [[4, 3, 10], [1, 1, 0]]) {
      const { body } = await get(`projects/${id}/leads/discover/status`).expect(200);
      assert.equal(body.tavily.configured, false);
      assert.equal(body.tavily.usage.used, used);
      assert.equal(body.tavily.usage.cap, cap);
    }
  };
  process.env.IMT_AI_SUSPENDED = '1';
  try {
    await check();
  } finally {
    delete process.env.IMT_AI_SUSPENDED;
  }
  db.prepare('UPDATE projects SET archived_at=? WHERE id IN (1,4)').run(now());
  await check();
});

test('client discovery and research ignore full workspace caps, never use OpenRouter and isolate usage', async (t) => {
  const { db, secrets, post, sent } = fixture(t);
  for (const provider of ['tavily', 'google_places'] as const) {
    setMonthlyCap(db, provider, 1);
    recordApiUsage(db, { provider, action: 'test' });
    const response = await post(1, 'leads/discover')
      .send({ ...discovery, mode: provider === 'tavily' ? 'web_services' : 'website_design' })
      .expect(200);
    assert.equal(response.body.usage.used, 1);
    assert.equal(response.body.usage.remaining, null);
    assert.equal(getMonthlyUsage(db, provider), 1);
    assert.equal(getMonthlyUsage(db, provider, undefined, 2), 0);
  }
  const search = (projectId: number) =>
    researchSearch(
      db,
      secrets,
      async (p) => {
        sent.push(p.apiKey);
        return [];
      },
      async (p) => {
        sent.push(p.apiKey);
        return [];
      },
      { projectId },
    );
  await search(1).search!('pumps');
  assert.match(search(2).off, /Tavily/);
  assert.equal(getMonthlyUsage(db, 'tavily', undefined, 1), 2);
  assert.deepEqual(sent, [tavily, places, tavily]);
});

test('Assistant find_companies uses client chat and search keys, tested list and independent budgets', async (t) => {
  const { app, post, get, db, secrets, sent } = fixture(t);
  const route = routeForDispatch(db, secrets, 'assistant', 1, 'assistant');
  assert.equal(route.kind, 'api');
  const { config } = route;
  process.env.IMT_ASSISTANT_TESTED = 'other, ' + configKey(config);
  const stamp = Date.now();
  settle(db, reserve(db, 5000000, 5000000, stamp), 5000000);
  assert.equal((await get('projects/1/assistant/status')).body.ready, true);
  const result = await post(1, 'assistant/messages').send(chat).expect(200);
  await post(1, 'assistant/actions/' + result.body.message.action.id + '/confirm')
    .send({})
    .expect(200);
  assert.deepEqual(sent, [client(1), client(1), tavily]);
  assert.equal(usedThisMonth(db, stamp, 1), 50);
  assert.equal(usedThisMonth(db, stamp, 2), 0);
  assert.equal(usedThisMonth(db, stamp), 5000000);
  assert.equal(getMonthlyUsage(db, 'tavily'), 0);
  for (const id of [1, 4])
    await request(app)
      .delete('/api/projects/' + id)
      .set(headers)
      .send({ confirm_name: 'Project ' + id })
      .expect(200);
  assert.equal(usedThisMonth(db, stamp), 5000000);
  assert.equal(usedThisMonth(db, stamp, 1), 0);
});

test('single-company job stops before dispatch on project settings revision change', async (t) => {
  const { db, secrets, post, qualificationJobs, sent } = fixture(t);
  const lead = await post(1, 'leads').send({ name: 'Pump Factory' }).expect(201);
  await post(1, 'qualification-jobs')
    .send({ scope: 'ids', lead_ids: [lead.body.id] })
    .expect(201);
  saveProjectAi(db, secrets, 1, { source: 'project_key', revision: 1, model: 'new-model' }, actor);
  await qualificationJobs.runNext(1);
  assert.equal(
    db.prepare('SELECT status FROM qualification_jobs WHERE project_id=1').pluck().get(),
    'STOPPED',
  );
  assert.deepEqual(sent, []);
});

test('strict eval selects only the bound UID, refuses missing keys and restores funding mode', async (t) => {
  const { dataDir, uid } = fixture(t);
  assert.throws(() => localConfig(dataDir, uid(3)));
  const config = localConfig(dataDir, uid(1));
  const args = [
    '--paid',
    '--price-in=1',
    '--price-out=1',
    '--max-usd=1',
    '--base-url=' + config.base_url,
    '--model=' + config.model,
    '--project',
    uid(1),
  ];
  assert.throws(() => paidOptions([...args, '--project', uid(1)], config));
  assert.equal(config.api_key, client(1));
  const sent = new Set<string>();
  await evaluate(args, config, async (candidate) => {
    sent.add(candidate.api_key);
    return { content: 'Unable to answer.', tool_calls: [], usage: null };
  });
  assert.deepEqual([...sent], [client(1)]);
  assert.equal(process.env.IMT_FUNDING_MODE, 'strict');
});

test('archiving the selected project during eval refuses the turn without charging usage', async (t) => {
  const { db, dataDir, uid } = fixture(t);
  const config = localConfig(dataDir, uid(1));
  const args = [
    '--paid', '--price-in=1', '--price-out=1', '--max-usd=1',
    '--base-url=' + config.base_url, '--model=' + config.model, '--project', uid(1),
  ];
  let checked = false;
  await evaluate(
    args,
    config,
    async () => assert.fail('Archived project reached the provider'),
    async (ctx, body) => {
      if (checked) return null;
      db.prepare('UPDATE projects SET archived_at=? WHERE id=1').run(now());
      const response = await request(ctx.app)
        .post(`/api/projects/${ctx.project}/assistant/messages`)
        .set('Cookie', 'innovista_session=' + ctx.token)
        .set('X-CSRF-Token', ctx.csrf)
        .set('X-Requested-With', 'Innovista')
        .send(body)
        .expect(409);
      assert.equal(response.body.error, new AiUnavailable('settings_changed').message);
      assert.deepEqual(ctx.db.prepare('SELECT used FROM assistant_budget').all(), [{ used: 0 }]);
      assert.equal(ctx.db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 0);
      checked = true;
      return null;
    },
  );
  assert.ok(checked);
});

test('client signal web pulls and Jev import fallback stay scoped to the project', async (t) => {
  const { signalPulls, post, db, sent } = fixture(t);
  await post(1, 'signals/queries').send({ source: 'web', query: 'industrial pumps' }).expect(201);
  await signalPulls.runDuePulls(new Date('2026-12-21T06:00:00Z'));
  assert.deepEqual(sent.splice(0), [tavily]);
  assert.equal(getMonthlyUsage(db, 'tavily', undefined, 1), 1);
  const rows = [
    {
      name: 'Intake',
      website: '',
      country: '',
      city: '',
      industry: '',
      employee_count: '',
      contact_name: '',
      contact_role: '',
      contact_email: '',
      contact_phone: '',
      notes: '',
    },
  ];
  await post(1, 'leads/import/screen').send({ rows }).expect(200);
  assert.deepEqual(sent.splice(0), [client(1), client(1)]);
  await post(3, 'leads/import/screen').send({ rows }).expect(409);
  assert.deepEqual(sent, []);
});

test('keyless client cannot dispatch research, DNA, checks, replies, training or drafting through the API', async (t) => {
  const { post, get, db, sent } = fixture(t);
  const { body: lead } = await post(3, 'leads')
    .send({
      name: 'Pumps Ltd',
      website: 'https://pumps.example',
      contact_email: 'buyer@pumps.example',
    })
    .expect(201);
  const base = 'leads/' + lead.id;
  for (const action of ['research', 'dna', 'check', 'qualify', 'quick-decision']) {
    await post(3, base + '/' + action)
      .send({})
      .expect(409);
  }
  await post(3, 'qualification-jobs')
    .send({ scope: 'ids', lead_ids: [lead.id] })
    .expect(409);
  await post(3, 'leads/' + lead.id + '/qualify')
    .send({ include_dna: true })
    .expect(409);
  db.prepare(
    "INSERT INTO lead_status_events(project_id,lead_id,from_status,to_status,created_by,created_at,cause,reason) VALUES(3,?,'NEW','QUALIFIED','Manager',?,'person','test')",
  ).run(lead.id, now());
  const msg = db
    .prepare(
      "INSERT INTO incoming_messages(account_key,uid_validity,uid,internet_message_id,references_json,from_email,from_name,to_email,subject,body,received_at,project_id,lead_id,created_at) VALUES ('acct','1',1,'<m1@example.org>','[]','buyer@pumps.example','Buyer','sales@us.example','Re: Hello','Interested, lets talk',?,3,?,?)",
    )
    .run(now(), lead.id, now()).lastInsertRowid;
  for (const action of ['analyze', 'suggest-reply'])
    await post(3, base + '/incoming/' + msg + '/' + action)
      .send({})
      .expect(409);
  await post(3, base + '/email/draft-ai')
    .send({})
    .expect(409);
  await post(3, base + '/email/improve')
    .send({ html: '<p>Could we share an example?</p>' })
    .expect(409);
  await post(3, 'email/draft-ai/batch')
    .send({ lead_ids: [lead.id], overwrite_existing: true })
    .expect(409);
  await post(3, 'sources')
    .send({
      revision: 1,
      title: 'Training',
      content: 'We sell precision bearings to manufacturers of industrial pumps.',
    })
    .expect(201);
  const { body } = await get('projects/3').expect(200);
  await post(3, 'training/analyze').send({ revision: body.project.revision }).expect(409);
  assert.deepEqual(sent, []);
});

test('corrupt project tavily_key does not break api_key routing; corrupt api_key returns unreadable message without throwing', async (t) => {
  const { db, secrets, dataDir, uid, get, post, sent } = fixture(t);
  const unreadableMsg =
    "This project's saved AI key can't be read. Paste it again in Project settings.";

  // Corrupt project 1's tavily_key: LLM routing and eval config still resolve with project 1's api_key.
  db.prepare(
    "UPDATE project_ai_settings SET tavily_key='enc:v1:corrupted-tavily' WHERE project_id=1",
  ).run();
  const withCorruptTavily = resolveProjectAi(db, secrets, 'qualification', 1, 'qualification');
  assert.equal(withCorruptTavily.ok, true);
  if (withCorruptTavily.ok && withCorruptTavily.route.kind === 'api') {
    assert.equal(withCorruptTavily.route.config.api_key, client(1));
  }
  assert.equal(localConfig(dataDir, uid(1)).api_key, client(1));
  const statusAfterTavily = await get('projects/1/leads/discover/status').expect(200);
  assert.equal(statusAfterTavily.body.tavily.configured, false);
  assert.equal(statusAfterTavily.body.google_places.configured, true);

  // Corrupt project 1's api_key: non-throwing resolver returns unavailable with the unreadable message.
  db.prepare(
    "UPDATE project_ai_settings SET api_key='enc:v1:corrupted-api' WHERE project_id=1",
  ).run();
  const withCorruptApi = resolveProjectAi(db, secrets, 'qualification', 1, 'qualification');
  assert.deepEqual(withCorruptApi, {
    ok: false,
    reason: 'no_project_key',
    message: unreadableMsg,
  });
  assert.throws(() => localConfig(dataDir, uid(1)), { message: unreadableMsg });
  assert.equal((await get('projects/1/assistant/status').expect(200)).body.ready, false);
  await post(1, 'sources')
    .send({
      revision: 1,
      title: 'Training',
      content: 'We sell precision bearings to manufacturers of industrial pumps.',
    })
    .expect(201);
  const { body: proj1 } = await get('projects/1').expect(200);
  const apiRes = await post(1, 'training/analyze')
    .send({ revision: proj1.project.revision })
    .expect(409);
  assert.equal(apiRes.body.error, unreadableMsg);
  assert.deepEqual(sent, []);
});
