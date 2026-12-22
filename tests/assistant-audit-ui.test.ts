import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h, useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssistantMember } from '../shared/project-ai';
import type { Role } from '../shared/roles';
import { AssistantSettings } from '../src/AssistantSettings';
import { AuditActivity, auditPath } from '../src/assistant/AuditActivity';
import { AuditControls, dailyLimit } from '../src/assistant/AuditSettings';
import { ViewAsContext } from '../src/viewAsContext';

const members: AssistantMember[] = [
  { id: 1, name: 'Asha', role: 'admin', allowed: true },
  { id: 2, name: 'Lee', role: 'researcher', allowed: true },
  { id: 3, name: 'Casey', role: 'sales', allowed: false },
];

function SettingsPage({ role, viewing }: { role: Role; viewing: boolean }) {
  const context = useContext(ViewAsContext);
  const realUser = { id: 1, name: 'Asha', username: 'asha', role };
  const viewAs = viewing ? { ...members[1], project_ids: [12] } : null;
  return h(
    ViewAsContext.Provider,
    { value: { ...context, realUser, viewAs, readOnly: viewing } },
    h(AssistantSettings, { providerSaves: 0, notify: () => {}, readOnly: viewing }),
  );
}

test('only Managers in their own view mount project tools and collapsed audit help', () => {
  const render = (role: Role, viewing = false) =>
    renderToStaticMarkup(h(SettingsPage, { role, viewing }));
  const html = render('admin');
  assert.match(html, /Assistant tools/);
  assert.match(
    html,
    /<details class="ui-page-help is-compact"><summary[^>]*>.*How this page works/,
  );
  for (const hidden of [render('admin', true), render('researcher'), render('sales')]) {
    assert.doesNotMatch(hidden, /Assistant tools|Assistant activity|assistant-tools-heading/);
  }
});

test('daily limits accept only whole numbers between 50 and 5000 inclusive', () => {
  for (const raw of ['', '49', '5001', '51.5', '3e2', 'abc']) assert.equal(dailyLimit(raw), null);
  for (const value of [50, 300, 5000]) assert.equal(dailyLimit(String(value)), value);
});

test('project switch, daily limit and blocks include Managers and distinguish missing permission', () => {
  const html = renderToStaticMarkup(
    h(AuditControls, {
      projectId: 12,
      members,
      saving: false,
      setSaving: () => {},
      initial: {
        settings: { assistant_send_enabled: false, off: false, daily_limit: 300 },
        blocked: [1],
      },
    }),
  );
  assert.match(html, /role="switch" checked=""[^>]*\/>Enable tools/);
  assert.match(html, /type="number" min="50" max="5000" step="1"[^>]*value="300"/);
  assert.match(html, /Allow sending from Ask IMT/);
  assert.match(html, /Save limit/);
  assert.match(html, /Asha · Manager .*?>Off</);
  assert.match(html, /aria-label="Turn off Assistant for Asha" checked=""/);
  assert.doesNotMatch(html, /aria-label="Turn off Assistant for Lee" checked=""/);
  assert.match(html, /Casey · Sales .*?>No access</);
  assert.equal(html.match(/data-hover-tip="1"/g)?.length, 7);
});

test('activity queries preserve filters on older pages and omit empty fields', () => {
  const filters = { account: '2', outcome: 'refused' };
  const path = '/projects/12/assistant/audit';
  assert.equal(auditPath(12, filters, 47), path + '?account=2&outcome=refused&before=47');
  assert.equal(auditPath(12, filters, null), path + '?account=2&outcome=refused');
  assert.equal(auditPath(12, { account: '', outcome: '' }, null), path);
});

test('activity shows alerts, named rows, card events and paging without argument fingerprints', () => {
  const row = {
    id: 47,
    account_id: 2,
    created_at: '2026-12-21T12:00:00Z',
    tool: 'tasks',
    action: 'list',
    event: 'confirm',
    outcome: 'refused',
    code: 'daily_limit',
    rows: 0,
    args_fp: 'private-marker',
  } as const;
  const initial = {
    events: [row, { ...row, id: 46, account_id: 45, rows: null }],
    alerts: [{ accountId: 2, refusals: 5, limitHits: 3 }],
    next_before: 46,
  };
  const html = renderToStaticMarkup(h(AuditActivity, { projectId: 12, members, initial }));
  assert.match(html, /role="alert".*Lee · 5 refusals · 3 daily limit hits/);
  assert.match(html, /<time dateTime="2026-12-21T12:00:00Z"/i);
  assert.match(html, /data-label="Person">Lee</);
  assert.match(html, /Account #45/);
  assert.match(html, /Confirm.*tasks \/ list.*Refused.*daily_limit/);
  assert.match(html, /data-label="Rows">0</);
  assert.match(html, /Load older/);
  assert.doesNotMatch(html, /args_fp|private-marker/);
  assert.equal(html.match(/data-hover-tip="1"/g)?.length, 4);

  const empty = renderToStaticMarkup(
    h(AuditActivity, {
      projectId: 12,
      members,
      initial: { events: [], alerts: [], next_before: null },
    }),
  );
  assert.match(empty, /No Assistant activity yet/);
  assert.doesNotMatch(empty, /role="alert"|Load older/);
});
