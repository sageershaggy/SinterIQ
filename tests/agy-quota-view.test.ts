import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quotaView, pollDelay, type AgySnapshot } from '../shared/agy-quota-view';

const reserve = { weekly: 0.2, fiveHour: 0.15 };
const now = Date.now();
function snapshot(weekly = 0.7, fiveHour = 0.8, age = 0): AgySnapshot {
  return {
    weekly: { remaining: weekly, resetsAt: new Date(now + 86400000).toISOString() },
    fiveHour: { remaining: fiveHour, resetsAt: new Date(now + 3600000).toISOString() },
    observedAt: new Date(now - age).toISOString(),
  };
}
test('quota view distinguishes unknown, exhausted, reserved, low and ready with the blocking reset', () => {
  const view = (q: AgySnapshot | null) => quotaView(q, reserve, now);
  assert.equal(view(null).state, 'unknown');
  assert.equal(view(snapshot(0.7, 0.8, 300001)).state, 'unknown');
  assert.equal(view(snapshot(0.2, 0)).state, 'exhausted');
  assert.equal(view(snapshot(0.2, 0.15)).resetsAt, snapshot().weekly.resetsAt);
  assert.equal(view(snapshot(0.2)).state, 'reserved');
  assert.equal(view(snapshot(0.5, 0.15)).state, 'reserved');
  assert.equal(view(snapshot(0.5, 0.15)).resetsAt, snapshot().fiveHour.resetsAt);
  assert.equal(view(snapshot(0.25)).state, 'low');
  assert.equal(view(snapshot()).state, 'ready');
  assert.equal(pollDelay(snapshot(0.1)), 60000);
  assert.equal(pollDelay(snapshot(0.8, 0.1)), 60000);
  assert.equal(pollDelay(snapshot()), 120000);
});
