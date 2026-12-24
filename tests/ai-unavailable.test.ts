import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { saveAiPriceTable } from '../server/ai-cost';
import { getProject } from '../server/app';
import { bindConfig, contextOf, guardConfig, AiUnavailable } from '../server/ai-dispatch';
import { projectConfig, resolveProjectAi } from '../server/ai-task-config';
import { UNREADABLE_PROJECT_AI_KEY_MESSAGE } from '../server/project-ai';
import { configKey, saveAssistantSettings } from '../server/assistant/settings';
import { ensureTemplates } from '../server/discovery-plan';
import { screenDiscovery } from '../server/discovery-screen';
import { createDnaRefresh, saveSnapshot, setDnaSettings } from '../server/dna-refresh';
import { fixture, original, refusal, refuse, row, rubric, website } from './unavailable-fixture';

test('AI refusal codes retain their HTTP status and quota reset time', () => {
  const statuses = {
    no_project_key: 409,
    not_allowed: 409,
    settings_changed: 409,
    signed_out: 409,
    quota_exhausted: 429,
    quota_reserved: 429,
    quota_unknown: 503,
    busy: 503,
    unreachable: 503,
    timeout: 504,
    agy_failed: 503,
    cancelled: 409,
    input_too_large: 413,
  };
  for (const code of Object.keys(statuses) as Array<keyof typeof statuses>) {
    const reset = '2026-12-21T12:00:00Z';
    const error = new AiUnavailable(code, undefined, reset);
    assert.equal(error.status, statuses[code], code);
    if (error.status === 429) {
      assert.equal(error.resetsAt, reset);
      assert.match(error.message, / until 21 Dec, 12:00 UTC/);
    }
  }
});

test('video refuses a script without saving a template', async (t) => {
  const f = fixture(t);
  const id = await f.qualified();
  await f.post('leads/' + id + '/video/script').expect(503, { error: refusal.message });
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_videos').pluck().get(), 0);
});

test('DNA refresh releases a refused reservation, stays due and continues other projects', async (t) => {
  let reserved = 0;
  const f = fixture(t, {
    generate: async () => {
      reserved = Number(
        f.db
          .prepare("SELECT reserved_tokens FROM dna_refresh_runs WHERE status='RUNNING'")
          .pluck()
          .get(),
      );
      throw refusal;
    },
  });
  const id = await f.qualified();
  await f.qualified(2);
  setDnaSettings(f.db, { dna_refresh_enabled: true }, 'Manager');
  saveSnapshot(
    f.db,
    1,
    id,
    [{ page: { url: website, content: original, truncated: false }, category: 'home' }],
    '2026-12-01T00:00:00Z',
  );
  const at = Date.parse('2026-12-20T19:00:00Z');
  await f.dnaRefresh.runDue(at);
  assert.ok(reserved > 0);
  assert.deepEqual(
    f.db
      .prepare('SELECT project_id,status,reserved_tokens FROM dna_refresh_runs ORDER BY project_id')
      .all(),
    [
      { project_id: 1, status: 'SKIPPED', reserved_tokens: 0 },
      { project_id: 2, status: 'BASELINE', reserved_tokens: 0 },
    ],
  );
  assert.deepEqual(
    f.dnaRefresh.listDueLeads(at).map((x) => x.id),
    [id],
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM company_changes').pluck().get(), 0);
});

test('DNA skips a route lost after reservation without crawling or holding tokens', async (t) => {
  const f = fixture(t);
  const id = await f.qualified();
  // Lose the workspace route after the single config binding, before the first guard.
  f.db.exec(`
    CREATE TEMP TRIGGER lose_route AFTER INSERT ON dna_refresh_runs
    BEGIN
      INSERT INTO project_ai_settings(project_id,source) VALUES(NEW.project_id,'project_key');
    END;
  `);
  const reason = new AiUnavailable('settings_changed').message;
  let reads = 0;
  const refresh = createDnaRefresh({
    db: f.db,
    getProject,
    generate: refuse,
    resolveProjectAi: (projectId, token) => resolveProjectAi(f.db, f.secrets, 'dna', projectId, 'dna', token),
    fetchPage: async () => {
      reads++;
      throw new Error('unexpected crawl');
    },
    fetchText: async () => {
      reads++;
      return '';
    },
  });
  const result = await refresh.refreshOne(getProject(f.db, 1), id, 'Manager', 'SCHEDULE');
  assert.equal(reads, 0);
  assert.equal(result.skip_reason, reason);
  assert.deepEqual(f.db.prepare('SELECT status,reserved_tokens,skip_reason FROM dna_refresh_runs').all(), [
    { status: 'SKIPPED', reserved_tokens: 0, skip_reason: reason },
  ]);
});

test('DNA rejects a missing project key before reserving a direct refresh', async (t) => {
  const f = fixture(t);
  const id = await f.qualified();
  f.db.exec("INSERT INTO project_ai_settings(project_id,source) VALUES(1,'project_key')");
  await assert.rejects(
    f.dnaRefresh.refreshOne(getProject(f.db, 1), id, 'Manager', 'MANUAL'),
    { code: 'no_project_key', message: "Add this project's AI key in Project settings." },
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM dna_refresh_runs').pluck().get(), 0);
});

test('client writes preserve project AI errors while estimates stay readable', async (t) => {
  process.env.IMT_FUNDING_MODE = 'strict';
  t.after(() => {
    delete process.env.IMT_FUNDING_MODE;
    delete process.env.IMT_AI_SUSPENDED;
  });
  const f = fixture(t);
  const id = await f.lead({ website });
  const selection = { scope: 'ids', lead_ids: [id] };
  const discovery = {
    mode: 'web_services',
    location: 'Dubai',
    services: [rubric.categories[0].name],
    training_version: 1,
  };
  f.db.prepare("INSERT INTO project_ai_settings(project_id,source,tavily_key) VALUES(1,'project_key',?)")
    .run(f.secrets.encrypt('client-offline-tavily'));
  const missing = { error: "Add this project's AI key in Project settings." };
  await f.post('qualification-jobs/estimate', { selection }).expect(200);
  await f.post('qualification-jobs', selection).expect(409, missing);
  await f.post('qualification-jobs/code', { selection, confirmation_token: 'test' }).expect(409, missing);
  await f.post('leads/' + id + '/dna/refresh').expect(409, missing);
  await f.post('leads/import/screen', { rows: [{ ...row, name: 'New Pump Factory' }] })
    .expect(409, missing);
  await f.post('leads/discover', { ...discovery, ai_screen: true }).expect(409, missing);
  await f.post('leads/discover', { ...discovery, prepare_queries: true }).expect(409, missing);

  f.db.exec("UPDATE project_ai_settings SET api_key='enc:v1:corrupted-api' WHERE project_id=1");
  await f.post('leads/discover', { ...discovery, prepare_queries: true })
    .expect(409, { error: UNREADABLE_PROJECT_AI_KEY_MESSAGE });
  f.db.exec("UPDATE project_ai_settings SET source='workspace_key' WHERE project_id=1");
  await f.post('qualification-jobs', selection).expect(409, { error: "Use this project's own AI key." });
  process.env.IMT_AI_SUSPENDED = '1';
  await f.post('leads/' + id + '/dna/refresh').expect(409, { error: 'AI is unavailable.' });
  await f.post('qualification-jobs/estimate', { selection }).expect(200);
  assert.equal(f.db.prepare('SELECT count(*) FROM dna_refresh_runs').pluck().get(), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_jobs').pluck().get(), 0);
});

test('signal pulls stop remaining posts and queries only for the refused project', async (t) => {
  const searches: number[] = [];
  let calls = 0;
  const f = fixture(t, {
    tavilySearch: async (p) => {
      searches.push(p.dispatch!.projectId!);
      return [1, 2].map((i) => ({
        url: 'https://pumps.example.org/jobs/' + i,
        title: 'Hiring CRM integration engineers',
        content: original,
        score: 1,
      }));
    },
    generate: async () => {
      calls++;
      throw refusal;
    },
  });
  f.key('tavily_api_key');
  for (const [project, query] of [
    [1, 'Pumps'],
    [1, 'Valves'],
    [2, 'Hoses'],
  ] as const)
    await f.post('signals/queries', { source: 'web', query }, project).expect(201);
  await f.signalPulls.runDuePulls();
  assert.deepEqual(searches, [1, 2]);
  assert.equal(calls, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM signals').pluck().get(), 0);
});

test('import screening returns the refusal instead of unscreened rows', async (t) => {
  const f = fixture(t);
  await f.post('leads/import/screen', { rows: [row] }).expect(503, { error: refusal.message });
});

test('discovery plan preserves the refusal and saves no templates', async (t) => {
  const { db, secrets } = fixture(t);
  const resolution = resolveProjectAi(db, secrets, 'screening', 1, 'discovery');
  await assert.rejects(
    ensureTemplates({ db, projectId: 1, version: 1, actor: 'Manager', resolution, generate: refuse }),
    (e) => e === refusal,
  );
  assert.equal(db.prepare('SELECT count(*) FROM discovery_templates').pluck().get(), 0);
});

function screening(size: number) {
  const candidates = Array.from({ length: size }, (_, i) => ({
    name: 'Pumps',
    website: 'https://pumps' + i + '.example.org',
    address: 'Paris',
    existing_lead_id: null,
    place_id: '',
    phone: '',
    city: '',
    country: '',
    industry: '',
    rating: null,
    review_count: null,
    google_maps_url: '',
    existing_status: null,
    existing_score: null,
    site_health_findings: [],
    site_health_checked: false,
  }));
  return {
    candidates,
    evidence: new Map(candidates.map((c) => [c.website, { snippet: original, page: '' }])),
    rubric,
    services: [],
    other: '',
    niche: 'pumps',
  };
}

test('discovery screen propagates refusal at screening and verification', async (t) => {
  const { db, secrets } = fixture(t);
  for (const stage of [1, 2]) {
    const config = projectConfig(db, secrets, 'screening', 1, 'discovery');
    let calls = 0;
    await assert.rejects(
      screenDiscovery({
        ...screening(1),
        config,
        generate: async () => {
          if (++calls === stage) throw refusal;
          return [
            {
              id: 0,
              decision: 'likely',
              service: 'CRM integration',
              reason: 'Buyer',
              quote: original,
            },
          ];
        },
      }),
      (e) => e === refusal,
    );
    assert.equal(calls, stage);
    assert.equal(contextOf(config)?.jobToken?.cancelled, true);
  }
});

test('agy discovery serializes batches and stops before the second on refusal', async (t) => {
  const { db, secrets } = fixture(t);
  const api = projectConfig(db, secrets, 'screening', 1, 'discovery');
  const config = bindConfig(api, { ...contextOf(api)!, source: 'agy', funding: 'agy' });
  let calls = 0;
  await assert.rejects(
    screenDiscovery({
      ...screening(11),
      config,
      generate: async () => {
        calls++;
        throw refusal;
      },
    }),
    (e) => e === refusal,
  );
  assert.equal(calls, 1);
});

test('runSearch stops research before domain generation', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    generate: async () => {
      calls++;
      return {};
    },
    tavilySearch: refuse,
  });
  f.key('tavily_api_key');
  const id = await f.lead();
  await f.post('leads/' + id + '/research').expect(503, { error: refusal.message });
  assert.equal(calls, 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_research_runs').pluck().get(), 0);
});

test('website extraction refuses country correction without saving research', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    generate: async () => {
      if (++calls > 1) throw refusal;
      return {
        fields: [{ field: 'country', value: 'India', evidence: 'No such text.' }],
        notes: [],
      };
    },
    fetchWebsite: async (url) => ({
      url,
      content: 'Pump Works manufactures pumps. Registered office: Pune, India.',
      truncated: false,
      links: [],
    }),
  });
  const id = await f.lead({ website });
  await f.post('leads/' + id + '/research').expect(503, { error: refusal.message });
  assert.equal(calls, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_research_runs').pluck().get(), 0);
});

test('Jev import refusal skips retries and remaining rows', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    createDecision: async () => {
      calls++;
      throw refusal;
    },
  });
  f.key('jev_api_key');
  const rows = Array.from({ length: 12 }, (_, i) => ({ ...row, name: 'Pump Works ' + i }));
  await f.post('leads/import/screen', { rows }).expect(503, { error: refusal.message });
  assert.ok(calls > 0 && calls <= 8);
});

function enableAssistant(t: TestContext, f: ReturnType<typeof fixture>) {
  f.db.exec(
    "INSERT OR REPLACE INTO settings(key,value) VALUES('provider','openai_compatible'),('model','test-model')",
  );
  process.env.IMT_ASSISTANT_CHAT = '1';
  const config = projectConfig(f.db, f.secrets, 'assistant', 1, 'assistant');
  assert(config.provider !== 'agy');
  process.env.IMT_ASSISTANT_TESTED = configKey(config);
  t.after(() => {
    delete process.env.IMT_ASSISTANT_CHAT;
    delete process.env.IMT_ASSISTANT_TESTED;
  });
  saveAssistantSettings(f.db, { enabled: true, monthly_tokens: 500000, revision: 1 }, 'Manager');
}

test('Assistant guard refusal closes the reservation at zero without usage or messages', async (t) => {
  const f = fixture(t, {
    converse: async (config) => {
      const ctx = contextOf(config)!;
      ctx.db.exec("UPDATE settings SET value='new-model' WHERE key='model'");
      guardConfig(config);
      throw Error('expected guard refusal');
    },
  });
  enableAssistant(t, f);
  await f
    .post('assistant/messages', {
      thread_id: null,
      text: 'How is my day?',
      context: { view: 'leads', company_id: null },
      tz: 'UTC',
    })
    .expect(409, { error: new AiUnavailable('settings_changed').message });
  assert.deepEqual(
    f.db.prepare('SELECT used, settled_at IS NOT NULL AS closed FROM assistant_budget').all(),
    [{ used: 0, closed: 1 }],
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM assistant_messages').pluck().get(), 0);
});

test('Assistant fill refusal cancels the card without saving results or replaying calls', async (t) => {
  let fills = 0;
  const f = fixture(t, {
    converse: async (_, input) => {
      if (!input.tools.length) {
        fills++;
        throw refusal;
      }
      return {
        content: 'Review and confirm.',
        tool_calls:
          input.messages.at(-1)?.role === 'user'
            ? [{ id: 'tool', name: 'propose_fill_details', arguments: '{}' }]
            : [],
        usage: { input_tokens: 10, output_tokens: 5 },
      };
    },
  });
  enableAssistant(t, f);
  saveAiPriceTable(f.db, { 'test-model': { in_per_m: 1, out_per_m: 2 } });
  const id = await f.lead({ website });
  const proposal = await f
    .post('assistant/messages', {
      thread_id: null,
      text: 'Fill missing details',
      context: { view: 'leads', company_id: id },
      tz: 'UTC',
    })
    .expect(200);
  const path = 'assistant/actions/' + proposal.body.message.action.id + '/confirm';
  await f.post(path).expect(503, { error: refusal.message });
  assert.deepEqual(
    f.db.prepare('SELECT status,settled_at IS NOT NULL AS closed FROM assistant_actions').all(),
    [{ status: 'cancelled', closed: 1 }],
  );
  await f.post(path).expect(409);
  assert.equal(fills, 1);
  assert.equal(
    f.db.prepare('SELECT country FROM leads WHERE project_id=1 AND id=?').pluck().get(id),
    '',
  );
});

test('batch drafts stop at the refused company and leave the rest pending', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    generate: async () => {
      calls++;
      throw refusal;
    },
  });
  const ids = [await f.qualified(), await f.qualified(1, 'https://valves.example.org')];
  await f
    .post('email/draft-ai/batch', { lead_ids: ids, overwrite_existing: true })
    .expect(503, { error: refusal.message });
  assert.equal(calls, 1);
  assert.equal(f.db.prepare('SELECT count(*) FROM email_drafts').pluck().get(), 0);
});

test('DNA website discovery stops without saving sources or answers', async (t) => {
  const f = fixture(t);
  const id = await f.lead();
  await f.post('leads/' + id + '/dna').expect(503, { error: refusal.message });
  assert.equal(f.db.prepare('SELECT count(*) FROM dna_runs').pluck().get(), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM dna_sources').pluck().get(), 0);
});
