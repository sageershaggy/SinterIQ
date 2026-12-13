import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureGroupExpanded,
  filterProjects,
  groupForView,
  nextMenuIndex,
  projectNavGroups,
  resolveSelectedProjectId,
  selectedProjectStorageKey,
  switchProjectHash,
  visibleNavGroups,
} from '../shared/project-nav';
import { readRoute } from '../src/navigation';

test('visibleNavGroups exposes mailbox only to admins without mutating base groups', () => {
  const adminGroups = visibleNavGroups('admin');
  const researcherGroups = visibleNavGroups('researcher');

  assert.deepEqual(
    adminGroups.map((g) => g.id),
    ['prospecting', 'outreach', 'knowledge'],
  );
  const adminOutreach = adminGroups.find((g) => g.id === 'outreach');
  const researcherOutreach = researcherGroups.find((g) => g.id === 'outreach');

  assert.ok(adminOutreach?.items.some((item) => item.id === 'inbox'));
  assert.ok(adminOutreach?.items.some((item) => item.id === 'mailbox'));
  assert.ok(adminOutreach?.items.some((item) => item.id === 'sales'));
  assert.ok(researcherOutreach?.items.some((item) => item.id === 'inbox'));
  assert.ok(!researcherOutreach?.items.some((item) => item.id === 'mailbox'));
  assert.ok(!researcherOutreach?.items.some((item) => item.id === 'sales'));
  assert.deepEqual(
    researcherOutreach?.items.map((item) => item.id),
    ['calls', 'funnels', 'inbox'],
  );
  // Base definition remains untouched
  assert.ok(
    projectNavGroups
      .find((g) => g.id === 'outreach')
      ?.items.some((item) => item.id === 'mailbox'),
  );
});

test('groupForView maps child views and returns null for top-level views', () => {
  assert.equal(groupForView('leads'), 'prospecting');
  assert.equal(groupForView('campaigns'), 'prospecting');
  assert.equal(groupForView('review'), 'prospecting');
  assert.equal(groupForView('signals'), 'prospecting');
  assert.equal(groupForView('calls'), 'outreach');
  assert.equal(groupForView('sales'), 'outreach');
  assert.equal(groupForView('funnels'), 'outreach');
  assert.equal(groupForView('inbox'), 'outreach');
  assert.equal(groupForView('mailbox'), 'outreach');
  assert.equal(groupForView('training'), 'knowledge');
  assert.equal(groupForView('activity'), 'knowledge');
  assert.equal(groupForView('overview'), null);
  assert.equal(groupForView('projects'), null);
  assert.equal(groupForView('settings'), null);
});

test('ensureGroupExpanded auto-expands collapsed group on deep link', () => {
  const collapsed = { prospecting: false, outreach: true, knowledge: false };
  const expandedReview = ensureGroupExpanded(collapsed, 'review');
  assert.deepEqual(expandedReview, { prospecting: true, outreach: true, knowledge: false });

  const expandedActivity = ensureGroupExpanded(collapsed, 'activity');
  assert.deepEqual(expandedActivity, { prospecting: false, outreach: true, knowledge: true });

  // No-op for views outside collapsible groups or already-open groups
  const alreadyOpen = ensureGroupExpanded(collapsed, 'calls');
  assert.strictEqual(alreadyOpen, collapsed);
  const overview = ensureGroupExpanded(collapsed, 'overview');
  assert.strictEqual(overview, collapsed);
});

test('switchProjectHash preserves section, clears leadId, and enforces role rules', () => {
  assert.equal(switchProjectHash(7, 'leads', 'admin'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'review', 'researcher'), 'projects/7/review');
  assert.equal(switchProjectHash(7, 'signals', 'researcher'), 'projects/7/signals');
  assert.equal(switchProjectHash(7, 'calls', 'researcher'), 'projects/7/calls');
  assert.equal(switchProjectHash(7, 'funnels', 'admin'), 'projects/7/funnels');
  assert.equal(switchProjectHash(7, 'training', 'admin'), 'projects/7/training');
  assert.equal(switchProjectHash(7, 'activity', 'admin'), 'projects/7/activity');
  assert.equal(switchProjectHash(7, 'overview', 'admin'), 'projects/7/overview');

  // Workspace-level views fall back to overview
  assert.equal(switchProjectHash(7, 'projects', 'admin'), 'projects/7/overview');
  assert.equal(switchProjectHash(7, 'settings', 'admin'), 'projects/7/overview');

  // Admin-only mailbox stays mailbox for admins, falls back to overview for researchers
  assert.equal(switchProjectHash(7, 'mailbox', 'admin'), 'projects/7/mailbox');
  assert.equal(switchProjectHash(7, 'mailbox', 'researcher'), 'projects/7/overview');

  // Inbox stays inbox for admins and researchers, redirects to leads for sales
  assert.equal(switchProjectHash(7, 'inbox', 'admin'), 'projects/7/inbox');
  assert.equal(switchProjectHash(7, 'inbox', 'researcher'), 'projects/7/inbox');
  assert.equal(switchProjectHash(7, 'inbox', 'sales'), 'projects/7/leads');

  // Sales leads is visible to Manager and Sales, hidden from BDA
  assert.equal(switchProjectHash(7, 'sales', 'admin'), 'projects/7/sales');
  assert.equal(switchProjectHash(7, 'sales', 'sales'), 'projects/7/sales');
  assert.equal(switchProjectHash(7, 'sales', 'researcher'), 'projects/7/overview');

  // Sales keeps leads/campaigns/calls/sales/overview, and redirects hidden views to leads
  assert.equal(switchProjectHash(7, 'leads', 'sales'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'campaigns', 'sales'), 'projects/7/campaigns');
  assert.equal(switchProjectHash(7, 'calls', 'sales'), 'projects/7/calls');
  assert.equal(switchProjectHash(7, 'overview', 'sales'), 'projects/7/overview');
  for (const hidden of ['review', 'signals', 'funnels', 'inbox', 'mailbox', 'training', 'activity'] as const) {
    assert.equal(switchProjectHash(7, hidden, 'sales'), 'projects/7/leads');
  }
});

test('visibleNavGroups exposes Lead research, Campaigns, Calls and Sales leads for Sales', () => {
  const salesGroups = visibleNavGroups('sales');
  assert.deepEqual(
    salesGroups.map((g) => g.id),
    ['prospecting', 'outreach'],
  );
  assert.deepEqual(
    salesGroups.flatMap((g) => g.items.map((item) => item.id)),
    ['leads', 'campaigns', 'calls', 'sales'],
  );
});

test('resolveSelectedProjectId validates route and user-scoped storage against accessible projects', () => {
  const accessible = [{ id: 2 }, { id: 5 }];
  assert.equal(resolveSelectedProjectId(null, 5, accessible), 5);
  assert.equal(resolveSelectedProjectId(null, 99, accessible), null);
  assert.equal(resolveSelectedProjectId(2, 5, accessible), 2);
  assert.equal(resolveSelectedProjectId(99, 5, accessible), 5);
  assert.equal(resolveSelectedProjectId(99, 88, accessible), null);
  assert.equal(resolveSelectedProjectId(null, null, accessible), null);
  // Empty workspace
  assert.equal(resolveSelectedProjectId(null, 5, []), null);
  assert.equal(resolveSelectedProjectId(2, 5, []), null);
});

test('filterProjects matches case-insensitively and returns all on blank query', () => {
  const projects = [
    { id: 1, name: 'Sintertechnik' },
    { id: 2, name: 'Alpine Robotics' },
    { id: 3, name: 'Nordic Precision' },
  ];
  assert.deepEqual(filterProjects(projects, ''), projects);
  assert.deepEqual(filterProjects(projects, '   '), projects);
  assert.deepEqual(
    filterProjects(projects, 'sinter').map((p) => p.id),
    [1],
  );
  assert.deepEqual(
    filterProjects(projects, '  IC ').map((p) => p.id),
    [2, 3],
  );
  assert.deepEqual(filterProjects(projects, 'unknown'), []);
});

test('nextMenuIndex wraps cleanly and handles Home, End, and empty lists', () => {
  assert.equal(nextMenuIndex(0, 3, 'ArrowDown'), 1);
  assert.equal(nextMenuIndex(2, 3, 'ArrowDown'), 0);
  assert.equal(nextMenuIndex(-1, 3, 'ArrowDown'), 0);
  assert.equal(nextMenuIndex(0, 3, 'ArrowUp'), 2);
  assert.equal(nextMenuIndex(2, 3, 'ArrowUp'), 1);
  assert.equal(nextMenuIndex(-1, 3, 'ArrowUp'), 2);
  assert.equal(nextMenuIndex(2, 3, 'Home'), 0);
  assert.equal(nextMenuIndex(0, 3, 'End'), 2);
  assert.equal(nextMenuIndex(0, 0, 'ArrowDown'), -1);
  assert.equal(nextMenuIndex(0, 0, 'End'), -1);
});

test('selectedProjectStorageKey scopes persistence per user ID', () => {
  assert.equal(selectedProjectStorageKey(12), 'innovista_selected_project:12');
  assert.notEqual(selectedProjectStorageKey(1), selectedProjectStorageKey(2));
});

test('readRoute defaults #projects/:id to today and keeps #projects/:id/overview', () => {
  assert.equal(readRoute('#projects/3').view, 'today');
  assert.equal(readRoute('#projects/3').projectId, 3);
  assert.equal(readRoute('#projects/3/today').view, 'today');
  assert.equal(readRoute('#projects/3/overview').view, 'overview');
  assert.equal(groupForView('today'), null);
  assert.equal(switchProjectHash(7, 'today', 'admin'), 'projects/7/today');
  assert.equal(switchProjectHash(7, 'today', 'researcher'), 'projects/7/today');
  assert.equal(switchProjectHash(7, 'today', 'sales'), 'projects/7/today');
});
