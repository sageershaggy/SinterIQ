import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { headers, nbaFixture, now } from './nba-fixture';
import { websiteKey } from '../server/database';

const website = 'https://harbour-pumps.example';
const line = 'Harbour Pump Works repairs centrifugal pumps for food factories and small water plants.';
const jobs = '/api/projects/1/qualification-jobs';

function fixture(t: TestContext) {
  const rubric = { summary: 'Pumps', criteria: ['Repairs pumps'], exclusions: [], questions: [] };
  let fetched = 0;
  const ops: string[] = [];
  let failScore = false;
  let down = false;
  const f = nbaFixture(t, {
    fetchWebsite: async (url) => {
      fetched++;
      if (down) throw new Error('down');
      return { url, content: `${line} Reading number ${fetched}.`, links: [], truncated: false };
    },
    generate: async (_c, system, input, options) => {
      if (system.includes('extract company facts')) return { fields: [], notes: [] };
      if (!system.includes('Evaluate this lead')) {
        if (options.op !== 'dna') return { domains: [] };
        ops.push('dna');
        const { questions, sources } = input as { questions: { key: string }[]; sources: string };
        const id = Number(/<source id="(\d+)" kind="website"/.exec(sources)?.[1]);
        return {
          answers: questions.map((q) => ({
            key: q.key, answer: 'They repair pumps.', found: true, evidence: [{ source_id: id, quote: line }],
          })),
        };
      }
      ops.push('score');
      if (failScore) return { nothing: true };
      const page = (input as { evidence: { id: string; kind: string }[] }).evidence.find(
        (e) => e.kind === 'website',
      )!;
      return {
        decision: 'QUALIFIED', score: 100, confidence: 80, summary: line,
        criteria: [{ criterion: 'Repairs pumps', outcome: 'MATCH', evidence: line, source_ids: [page.id] }],
        exclusions: [], gaps: [], next_steps: [],
      };
    },
  });
  const { db, app } = f;
  db.prepare(
    "INSERT INTO training_versions(project_id,version,revision,snapshot_json,created_at,created_by) VALUES(1,2,1,?,?,'Manager')",
  ).run(JSON.stringify({ project: { name: 'First', description: '', website: '' }, rubric, sources: [] }), now);
  f.lead(1, 'NEW');
  db.prepare("UPDATE leads SET name='Harbour Pump Works',website=?,website_key=? WHERE id=1").run(
    website, websiteKey(website),
  );
  const number = (sql: string) => db.prepare(sql).pluck().get() as number;
  const run = async (body: object, viewer = 1) => {
    const res = await request(app).post(jobs).set(headers(viewer)).send(body);
    if (res.status === 201) await f.qualificationJobs.drain(1);
    return res;
  };
  return {
    ...f, number, run, ops, reads: () => fetched, failScore: (value: boolean) => (failScore = value),
    down: () => (down = true),
    runs: () => [number('SELECT count(*) FROM dna_runs'), number('SELECT count(*) FROM qualification_runs')],
    current: () => number('SELECT qualified_revision=revision FROM leads WHERE id=1'),
  };
}

test('a repair reads the website again, then writes DNA and scores, although both exist', async (t) => {
  const f = fixture(t);
  await request(f.app).post('/api/projects/1/leads/1/qualify').set(headers(1)).send({ include_dna: true }).expect(200);
  assert.deepEqual(f.runs(), [1, 1]);
  const before = f.reads();
  // An ordinary check of a named company uses the pages of this week.
  await run201({ scope: 'ids', lead_ids: [1] });
  assert.equal(f.reads(), before);
  assert.deepEqual(f.runs(), [1, 2]);

  f.ops.length = 0;
  await run201({ scope: 'ids', lead_ids: [1], repair: true });
  assert.equal(f.reads(), before + 1, 'one fresh reading serves both steps');
  assert.deepEqual(f.ops, ['dna', 'score']);
  assert.deepEqual(f.runs(), [2, 3]);
  assert.equal(f.current(), 1);
  const evidence = f.db
    .prepare('SELECT evidence_json FROM qualification_runs ORDER BY id DESC LIMIT 1').pluck().get() as string;
  assert.match(evidence, new RegExp('Reading number ' + f.reads()));
  assert.doesNotMatch(evidence, new RegExp('Reading number ' + before + '\\.'));

  async function run201(body: object) {
    const res = await f.run(body);
    assert.equal(res.status, 201, res.text);
    assert.deepEqual([res.body.job.total], [1]);
    const job = f.db.prepare('SELECT done,failed,skipped FROM qualification_jobs ORDER BY id DESC').get();
    assert.deepEqual(job, { done: 1, failed: 0, skipped: 0 });
  }
});

test('a repair that cannot score leaves the company needing a check', async (t) => {
  const f = fixture(t);
  await f.run({ scope: 'ids', lead_ids: [1] });
  assert.equal(f.current(), 1);
  f.failScore(true);
  await f.run({ scope: 'ids', lead_ids: [1], repair: true });
  assert.notEqual(f.current(), 1);
  const state = (await request(f.app).get(jobs + '/current').set(headers(1)).expect(200)).body;
  assert.deepEqual([state.job.task, state.job.failed], ['repair', 1]);
  assert.equal(f.ops.filter((op) => op === 'dna').length, 1, 'DNA is paid for once');
});

test('a repair of a website that is down keeps the DNA but not the verdict', async (t) => {
  const f = fixture(t);
  await request(f.app).post('/api/projects/1/leads/1/qualify').set(headers(1)).send({ include_dna: true }).expect(200);
  f.down();
  f.ops.length = 0;
  await f.run({ scope: 'ids', lead_ids: [1], repair: true });
  const job = f.db.prepare('SELECT status,done,failed FROM qualification_jobs').get();
  assert.deepEqual(job, { status: 'DONE', done: 0, failed: 1 });
  assert.match(f.db.prepare('SELECT error FROM qualification_job_items').pluck().get() as string, /saved Company DNA was kept/);
  assert.deepEqual([f.runs(), f.ops], [[1, 1], []]);
  assert.notEqual(f.current(), 1);
});

test('only a Manager starts a repair, and only for named companies', async (t) => {
  const f = fixture(t);
  assert.equal((await f.run({ scope: 'ids', lead_ids: [1], repair: true }, 2)).status, 403);
  assert.equal((await f.run({ scope: 'raw', repair: true })).status, 400);
  assert.deepEqual(f.runs(), [0, 0]);
  assert.deepEqual(f.ops, []);
});
