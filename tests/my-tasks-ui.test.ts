import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { TaskItem } from '../shared/tasks';
import type { Account, Project } from '../shared/types';

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});

const { activeProjectTaskOwners, MyTasks, TaskForm, TaskGroups } = await import('../src/MyTasks');
hooks.deregister();

function makeAccount(overrides: Partial<Account> & Pick<Account, 'id' | 'name' | 'role'>): Account {
  return {
    username: overrides.name.toLowerCase().replace(/\s+/g, '.'),
    status: 'active',
    project_ids: [],
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as Account;
}

test('activeProjectTaskOwners includes active Managers and active assigned BDA/Sales only', () => {
  const accounts: Account[] = [
    makeAccount({ id: 1, name: 'Maya Manager', role: 'admin', status: 'active', project_ids: [] }),
    makeAccount({
      id: 2,
      name: 'Samir BDA',
      role: 'researcher',
      status: 'active',
      project_ids: [10],
    }),
    makeAccount({ id: 3, name: 'Nadia Sales', role: 'sales', status: 'active', project_ids: [10] }),
    makeAccount({
      id: 4,
      name: 'Other Project BDA',
      role: 'researcher',
      status: 'active',
      project_ids: [20],
    }),
    makeAccount({
      id: 5,
      name: 'Removed Sales',
      role: 'sales',
      status: 'removed',
      project_ids: [10],
    }),
    makeAccount({
      id: 6,
      name: 'Revoked BDA',
      role: 'researcher',
      status: 'revoked',
      project_ids: [10],
    }),
  ];
  assert.deepEqual(activeProjectTaskOwners(accounts, 10), [
    { id: 1, name: 'Maya Manager' },
    { id: 3, name: 'Nadia Sales' },
    { id: 2, name: 'Samir BDA' },
  ]);
});

test('TaskForm shows Assigned to selector only for Managers with owners list', () => {
  const managerHtml = render(
    h(TaskForm, {
      projectId: 10,
      currentUserId: 1,
      owners: [
        { id: 1, name: 'Maya Manager' },
        { id: 2, name: 'Samir BDA' },
        { id: 3, name: 'Nadia Sales' },
      ],
    }),
  );
  assert.match(managerHtml, /Assigned to/);
  assert.match(managerHtml, /Samir BDA/);
  assert.match(managerHtml, /Nadia Sales/);

  const bdaHtml = render(h(TaskForm, { projectId: 10, currentUserId: 2 }));
  assert.doesNotMatch(bdaHtml, /Assigned to/);
});

test('TaskGroups allows reopening completed tasks and gates Delete by ownership and lock state', () => {
  const openMine = {
    id: 11,
    project_id: 10,
    lead_id: 5,
    lead_name: 'Pinecrest Machinery',
    owner_id: 2,
    owner_name: 'Samir',
    owner_removed: false,
    title: 'Send brochure',
    due_at: null,
    done_at: null,
    created_at: '2026-12-01T09:00:00Z',
  } as TaskItem;
  const openOther = {
    ...openMine,
    id: 12,
    owner_id: 3,
    owner_name: 'Nadia',
    title: 'Prep quote',
  } as TaskItem;
  const completed = {
    ...openMine,
    id: 13,
    title: 'Confirm meeting',
    done_at: '2026-12-02T10:00:00Z',
  } as TaskItem;

  const bdaOpen = render(
    h(TaskGroups, {
      tasks: [openMine, openOther],
      tz: 'UTC',
      currentUserId: 2,
      canModify: (t) => t.owner_id === 2,
      onComplete: () => {},
      onReopen: () => {},
      onDelete: () => {},
    }),
  );
  assert.match(bdaOpen, /aria-label="Delete Send brochure"/);
  assert.doesNotMatch(bdaOpen, /aria-label="Delete Prep quote"/);

  const completedHtml = render(
    h(TaskGroups, {
      tasks: [completed],
      tz: 'UTC',
      filter: 'Completed',
      currentUserId: 2,
      canModify: () => true,
      onComplete: () => {},
      onReopen: () => {},
      onDelete: () => {},
    }),
  );
  assert.match(completedHtml, /aria-label="Reopen Confirm meeting"/);
  assert.doesNotMatch(completedHtml, /aria-label="Reopen Confirm meeting"[^>]*disabled/);
  assert.match(completedHtml, /aria-label="Delete Confirm meeting"/);

  const lockedHtml = render(
    h(TaskGroups, {
      tasks: [completed],
      tz: 'UTC',
      filter: 'Completed',
      disabled: true,
      currentUserId: 2,
      canModify: () => true,
      onComplete: () => {},
      onReopen: () => {},
      onDelete: () => {},
    }),
  );
  assert.match(lockedHtml, /aria-label="Reopen Confirm meeting"[^>]*disabled/);
  assert.doesNotMatch(lockedHtml, /aria-label="Delete Confirm meeting"/);
});

test('MyTasks renders Manager teammate filter dropdown only for Managers', () => {
  const project = { id: 10, name: 'Alpha' } as Project;
  const managerHtml = render(
    h(MyTasks, { project, readOnly: false, isManager: true, currentUserId: 1, refresh: 0 }),
  );
  assert.match(managerHtml, /aria-label="Filter by teammate"/);
  assert.match(managerHtml, /My tasks/);
  assert.match(managerHtml, /Owner removed/);

  const bdaHtml = render(
    h(MyTasks, { project, readOnly: false, isManager: false, currentUserId: 2, refresh: 0 }),
  );
  assert.doesNotMatch(bdaHtml, /aria-label="Filter by teammate"/);
});
