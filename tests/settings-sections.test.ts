import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Role } from '../shared/roles';
import {
  resolveSettingsSection,
  searchSettings,
  settingsGroups,
  visibleSettingsGroups,
  type SettingsGroup,
} from '../shared/settings-sections';

function ids(groups: SettingsGroup[]) {
  return groups.flatMap(({ items }) => items.map(({ id }) => id));
}

test('every settings destination has one unique id', () => {
  const all = ids(settingsGroups);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(ids(visibleSettingsGroups('admin')), all);
});

test('existing links select their cards, including Today activity and calendar returns', () => {
  const groups = visibleSettingsGroups('admin');
  for (const id of [
    'audit',
    'assistant-quality',
    'mailboxes',
    'workspace',
    'appearance',
    'targets',
    'ai-provider',
    'upwork',
    'website-status',
  ]) {
    assert.equal(resolveSettingsSection(groups, 'section=' + id), id);
  }
  assert.equal(resolveSettingsSection(groups, 'activity=today&person=2&project=4'), 'team');
  assert.equal(resolveSettingsSection(groups, 'section=calendar&code=a&state=b'), 'calendar');
});

test('Settings shortcuts specify a destination instead of linking to bare #settings', () => {
  const offenders: string[] = [];
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const dir of ['src', 'server', 'shared', 'extension']) {
    for (const file of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
      if (!/\.(?:[jt]sx?|html)$/.test(file)) continue;
      const path = join(dir, file);
      if (/#settings['"`]/.test(readFileSync(join(root, path), 'utf8'))) offenders.push(path);
    }
  }
  assert.deepEqual(offenders, []);
});

test('search matches names and keywords without changing the selected section', () => {
  const groups = visibleSettingsGroups('admin');
  const find = (query: string) => ids(searchSettings(groups, query));
  assert.deepEqual(find('  LOGO '), ['workspace']);
  assert.deepEqual(find('model'), ['ai-provider']);
  assert.deepEqual(find('smtp'), ['system-email']);
  assert.deepEqual(find('appearance'), ['appearance', 'company-theme']);
  assert.deepEqual(find('appearance dark'), ['appearance']);
  assert.deepEqual(find('monday'), ['crm']);
  assert.deepEqual(find('missing setting'), []);
  assert.equal(resolveSettingsSection(groups, 'section=team'), 'team');
});

test('defaults and unavailable links resolve to a visible card for each role', () => {
  for (const role of ['admin', 'researcher', 'sales'] as const) {
    const groups = visibleSettingsGroups(role);
    const expected = role === 'admin' ? 'workspace' : 'password';
    assert.equal(resolveSettingsSection(groups, ''), expected);
    assert.equal(resolveSettingsSection(groups, 'section=missing'), expected);
    if (role !== 'admin') {
      assert.equal(resolveSettingsSection(groups, 'section=mailboxes'), expected);
      assert.equal(resolveSettingsSection(groups, 'activity=today'), expected);
    }
  }
});

test('BDA and Sales get only shared cards, with personal connections removed in View as', () => {
  for (const role of ['researcher', 'sales'] as const) {
    const groups = visibleSettingsGroups(role);
    assert.deepEqual(ids(groups), [
      'password',
      'appearance',
      'crm',
      'website-status',
      'extension',
      'calendar',
      'slack',
    ]);
    assert.deepEqual(searchSettings(groups, 'logo'), []);
    assert.deepEqual(ids(visibleSettingsGroups(role, true)), [
      'password',
      'appearance',
      'crm',
      'extension',
    ]);
  }
  const readOnly = ids(visibleSettingsGroups('admin', true));
  for (const id of ['audit', 'request-history', 'ai-service-log', 'flow-usage', 'company-theme', 'calendar', 'slack'] as const) {
    assert.ok(!readOnly.includes(id));
  }
  assert.ok(readOnly.includes('assistant-quality'));
});

test('unavailable integrations leave no empty groups or blank deep links', () => {
  const groups = visibleSettingsGroups('sales', false, {
    extension: false,
    'website-status': false,
    calendar: false,
    slack: false,
  });
  assert.deepEqual(
    groups.map(({ label }) => label),
    ['Your account', 'Sales process'],
  );
  assert.deepEqual(ids(groups), ['password', 'appearance', 'crm']);
  assert.equal(resolveSettingsSection(groups, 'section=calendar'), 'password');
});

test('Settings renders the selected cards, current link and help for each destination', async (t) => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: Settings, RemovedPeople } = await import('../src/Settings');
  function render(role: Role, query = '') {
    return renderToStaticMarkup(
      h(Settings, {
        user: { id: 1, name: 'Alex', username: 'alex', role },
        projects: [],
        query,
        notify: () => {},
        onCreateProject: () => {},
      }),
    );
  }

  const overview = render('admin');
  assert.match(overview, /aria-label="Settings groups"/);
  assert.doesNotMatch(overview, /aria-label="Settings sections"|id="settings-workspace"/);
  const manager = render('admin', 'section=workspace');
  assert.match(manager, /aria-label="Settings sections"/);
  assert.match(manager, /type="search" aria-label="Find a setting"/);
  assert.match(manager, /<select aria-label="Settings section"/);
  assert.match(manager, /id="settings-workspace"/);
  assert.match(manager, /Open setup guide/);
  assert.doesNotMatch(manager, /name="current_password"|id="guide-book-heading"/);
  const team = render('admin', 'section=team');
  assert.match(team, /<summary>Removed people \(0\)<\/summary>/);
  const removed = renderToStaticMarkup(
    h(RemovedPeople, {
      accounts: [
        {
          id: 2,
          name: 'Robin',
          username: 'robin',
          email: 'robin@example.org',
          role: 'researcher',
          status: 'removed',
          removed_at: '2026-05-12T12:00:00Z',
          project_ids: [],
          last_seen_at: null,
          link_pending: false,
          link_delivered: null,
        },
      ],
      disabled: false,
      onRestore: () => {},
    }),
  );
  assert.doesNotMatch(removed, /<details[^>]* open/);
  assert.match(
    removed,
    /Removed people \(1\).*Robin.*robin@example.org.*@robin.*BDA.*Removed .*2026/,
  );
  assert.match(removed, /Restore<\/button>/);
  assert.match(removed, /data-action-help="settings.member_restore"/);
  for (const id of ['mailboxes', 'assistant-quality', 'ai-service-log', 'flow-usage', 'audit', 'lead-library']) {
    const html = render('admin', 'section=' + id);
    assert.ok(html.includes('href="#settings?section=' + id + '" aria-current="page"'));
    assert.ok(html.includes('id="settings-' + id + '"'));
    assert.ok(html.includes('data-page-help="settings:' + id + '"'));
    assert.match(html, /data-page-help="settings"/);
    assert.doesNotMatch(html, /id="settings-workspace"/);
  }
  const personal = render('admin', 'section=appearance');
  assert.match(personal, /Your view/);
  assert.doesNotMatch(personal, /appearance-preview/);
  const company = render('admin', 'section=company-theme');
  assert.match(company, /appearance-preview/);
  assert.doesNotMatch(company, /Your view/);
  for (const role of ['sales', 'researcher'] as const) {
    assert.doesNotMatch(render(role, 'section=team'), /Removed people/);
    const html = render(role, 'section=audit');
    assert.match(html, /name="current_password"/);
    assert.doesNotMatch(html, /section=audit|section=company-theme|id="settings-audit"/);
  }
});
