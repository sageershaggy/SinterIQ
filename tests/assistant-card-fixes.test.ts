import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActionCard, checkExpired, type Action } from '../src/assistant/ActionCard';
import { withoutThread } from '../src/assistant/Chat';
import { recoveryCopy } from '../src/assistant/cardCopy';

const base = '/projects/1/assistant';
const action = {
  id: 'a1',
  kind: 'reopen',
  status: 'waiting',
  groups: [],
  choices: [],
  left_out: 0,
  expires_at: 1,
  change: {
    title: 'Reopen companies',
    request: { kind: 'reopen' },
    rows: [
      { id: 1, name: 'Example Pumps', before: 'Not a fit', after: 'New' },
      { id: 2, name: 'Example Valves', before: 'Not a fit', after: 'New' },
    ],
  },
} as unknown as Action;

test('a card at its deadline shows what the server says, not a guess', async (t) => {
  const answer = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ action: { ...action, status: 'done' } }),
  );
  const { signal } = new AbortController();
  assert.equal((await checkExpired(base, action, signal)).status, 'done');

  answer.mock.mockImplementation(async () => {
    throw new TypeError('offline');
  });
  const unknown = await checkExpired(base, action, signal);
  assert.equal(unknown.status, 'expired');
  const { outcome } = recoveryCopy(unknown, 'expired');
  assert.match(outcome, /couldn’t check/);
  assert.doesNotMatch(outcome, /Nothing was changed/);
});

test('a confirmed bulk change names the companies it skipped', () => {
  const rows = action.change!.rows.map((row) =>
    row.id === 2 ? { ...row, skip: 'It changed since the preview.' } : row,
  );
  const done = { ...action, status: 'done', change: { ...action.change!, rows } } as Action;
  const card = (value: Action) =>
    renderToStaticMarkup(createElement(ActionCard, { action: value, base, onChanged() {} }));
  assert.match(card(done), /Changed 1 of 2\. Skipped 1\..*Example Valves.*It changed since/s);
  assert.doesNotMatch(card({ ...action, status: 'done' }), /Skipped/);
});

test('deleting a conversation never leaves the next page pointing at it', () => {
  const threads = ['a', 'b'].map((id) => ({ id, title: id, updated_at: '' }));
  assert.deepEqual(withoutThread({ threads, next_before: 'b' }, 'b'), {
    threads: [threads[0]],
    next_before: 'a',
  });
  assert.equal(withoutThread({ threads, next_before: 'b' }, 'a')?.next_before, 'b');
  assert.equal(withoutThread({ threads: [threads[1]], next_before: 'b' }, 'b'), null);
});
