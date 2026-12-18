import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LeadSales as Sales, SalesLeadRow } from '../shared/sales';
import type { SalesToday } from '../shared/today';
import type { Lead, Project, User } from '../shared/types';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});
const { LeadSales } = await import('../src/LeadSales');
const { createBookingIntent, scheduleCallTip } = await import('../src/SalesDialogs');
const { SalesTodayDialogs, SalesView } = await import('../src/Today');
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

test('Today SalesView locks Schedule/Move call to allowed stages and archive/later state, and SalesTodayDialogs guards ScheduleCallDialog', () => {
  const today = '2026-12-18';
  const makeRow = (overrides: Partial<SalesLeadRow>): SalesLeadRow => ({
    lead_id: 10,
    name: 'Acme Pumps',
    stage: 'REPLIED',
    entered_at: '2026-12-18T08:00:00.000Z',
    step: 'schedule',
    handoff_id: 1,
    source: 'REPLY',
    requested: null,
    given_at: '2026-12-18T08:00:00.000Z',
    given_by: 'BDA Alice',
    taken_at: '2026-12-18T08:05:00.000Z',
    note: 'Interested in demo',
    owner: { id: 2, name: 'Omar Sales' },
    later_on: null,
    lost_reason: '',
    contact_name: 'Jane Doe',
    contact_role: 'Director',
    contact_phone: '+49 30 1234567',
    contact_email: 'jane@acme.example',
    brand_id: null,
    brand_name: '',
    brand_colour: '',
    score: 85,
    open_call: null,
    deal: null,
    opportunity_updated_at: null,
    updated_at: '2026-12-18T08:00:00.000Z',
    waiting_minutes: 15,
    wait_state: 'ok',
    ...overrides,
  });
  const makeToday = (overrides: Partial<SalesToday>): SalesToday => ({
    kind: 'sales',
    project_id: 1,
    today,
    tz: 'UTC',
    person: { id: 2, name: 'Omar Sales', role: 'sales' },
    new_leads_count: 0,
    to_schedule_count: 0,
    calls_due_today_count: 0,
    calls_made_today: 0,
    offers_waiting_count: 0,
    new_leads: [],
    calls_today: [],
    to_schedule: [],
    offers_waiting: [],
    sales_today_day: today,
    working_hours: {
      time_zone: 'UTC',
      start: '09:00',
      end: '17:00',
      days: [1, 2, 3, 4, 5],
      answer_within_minutes: 120,
    },
    currencies: ['USD'],
    sales_people: [{ id: 2, name: 'Omar Sales', open_count: 1 }],
    ...overrides,
  });

  const project = { id: 1, name: 'Demo', archived_at: null } as unknown as Project;
  const salesUser = { id: 2, name: 'Omar Sales', role: 'sales' } as User;

  for (const [block, stage, step, expectedLabel, blocked] of [
    ['new_leads', 'PROPOSAL', 'new', 'Schedule call', true],
    ['new_leads', 'REPLIED', 'new', 'Schedule call', false],
    ['to_schedule', 'CONTACTED', 'schedule', 'Schedule call', true],
    ['to_schedule', 'QUALIFIED', 'schedule', 'Schedule call', true],
    ['to_schedule', 'AUDIT_SENT', 'schedule', 'Schedule call', false],
    ['calls_today', 'NOT_A_FIT', 'call', 'Move call', true],
    ['calls_today', 'CALL_BOOKED', 'call', 'Move call', false],
  ] as const) {
    const row = makeRow({
      stage,
      step,
      owner: block === 'new_leads' ? null : { id: 2, name: 'Omar Sales' },
      open_call:
        block === 'calls_today'
          ? {
              id: 5,
              scheduled_at: '2026-12-18T11:00:00.000Z',
              channel: 'VIDEO',
              caller_id: 2,
              caller_name: 'Omar Sales',
              status: 'SCHEDULED',
              result: null,
              call_log_id: null,
              created_by: 'Omar Sales',
              created_at: '2026-12-18T08:00:00.000Z',
              closed_at: null,
            }
          : null,
    });
    const data = makeToday({ [block]: [row] });
    const html = renderToStaticMarkup(
      h(SalesView, {
        project,
        user: salesUser,
        data,
        viewAsId: null,
        readOnly: false,
        readOnlyTip: 'View only',
        busyKey: '',
        onTake() {},
        onDialog() {},
      }),
    );
    const button = html.match(new RegExp(`<button[^>]*>${expectedLabel}</button>`))?.[0];
    assert.ok(button, `${block}/${stage}`);
    assert.equal(button.includes('disabled=""'), blocked, `${block}/${stage}`);
    assert.equal(
      button.includes('A call cannot be booked at this stage.'),
      blocked,
      `${block}/${stage}`,
    );

    const dialogHtml = renderToStaticMarkup(
      h(SalesTodayDialogs, {
        projectId: 1,
        archived: false,
        readOnly: false,
        user: salesUser,
        data,
        brands: [],
        dialog: { kind: 'schedule', row },
        onClose() {},
        onSaved() {},
      }),
    );
    assert.equal(dialogHtml.length > 0, !blocked, `dialog ${block}/${stage}`);
  }

  // SalesTodayDialogs also refuses readOnly, missing/stale live row, other Sales owner, future Later, and archived project.
  const validRow = makeRow({ stage: 'REPLIED', step: 'schedule' });
  const liveData = makeToday({ to_schedule: [validRow] });
  const renderDialog = (
    overrides: Partial<{
      archived: boolean;
      readOnly: boolean;
      user: User;
      data: SalesToday;
      row: SalesLeadRow;
    }>,
  ) =>
    renderToStaticMarkup(
      h(SalesTodayDialogs, {
        projectId: 1,
        archived: overrides.archived ?? false,
        readOnly: overrides.readOnly ?? false,
        user: overrides.user ?? salesUser,
        data: overrides.data ?? liveData,
        brands: [],
        dialog: { kind: 'schedule', row: overrides.row ?? validRow },
        onClose() {},
        onSaved() {},
      }),
    );

  assert.ok(renderDialog({}).length > 0, 'allowed row renders ScheduleCallDialog');
  assert.equal(renderDialog({ readOnly: true }), '', 'readOnly hides ScheduleCallDialog');
  assert.equal(renderDialog({ archived: true }), '', 'archived project hides ScheduleCallDialog');
  assert.equal(
    renderDialog({ data: makeToday({ to_schedule: [] }) }),
    '',
    'missing live row hides ScheduleCallDialog',
  );
  assert.equal(
    renderDialog({
      data: makeToday({
        to_schedule: [makeRow({ stage: 'REPLIED', owner: { id: 99, name: 'Other Sales' } })],
      }),
    }),
    '',
    'row owned by another Sales user hides ScheduleCallDialog',
  );
  assert.equal(
    renderDialog({
      data: makeToday({
        to_schedule: [makeRow({ stage: 'LATER', later_on: '2026-12-20' })],
      }),
    }),
    '',
    'future later_on hides ScheduleCallDialog',
  );
  const archivedHtml = renderToStaticMarkup(
    h(SalesView, {
      project: { id: 1, name: 'Demo', archived_at: today } as unknown as Project,
      user: salesUser,
      data: liveData,
      viewAsId: null,
      readOnly: false,
      readOnlyTip: 'View only',
      busyKey: '',
      onTake() {},
      onDialog() {},
    }),
  );
  const archivedBtn = archivedHtml.match(/<button[^>]*>Schedule call<\/button>/)?.[0];
  assert.ok(archivedBtn);
  assert.equal(archivedBtn.includes('disabled=""'), true);
  assert.match(archivedBtn, /archived/);
});
