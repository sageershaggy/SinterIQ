import assert from 'node:assert/strict';
import test from 'node:test';
import { isNew, whatsNew } from '../shared/whats-new.ts';

test('a feature is new on days 0 through 44 after its release', () => {
  assert.equal(isNew('build-identity', new Date('2026-12-05T23:59:59Z')), false);
  assert.equal(isNew('build-identity', new Date('2026-12-06')), true);
  assert.equal(isNew('build-identity', new Date('2027-01-19T23:59:59Z')), true);
  assert.equal(isNew('build-identity', new Date('2027-01-20')), false);
});

test('every registry date is a valid ISO calendar date', () => {
  for (const { since } of Object.values(whatsNew)) {
    assert.match(since, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(new Date(since).toISOString().slice(0, 10), since);
  }
});
