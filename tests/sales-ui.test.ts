import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LeadSales as Sales } from '../shared/sales';
import type { Lead, User } from '../shared/types';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});
const { LeadSales } = await import('../src/LeadSales');
const { createBookingIntent, scheduleCallTip } = await import('../src/SalesDialogs');
hooks.deregister();

test('only retries of the same booking in the same dialog reuse a UUID', () => {
  const intent = createBookingIntent();
  const first = intent('A');
  assert.match(first, /^[0-9a-f-]{36}$/);
  assert.equal(intent('A'), first);
  assert.notEqual(intent('B'), first);
  assert.notEqual(intent('A'), first);
  assert.notEqual(createBookingIntent()('A'), first);
});

test('Sales actions follow the workspace date and archive state', () => {
  const today = '2026-12-18';
  for (const [company, project, later_on, reason] of [
    [true, false, null, /archived/],
    [false, true, null, /archived/],
    [false, false, '2026-12-19', /on or after/],
    [false, false, today, null],
    [false, false, '2026-12-17', null],
    [false, false, null, null],
  ] as const) {
    const html = renderToStaticMarkup(
      h(LeadSales, {
        projectId: 1,
        lead: { id: 1, name: 'Acme', archived_at: company ? today : null } as Lead,
        user: { id: 1, role: 'admin' } as User,
        archived: project,
        brands: [],
        onChanged() {},
        notify() {},
        refreshKey: 1,
        initialSales: {
          stage: later_on ? 'LATER' : 'REPLIED',
          step: later_on && later_on > today ? 'later' : 'schedule',
          later_on,
          today,
          given_at: today,
          owner: null,
        } as Sales,
      }),
    );
    const button = html.match(/<button[^>]*>Schedule call<\/button>/)?.[0];
    assert.ok(button);
    assert.equal(button.includes('disabled=""'), !!reason);
    if (reason) {
      assert.match(button, reason);
      assert.match(scheduleCallTip(company || project, later_on, today, 'LATER')!, reason);
    } else assert.equal(scheduleCallTip(false, later_on, today, 'LATER'), undefined);
  }
});

test('a Sales queue step cannot override the actual booking stage', () => {
  for (const [stage, step] of [
    ['PROPOSAL', 'new'], ['CONTACTED', 'schedule'], ['QUALIFIED', 'call'],
    ['NOT_A_FIT', 'call'], ['AUDIT_SENT', 'schedule'], ['CALL_BOOKED', 'call'],
  ] as const) {
    const html = renderToStaticMarkup(h(LeadSales, {
      projectId: 1,
      lead: { id: 1, name: 'Acme' } as Lead,
      user: { id: 1, role: 'admin' } as User,
      brands: [], onChanged() {}, notify() {}, refreshKey: 1,
      initialSales: { stage, step, given_at: '2026-12-18', owner: null } as Sales,
    }));
    const button = html.match(/<button[^>]*>(Schedule|Move) call<\/button>/)?.[0];
    assert.ok(button, stage);
    const blocked = stage !== 'AUDIT_SENT' && stage !== 'CALL_BOOKED';
    assert.equal(button.includes('disabled=""'), blocked, stage);
    assert.equal(button.includes('A call cannot be booked at this stage.'), blocked, stage);
  }
});
