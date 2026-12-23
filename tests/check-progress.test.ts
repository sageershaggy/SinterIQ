import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  checkPercent,
  checkStepLabel,
  checkStepNumber,
  checkTiming,
  type CheckProgress,
} from '../shared/check-progress';
import { checkProgress } from '../server/check-progress';
import type { DB } from '../server/database';

const at = (over: Partial<CheckProgress> = {}): CheckProgress => ({
  id: 'a',
  qualify: false,
  step: 'answering',
  step_ms: 0,
  waiting: false,
  pages: null,
  usual_ms: 100_000,
  ...over,
});

test('The bar only moves forwards and never claims to be done', () => {
  for (const qualify of [false, true]) {
    const seen = [
      at({ qualify, step: 'reading' }),
      at({ qualify, step: 'reading', pages: { read: 5, total: 10 } }),
      at({ qualify, step: 'reading', pages: { read: 10, total: 10 } }),
      at({ qualify, waiting: true, step_ms: 60_000 }),
      ...[0, 50_000, 100_000, 200_000, 9_000_000].map((step_ms) => at({ qualify, step_ms })),
      at({ qualify, step: 'saving' }),
      ...(qualify
        ? [
            at({ qualify, step: 'research' }),
            at({ qualify, step: 'research', step_ms: 300_000 }),
            at({ qualify, step: 'scoring' }),
            at({ qualify, step: 'scoring', step_ms: 9_000_000 }),
          ]
        : []),
    ].map(checkPercent);
    assert.deepEqual(
      seen,
      [...seen].sort((a, b) => a - b),
    );
    assert.ok(Math.max(...seen) < 100);
  }
});

test('Each step says what happens, how far it is and when it is slow', () => {
  assert.equal(
    checkTiming(at({ step: 'reading', pages: { read: 4, total: 16 } })),
    '4 of 16 pages',
  );
  assert.equal(checkTiming(at({ step_ms: 70_000 })), '1:10 of about 1:40');
  assert.equal(checkTiming(at({ step_ms: 151_000 })), '2:31, taking longer than usual');
  assert.equal(
    checkStepLabel(at({ waiting: true, step_ms: 500 })),
    'AI is answering the questions',
  );
  assert.equal(checkStepLabel(at({ waiting: true, step_ms: 5000 })), 'Waiting for a free AI slot');
  assert.equal(checkStepNumber(at()), 'Step 2 of 3');
  assert.equal(checkStepNumber(at({ qualify: true, step: 'scoring' })), 'Step 5 of 5');
});

test('A check is followed step by step, uses recent times, and is forgotten when it ends', async () => {
  const db = new Database(':memory:') as DB;
  db.exec(
    'CREATE TABLE ai_service_attempts(id INTEGER PRIMARY KEY,op TEXT,engine TEXT,outcome TEXT,duration_ms INTEGER)',
  );
  const add = db.prepare(
    "INSERT INTO ai_service_attempts(op,engine,outcome,duration_ms) VALUES('dna','agy','ok',?)",
  );
  for (const ms of [90_000, 100_000, 130_000]) add.run(ms);
  const progress = checkProgress(db);
  assert.equal(progress.get(1), null);
  await assert.rejects(
    progress.during(1, true, async () => {
      progress.pages(1, 2, 9);
      assert.deepEqual(progress.get(1)?.pages, { read: 2, total: 9 });
      // A bulk job scoring the same company is not this check.
      progress.step(1, 'research');
      progress.step(1, 'scoring');
      assert.equal(progress.get(1)?.step, 'reading');
      progress.phase(1, 'answering')('waiting');
      assert.equal(progress.get(1)?.waiting, true);
      progress.phase(1, 'answering')('running');
      assert.equal(progress.get(1)?.waiting, false);
      assert.equal(progress.get(1)?.usual_ms, 100_000);
      progress.step(1, 'saving');
      progress.step(1, 'answering');
      assert.equal(progress.get(1)?.step, 'saving');
      await progress.during(1, false, async () => undefined);
      assert.ok(progress.get(1), 'a check inside this one must not end it');
      progress.step(1, 'research');
      progress.phase(1, 'scoring')('running');
      assert.equal(progress.get(1)?.usual_ms, 60_000);
      throw new Error('stopped');
    }),
    /stopped/,
  );
  assert.equal(progress.get(1), null);
  db.close();
});
