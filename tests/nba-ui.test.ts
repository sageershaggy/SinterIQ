import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NbaItem, NbaReading } from '../shared/nba';
import { actionHelp } from '../shared/action-help';

const item = (id: string, title: string, why: string, extra: Partial<NbaItem> = {}): NbaItem => ({
  id,
  title,
  reason: why,
  why,
  urgency: 'blocked',
  facts: {},
  action: { kind: 'link', href: '#projects/1/leads/5/profile/check' },
  uses_ai: false,
  ...extra,
});

async function view() {
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, ctx);
    },
  });
  try {
    return (await import('../src/assistant/NextAction')).NextActionView;
  } finally {
    hooks.deregister();
  }
}

test('UI renders Next with reason and Do it', async () => {
  const NextActionView = await view();
  const data: NbaReading = {
    next: item('check', 'Re-run the check', 'Check is 40 days old.'),
    also: [
      item('details', 'Fill in company details', 'Missing website.'),
      item('why', 'Why contact this company now?', 'Review the check.', {
        action: { kind: 'ask', prompt: 'Why contact this company now?' },
        uses_ai: true,
      }),
    ],
    source: 'ai',
    ranked_at: '2026-12-17T09:00:00.000Z',
  };
  const html = renderToStaticMarkup(
    createElement(NextActionView, { data, readOnly: false, onDismiss: () => {}, onAsk: () => {} }),
  );
  assert.match(html, /<h2[^>]*>Next<\/h2>/);
  assert.match(html, /Re-run the check/);
  assert.match(html, /Check is 40 days old\./);
  assert.match(html, /href="#projects\/1\/leads\/5\/profile\/check"[^>]*>Do it</);
  assert.match(html, />Not now</);
  assert.match(html, />Also</);
  assert.match(html, /Fill in company details/);
  assert.match(html, /Uses AI/);
  assert.doesNotMatch(html, /Suggested \(rules\)/);
});

test('rules badge when source is rules, empty and read-only states', async () => {
  const NextActionView = await view();
  const rules: NbaReading = {
    next: item('check', 'Run a check', 'There is no check yet.'),
    also: [],
    source: 'rules',
    ranked_at: null,
  };
  const html = renderToStaticMarkup(
    createElement(NextActionView, { data: rules, readOnly: true, onDismiss: () => {} }),
  );
  assert.match(html, /Suggested \(rules\)/);
  assert.doesNotMatch(html, />Also</);
  // View as: Do it still navigates, Not now is not offered.
  assert.match(html, />Do it</);
  assert.doesNotMatch(html, />Not now</);
  const empty = renderToStaticMarkup(
    createElement(NextActionView, {
      data: { next: null, also: [], source: 'rules', ranked_at: null },
      readOnly: false,
      onDismiss: () => {},
    }),
  );
  assert.match(empty, /Nothing needs you here right now/);
  assert.equal(
    actionHelp['nba.why'],
    'IMT picks this from the record’s current state. Do it opens the card or page; nothing changes until you confirm.',
  );
});

test('10. stale items are cleared on 404 or 409 and when the record changes', async () => {
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, ctx);
    },
  });
  const mod = await import('../src/assistant/NextAction');
  hooks.deregister();
  const { nbaReduce, visibleReading } = mod as unknown as {
    nbaReduce: (s: unknown, a: unknown) => { key: string; data: NbaReading | null; error: string };
    visibleReading: (s: unknown, key: string) => NbaReading | null;
  };
  assert.equal(typeof nbaReduce, 'function');
  const data: NbaReading = {
    next: item('check', 'Run a check', 'There is no check yet.'),
    also: [],
    source: 'rules',
    ranked_at: null,
  };
  let state = nbaReduce({ key: '', data: null, error: '' }, { type: 'loaded', key: 'a', data });
  assert.equal(visibleReading(state, 'a'), data);
  // Another record: the old items are not shown while the new one loads.
  assert.equal(visibleReading(state, 'b'), null);
  // A transient failure keeps the items; archive or lost access clears them.
  state = nbaReduce(state, { type: 'failed', key: 'a', status: 500, message: 'Busy' });
  assert.equal(visibleReading(state, 'a'), data);
  for (const status of [404, 409]) {
    const cleared = nbaReduce(state, { type: 'failed', key: 'a', status, message: 'Gone' });
    assert.equal(visibleReading(cleared, 'a'), null);
    assert.equal(cleared.error, 'Gone');
  }
});

test('2. the project AI settings offer the daily ranking limit with its info tip', async () => {
  const hooks = registerHooks({
    load(url, ctx, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, ctx);
    },
  });
  const { NbaLimitSettingView } = await import('../src/NbaLimitSettings');
  hooks.deregister();
  const html = renderToStaticMarkup(
    createElement(NbaLimitSettingView, {
      value: '0',
      usedToday: 3,
      disabled: false,
      saving: false,
      error: '',
      onChange: () => {},
      onSave: () => {},
    }),
  );
  assert.match(html, /name="nba_daily_limit"/);
  assert.match(html, /max="5000"/);
  assert.match(html, /0 shows the rules order only/);
  assert.match(html, /Used today: 3/);
  assert.ok(actionHelp['project.nba_daily_limit']);
});
