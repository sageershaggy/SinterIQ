import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerWatch, type Watched } from '../server/worker-watch';

const minute = 60_000;
function setup(answers: ('restarted' | 'working' | 'failed')[] = []) {
  let now = 0;
  const worker: Watched = { key: 'agy', id: 'agy-one', name: 'Main', expected: true, finished: 5 };
  const restarts: number[] = [], told: string[] = [], f = { gone: false };
  const tick = createWorkerWatch({
    clock: () => now,
    look: async () => (f.gone ? [] : [{ ...worker }]),
    restart: async () => (restarts.push(now / minute), answers.shift() ?? 'restarted'),
    tell: (_key, event) => told.push(event),
  });
  const pass = async (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      await tick();
      now += minute;
    }
  };
  return Object.assign(f, { worker, restarts, told, pass });
}

test('a worker that finishes nothing for fifteen minutes is restarted once, then a person is told', async () => {
  const f = setup();
  await f.pass(15);
  assert.deepEqual(f.restarts, []);
  await f.pass(1);
  assert.deepEqual([f.restarts, f.told], [[15], ['restarted']]);
  await f.pass(60);
  assert.deepEqual([f.restarts, f.told], [[15], ['restarted', 'still_stuck']]);
});

test('a pause in the work does not allow another restart so soon', async () => {
  const f = setup();
  await f.pass(16);
  f.gone = true;
  await f.pass(5);
  f.gone = false;
  await f.pass(40);
  assert.deepEqual([f.restarts, f.told], [[15], ['restarted', 'still_stuck']]);
});

test('a new worker under the same key gets its own restart', async () => {
  const f = setup();
  await f.pass(16);
  f.worker.id = 'agy-two';
  await f.pass(17);
  assert.deepEqual([f.restarts, f.told], [[15, 31], ['restarted', 'restarted']]);
});

test('a worker that finishes something, or has a reason to wait, is left alone', async () => {
  const f = setup();
  for (let i = 0; i < 6; i++) {
    await f.pass(10);
    f.worker.finished++;
  }
  f.worker.expected = false;
  await f.pass(60);
  f.worker.expected = true;
  await f.pass(14);
  assert.deepEqual([f.restarts, f.told], [[], []]);
});

test('a worker still on a check is asked again a minute later, without a message', async () => {
  const f = setup(['working', 'working', 'restarted']);
  await f.pass(18);
  assert.deepEqual([f.restarts, f.told], [[15, 16, 17], ['restarted']]);
});

test('a worker that cannot be restarted is reported once', async () => {
  const f = setup(['failed']);
  await f.pass(60);
  assert.deepEqual([f.restarts, f.told], [[15], ['still_stuck']]);
});
