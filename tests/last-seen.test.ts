import assert from 'node:assert/strict';
import test from 'node:test';
import { setApiViewAs, setSession } from '../src/api';
import { forgetSeen, lastSeen, rememberSeen } from '../src/lastSeen';

const session = (id: number) =>
  ({ user: { id, role: 'admin' }, csrf_token: 'x', setup_required: false }) as Parameters<typeof setSession>[0];

test('a list is kept for ten minutes, and only the last thirty lists', (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  forgetSeen();
  rememberSeen('a', [1]);
  t.mock.timers.tick(9 * 60_000);
  assert.deepEqual(lastSeen('a'), [1]);
  t.mock.timers.tick(60_000);
  assert.equal(lastSeen('a'), undefined);
  for (let i = 0; i < 31; i++) rememberSeen('k' + i, i);
  assert.equal(lastSeen('k0'), undefined);
  assert.equal(lastSeen('k30'), 30);
});

test('another person or View as never finds what was kept', () => {
  setSession(session(1));
  rememberSeen('a', 1);
  setSession(session(1));
  assert.equal(lastSeen('a'), 1, 'the same person keeps it');
  setSession(session(2));
  assert.equal(lastSeen('a'), undefined);
  rememberSeen('a', 1);
  setApiViewAs(true);
  assert.equal(lastSeen('a'), undefined);
  rememberSeen('a', 1);
  setApiViewAs(true);
  assert.equal(lastSeen('a'), undefined, 'one View as straight to another');
  setApiViewAs(false);
});
