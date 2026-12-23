import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, line, date } from './lead-library-fixture';
import { bulkSave, type BulkCreateRequest, type BulkRun } from '../shared/bulk-import';
import { bulkStop, localInstant, nextBulk, splitBulk } from '../server/bulk-import-plan';
import { parseTimeZone } from '../shared/lead-filters';
import { createApp } from '../server/app';
import { AiUnavailable, contextOf } from '../server/ai-dispatch';
import { saveProjectAi } from '../server/project-ai';
import { claudeWorkerFile } from '../server/funding';
import { setWorkerControl } from '../server/worker-controls';

const path = '/api/bulk-imports';
const input: BulkCreateRequest = {
  name: 'Metal firms',
  project_id: 1,
  total: 3,
  schedule: { kind: 'now' },
  criteria: {
    services: ['Web'],
    countries: ['uk'],
    quality: [1],
    priority: ['A'],
    contact: 'with',
  },
  workers: [{ key: 'codex', limit: 1 }],
};

test('stable largest remainders, all pairs, strict shares and workers', () => {
  const criteria = { ...input.criteria, services: ['Web', 'Print'], countries: ['uk', 'fr'] };
  const pairs = splitBulk(bulkSave.parse({ ...input, criteria, total: 7 }));
  assert.deepEqual(
    pairs.map((p) => p.wanted),
    [2, 2, 2, 1],
  );
  const split = pairs.map(({ service, country }, i) => ({
    service,
    country,
    percent: [10, 10, 30, 50][i],
  }));
  assert.deepEqual(
    splitBulk(bulkSave.parse({ ...input, criteria, split, total: 7 })).map((p) => p.wanted),
    [1, 1, 2, 3],
  );
  for (const bad of [
    { split: split.slice(1) },
    { split: [split[0], split[0], ...split.slice(2)] },
    { split: split.map((p) => ({ ...p, percent: 12.5 })) },
    { total: 20001 },
    { workers: [{ key: 'claude-5', limit: 1 }] },
    { workers: [...input.workers!, ...input.workers!] },
    { confirmation_token: 'no' },
  ])
    assert.equal(bulkSave.safeParse({ ...input, criteria, ...bad }).success, false);
});

test('workspace dates, spring gap, autumn fold, overnight cutoff and weekdays', () => {
  const zone = parseTimeZone('America/New_York')!;
  const first = localInstant('2026-11-01', '01:30', zone);
  assert.equal(first, Date.parse('2026-11-01T05:30Z'));
  assert.equal(localInstant('2026-03-08', '02:30', zone), Date.parse('2026-03-08T07:30Z'));
  assert.equal(
    nextBulk({ kind: 'weekdays', days: [7], time: '01:30', stop_time: null }, zone, first + 1),
    Date.parse('2026-11-08T06:30Z'),
  );
  assert.equal(bulkStop(first, zone, '01:00'), Date.parse('2026-11-02T06:00Z'));
});

async function setup(t: TestContext, solo = false) {
  const keep = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keep));
  let at = Date.parse(date);
  let refuse = false,
    running = 0,
    peak = 0;
  const calls: string[] = [];
  const f = await fixture(t, {
    clock: () => at,
    workerPollMs: 10,
    fetchWebsite: async (url) => ({
      url,
      content:
        'We manufacture metal pumps and valves for marine vessels. Our facility has automated machining lines and a quality laboratory.',
      truncated: false,
      links: [],
    }),
    fetchText: async () => 'User-agent: *\nAllow: /',
    webSearch: async () => [],
    tavilySearch: async () => [],
    generate: async (config, _system, _input, options) => {
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      calls.push(contextOf(config)?.jobToken?.engine ?? 'none');
      if (refuse) throw new AiUnavailable('signed_out');
      peak = Math.max(peak, ++running);
      await delay(10);
      running--;
      return {
        decision: 'QUALIFIED',
        score: 100,
        confidence: 90,
        summary: 'Makes pumps.',
        criteria: [
          {
            criterion: 'Manufactures pumps',
            outcome: 'UNKNOWN',
            evidence: 'No verified evidence.',
            source_ids: [],
          },
        ],
        exclusions: [],
        gaps: [],
        next_steps: [],
      };
    },
  });
  const { db, admin, auth } = f;
  const uid = db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get();
  const env: Record<string, string> = {
    IMT_FUNDING_MODE: 'strict',
    IMT_INHOUSE_PROJECTS: String(uid),
    IMT_AGY_PROJECTS: String(uid),
    AGY_BRIDGE_URL: 'http://127.0.0.1:9',
    AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    CODEX_BRIDGE_URL: solo ? '' : 'http://127.0.0.1:10',
    CODEX_BRIDGE_TOKEN: 'b'.repeat(64),
    INNOVISTA_DATA_DIR: f.options.dataDir,
  };
  for (const [k, v] of Object.entries(env)) {
    const previous = process.env[k];
    process.env[k] = v;
    t.after(() => {
      if (previous === undefined) delete process.env[k];
      else process.env[k] = previous;
    });
  }
  db.exec('UPDATE projects SET active_version=1,trained_revision=revision WHERE id=1');
  db.prepare(
    `INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by)
 VALUES(1,1,1,?,?,'Manager')`,
  ).run(
    JSON.stringify({
      project: { name: 'Local' },
      rubric: {
        summary: 'Pumps',
        criteria: ['Manufactures pumps'],
        exclusions: [],
        questions: [],
        categories: [],
      },
      sources: [],
    }),
    date,
  );
  db.prepare(
    "INSERT OR REPLACE INTO settings(key,value) VALUES('workspace_time_zone','UTC')",
  ).run();
  saveProjectAi(
    db,
    f.secrets,
    1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' },
  );
  const post = (suffix: string, data: object = {}) =>
    admin
      .post(path + suffix)
      .set(auth)
      .send(data);
  const save = async (data: Partial<BulkCreateRequest> = {}) =>
    (await post('', { ...input, ...data }).expect(201)).body.id as number;
  const run = async (id: number) => (await post('/' + id + '/run').expect(202)).body.id as number;
  const history = async () =>
    (await admin.get(path + '/runs?project=1').expect(200)).body as BulkRun[];
  const tick = async (n = 1) => {
    for (let i = 0; i < n; i++) await f.bulkImports.tick();
  };

  return {
    ...f,
    history,
    post,
    save,
    run,
    tick,
    calls,
    peak: () => peak,
    refuse: (v: boolean) => {
      refuse = v;
    },
    advance: (ms: number) => {
      at += ms;
    },
  };
}

test('catalog upper bound, shortage per pair, duplicate skip, public confirmation and repeat-safe checking', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1), line(2), line(3), line(4)]);
  f.lead('Firm 1', 'example1.org');
  const criteria = { ...input.criteria, countries: ['uk', 'fr'], industry: 'Metal' };
  const preview = await f.post('/preview', { criteria, project_id: 1, total: 4 }).expect(200);
  assert.deepEqual(
    preview.body.pairs.map((p: { matching: number }) => p.matching),
    [4, 0],
  );
  assert.equal(preview.body.unchecked, 1);
  assert.equal(preview.body.estimated_minutes, null);
  const id = await f.save({ total: 4, criteria });
  await f.run(id);
  await f.tick(5);
  const [before] = await f.history();
  assert.equal(before.status, 'checking', JSON.stringify(before));
  assert.equal(before.imported, 2);
  assert.equal(before.pairs[1].missing, 2);
  assert.match(before.pairs[1].reason!, /catalog/);
  f.advance(60000);
  await f.qualificationJobs.drain(1);
  await f.tick(2);
  const [after] = await f.history();
  assert.equal(after.checked, 2, JSON.stringify(after));
  assert.equal(after.companies_per_minute, 2);
  assert.equal(after.status, 'finished');
  const fresh = await f.post('/preview', { criteria, project_id: 1, total: 4 }).expect(200);
  assert.equal(fresh.body.estimated_minutes, 2);
  assert.deepEqual(f.calls, ['codex', 'codex']);
  assert.equal(
    f.db.prepare('SELECT count(*) FROM leads WHERE assigned_to IS NOT NULL').pluck().get(),
    0,
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 2);
  await f.admin
    .post('/api/projects/1/qualification-jobs')
    .set(f.auth)
    .send({ scope: 'ids', lead_ids: [2, 3] })
    .expect(409);
  await f.admin
    .post('/api/projects/1/qualification-jobs')
    .set(f.auth)
    .send({ scope: 'ids', lead_ids: [2, 3], bulk_run_id: 1 })
    .expect(400);
});

test('per-project FIFO, pause and stop, stale edits and retirement, library busy and access loss', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  const s = await f.save();
  await f.admin
    .put(path + '/' + s)
    .set(f.auth)
    .send({ ...input, revision: 1 })
    .expect(200);
  await f.admin
    .put(path + '/' + s)
    .set(f.auth)
    .send({ ...input, revision: 1 })
    .expect(409);
  const id = await f.run(s);
  await f.run(s);
  await f.admin
    .delete(path + '/' + s)
    .set(f.auth)
    .send({ revision: 2 })
    .expect(409);
  const other = await f.start();
  await f.wait(other);
  await f.tick(2);
  assert.match((await f.history())[1].reason!, /another/);
  await f.post('/runs/' + id + '/pause').expect(200);
  await f.cancel(other);
  await f.tick();
  assert.deepEqual(
    (await f.history()).map((r) => [r.status, r.paused]),
    [
      ['queued', false],
      ['importing', true],
    ],
  );
  await f.post('/runs/' + id + '/resume').expect(200);
  await f.tick(2);
  await f.post('/runs/' + id + '/stop').expect(200);
  assert.equal(f.db.prepare('SELECT count(*) FROM leads').pluck().get(), 1);
  await f.tick();
  assert.equal((await f.history())[0].status, 'importing');
  f.db.exec('DELETE FROM lead_library_config');
  await f.tick();
  assert.match((await f.history())[0].reason!, /disconnected/);
  await f.admin
    .delete(path + '/' + s)
    .set(f.auth)
    .send({ revision: 1 })
    .expect(409);
  await f.admin
    .delete(path + '/' + s)
    .set(f.auth)
    .send({ revision: 2 })
    .expect(200);
  assert.equal((await f.history()).length, 2);
});

test('schedule records a missed slot once, catches up within an hour and stops on demotion', async (t) => {
  const f = await setup(t);
  f.db.exec("UPDATE settings SET value='Asia/Kolkata' WHERE key='workspace_time_zone'");
  await f.save({ schedule: { kind: 'once', date: '2026-12-20', time: '04:00' } });
  await f.save({ schedule: { kind: 'weekdays', days: [7], time: '05:05' } });
  await f.tick();
  f.advance(30 * 60000);
  await f.tick();
  const rows = await f.history();
  assert.deepEqual(
    rows.map((r) => r.status),
    ['importing', 'missed'],
  );
  f.db.exec("UPDATE accounts SET role='researcher' WHERE id=1");
  await f.tick();
  assert.match(
    String(
      f.db.prepare("SELECT reason FROM bulk_import_runs WHERE status='stopped'").pluck().get(),
    ),
    /access/,
  );
});

test('stop time takes no new work and the next run checks the backlog before finding more', async (t) => {
  const f = await setup(t, true);
  f.file('one', [line(1), line(2)]);
  const id = await f.save({
    workers: [{ key: 'agy', limit: 1 }],
    schedule: { kind: 'now', stop_time: '23:31' },
  });
  await f.run(id);
  await f.tick(5);
  f.advance(60000);
  await f.qualificationJobs.runNext(1);
  assert.equal(f.calls.length, 0);
  await f.tick();
  assert.equal((await f.history())[0].waiting, 2);
  await f.run(id);
  await f.tick(2);
  assert.equal((await f.history())[0].carried, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_library_jobs').pluck().get(), 1);
  setWorkerControl(f.db, 'agy', { paused: true });
  assert.equal(await f.qualificationJobs.runNext(1), 'wait');
  setWorkerControl(f.db, 'agy', { paused: false });
  f.refuse(true);
  await f.qualificationJobs.runNext(1);
  f.refuse(false);
  f.advance(599999);
  await f.qualificationJobs.runNext(1);
  assert.deepEqual(f.calls, ['agy']);
  f.advance(1);
  await f.qualificationJobs.drain(1);
  await f.tick(5);
  assert.equal((await f.history())[0].checked, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM leads').pluck().get(), 2);
});

test('only the chosen computer works, within its run limit, and shares evenly afterwards', async (t) => {
  const f = await setup(t);
  writeFileSync(
    join(f.options.dataDir, claudeWorkerFile),
    JSON.stringify({ port: 45678, workers: 4, token: 'a'.repeat(64) }),
  );
  const person = await f.person('researcher');
  f.file('one', [line(1), line(2), line(3)]);
  const id = await f.run(
    await f.save({ workers: [{ key: 'computer', limit: 1 }], afterwards: [1, person.id] }),
  );
  await f.tick(5);
  await f.post('/runs/' + id + '/pause').expect(200);
  assert.equal(await f.qualificationJobs.runNext(1), 'wait');
  await f.post('/runs/' + id + '/resume').expect(200);
  await f.qualificationJobs.drain(1);
  await f.tick();
  assert.deepEqual(f.calls, ['claude', 'claude', 'claude']);
  assert.equal(f.peak(), 1);
  assert.deepEqual(f.db.prepare('SELECT assigned_to FROM leads ORDER BY id').pluck().all(), [
    1,
    person.id,
    1,
  ]);
});

test('restart from queued, interrupted Find, Ready, Adding, Checking and committed verdicts', async (t) => {
  let state: Pick<ReturnType<typeof createApp>, 'db' | 'bulkImports' | 'qualificationJobs'>;
  t.after(() => {
    if (state?.db.open) state.db.close();
  });
  const f = await setup(t);
  f.file('one', [line(1), line(2)]);
  await f.run(await f.save());
  state = f;
  async function restart() {
    state.db.close();
    state = createApp(f.options);
    await state.bulkImports.tick();
  }
  await restart();
  await state.bulkImports.tick();
  state.db.exec("UPDATE lead_library_jobs SET status='FINDING'");
  await restart();
  state.db.close();
  state = createApp(f.options);
  assert.equal(
    state.db.prepare("SELECT count(*) FROM lead_library_jobs WHERE status='READY'").pluck().get(),
    1,
  );
  state.db.exec("UPDATE lead_library_jobs SET status='ADDING' WHERE status='READY'");
  await restart();
  assert.equal(state.db.prepare('SELECT count(*) FROM leads').pluck().get(), 2);
  await restart();
  await restart();
  assert.equal(
    state.db
      .prepare("SELECT count(*) FROM qualification_jobs WHERE status='RUNNING'")
      .pluck()
      .get(),
    1,
  );
  state.db.exec(
    "UPDATE qualification_job_items SET claim_id='interrupted',worker='codex' WHERE id=1",
  );
  await restart();
  await state.qualificationJobs.drain(1);
  await restart();
  await restart();
  assert.equal(state.db.prepare('SELECT status FROM bulk_import_runs').pluck().get(), 'finished');
  assert.equal(state.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 2);
  assert.equal(state.db.prepare('SELECT count(*) FROM lead_library_ledger').pluck().get(), 2);
  assert.equal(f.calls.length, 2);
});

test('a 20,000 request uses a 5,000 search and checks only ledger companies in batches of 500', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  await f.run(await f.save({ total: 20000 }));
  await f.tick(3);
  const { db } = f;
  assert.equal(db.prepare('SELECT target FROM lead_library_jobs').pluck().get(), 5000);
  // Stand in for the remaining committed rows without crawling 500 fixture sites.
  const insert = db.prepare('INSERT INTO lead_library_ledger VALUES(1,?,?,1,?)');
  db.transaction(() => {
    for (let i = 2; i <= 501; i++)
      insert.run('C' + i, f.lead('Fictional ' + i, 'invented' + i + '.example.org'), date);
    db.exec('UPDATE lead_library_jobs SET added=501,fresh=501');
  })();
  f.lead('Other firm', 'outside.example.org');
  await f.tick(3);
  assert.deepEqual(db.prepare('SELECT total FROM qualification_jobs').pluck().all(), [500]);
  db.exec(
    "UPDATE qualification_job_items SET status='DONE',decision='NEEDS_REVIEW'; UPDATE qualification_jobs SET status='DONE',done=500",
  );
  await f.tick();
  assert.deepEqual(
    db.prepare('SELECT total FROM qualification_jobs ORDER BY id').pluck().all(),
    [500, 1],
  );
  assert.equal(
    db.prepare('SELECT count(DISTINCT lead_id) FROM qualification_job_items').pluck().get(),
    501,
  );
  await f.qualificationJobs.drain(1);
  await f.tick();
  const [result] = await f.history();
  assert.equal(result.checked, 501);
  assert.equal(result.pairs[0].missing, 19499);
  assert.equal(result.waiting, 0);
});

test('archive, removal and disconnect halt queued or active work, including a paused run', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  const saved = await f.save();
  await f.run(saved);
  await f.tick();
  f.db.exec("UPDATE projects SET archived_at='2026-12-20' WHERE id=1");
  await f.tick();
  await f.admin.get(path + '/runs?project=1').expect(409);
  f.db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
  assert.match((await f.history())[0].reason!, /archived/);
  const id = await f.run(saved);
  await f.post('/runs/' + id + '/pause').expect(200);
  await f.admin.delete('/api/lead-library/settings').set(f.auth).send({}).expect(200);
  assert.match((await f.history())[0].reason!, /disconnected/);
  await f.run(saved);
  f.db.exec("UPDATE accounts SET active=0,removed_at='2026-12-20' WHERE id=1");
  await f.tick();
  assert.match(
    String(
      f.db.prepare('SELECT reason FROM bulk_import_runs ORDER BY id DESC LIMIT 1').pluck().get(),
    ),
    /access/,
  );
});
