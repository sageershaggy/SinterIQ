import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { ListViewPicker } from '../src/ui/ListViewPicker';
import { BoardDeal, boardMoves, ForecastTable } from '../src/Forecast';
import { TaskGroups } from '../src/MyTasks';
import { DealFields } from '../src/DealFields';
import { Path } from '../src/ui/Path';
import type { TaskItem } from '../shared/tasks';
import type { LeadDealFields } from '../shared/deal-fields';

test('drag and Move to have identical role and check gates', () => {
  const lead = { status: 'UNREVIEWED', assigned_to: null, latest_run_id: null, stale: false };
  assert.deepEqual(boardMoves(lead, 'NEW', 'sales'), []);
  assert.deepEqual(boardMoves(lead, 'REPLIED', 'sales'), ['PROPOSAL']);
  assert.ok(!boardMoves(lead, 'NEW', 'admin').includes('QUALIFIED'));
  assert.ok(!boardMoves(lead, 'PROPOSAL', 'researcher').includes('WON'));
  assert.ok(
    boardMoves({ ...lead, status: 'QUALIFIED', latest_run_id: 4 }, 'ASSIGNED', 'admin').includes(
      'QUALIFIED',
    ),
  );
});
test('record and pipeline render currency, overdue date, permissions, and stage controls', () => {
  const data = {
    has_handoff: true,
    expected_value: 150,
    expected_currency: 'EUR',
    sales_next_step: 'Call again',
    confidence: 'possible',
  } as LeadDealFields;
  const record = render(
    h(DealFields, {
      data,
      currencies: ['EUR'],
      editDeal: false,
      editStep: true,
      onSave: async () => {},
    }),
  );
  assert.match(record, /Call again/);
  assert.match(record, /Edit next step/i);
  assert.doesNotMatch(record, /Edit confidence/i);
  const card = render(
    h(BoardDeal, {
      ...data,
      expected_close_date: '2026-11-12',
      today: '2026-12-12',
      stalled: true,
    }),
  );
  assert.match(card, /Stalled/);
  assert.match(card, /past-due/);
  assert.match(card, /EUR/);
  assert.match(
    render(
      h(ForecastTable, {
        months: [
          {
            month: '2026-12',
            weighted: [],
            unweighted: [{ currency: 'USD', amount: 23 }],
            targets: [],
            won: [],
            no_confidence: [],
          },
        ],
      }),
    ),
    /USD/,
  );
  assert.match(
    render(h(Path, { steps: [{ stage: 'NEW', label: 'New', state: 'current' }] })),
    /aria-current="step"/,
  );
});
test('views and tasks show groups and company links', () => {
  const picker = render(
    h(ListViewPicker, {
      value: 'all',
      onChange: () => {},
      page: 'pipeline',
      views: [{ id: 1, name: 'Shared', pinned: true, mine: false }],
    }),
  );
  assert.match(picker, /Stalled/);
  assert.match(picker, /Pinned/);
  const task = {
    title: 'Reply',
    lead_name: 'Acme',
    lead_id: 5,
    project_id: 1,
    id: 3,
    done_at: null,
    due_at: null,
  } as TaskItem;
  const html = render(h(TaskGroups, { tasks: [task], tz: 'UTC', onComplete: () => {} }));
  assert.match(html, /No date/);
  assert.match(html, /#projects\/1\/leads\/5/);
});

import { registerHooks } from 'node:module';
import type { Lead, Project, User } from '../shared/types';
import { RelatedContacts } from '../src/RelatedContacts';
import type { LeadContact } from '../shared/research';
import { RecordActivity } from '../src/RecordActivity';
import { visibleNavGroups } from '../shared/project-nav';
import { readRoute } from '../src/navigation';
const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});
const { LeadHeader } = await import('../src/LeadInsight');
const { default: Pipeline } = await import('../src/Pipeline');
const { CrmSettings } = await import('../src/CrmSettings');
hooks.deregister();
test('record respects the contact lock, keeps history and exposes only permitted actions', () => {
  const contact = {
    id: 2,
    name: 'Ada',
    source_kind: 'manual',
    phone: '12345678',
    email: 'hidden@example.org',
  } as LeadContact;
  const contacts = render(
    h(RelatedContacts, { contacts: [contact], locked: true, onSaved: () => {} }),
  );
  assert.doesNotMatch(contacts, /12345678|hidden@example|Edit Ada/);
  assert.match(contacts, /Manual/);
  const lead = {
    name: 'Sample',
    id: 4,
    stage: 'REPLIED',
    status: 'QUALIFIED',
    score: 70,
    handoff: { expected_value: 750, expected_currency: 'EUR', expected_close_date: '2026-12-30' },
  } as Lead;
  const project = { id: 1, name: 'Example' } as Project;
  const header = render(
    h(LeadHeader, {
      lead,
      project,
      status: { base: '/projects/1/leads/4', userRole: 'sales', onSaved: () => {} },
      owner: 'Owner',
      brand: 'A very long brand',
      lane: 'Inbound',
      busy: false,
      researching: false,
      ready: true,
      missing: 0,
    }),
  );
  assert.match(header, /Stage history/);
  assert.doesNotMatch(header, /<select/);
  assert.match(header, /EUR 750/);
  assert.match(header, /2026-12-30/);
  const timeline = render(
    h(RecordActivity, {
      lead: {
        ...lead,
        handoff: null,
        scheduled_call: { scheduled_at: '2026-12-15T09:00:00Z', caller_name: 'Alex' },
      },
      base: '',
      tasks: [],
      incoming: [],
      error: '',
      locked: true,
      onChanged: () => {},
      onCall: () => {},
    }),
  );
  assert.doesNotMatch(timeline, /Add note|Add task/);
  assert.match(timeline, /Upcoming &amp; overdue.*Scheduled call.*Alex/);
  const pipeline = render(
    h(Pipeline, { project, user: { role: 'researcher' } as User, refresh: 1 }),
  );
  assert.match(pipeline, /Open scorecard/);
  assert.doesNotMatch(pipeline, /sc-cell-value/);
  assert.match(
    render(h(CrmSettings, { projects: [project], manager: false })),
    /Monday summary email/,
  );
  for (const role of ['admin', 'researcher', 'sales'] as const)
    assert.ok(visibleNavGroups(role).some((g) => g.items.some((i) => i.id === 'tasks')));
  assert.equal(readRoute('#projects/1/tasks').view, 'tasks');
});
