import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { exportAll } from '../server/workspace-export';
import { join } from 'node:path';
import { fixture, line, date } from './lead-library-fixture';
import { bulkSave, type BulkCreateRequest, type BulkRun, type BulkWorker } from '../shared/bulk-import';
import { bulkStop, localInstant, nextBulk, pairKey, splitBulk } from '../server/bulk-import-plan';
import { parseTimeZone } from '../shared/lead-filters';
import { createApp } from '../server/app';
import { AiUnavailable, contextOf } from '../server/ai-dispatch';
import { saveProjectAi } from '../server/project-ai';
import { claudeWorkerFile } from '../server/funding';
import { setWorkerControl } from '../server/worker-controls';
import { weeklySeen } from '../server/bridge-slots';

import { checkedCompany } from './company-check-fixture';

const path = '/api/bulk-imports';
const input: BulkCreateRequest = {
  request_id: crypto.randomUUID(),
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
  const all = bulkSave.parse({ ...input, criteria, total: 7 });
  const wanted = (stocked: string[], total = 7) =>
    splitBulk({ ...all, total }, new Set(stocked)).map((p) => p.wanted);
  assert.deepEqual(wanted([pairKey('Web', 'fr'), pairKey('Print', 'uk')]), [0, 4, 3, 0]);
  assert.deepEqual(wanted([]), [2, 2, 2, 1]);
  assert.deepEqual(wanted([], 2), [1, 0, 1, 0]);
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
    { workers: [{ key: 'claude-6', limit: 1 }] },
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

async function setup(t: TestContext, solo = false, partner = false) {
  const keep = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keep));
  let at = Date.parse(date);
  let failure: AiUnavailable | undefined;
  /** One entry for each coming check: what it fails with, or undefined when it works. */
  const script: (AiUnavailable | undefined)[] = [];
  let refuse = false,
    running = 0,
    peak = 0;
  const calls: string[] = [];
  const dnaCalls: string[] = [];
  let dnaBroken = false;
  let called: (() => void | Promise<void>) | undefined;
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
      if (options?.op === 'dna') {
        dnaCalls.push(contextOf(config)?.jobToken?.engine ?? 'none');
        return dnaBroken ? { fields: [] } : { answers: [] };
      }
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      calls.push(contextOf(config)?.jobToken?.engine ?? 'none');
      await called?.();
      const scripted = script.shift();
      if (scripted) throw scripted;
      if (failure) throw failure;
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
        exclusions: partner
          ? [
              {
                criterion: 'Direct competitor',
                outcome: 'MATCH',
                source_ids: (_input as { evidence: { id: string; kind: string }[] }).evidence
                  .filter((e) => e.kind === 'website')
                  .map((e) => e.id),
                evidence: 'The website describes manufacturing pumps.',
                trigger_quote: 'We manufacture metal pumps and valves for marine vessels.',
              },
            ]
          : [],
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
        exclusions: partner ? ['Direct competitor'] : [],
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
    (await post('', { ...input, request_id: crypto.randomUUID(), ...data }).expect(201)).body
      .id as number;
  const run = async (id: number, revision = 1) =>
    (await post('/' + id + '/run', { revision, request_id: crypto.randomUUID() }).expect(202)).body
      .id as number;
  const history = async () =>
    (await admin.get(path + '/runs?project=1').expect(200)).body.runs as BulkRun[];
  const tick = async (n = 1) => {
    for (let i = 0; i < n; i++) await f.bulkImports.tick();
  };

  return {
    ...f,
    script,
    history,
    post,
    save,
    run,
    tick,
    calls,
    dnaCalls,
    breakDna: (v: boolean) => {
      dnaBroken = v;
    },
    peak: () => peak,
    onCall: (next: typeof called) => {
      called = next;
    },
    edit: async (id: number, data: Partial<BulkCreateRequest>, revision = 1) =>
      admin
        .put(path + '/' + id)
        .set(auth)
        .send({ ...input, request_id: crypto.randomUUID(), revision, ...data })
        .expect(200),
    fail: (error?: AiUnavailable) => {
      failure = error;
    },
    refuse: (v: boolean) => {
      refuse = v;
    },
    now: () => at,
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
  // France has no files, so its share goes to the pair that has them.
  assert.deepEqual(
    before.pairs.map((p) => p.wanted),
    [4, 0],
  );
  assert.equal(before.imported, 3);
  assert.equal(before.pairs[0].missing, 1);
  assert.match(before.pairs[0].reason!, /No more matching/);
  const { body } = await f.admin.get('/api/lead-library/catalog?project=1').expect(200);
  assert.deepEqual(body.taken, [{ service: 'Web', country: 'uk', count: 3 }]);
  f.advance(60000);
  await f.qualificationJobs.drain(1);
  await f.tick(2);
  const [after] = await f.history();
  assert.equal(after.checked, 3, JSON.stringify(after));
  assert.equal(after.companies_per_minute, 3);
  assert.equal(after.status, 'finished');
  const fresh = await f.post('/preview', { criteria, project_id: 1, total: 4 }).expect(200);
  assert.equal(fresh.body.estimated_minutes, 2);
  assert.deepEqual(f.calls, ['codex', 'codex', 'codex']);
  assert.equal(
    f.db.prepare('SELECT count(*) FROM leads WHERE assigned_to IS NOT NULL').pluck().get(),
    0,
  );
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 3);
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

test('audit and bulk starts, resumes and scheduled work exclude each other across projects', async (t) => {
  const f = await setup(t);
  const auditPath = '/api/settings/data-audit';
  const audit = (running: boolean) =>
    f.admin.put(auditPath).set(f.auth).send({ running, project_id: 2, at_once: 60 });
  const saved = await f.save();
  const id = await f.run(saved);
  await f.tick();
  assert.equal((await f.history())[0].status, 'importing');
  assert.equal((await f.admin.get(auditPath).expect(200)).body.bulk_running, true);
  assert.equal(
    (await audit(true).expect(409)).body.error,
    'A bulk import is running. Pause it before starting the data audit.',
  );
  await f.post('/runs/' + id + '/pause').expect(200);
  await f.save({ schedule: { kind: 'nonstop' } });
  const queued = await f.run(await f.save({ project_id: 3 }));
  assert.equal((await audit(true).expect(200)).body.bulk_running, false);
  assert.equal((await f.admin.get(path + '/runs').expect(200)).body.audit_running, true);
  const reason = 'The data audit is running. Pause it before starting a bulk import.';
  for (const operation of [
    () => f.post('/' + saved + '/run', { revision: 1, request_id: crypto.randomUUID() }),
    () => f.post('/runs/' + id + '/resume'),
    () => f.post('', { ...input, request_id: crypto.randomUUID(), schedule: { kind: 'nonstop' } }),
  ])
    assert.equal((await operation().expect(409)).body.error, reason);
  await f.tick(2);
  const runs = async () => (await f.admin.get(path + '/runs').expect(200)).body.runs as BulkRun[];
  const blocked = await runs();
  assert.equal(blocked.length, 2);
  assert.equal(blocked.find((run) => run.id === id)?.paused, true);
  assert.equal(blocked.find((run) => run.id === queued)?.started_at, null);
  await audit(false).expect(200);
  await f.post('/runs/' + id + '/resume').expect(200);
  await f.tick();
  assert.equal((await runs()).length, 3);
  assert.equal((await runs()).find((run) => run.id === queued)?.status, 'importing');
});

test('per-project FIFO, pause and stop, stale edits and retirement, library busy and access loss', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  const s = await f.save();
  await f.admin
    .put(path + '/' + s)
    .set(f.auth)
    .send({ ...input, request_id: crypto.randomUUID(), revision: 1 })
    .expect(200);
  await f.admin
    .put(path + '/' + s)
    .set(f.auth)
    .send({ ...input, request_id: crypto.randomUUID(), revision: 1 })
    .expect(409);
  const id = await f.run(s, 2);
  await f.run(s, 2);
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
  // Its unchecked company would go to the next run first; this one has nothing left to hand on.
  f.db.exec("UPDATE leads SET archived_at='2026-12-20T00:00:00.000Z'");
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

test('a failed search is tried again a minute later, and three in a row stop the run and hand on its companies', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1), line(2)]);
  const id = await f.save();
  await f.run(id);
  await f.tick(2);
  const breakSearch = () =>
    f.db
      .prepare(
        `UPDATE lead_library_jobs SET status='FAILED',last_error='Broken.',finished_at=?
         WHERE id=(SELECT max(id) FROM lead_library_jobs)`,
      )
      .run(new Date(f.now()).toISOString());
  const searches = () => f.db.prepare('SELECT count(*) FROM lead_library_jobs').pluck().get();
  breakSearch();
  await f.tick();
  assert.equal(searches(), 1);
  assert.match((await f.history())[0].reason!, /Trying again/);
  f.advance(60000);
  await f.tick(3);
  assert.equal((await f.history())[0].imported, 2);
  assert.equal(searches(), 2);
  f.db.exec("UPDATE bulk_import_runs SET status='importing',pairs=json_remove(pairs,'$[0].reason')");
  for (let i = 0; i < 3; i++) {
    if (i) f.advance(60000);
    if (i) await f.tick();
    breakSearch();
  }
  await f.tick();
  const stopped = (await f.history())[0];
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.reason, 'Broken.');
  await f.run(id);
  await f.tick(2);
  assert.equal((await f.history())[0].carried, stopped.waiting);
  assert.equal(stopped.waiting, 2);
});

test('a search that could not save its result is tried again', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  await f.run(await f.save({ total: 1 }));
  await f.tick(2);
  f.db.exec("UPDATE lead_library_jobs SET status='FINDING',finished_at=NULL");
  await f.tick(2);
  assert.equal((await f.history())[0].status, 'importing');
  f.advance(60000);
  await f.tick(2);
  assert.equal((await f.history())[0].imported, 1);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_library_jobs').pluck().get(), 2);
});

test('automatic sharing skips unchecked companies before balancing the import', async (t) => {
  const f = await setup(t);
  const person = await f.person('researcher');
  f.file('one', [line(1), line(2), line(3)]);
  await f.run(await f.save({ afterwards: [1, person.id] }));
  await f.tick(5);
  await f.qualificationJobs.drain(1);
  checkedCompany(f.db, 1, 2);
  checkedCompany(f.db, 1, 3);
  await f.tick();
  assert.deepEqual(f.db.prepare('SELECT assigned_to FROM leads WHERE project_id=1 ORDER BY id').pluck().all(),
    [null, 1, person.id]);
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
  for (const lead of [1, 2, 3]) checkedCompany(f.db, 1, lead);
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

test('a 20,000 request uses a 5,000 search and checks only ledger companies in batches of 2,000', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  await f.run(await f.save({ total: 20000 }));
  await f.tick(3);
  const { db } = f;
  assert.equal(db.prepare('SELECT target FROM lead_library_jobs').pluck().get(), 5000);
  // Stand in for the remaining committed rows without crawling 2,000 fixture sites.
  const insert = db.prepare('INSERT INTO lead_library_ledger VALUES(1,?,?,1,?)');
  db.transaction(() => {
    for (let i = 2; i <= 2001; i++)
      insert.run('C' + i, f.lead('Fictional ' + i, 'invented' + i + '.example.org'), date);
    db.exec('UPDATE lead_library_jobs SET added=2001,fresh=2001');
  })();
  f.lead('Other firm', 'outside.example.org');
  await f.tick(3);
  assert.deepEqual(db.prepare('SELECT total FROM qualification_jobs').pluck().all(), [2000]);
  db.exec(
    "UPDATE qualification_job_items SET status='DONE',decision='NEEDS_REVIEW'; UPDATE qualification_jobs SET status='DONE',done=2000",
  );
  await f.tick();
  assert.deepEqual(
    db.prepare('SELECT total FROM qualification_jobs ORDER BY id').pluck().all(),
    [2000, 1],
  );
  assert.equal(
    db.prepare('SELECT count(DISTINCT lead_id) FROM qualification_job_items').pluck().get(),
    2001,
  );
  await f.qualificationJobs.drain(1);
  await f.tick();
  const [result] = await f.history();
  assert.equal(result.checked, 2001);
  assert.equal(result.pairs[0].missing, 17999);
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

test('worker availability, bounded company retries and a five-company rest are independent', async (t) => {
  const f = await setup(t, true);
  f.file(
    'one',
    Array.from({ length: 6 }, (_, i) => line(i + 1)),
  );
  await f.run(await f.save({ total: 6, workers: [{ key: 'agy', limit: 1 }] }));
  await f.tick(5);
  const attempts = () =>
    f.db.prepare('SELECT attempts FROM qualification_job_items ORDER BY id').pluck().all();
  // A full or restarting worker is soon back. One at its limit or signed out is not.
  for (const [code, rest] of [['busy', 60_000], ['quota_exhausted', 600_000], ['unreachable', 120_000], ['signed_out', 600_000]] as const) {
    f.fail(new AiUnavailable(code));
    assert.equal(await f.qualificationJobs.runNext(1), 'wait');
    assert.deepEqual(attempts(), [0, 0, 0, 0, 0, 0]);
    const until = JSON.parse(f.db.prepare('SELECT worker_retry FROM qualification_jobs ORDER BY id DESC LIMIT 1').pluck().get() as string);
    assert.equal(until.agy, f.now() + rest);
    f.advance(rest);
  }
  f.fail(new AiUnavailable('timeout'));
  await f.qualificationJobs.drain(1);
  assert.deepEqual(attempts(), [1, 1, 1, 1, 1, 0]);
  f.advance(599999);
  await f.qualificationJobs.runNext(1);
  assert.deepEqual(attempts(), [1, 1, 1, 1, 1, 0]);
  f.advance(1);
  f.fail();
  // The sixth company works, the first fails again, the four others work, and the first fails for good.
  f.script.push(undefined, new AiUnavailable('agy_failed'), undefined, undefined, undefined, undefined,
    new AiUnavailable('agy_failed', 'Last rejection.'));
  await f.qualificationJobs.drain(1);
  assert.equal(f.script.length, 0);
  assert.deepEqual(
    f.db.prepare('SELECT status,attempts,error FROM qualification_job_items WHERE lead_id=1').get(),
    { status: 'FAILED', attempts: 3, error: 'Last rejection.' },
  );
  await f.tick();
  const [run] = await f.history();
  assert.equal(run.status, 'finished');
  assert.equal(run.failed, 1);
  assert.equal(run.checked, 5);
});

test('same Manager gets original save, edit and start answers, and stale starts refresh safely', async (t) => {
  const f = await setup(t);
  const created = (await f.post('', input).expect(201)).body;
  const start = { revision: 1, request_id: crypto.randomUUID() };
  const first = (await f.post('/1/run', start).expect(202)).body;
  await f.tick();
  const body = { ...input, request_id: crypto.randomUUID(), total: 20000, revision: 1 };
  const edit = () =>
    f.admin
      .put(path + '/1')
      .set(f.auth)
      .send(body)
      .expect(200);
  const edited = (await edit()).body;
  assert.equal(edited.revision, 2);
  assert.deepEqual((await edit()).body, edited);
  assert.deepEqual((await f.post('', input).expect(201)).body, created);
  assert.deepEqual((await f.post('/1/run', start).expect(202)).body, first);
  assert.equal(
    (await f.post('/1/run', { ...start, request_id: crypto.randomUUID() }).expect(409)).body.error,
    'This import changed. Check it and start again.',
  );
  await f.post('/1/run', {}).expect(400);
  assert.equal((await f.history()).length, 1);
  assert.equal(f.db.prepare('SELECT count(*) FROM bulk_imports').pluck().get(), 1);
});

test('preview and controls have independent per-Manager limits', async (t) => {
  const f = await setup(t);
  const preview = { criteria: input.criteria, total: 1, project_id: 1 };
  for (let i = 0; i < 61; i++)
    await f.post('/preview', preview).expect(200).expect('ratelimit-policy', /300/);
  const id = await f.run(await f.save());
  for (const action of ['pause', 'resume', 'stop'])
    await f
      .post('/runs/' + id + '/' + action)
      .expect(200)
      .expect('ratelimit-policy', /120/);
});

test('a local schedule date survives a zone change and manual starts are independent', async (t) => {
  const f = await setup(t);
  const id = await f.save({
    schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5, 6, 7], time: '09:00' },
  });
  f.advance(9.5 * 3600_000);
  await f.tick();
  f.db.exec("UPDATE settings SET value='America/New_York' WHERE key='workspace_time_zone'");
  f.advance(300_000);
  await f.tick();
  f.advance(5 * 3600_000);
  await f.tick();
  assert.equal((await f.history()).length, 1);
  await f.run(id);
  await f.run(id);
  assert.equal((await f.history()).length, 3);
});

test('a non-stop import waits its turn, repeats after each run and obeys a stop', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  const first = await f.run(await f.save());
  await f.post('/runs/' + first + '/pause').expect(200);
  const id = await f.save({ schedule: { kind: 'nonstop' } });
  const next = () => f.db.prepare('SELECT next_at FROM bulk_imports WHERE id=?').pluck().get(id);
  const mine = async () => (await f.history()).filter((r) => r.import_id === id);
  const open = async () => (await mine()).filter((r) => r.finished_at === null);
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await f.tick();
      await f.qualificationJobs.drain(1);
    }
  };
  await f.tick(3);
  assert.deepEqual(
    (await mine()).map((r) => r.status),
    ['queued'],
  );
  await f.post('/runs/' + first + '/stop').expect(200);

  // The first run imports a company, so the second starts at once. It finds nothing new and waits.
  await settle();
  let runs = await mine();
  assert.deepEqual(
    runs.map((r) => [r.status, r.imported]),
    [
      ['finished', 0],
      ['finished', 1],
    ],
  );
  assert.equal(next(), runs[0].finished_at! + 3600_000);

  // Long after that hour the run still starts. It is never recorded as missed.
  f.advance(3 * 3600_000);
  await f.tick();
  assert.equal((await open()).length, 1);
  assert.equal(next(), null);
  await f.post('/runs/' + (await open())[0].id + '/stop').expect(200);
  f.advance(3 * 3600_000);
  await f.tick(2);
  runs = await mine();
  assert.equal(runs.length, 3, 'a stop by a person ends the cycle');
  assert.ok(runs.every((r) => r.status !== 'missed'));

  // Saving an edit does not start it again. Run now does, once at a time.
  await f.admin
    .put(path + '/' + id)
    .set(f.auth)
    .send({ ...input, request_id: crypto.randomUUID(), revision: 1, schedule: { kind: 'nonstop' } })
    .expect(200);
  await f.tick(2);
  assert.equal((await mine()).length, 3);
  const again = await f.run(id, 2);
  await f.post('/' + id + '/run', { revision: 2, request_id: crypto.randomUUID() }).expect(409);

  // A fault only delays it.
  await f.tick();
  f.db.prepare("UPDATE bulk_import_runs SET status='checking' WHERE id=?").run(again);
  f.db.prepare(
    `UPDATE qualification_jobs SET status='STOPPED',last_error='Training changed.',bulk_run_id=?
     WHERE id=(SELECT max(id) FROM qualification_jobs)`,
  ).run(again);
  await f.tick();
  assert.equal((await mine())[0].reason, 'Training changed.');
  assert.equal(next(), (await mine())[0].finished_at! + 15 * 60_000);

  // A project that is archived during the wait ends the cycle without another run.
  const before = (await mine()).length;
  f.db.exec("UPDATE projects SET archived_at='2026-12-20' WHERE id=1");
  f.advance(3600_000);
  await f.tick();
  assert.equal(next(), null);
  f.db.exec('UPDATE projects SET archived_at=NULL WHERE id=1');
  assert.equal((await mine()).length, before);

  const parse = (stop_time: string | null) =>
    bulkSave.safeParse({ ...input, schedule: { kind: 'nonstop', stop_time } }).success;
  assert.deepEqual([parse(null), parse('09:00')], [true, false]);
});

test('a one-off that ran today refuses a new time today, but keeps other edits', async (t) => {
  const f = await setup(t);
  const schedule = { kind: 'once' as const, date: date.slice(0, 10), time: '09:00' };
  const id = await f.save({ schedule });
  f.advance(9.5 * 3600_000);
  await f.tick();
  assert.equal((await f.history()).length, 1);
  const edit = (revision: number, data: object) =>
    f.admin
      .put(path + '/' + id)
      .set(f.auth)
      .send({ ...input, schedule, request_id: crypto.randomUUID(), revision, ...data });
  await edit(1, { schedule: { ...schedule, time: '23:00' } }).expect(409, {
    error: 'This import already ran on that date. Choose a later date, or press Run now.',
  });
  await edit(1, { name: 'New name' }).expect(200);
  const later = new Date(Date.parse(date) + 86400_000).toISOString().slice(0, 10);
  const moved = await edit(2, { schedule: { ...schedule, date: later } }).expect(200);
  assert.equal(moved.body.next_at, Date.parse(later + 'T09:00Z'));
});

test('a spring gap cannot turn an elapsed window into an overnight run', async (t) => {
  const f = await setup(t);
  f.db.exec("UPDATE settings SET value='America/New_York' WHERE key='workspace_time_zone'");
  await f.save({
    schedule: { kind: 'once', date: '2027-03-14', time: '02:30', stop_time: '03:15' },
  });
  f.advance(Date.parse('2027-03-14T07:30Z') - Date.parse(date));
  await f.tick(2);
  const [r] = await f.history();
  assert.equal(r.stop_at, Date.parse('2027-03-14T07:15Z'));
  assert.equal(r.status, 'missed');
  assert.match(r.reason!, /stop time.*passed/i);
});

test('external checks, archive and removal leave waiting, and history freezes at completion', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1), line(2), line(3)]);
  await f.run(await f.save());
  await f.tick(4);
  f.db.exec(`UPDATE leads SET latest_run_id=77 WHERE id=1;
    UPDATE leads SET archived_at='2026-12-20' WHERE id=2;
    DELETE FROM leads WHERE id=3`);
  assert.equal((await f.history())[0].handled_elsewhere, 3);
  await f.tick();
  const [r] = await f.history();
  assert.equal(r.status, 'finished');
  assert.equal(r.waiting, 0);
  assert.equal(r.handled_elsewhere, 3);
  f.db.exec(
    'UPDATE leads SET archived_at=NULL,latest_run_id=NULL; UPDATE lead_library_jobs SET added=0',
  );
  assert.deepEqual((await f.history())[0], r);
});

test('rollback requires exclusive access, preserves the backup and leaves exportable old tables', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  const id = await f.run(await f.save());
  await f.tick(5);
  await f.post('/runs/' + id + '/pause').expect(200);
  const dir = f.options.dataDir;
  f.db.exec(`UPDATE lead_library_jobs SET status='ADDING';
    UPDATE qualification_job_items SET worker='codex',claim_id='interrupted'`);
  const rollback = () =>
    spawnSync(process.execPath, ['scripts/bulk-import-rollback.mjs', dir], { encoding: 'utf8' });
  assert.equal(rollback().status, 1);
  assert.equal(f.db.prepare('SELECT status FROM qualification_jobs').pluck().get(), 'RUNNING');
  f.db.close();
  const result = rollback();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { imports: 1, runs: 1, checks: 1, library: 1 });
  const backups = () => readdirSync(dir).filter((file) => file.startsWith('bulk-import-rollback-'));
  const backup = JSON.parse(readFileSync(join(dir, backups()[0]), 'utf8'));
  assert.equal(backup.bulk_imports.length, 1);
  assert.equal(backup.bulk_import_runs[0].paused, 1);
  assert.deepEqual(JSON.parse(rollback().stdout), { imports: 0, runs: 0, checks: 0, library: 0 });
  assert.equal(backups().length, 1);
  // Open without installing the current schema. The old coverage list differs
  // only by the two omitted tables, so explicitly require their absence.
  const db = new Database(join(dir, 'innovista.db'), { fileMustExist: true });
  try {
    assert.deepEqual(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bulk_%'").all(),
      [],
    );
    assert.equal(db.prepare('SELECT status FROM qualification_jobs').pluck().get(), 'STOPPED');
    assert.equal(db.prepare('SELECT worker FROM qualification_job_items').pluck().get(), null);
    assert.equal(db.prepare('SELECT status FROM lead_library_jobs').pluck().get(), 'CANCELLED');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    exportAll(db, dir);
  } finally {
    db.close();
  }
});

test('a partner is captured with its own check even if the lead changes later', async (t) => {
  const f = await setup(t, false, true);
  f.file('one', [line(1)]);
  await f.run(await f.save());
  await f.tick(5);
  await f.qualificationJobs.drain(1);
  assert.equal(f.db.prepare('SELECT partner_run_id=latest_run_id FROM leads').pluck().get(), 1);
  assert.equal(
    f.db.prepare('SELECT decision FROM qualification_job_items').pluck().get(),
    'NOT_A_TARGET',
  );
  f.db.exec('UPDATE leads SET partner_run_id=NULL');
  await f.tick();
  const [r] = await f.history();
  assert.equal(r.potential_partner, 1);
  assert.equal(r.not_a_target, 0);
});

test('cursor pages contain 20 frozen runs plus open work only on the first page', async (t) => {
  const f = await setup(t);
  const id = await f.save();
  for (let i = 0; i < 21; i++) {
    const run = await f.run(id);
    await f.post('/runs/' + run + '/stop').expect(200);
  }
  await f.run(id);
  const first = (await f.admin.get(path + '/runs').expect(200)).body;
  assert.equal(first.runs.length, 21);
  assert.equal(first.runs[0].status, 'queued');
  assert.equal(first.runs.at(-1).id, 2);
  await f.post('/runs/22/stop').expect(200);
  const more = (await f.admin.get(path + '/runs?cursor=' + first.next_cursor).expect(200)).body;
  assert.deepEqual(
    more.runs.map((r: BulkRun) => r.id),
    [1],
  );
  assert.equal(more.next_cursor, null);
});

test('20,000 waiting companies use lead and job indexes with 400,000 historical checks', async (t) => {
  const f = await setup(t);
  const { db } = f;
  f.file('one', [line(1)]);
  const id = await f.save({ total: 20000, afterwards: [1] });
  await f.run(id);
  await f.tick(4);
  // Reuse the same 20,000 historical companies in 20 earlier sets of 40 batches.
  db.transaction(() => {
    db.exec(`
      WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<40000)
      INSERT INTO leads(project_id,name,name_key,website,website_key,created_at,updated_at)
        SELECT 1,'Fictional '||i,'fictional'||i,'','','2026-01-01','2026-01-01' FROM n;
      INSERT INTO lead_library_ledger SELECT 1,'C'||id,id,1,'2026-01-01' FROM leads WHERE id BETWEEN 2 AND 20000;
      UPDATE lead_library_jobs SET added=20000,fresh=20000;
      UPDATE bulk_import_runs SET pairs=json_set(pairs,'$[0].reason',null);
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20)
      INSERT INTO bulk_import_runs(id,project_id,import_id,owner_id,config,pairs,status,scheduled_at,finished_at,history_id,final_json)
        SELECT -i,1,1,1,'{}','[]','finished',0,1,i,json_object('id',-i,'finished_at',1) FROM n;
      WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<799)
      INSERT INTO qualification_jobs(project_id,bulk_run_id,status,scope,training_version,training_revision,total,done,
        created_by_id,created_by,created_at,updated_at)
        SELECT 1,-1-i/40,'DONE','ids',1,1,500,500,1,'Manager','2026-01-01','2026-01-01' FROM n;
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<500)
      INSERT INTO qualification_job_items(job_id,project_id,lead_id,status,decision)
        SELECT j.id,1,20000+((j.id-1)%40)*500+i,'DONE','QUALIFIED' FROM qualification_jobs j CROSS JOIN n;
    `);
  })();
  db.exec("UPDATE qualification_jobs SET status='RUNNING',bulk_run_id=NULL WHERE id=800");
  const prepare = t.mock.method(db, 'prepare');
  await f.tick();
  assert.equal(
    prepare.mock.calls.some((c) => String(c.arguments[0]).includes('i.lead_id=l.id')),
    false,
  );
  db.exec("UPDATE qualification_jobs SET status='DONE',bulk_run_id=-20 WHERE id=800");
  const start = performance.now();
  const rows = await f.history();
  const poll = performance.now();
  await f.tick();
  t.diagnostic(
    'Poll ' +
      Math.round(poll - start) +
      ' ms, batch tick ' +
      Math.round(performance.now() - poll) +
      ' ms',
  );
  assert.equal(rows[0].waiting, 20000);
  assert.equal(rows.length, 21);
  const sql = prepare.mock.calls.map((c) => String(c.arguments[0]));
  prepare.mock.restore();
  assert.equal(sql.filter((q) => q.includes(') recent')).length, 1);
  assert.ok(!sql.some((q) => q.includes('preserved_lead_count')), 'no whole-project counts');
  const queries = sql.filter((q) => q.includes('i.lead_id=l.id'));
  assert.equal(queries.length, 2);
  for (const query of queries) {
    const plan = (
      db.prepare('EXPLAIN QUERY PLAN ' + query).all({ project: 1, run: 1, carry: '[]' }) as {
        detail: string;
      }[]
    )
      .map((row) => row.detail)
      .join(' ');
    assert.match(plan, /SEARCH i USING INDEX qualification_job_items_lead/);
    assert.match(plan, /SEARCH q USING INTEGER PRIMARY KEY/);
    assert.match(plan, /SEARCH g USING COVERING INDEX bulk_ledger_leads/);
  }
  // Simulate a completed 20,000-company batch and 20,000 carried checks.
  db.exec(`UPDATE leads SET website='https://firm.example',website_key='firm.example',country='UK' WHERE project_id=1;
    INSERT INTO address_confirmations SELECT 1,id,'desk@firm.example',datetime('now'),1,'Phone' FROM leads WHERE project_id=1;
    INSERT INTO company_checks(project_id,lead_id,result,name,website_key,country,recipients_json,evidence_json,reason,method,checked_by,checked_at)
      SELECT 1,id,'checked',name,website_key,country,'["desk@firm.example"]','[]','','person',1,datetime('now') FROM leads WHERE project_id=1`);
  db.exec(`UPDATE qualification_jobs SET status='DONE' WHERE bulk_run_id=1;
    UPDATE leads SET latest_run_id=1;
    UPDATE bulk_import_runs SET carry_ids=(SELECT json_group_array(id) FROM leads WHERE id>20000) WHERE id=1`);
  await f.tick();
  assert.equal(db.prepare('SELECT count(*) FROM leads WHERE assigned_to=1').pluck().get(), 40000);
  assert.equal(
    db.prepare('SELECT status FROM bulk_import_runs WHERE id=1').pluck().get(),
    'finished',
  );
});

test('DNA setting: off for saved imports without it, 0 to 100 only, kept by an edit', async (t) => {
  assert.equal(bulkSave.parse(input).dna, null);
  for (const from_score of [-1, 101, 49.5, Number.NaN])
    assert.equal(bulkSave.safeParse({ ...input, dna: { from_score } }).success, false);
  const f = await setup(t);
  const id = await f.save({ dna: { from_score: 50 } });
  const read = async () => (await f.admin.get(path + '?project=1').expect(200)).body[0].dna;
  assert.deepEqual(await read(), { from_score: 50 });
  f.db.prepare("UPDATE bulk_imports SET config=json_remove(config,'$.dna') WHERE id=?").run(id);
  assert.equal(await read(), null);
});

const dnaLeads = (db: Database.Database) =>
  db.prepare('SELECT lead_id FROM dna_runs ORDER BY lead_id').pluck().all() as number[];

/** Steps the run until it looks as asked. Checks only run when `check` is set. */
async function reach(
  f: Awaited<ReturnType<typeof setup>>,
  ready: (run: BulkRun) => boolean,
  check = false,
) {
  for (let i = 0; i < 20; i++) {
    const [run] = await f.history();
    if (ready(run)) return run;
    await f.tick();
    if (check) await f.qualificationJobs.drain(1);
  }
  assert.fail(JSON.stringify((await f.history())[0]));
}
/** Scores every company, then stops before the first DNA check. */
async function scored(f: Awaited<ReturnType<typeof setup>>, scores: number[]) {
  await reach(f, () => !!f.db.prepare('SELECT 1 FROM qualification_jobs').get());
  await f.qualificationJobs.drain(1);
  const ids = f.db.prepare('SELECT id FROM leads ORDER BY id').pluck().all() as number[];
  const score = f.db.prepare('UPDATE leads SET score=? WHERE id=?');
  scores.forEach((n, i) => score.run(n, ids[i]));
  return ids;
}

test('companies at or above the score get DNA from the chosen worker, before the run ends', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1), line(2), line(3)]);
  await f.run(await f.save({ dna: { from_score: 50 } }));
  const ids = await scored(f, [49, 50, 90]);
  const during = await reach(f, (r) => r.dna!.running);
  assert.equal(during.status, 'checking');
  assert.deepEqual(during.dna, {
    from_score: 50, done: 0, failed: 0, waiting: 2, running: true,
  });
  await f.qualificationJobs.drain(1);
  const after = await reach(f, (r) => r.status === 'finished');
  assert.deepEqual(dnaLeads(f.db), ids.slice(1));
  assert.deepEqual(f.dnaCalls, ['codex', 'codex']);
  // Reading the website again does not undo the check that has just used it.
  assert.ok(f.db.prepare("SELECT count(*) FROM dna_sources WHERE kind='website'").pluck().get());
  assert.equal(
    f.db.prepare('SELECT count(*) FROM leads WHERE qualified_revision=revision').pluck().get(), 3,
  );
  // DNA work never counts as qualification.
  assert.equal(after.checked, 3);
  assert.equal(after.qualified + after.needs_review, 3);
  assert.deepEqual(after.dna, {
    from_score: 50, done: 2, failed: 0, waiting: 0, running: false,
  });
  const { job } = (await f.admin.get('/api/projects/1/qualification-jobs/current').expect(200)).body;
  assert.equal(job.task, 'qualification');
  assert.equal(
    f.db.prepare("SELECT count(*) FROM audit_events WHERE action='dna_job.finished'").pluck().get(), 1,
  );
});

test('without the setting a run makes no DNA checks', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  await f.run(await f.save({ total: 1 }));
  const run = await reach(f, (r) => r.status === 'finished', true);
  assert.equal(run.dna, undefined);
  assert.deepEqual(dnaLeads(f.db), []);
});

test('a company whose DNA keeps failing is counted once and the run still ends', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1)]);
  f.breakDna(true);
  await f.run(await f.save({ total: 1, dna: { from_score: 0 } }));
  const run = await reach(f, (r) => r.status === 'finished', true);
  assert.equal(run.dna!.failed, 1);
  assert.equal(run.failed, 0);
  assert.equal(f.dnaCalls.length, 3);
});

test('DNA checks left at the stop time wait for the next run, and a training edit does not end them', async (t) => {
  const f = await setup(t);
  f.file('one', [line(1), line(2)]);
  const schedule = { kind: 'now' as const, stop_time: '23:00' };
  const id = await f.save({ total: 2, schedule, dna: { from_score: 50 }, afterwards: [1] });
  await f.run(id);
  await scored(f, [90, 90]);
  assert.equal((await reach(f, (r) => r.dna!.running)).dna!.waiting, 2);
  for (const lead of [1, 2]) checkedCompany(f.db, 1, lead);
  f.advance(24 * 3600_000);
  await reach(f, (r) => r.status === 'stopped');
  assert.deepEqual(dnaLeads(f.db), []);
  // Their checks are done, so the people they are for still get them.
  assert.deepEqual(
    f.db.prepare('SELECT assigned_to FROM leads').pluck().all(), [1, 1],
  );
  await f.run(id);
  await reach(f, (r) => r.dna!.running);
  f.db.exec('UPDATE projects SET revision=revision+1 WHERE id=1');
  await f.qualificationJobs.drain(1);
  assert.equal(dnaLeads(f.db).length, 2);
});

const reading = (at: number, used: number, resets: number) =>
  ({ used, resetsAt: new Date(resets).toISOString(), observedAt: new Date(at).toISOString() });
const hour = 3_600_000;
const now = Date.parse(date);
const seen = (t: TestContext, key: string, used: number, observed = now) => {
  t.after(() => weeklySeen.delete(key));
  weeklySeen.set(key, reading(observed, used, now + 90 * hour));
};
// A pass may end while the only free worker is between two companies. The server then starts another.
async function finish(f: { qualificationJobs: { drain(id: number): Promise<string> } }) {
  for (let pass = 0; pass < 40; pass++)
    if ((await f.qualificationJobs.drain(1)) !== 'wait') return;
  assert.fail('The batch did not finish.');
}
const files = (n: number) => Array.from({ length: n }, (_, i) => line(i + 1));

test('an import leaves a held worker alone and the other one does every company', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 85);
  f.file('one', files(6));
  await f.run(await f.save({
    total: 6, workers: [{ key: 'agy', limit: 1 }, { key: 'codex', limit: 1 }], keep_weekly: { percent: 20 },
  }));
  await f.tick(5);
  await finish(f);
  const [open] = await f.history();
  assert.deepEqual(open.kept_back?.map((w) => w.key), ['agy']);
  assert.deepEqual(new Set(f.calls), new Set(['codex']));
  assert.equal(f.calls.length, 6);
  await f.tick();
  const [run] = await f.history();
  assert.deepEqual([run.status, run.checked, run.failed], ['finished', 6, 0]);
});

test('without the option the same worker is used, also by an import saved before it', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 99);
  f.file('one', files(2));
  const id = await f.save({ total: 2, workers: [{ key: 'agy', limit: 1 }] });
  assert.equal((await f.admin.get(path)).body[0].keep_weekly, null);
  await f.run(id);
  f.db.exec("UPDATE bulk_import_runs SET config=json_remove(config,'$.keep_weekly')");
  await f.tick(5);
  await finish(f);
  assert.deepEqual(f.calls, ['agy', 'agy']);
});

test('when all are held the run waits, says why, and goes on after an edit or a new week', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 85);
  f.file('one', files(3));
  const id = await f.save({ total: 3, workers: null, keep_weekly: { percent: 20 } });
  await f.run(id);
  await f.tick(5);
  assert.equal(await f.qualificationJobs.drain(1), 'wait');
  await f.tick();
  const [waiting] = await f.history();
  assert.match(waiting.reason!, /keeping part of its week/);
  assert.deepEqual([waiting.status, waiting.failed, waiting.checked], ['checking', 0, 0]);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.db.prepare('SELECT DISTINCT attempts FROM qualification_job_items').pluck().all(), [0]);
  // An old reading lets one company through, and what it reports counts again.
  f.advance(3 * hour);
  f.onCall(() => seen(t, 'agy', 86, now + 3 * hour));
  await f.qualificationJobs.drain(1);
  assert.equal(f.calls.length, 1);
  f.onCall(undefined);
  // A Manager turns it off while the run is open.
  await f.edit(id, { keep_weekly: null });
  await finish(f);
  assert.equal(f.calls.length, 3);
  await f.tick();
  const [run] = await f.history();
  assert.deepEqual([run.status, run.checked, run.failed, run.kept_back], ['finished', 3, 0, undefined]);
});

test('a pause and a quick resume bring every worker back, not only those still checking', async (t) => {
  const f = await setup(t);
  f.file('one', files(8));
  const run = await f.run(await f.save({ total: 8, workers: [{ key: 'agy', limit: 1 }, { key: 'codex', limit: 1 }] }));
  await f.tick(5);
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 400 && !ready(); i++) await delay(5);
    assert.ok(ready());
  };
  const claimed = () =>
    f.db.prepare('SELECT worker FROM qualification_job_items WHERE claim_id IS NOT NULL').pluck().all();
  // agy's first check lasts longer than the pause.
  let open = () => {};
  const gate = new Promise<void>((resolve) => { open = resolve; });
  f.onCall(() => (f.calls.at(-1) === 'agy' ? gate : undefined));
  const pass = f.qualificationJobs.drain(1);
  await until(() => new Set(f.calls).size === 2);
  await f.post('/runs/' + run + '/pause').expect(200);
  await until(() => claimed().length === 1);
  await delay(30);
  const before = f.calls.filter((engine) => engine === 'codex').length;
  await f.post('/runs/' + run + '/resume').expect(200);
  open();
  await pass;
  await finish(f);
  assert.ok(f.calls.filter((engine) => engine === 'codex').length > before, 'codex works again');
  assert.equal(f.calls.length, 8);
});

test('each worker keeps its own percent of the week', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 70);
  seen(t, 'codex', 85);
  f.file('one', files(4));
  const workers: BulkWorker[] = [{ key: 'agy', limit: 1 }, { key: 'codex', limit: 1 }];
  const id = await f.save({ total: 4, workers, keep_weekly: { workers: { agy: 0, codex: 40 } } });
  await f.run(id);
  await f.tick(5);
  await finish(f);
  const [open] = await f.history();
  assert.deepEqual(open.kept_back?.map((w) => [w.key, w.percent]), [['codex', 40]]);
  assert.deepEqual(f.calls, ['agy', 'agy', 'agy', 'agy']);
  for (const wrong of [{ agy: 91 }, { agy: -1 }, { agy: 1.5 }, { nobody: 5 }])
    assert.equal(bulkSave.safeParse({ ...input, keep_weekly: { workers: wrong } }).success, false);
});

test('the watcher expects work only from attached workers that may use their week', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 70);
  seen(t, 'codex', 85);
  f.file('one', files(4));
  assert.equal(f.qualificationJobs.bulkWorkers().size, 0, 'no import runs');
  const id = await f.save({ total: 4, workers: [{ key: 'agy', limit: 1 }, { key: 'codex', limit: 1 }], keep_weekly: { workers: { agy: 0, codex: 40 } } });
  await f.run(id);
  await f.tick(5);
  assert.deepEqual([...f.qualificationJobs.bulkWorkers()], [['agy', [1]]]);
  await f.post('/runs/1/pause').expect(200);
  assert.equal(f.qualificationJobs.bulkWorkers().size, 0, 'a paused import wants nothing');
  await f.post('/runs/1/resume').expect(200);
  await finish(f);
  assert.equal(f.qualificationJobs.bulkWorkers().size, 0);
});

test('for agy the kept part comes on top of the share the project leaves to other tools', async (t) => {
  const f = await setup(t);
  // The project leaves 30% to others, so 45% left is only 15% for IMT.
  seen(t, 'agy', 55);
  f.file('one', files(1));
  await f.run(await f.save({ total: 1, workers: null, keep_weekly: { percent: 20 } }));
  await f.tick(5);
  assert.equal(await f.qualificationJobs.drain(1), 'wait');
  assert.deepEqual(f.calls, []);
});

test('after an edit the run still shows who holds up the batch in progress', async (t) => {
  const f = await setup(t);
  seen(t, 'agy', 85);
  f.file('one', files(1));
  const id = await f.save({ total: 1, workers: null, keep_weekly: { percent: 20 } });
  await f.run(id);
  await f.tick(5);
  assert.equal(await f.qualificationJobs.drain(1), 'wait');
  await f.edit(id, { workers: [{ key: 'codex', limit: 1 }], keep_weekly: { percent: 20 } });
  await f.tick();
  const [run] = await f.history();
  assert.deepEqual(run.kept_back?.map((w) => w.key), ['agy']);
  assert.match(run.reason!, /keeping part of its week/);
});

test('an edit gives an open run its workers and weekly setting, and nothing else', async (t) => {
  const f = await setup(t);
  f.file('one', files(1));
  const id = await f.save({ total: 1 });
  await f.run(id);
  await f.edit(id, { total: 9, workers: [{ key: 'codex', limit: 1 }], keep_weekly: { percent: 30 } });
  const config = JSON.parse(f.db.prepare('SELECT config FROM bulk_import_runs').pluck().get() as string);
  assert.deepEqual([config.total, config.workers, config.keep_weekly],
    [1, [{ key: 'codex', limit: 1 }], { percent: 30 }]);
});
