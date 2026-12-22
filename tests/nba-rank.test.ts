import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Generate } from '../server/ai';
import { configKey } from '../server/assistant/settings';
import { saveProjectAi } from '../server/project-ai';
import { daysAgo, nbaFixture, now } from './nba-fixture';

const at = Date.parse(now);

async function nba() {
  const rank = await import('../server/nba/rank');
  const worker = await import('../server/nba/worker');
  return { ...rank, ...worker };
}

type Sent = { system: string; input: unknown };
function stubEngine(reply: (input: unknown) => unknown, sent: Sent[] = []) {
  return {
    sent,
    engine: () => ({
      kind: 'agy' as const,
      send: async (system: string, input: unknown) => {
        sent.push({ system, input });
        return reply(input);
      },
    }),
  };
}

// Company 5, owned by the BDA: an old check, missing details, an overdue task with a private
// title, a saved contact, a note and a deal amount that must never reach the engine.
function company(t: TestContext) {
  const f = nbaFixture(t);
  f.lead(5, 'ASSIGNED');
  f.checkRun(5, daysAgo(40));
  f.task(5, 2, daysAgo(1), 'Call Jane about the secret pricing');
  f.db.exec(`UPDATE leads SET contact_email='jane.roe@acme.example',contact_name='Jane Roe',
    contact_phone='+49 170 1234567',notes='Private note about budget' WHERE id=5;
    INSERT INTO opportunities(project_id,lead_id,name,stage,expected_value,expected_currency,created_at,updated_at)
      VALUES(1,5,'Big deal','OPEN',987654,'EUR','${now}','${now}');`);
  return f;
}

test('engine input has ids facts and aliases only', async (t) => {
  const { rankRecord, NBA_SYSTEM } = await nba();
  const f = company(t);
  const { sent, engine } = stubEngine(() => ({
    order: ['check'],
    facts: { check: ['check_age_days'] },
  }));
  const saved = await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  assert.equal(saved, 1);
  assert.equal(sent.length, 1);
  const raw = JSON.stringify(sent[0]);
  for (const secret of [
    /jane/i,
    /roe/i,
    /acme\.example/,
    /1234567/,
    /secret pricing/,
    /Private note/,
    /987654/,
    /Big deal/,
    /Acme Ltd/,
    /#projects/,
  ])
    assert.doesNotMatch(raw, secret);
  assert.equal(sent[0].system, NBA_SYSTEM);
  const input = sent[0].input as { candidates: Array<{ id: string; facts: object }> };
  assert.deepEqual(Object.keys(input).sort(), ['candidates', 'record', 'role']);
  for (const c of input.candidates) {
    assert.deepEqual(Object.keys(c).sort(), ['facts', 'id', 'urgency']);
    for (const value of Object.values(c.facts))
      assert.ok(
        typeof value !== 'string' || /^[A-Za-z_,]+$/.test(value),
        'only codes, numbers and flags: ' + value,
      );
  }
  assert.ok(input.candidates.some((c) => c.id === 'overdue'));
});

test('invented candidate id is dropped', async (t) => {
  const { rankRecord, readRanking } = await nba();
  const f = company(t);
  const { engine } = stubEngine(() => ({
    order: ['x', 'check'],
    facts: { check: ['check_age_days', 'not_a_fact'], x: ['stage'] },
  }));
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  const row = f.db
    .prepare(
      'SELECT order_json,facts_json,engine FROM nba_rankings WHERE account_id=2 AND record_id=5',
    )
    .get() as { order_json: string; facts_json: string; engine: string };
  assert.deepEqual(JSON.parse(row.order_json), ['check']);
  assert.deepEqual(JSON.parse(row.facts_json), { check: ['check_age_days'] });
  assert.equal(row.engine, 'agy');
  // A reply with no usable id saves nothing.
  f.db.exec('DELETE FROM nba_rankings');
  const bad = stubEngine(() => ({ order: ['made_up'] }));
  await rankRecord({ db: f.db, clock: () => at, engine: bad.engine }, 1, 5);
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_rankings').pluck().get(), 0);
  const reading = readRanking(f.db, f.project(), f.viewer(2), { type: 'company', id: 5 }, at, { eligible: true });
  assert.equal(reading.source, 'rules');
});

test('overdue stays first even if the engine ranks it last', async (t) => {
  const { rankRecord, readRanking } = await nba();
  const f = company(t);
  const { engine } = stubEngine(() => ({
    order: ['details', 'check', 'overdue'],
    facts: { details: ['missing_fields'], check: ['check_age_days'] },
  }));
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  const reading = readRanking(f.db, f.project(), f.viewer(2), { type: 'company', id: 5 }, at, { eligible: true, chat: true });
  assert.equal(reading.source, 'ai');
  assert.ok(reading.ranked_at);
  assert.equal(reading.next?.id, 'overdue');
  assert.deepEqual(
    reading.also.map((i) => i.id),
    ['details', 'check', 'why'],
  );
  // The reason is written by the server from the verified facts the engine named.
  assert.equal(reading.also[1].why, 'Check is 40 days old.');
  assert.equal(reading.also[0].why, 'Missing website, industry, country.');
});

test('saved ranking is re-checked for the viewer', async (t) => {
  const { rankRecord, readRanking } = await nba();
  const f = company(t);
  const { engine } = stubEngine(() => ({ order: ['details', 'check'], facts: {} }));
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  const record = { type: 'company' as const, id: 5 };
  assert.equal(readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible: true }).source, 'ai');
  // Reassigned to the Manager after ranking: the old owner sees their own rules, not the
  // saved order.
  f.db.prepare('UPDATE leads SET assigned_to=1 WHERE id=5').run();
  const reading = readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible: true });
  assert.equal(reading.source, 'rules');
  assert.ok(![reading.next, ...reading.also].some((i) => i?.id === 'check'));
  // Losing project access drops it too; and a removed project member cannot read at all
  // through the route (see nba-routes).
  f.db.prepare('UPDATE leads SET assigned_to=2 WHERE id=5').run();
  // Moving it back is a change too, so the old order stays unused until it is ranked again.
  assert.equal(readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible: true }).source, 'rules');
  await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5);
  assert.equal(readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible: true }).source, 'ai');
  f.db.prepare('DELETE FROM project_members WHERE project_id=1 AND account_id=2').run();
  assert.equal(readRanking(f.db, f.project(), f.viewer(2), record, at, { eligible: true }).source, 'rules');
});

test('late result is discarded', async (t) => {
  const { rankRecord } = await nba();
  const f = company(t);
  f.db.exec(
    "INSERT OR REPLACE INTO nba_versions(project_id,record_type,record_id,version) VALUES(1,'company',5,3)",
  );
  // The record changes while the engine is thinking: version 3 -> 4.
  const { engine } = stubEngine(() => {
    f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=5').run();
    return { order: ['check'], facts: {} };
  });
  assert.equal(await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5), 0);
  assert.equal(f.db.prepare('SELECT version FROM nba_versions WHERE record_id=5').pluck().get(), 4);
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_rankings').pluck().get(), 0);
});

test('rankings use the daily budget, rank owners and recent Manager views, and skip single candidates', async (t) => {
  const { rankRecord, nbaTick } = await nba();
  const f = company(t);
  f.db.exec(
    `INSERT INTO nba_views(project_id,account_id,record_id,viewed_at) VALUES(1,1,5,'${daysAgo(2)}')`,
  );
  const { sent, engine } = stubEngine(() => ({ order: ['check'], facts: {} }));
  assert.equal(await rankRecord({ db: f.db, clock: () => at, engine }, 1, 5), 2);
  assert.deepEqual(
    sent.map((s) => (s.input as { role: string }).role),
    ['admin', 'researcher'],
  );
  assert.equal(f.db.prepare('SELECT used FROM nba_usage WHERE project_id=1').pluck().get(), 2);
  // Budget of 2 per day is now spent: nothing more is sent today.
  f.db.exec('INSERT INTO nba_settings(project_id,daily_limit) VALUES(1,2)');
  f.db.prepare('UPDATE leads SET revision=revision+1 WHERE id=5').run();
  assert.equal(await nbaTick({ db: f.db, clock: () => at, engine }), 0);
  assert.equal(sent.length, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_queue').pluck().get(), 0);
});

test('client project without Assistant gets rules and never calls the engine', async (t) => {
  const { resolveNbaEngine, rankRecord, readRanking } = await nba();
  const calls: Array<{ op: string; source: string }> = [];
  const spy: Generate = async (config, _system, _input, options) => {
    calls.push({ op: options.op, source: config.source ?? '' });
    return { order: ['check'], facts: {} };
  };
  const env = {
    IMT_FUNDING_MODE: 'strict',
    AGY_BRIDGE_URL: 'http://127.0.0.1:9/',
    AGY_BRIDGE_TOKEN: 'ab'.repeat(32),
    CODEX_BRIDGE_URL: 'http://127.0.0.1:9/',
    CODEX_BRIDGE_TOKEN: 'cd'.repeat(32),
  };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of [
      ...Object.keys(env),
      'IMT_INHOUSE_PROJECTS',
      'IMT_AGY_PROJECTS',
      'IMT_ASSISTANT_CHAT',
      'IMT_ASSISTANT_TESTED',
    ])
      delete process.env[key];
  });
  const f = company(t);
  const manager = { id: 1, name: 'Manager', role: 'admin' as const };
  const engineFor = (id: number) => resolveNbaEngine(f.db, f.secrets, spy, id);
  // Project 1 is a client project (not in-house). No key: rules only.
  assert.equal(engineFor(1), null);
  const client = {
    provider: 'openai_compatible' as const,
    preset: 'openrouter' as const,
    base_url: 'https://openrouter.ai/api/v1',
    model: 'client-model',
  };
  saveProjectAi(
    f.db,
    f.secrets,
    1,
    { source: 'project_key', ...client, api_key: 'client-project-key-123456', revision: 0 },
    manager,
  );
  // Its own key, but the Assistant is off: still rules only, and never agy/Codex.
  assert.equal(engineFor(1), null);
  assert.equal(await rankRecord({ db: f.db, clock: () => at, engine: engineFor }, 1, 5), 0);
  assert.equal(calls.length, 0);
  assert.equal(
    readRanking(f.db, f.project(), f.viewer(2), { type: 'company', id: 5 }, at, { eligible: true }).source,
    'rules',
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM nba_usage').pluck().get(), 0);
  // Even if the project is granted agy, a client project never uses the shared engines.
  const uid = String(f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get());
  process.env.IMT_AGY_PROJECTS = uid;
  assert.equal(engineFor(1), null);
  // Assistant on, chat unlocked and the model tested (as chat requires): the client's own key.
  process.env.IMT_ASSISTANT_CHAT = '1';
  process.env.IMT_ASSISTANT_TESTED = configKey({ ...client, api_key: 'client-project-key-123456' });
  saveProjectAi(
    f.db,
    f.secrets,
    1,
    { source: 'project_key', assistant_enabled: true, revision: 1 },
    manager,
  );
  const engine = engineFor(1);
  assert.equal(engine?.kind, 'client');
  await engine!.send('system', { candidates: [] });
  assert.deepEqual(calls.at(-1), { op: 'assistant', source: 'project' });
  // In-house on agy: the agy job route (agy, then Codex), op screening.
  process.env.IMT_INHOUSE_PROJECTS = uid;
  saveProjectAi(f.db, f.secrets, 1, { source: 'agy', revision: 2 }, manager);
  const agy = engineFor(1);
  assert.equal(agy?.kind, 'agy');
  await agy!.send('system', { candidates: [] });
  assert.deepEqual(calls.at(-1), { op: 'screening', source: 'agy' });
  // In-house on a paid workspace key: rules only.
  saveProjectAi(f.db, f.secrets, 1, { source: 'workspace_key', revision: 3 }, manager);
  assert.equal(engineFor(1), null);
});
