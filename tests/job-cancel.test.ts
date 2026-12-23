import { test, type TestContext } from 'node:test';
import request from 'supertest';
import { saveProjectAi } from '../server/project-ai';
import { HttpError } from '../server/validation';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import {
  AiUnavailable,
  contextOf,
  dispatchContext,
  guardDispatch,
  withDeadline,
  type JobToken,
} from '../server/ai-dispatch';
import { fixture, refusal, website } from './unavailable-fixture';

function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve, reject) => {
    // Without a limit, a check that never starts would hold up the whole test run.
    const limit = setTimeout(() => reject(new Error('Waited 30 seconds for a check')), 30_000);
    open = () => {
      clearTimeout(limit);
      resolve();
    };
  });
  wait.catch(() => {});
  return { open, wait };
}

const judgement = {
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

test('a route change during judgement discards the answer and stops the job', async (t) => {
  const f = fixture(t, {
    generate: async (_, _system, _input, opts) => {
      if (!opts?.qualificationFormat) return { fields: [], notes: [] };
      f.db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('model','replacement')");
      return judgement;
    },
  });
  const id = await f.lead({ website });
  await f.post('qualification-jobs', { scope: 'ids', lead_ids: [id] }).expect(201);
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.db.prepare('SELECT status,last_error FROM qualification_jobs').get(), {
    status: 'STOPPED',
    last_error: "This project's AI settings changed. Confirm the job again.",
  });
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 0);
  assert.deepEqual(f.db.prepare('SELECT status,attempts FROM qualification_job_items').get(), {
    status: 'PENDING',
    attempts: 0,
  });
});

test('single-lead restart after a route change stops until fresh confirmation', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    generate: async () => {
      calls++;
      throw refusal;
    },
  });
  const id = await f.lead();
  const input = { scope: 'ids', lead_ids: [id] };
  await f.post('qualification-jobs', input).expect(201);
  const fingerprint = f.db
    .prepare('SELECT route_fingerprint FROM qualification_jobs')
    .pluck()
    .get();
  assert.ok(fingerprint);
  f.db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('model','replacement')");
  const { db, qualificationJobs } = f.restart(true);
  await qualificationJobs.idle();
  assert.deepEqual(
    db.prepare('SELECT status,stop_requested_by,failed FROM qualification_jobs').get(),
    { status: 'STOPPED', stop_requested_by: null, failed: 0 },
  );
  assert.match(
    String(db.prepare('SELECT last_error FROM qualification_jobs').pluck().get()),
    /settings changed.*confirm/i,
  );
  qualificationJobs.resume();
  await qualificationJobs.idle();
  assert.equal(await qualificationJobs.runNext(1), 'idle');
  assert.equal(calls, 0);
  const restarted = f.restart();
  await f.post('qualification-jobs', input).expect(201);
  assert.notEqual(
    restarted.db
      .prepare("SELECT route_fingerprint FROM qualification_jobs WHERE status='RUNNING'")
      .pluck()
      .get(),
    fingerprint,
  );
});

test('Stop during research lets the current lead finish and blocks dispatch once STOPPED', async (t) => {
  const calls: string[] = [];
  let jobId: number;
  let judgementContext: ReturnType<typeof contextOf>;
  const f = fixture(t, {
    generate: async (config, _system, _input, opts) => {
      if (opts?.qualificationFormat) {
        calls.push('judge');
        judgementContext = contextOf(config);
        return judgement;
      }
      calls.push('research');
      await f.post('qualification-jobs/' + jobId + '/stop').expect(200);
      return { fields: [], notes: [] };
    },
  });
  const id = await f.lead({ website });
  const { body } = await f.post('qualification-jobs', { scope: 'ids', lead_ids: [id] }).expect(201);
  jobId = body.job.id;
  assert.equal(await f.qualificationJobs.runNext(1), 'finished');
  assert.deepEqual(calls, ['research', 'judge']);
  assert.deepEqual(f.db.prepare('SELECT status,last_error FROM qualification_jobs').get(), {
    status: 'STOPPED',
    last_error: 'Stopped by Manager.',
  });
  assert.equal(f.db.prepare('SELECT status FROM qualification_job_items').pluck().get(), 'DONE');
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 1);
  assert.ok(judgementContext?.jobToken);
  assert.equal(judgementContext.jobToken.running(), false);
  assert.throws(() => guardDispatch(f.db, judgementContext!), { code: 'cancelled' });
  assert.equal(await f.qualificationJobs.runNext(1), 'idle');
});

test('a human stop cancels a stalled judgement after grace and ignores its late answer', async (t) => {
  const entered = latch();
  const release = latch();
  let token: JobToken | undefined;
  const f = fixture(t, {
    haltPollMs: 10,
    stopGraceMs: 20,
    generate: async (config, _system, _input, opts) => {
      if (!opts?.qualificationFormat) return { fields: [], notes: [] };
      token = contextOf(config)?.jobToken;
      entered.open();
      await release.wait;
      return judgement;
    },
  });
  const id = await f.lead({ website });
  const { body } = await f.post('qualification-jobs', { scope: 'ids', lead_ids: [id] }).expect(201);
  const step = f.qualificationJobs.runNext(1);
  try {
    await entered.wait;
    await f.post('qualification-jobs/' + body.job.id + '/stop').expect(200);
    assert.equal(await step, 'finished');
    assert.equal(token?.signal.aborted, true);
  } finally {
    release.open();
    await turn();
  }
  assert.deepEqual(f.db.prepare('SELECT status,stop_requested_by,failed FROM qualification_jobs').get(), {
    status: 'STOPPED',
    stop_requested_by: 'Manager',
    failed: 0,
  });
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 0);
  assert.deepEqual(f.db.prepare('SELECT status,attempts FROM qualification_job_items').get(), {
    status: 'PENDING',
    attempts: 0,
  });
});

test('qualification stops on input_too_large without an attempt and keeps completed usage', async (t) => {
  let calls = 0;
  const reason = 'Input too large for the current API key route.';
  const f = fixture(t, {
    generate: async (_config, _system, _input, opts) => {
      if (++calls === 1) {
        opts?.onUsage?.({ input_tokens: 42, output_tokens: 5 });
        return { fields: [], notes: [] };
      }
      throw new AiUnavailable('input_too_large', reason);
    },
  });
  const id = await f.lead({ website });
  await f.post('qualification-jobs', { scope: 'ids', lead_ids: [id] }).expect(201);
  await f.qualificationJobs.drain(1);
  assert.equal(calls, 2);
  assert.deepEqual(
    f.db.prepare('SELECT status,last_error,failed,stop_requested_by FROM qualification_jobs').get(),
    { status: 'STOPPED', last_error: reason, failed: 0, stop_requested_by: null },
  );
  assert.deepEqual(f.db.prepare('SELECT status,attempts FROM qualification_job_items').get(), {
    status: 'PENDING',
    attempts: 0,
  });
  assert.deepEqual(f.db.prepare('SELECT input_tokens,output_tokens FROM ai_usage_events').all(), [
    { input_tokens: 42, output_tokens: 5 },
  ]);
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_research_runs').pluck().get(), 1);
});

test('a typed timeout stops qualification without retrying the item', async (t) => {
  let calls = 0;
  const f = fixture(t, {
    generate: async () => {
      calls++;
      throw new AiUnavailable('timeout', 'AI request timed out.');
    },
  });
  const id = await f.lead({ website });
  await f.post('qualification-jobs', { scope: 'ids', lead_ids: [id] }).expect(201);
  await f.qualificationJobs.drain(1);
  assert.equal(calls, 1);
  assert.deepEqual(f.db.prepare('SELECT status,last_error FROM qualification_jobs').get(), {
    status: 'STOPPED',
    last_error: 'AI request timed out.',
  });
  assert.deepEqual(f.db.prepare('SELECT status,attempts FROM qualification_job_items').get(), {
    status: 'PENDING',
    attempts: 0,
  });
});

test('Jev refusal cancels a sibling still reading its website before dispatch', async (t) => {
  const reading = latch(),
    release = latch();
  let calls = 0;
  const f = fixture(t, {
    fetchWebsite: async (url) => {
      reading.open();
      await release.wait;
      return { url, content: 'Pump Works makes industrial pumps.', truncated: false };
    },
    createDecision: async () => {
      calls++;
      await reading.wait;
      throw refusal;
    },
  });
  f.key('jev_api_key');
  const ids = [await f.lead(), await f.lead({ name: 'Valve Works', website })];
  try {
    await f.post('quick-decisions', { lead_ids: ids }).expect(503, { error: refusal.message });
  } finally {
    release.open();
    await turn();
  }
  assert.equal(calls, 1);
  assert.equal(f.db.prepare('SELECT count(*) FROM lead_quick_decisions').pluck().get(), 0);
});

test('a research deadline detected by the guard before its timer still allows judgement', async (t) => {
  const { db } = fixture(t);
  const ctx = dispatchContext(db, 1, 'qualification');
  await withDeadline(
    5000,
    async () => {
      // Zero expires synchronously, before the event loop can deliver its timer.
      const outcome = await withDeadline(
        0,
        async () => {
          guardDispatch(db, ctx);
          assert.fail('expired research must not dispatch');
        },
        () => 'research expired',
      );
      assert.equal(outcome, 'research expired');
      guardDispatch(db, ctx);
    },
    () => assert.fail('the pool should still be open'),
  );
});

test('timed-out research cannot start another call while judgement continues', async (t) => {
  const release = latch();
  const calls: string[] = [];
  let research: JobToken | undefined;
  const f = fixture(t, {
    researchDeadlineMs: 1_000,
    generate: async (config, _system, _input, opts) => {
      if (opts?.qualificationFormat) {
        calls.push('judge');
        return judgement;
      }
      calls.push('research');
      research = contextOf(config)?.jobToken;
      await release.wait;
      return {
        fields: [{ field: 'country', value: 'India', evidence: 'Not on the page.' }],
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
  try {
    const response = await f.post('leads/' + id + '/qualify');
    assert.equal(response.status, 200, response.text);
    assert.ok(calls.includes('judge'));
    assert.equal(research?.signal.aborted, true);
  } finally {
    release.open();
    await turn();
  }
  assert.equal(calls.filter((x) => x === 'research').length, 1);
});

test('pool expiry cancels its token and blocks late repair calls', async (t) => {
  const release = latch();
  let calls = 0;
  let token: JobToken | undefined;
  const f = fixture(t, {
    poolDeadlineMs: 1_500,
    generate: async (config, _system, _input, opts) => {
      token = contextOf(config)?.jobToken;
      calls++;
      if (!opts?.qualificationFormat) {
        opts?.onUsage?.({ input_tokens: 17, output_tokens: 8 });
        return { fields: [], notes: [] };
      }
      await release.wait;
      return {};
    },
  });
  const id = await f.lead({ website });
  try {
    await f.post('leads/' + id + '/qualify').expect(504);
    assert.deepEqual(f.db.prepare('SELECT input_tokens,output_tokens FROM ai_usage_events').all(), [
      { input_tokens: 17, output_tokens: 8 },
    ]);
  } finally {
    release.open();
    await turn();
  }
  assert.equal(token?.cancelled, true);
  assert.equal(calls, 2);
  assert.equal(f.db.prepare('SELECT count(*) FROM qualification_runs').pluck().get(), 0);
  assert.equal(f.db.prepare('SELECT count(*) FROM ai_usage_events').pluck().get(), 1);
});

test('a job remembers its switch to Codex for later companies and across a restart', async (t) => {
  const seen: (boolean | undefined)[] = [];
  const generate = async (config: Parameters<typeof contextOf>[0], _s: string, _i: unknown, opts?: { qualificationFormat?: unknown }) => {
    if (!opts?.qualificationFormat) return { fields: [], notes: [] };
    const handover = contextOf(config)?.jobToken?.handover;
    seen.push(handover?.done);
    if (seen.length === 1) handover?.record();
    return judgement;
  };
  const f = fixture(t, { generate });
  const company = (n: number) => f.lead({ name: 'Works ' + n, website: `https://works${n}.example.org` });
  const ids = [await company(1), await company(2), await company(3)];
  await f.post('qualification-jobs', { scope: 'ids', lead_ids: ids.slice(0, 1) }).expect(201);
  // More companies join the same job without the batch confirmation this test is not about.
  const add = f.db.prepare(
    "INSERT INTO qualification_job_items (job_id,project_id,lead_id,status) SELECT id,1,?,'PENDING' FROM qualification_jobs",
  );
  for (const id of ids.slice(1)) add.run(id);
  await f.qualificationJobs.runNext(1);
  await f.qualificationJobs.runNext(1);
  assert.deepEqual(seen, [false, true]);
  const { qualificationJobs, db } = f.restart();
  await qualificationJobs.drain(1);
  assert.deepEqual(seen, [false, true, true]);
  assert.equal(db.prepare('SELECT status FROM qualification_jobs').pluck().get(), 'DONE');
  const another = await company(4);
  await f.post('qualification-jobs', { scope: 'ids', lead_ids: [another] }).expect(201);
  await qualificationJobs.drain(1);
  assert.equal(seen.at(-1), false, 'a new job tries agy first');
});

type Engine = JobToken['engine'];

async function bulkFixture(
  t: TestContext,
  count: number,
  judge: (engine: Engine, name: string) => Promise<void>,
  both = true,
  /** Workers share the work of a bulk import. In any other job Codex is only the backup. */
  shared = false,
) {
  const calls: [Engine, string][] = [];
  const f = fixture(t, {
    haltPollMs: 20,
    stopGraceMs: 500,
    generate: async (config, _system, input, options) => {
      const engine = contextOf(config)?.jobToken?.engine;
      if (!options?.qualificationFormat) return { fields: [], notes: [] };
      const name = (input as { lead: { name: string } }).lead.name;
      calls.push([engine, name]);
      await judge(engine, name);
      return judgement;
    },
  });
  const uid = f.db.prepare('SELECT ai_uid FROM projects WHERE id=1').pluck().get();
  const env = {
    IMT_FUNDING_MODE: 'strict',
    IMT_INHOUSE_PROJECTS: uid,
    IMT_AGY_PROJECTS: uid,
    AGY_BRIDGE_URL: 'http://127.0.0.1:9',
    AGY_BRIDGE_TOKEN: 'a'.repeat(64),
    ...(both && { CODEX_BRIDGE_URL: 'http://127.0.0.1:10', CODEX_BRIDGE_TOKEN: 'b'.repeat(64) }),
  };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) delete process.env[key];
  });
  saveProjectAi(
    f.db, f.secrets, 1,
    { source: 'agy', revision: 0, agy_reserve_weekly: 0.3, agy_reserve_5h: 0.18 },
    { id: 1, name: 'Manager', role: 'admin' },
  );
  f.db.prepare("INSERT INTO settings(key,value) VALUES('qualification_limits',?)")
    .run(JSON.stringify({ email_code_required: false, bda_batch_size: 10, bda_hourly_cap: 30, monthly_limit_usd: 0.01 }));
  const ids = [];
  for (let i = 1; i <= count; i++)
    ids.push(await f.lead({ name: 'Works ' + i, website: 'https://works' + i + '.example.org' }));
  const selection = { scope: 'ids', lead_ids: ids };
  const start = async () => {
    const estimate = await f.post('qualification-jobs/estimate', { selection }).expect(200);
    const { body } = await f.post('qualification-jobs', {
      ...selection, confirmation_token: estimate.body.confirmation_token,
    }).expect(201);
    if (shared) {
      f.db.prepare("INSERT OR IGNORE INTO lead_library_config(id,drive_folder_id,service_account_email,key_secret,connected_at,connected_by) VALUES(1,'x','x','x','x','x')").run();
      f.db.prepare("INSERT OR IGNORE INTO bulk_imports(id,project_id,owner_id,config,zone) VALUES(1,1,1,'{}','UTC')").run();
      f.db.prepare("UPDATE bulk_import_runs SET finished_at=1 WHERE finished_at IS NULL").run();
      const run = f.db.prepare(
        "INSERT INTO bulk_import_runs(project_id,import_id,owner_id,config,pairs,status,scheduled_at,started_at) VALUES(1,1,1,'{}','[]','checking',1,1)",
      ).run().lastInsertRowid;
      f.db.prepare("UPDATE qualification_jobs SET bulk_run_id=?,workers_json='null' WHERE id=(SELECT MAX(id) FROM qualification_jobs)").run(run);
    }
    return body.job.id as number;
  };
  const id = await start();
  const status = () => f.db.prepare(
    'SELECT status,done,failed,skipped FROM qualification_jobs WHERE project_id=1 AND id=?',
  ).get(id);
  return { ...f, id, ids, start, calls, status };
}

test('bulk workers refill independently, join concurrent steps and leave an interactive slot', async (t) => {
  const ready = latch(), release = latch();
  const f = await bulkFixture(t, 4, async (engine, name) => {
    if (name === 'Works 4') ready.open();
    if (engine === 'agy' || name === 'Works 4') await release.wait;
  }, true, true);
  const step = f.qualificationJobs.runNext(1);
  assert.equal(f.qualificationJobs.runNext(1), step);
  try {
    await ready.wait;
    assert.deepEqual(f.calls, [
      ['agy', 'Works 1'], ['codex', 'Works 2'], ['codex', 'Works 3'], ['codex', 'Works 4'],
    ]);
    const current = await request(f.app).get('/api/projects/1/qualification-jobs/current')
      .set('Cookie', 'innovista_session=' + '1'.repeat(64)).expect(200);
    const job = current.body.job;
    assert.deepEqual(job.current_leads.map((lead: { name: string }) => lead.name), ['Works 1', 'Works 4']);
    assert.deepEqual(job.current_lead, job.current_leads[0]);
    assert.equal(job.total, 4);
    assert.equal(job.done, 2);
    const other = await f.lead({ name: 'Interactive', website });
    await f.post('leads/' + other + '/qualify').expect(200);
    assert.deepEqual(f.calls.at(-1), [undefined, 'Interactive']);
  } finally {
    release.open();
    await step;
  }
  assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0, skipped: 0 });
  assert.equal(f.db.prepare('SELECT COUNT(DISTINCT lead_id) FROM qualification_runs').pluck().get(), 5);
  assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_runs').pluck().get(), 5);
});

for (const down of ['agy', 'codex'] as const) {
  test('when ' + down + ' refuses, ' + (down === 'agy' ? 'Codex takes the company over once' : 'nothing changes: it is only the backup'), async (t) => {
    const f = await bulkFixture(t, 4, async (engine) => {
      if (engine === down) throw new AiUnavailable(down === 'agy' ? 'timeout' : 'quota_exhausted');
    });
    assert.equal(await f.qualificationJobs.drain(1), 'finished');
    assert.deepEqual(f.status(), { status: 'DONE', done: 4, failed: 0, skipped: 0 });
    assert.equal(f.calls.filter(([engine]) => engine === down).length, down === 'agy' ? 1 : 0);
    assert.deepEqual(f.calls.filter(([engine]) => engine !== down).map(([, name]) => name).sort(),
      ['Works 1', 'Works 2', 'Works 3', 'Works 4']);
    assert.equal(f.db.prepare('SELECT SUM(attempts) FROM qualification_job_items').pluck().get(), 0);
    await f.start();
    await f.qualificationJobs.drain(1);
    assert.equal(f.calls.filter(([engine]) => engine === down).length, down === 'agy' ? 2 : 0);
  });
}

test('a job stops with all work pending when both bridges refuse', async (t) => {
  const f = await bulkFixture(t, 3, async () => { throw new AiUnavailable('unreachable'); });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'STOPPED', done: 0, failed: 0, skipped: 0 });
  assert.equal(f.calls.length, 2);
  assert.equal(f.db.prepare(`SELECT COUNT(*) FROM qualification_job_items
    WHERE status='PENDING' AND claim_id IS NULL AND attempts=0`).pluck().get(), 3);
});

for (const change of ['stop', 'training'] as const) {
  test('bulk ' + change + ' halts both workers before a third claim', async (t) => {
    const ready = latch(), release = latch();
    let started = 0;
    const f = await bulkFixture(t, 4, async () => {
      if (++started === 2) ready.open();
      await release.wait;
    }, true, true);
    const step = f.qualificationJobs.drain(1);
    try {
      await ready.wait;
      if (change === 'stop') await f.post('qualification-jobs/' + f.id + '/stop').expect(200);
      else f.db.exec('UPDATE projects SET revision=revision+1 WHERE id=1');
    } finally {
      release.open();
      await step;
    }
    const done = change === 'stop' ? 2 : 0;
    assert.equal(started, 2);
    assert.deepEqual(f.status(), { status: 'STOPPED', done, failed: 0, skipped: 0 });
    assert.equal(f.db.prepare('SELECT COUNT(*) FROM qualification_runs').pluck().get(), done);
    assert.equal(f.db.prepare('SELECT COUNT(claim_id) FROM qualification_job_items').pluck().get(), 0);
  });
}

test('bulk restart recovers two interrupted claims and keeps a committed explicit verdict', async (t) => {
  const ready = latch(), release = latch();
  const f = await bulkFixture(t, 4, async (_, name) => {
    if (name === 'Works 3') ready.open();
    if (name !== 'Works 2') await release.wait;
  }, true, true);
  const interrupted = f.qualificationJobs.drain(1);
  await ready.wait;
  assert.equal(f.db.prepare('SELECT COUNT(claim_id) FROM qualification_job_items').pluck().get(), 2);
  const { db, qualificationJobs } = f.restart();
  release.open();
  await interrupted;
  await qualificationJobs.drain(1);
  assert.deepEqual(db.prepare('SELECT status,done FROM qualification_jobs').get(), { status: 'DONE', done: 4 });
  assert.equal(f.calls.filter(([, name]) => name === 'Works 2').length, 1);
  assert.deepEqual(db.prepare('SELECT COUNT(*) FROM qualification_runs GROUP BY lead_id').pluck().all(), [1, 1, 1, 1]);
});

test('a bulk import goes on with agy while every Codex check fails', async (t) => {
  const third = latch();
  let failures = 0;
  const f = await bulkFixture(t, 6, async (engine) => {
    if (engine === 'agy') {
      await third.wait;
      await turn();
      return;
    }
    if (++failures === 3) third.open();
    throw new HttpError(502, 'AI provider authentication failed.');
  }, true, true);
  await f.qualificationJobs.drain(1);
  const { status, done, failed } = f.status() as { status: string; done: number; failed: number };
  assert.equal(status, 'DONE');
  assert.equal(done + failed, 6);
  assert.ok(done >= 4, 'agy finished ' + done);
});

test('bulk retries a stalled company once without stopping other checks', async (t) => {
  const f = await bulkFixture(t, 4, async (_, name) => {
    if (name === 'Works 1') throw new HttpError(504, 'Website timed out.');
  });
  await f.qualificationJobs.drain(1);
  assert.deepEqual(f.status(), { status: 'DONE', done: 3, failed: 1, skipped: 0 });
  assert.equal(f.calls.filter(([, name]) => name === 'Works 1').length, 2);
  assert.equal(f.db.prepare('SELECT SUM(attempts) FROM qualification_job_items').pluck().get(), 1);
});

test('agy alone still runs one company per step', async (t) => {
  const f = await bulkFixture(t, 2, async () => {}, false);
  assert.equal(await f.qualificationJobs.runNext(1), 'next');
  assert.deepEqual(f.calls, [[undefined, 'Works 1']]);
  assert.equal(await f.qualificationJobs.runNext(1), 'finished');
  assert.deepEqual(f.status(), { status: 'DONE', done: 2, failed: 0, skipped: 0 });
});
