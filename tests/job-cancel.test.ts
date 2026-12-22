import { test } from 'node:test';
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
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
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
