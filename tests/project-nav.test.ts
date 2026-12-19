import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import type { Generate } from '../server/ai';
import {
  defaultNavGroupState,
  ensureGroupExpanded,
  filterNavItems,
  filterProjects,
  firstProjectView,
  groupForView,
  isProjectViewVisible,
  nextMenuIndex,
  pageTitleFor,
  projectNavGroups,
  resolveSelectedProjectId,
  selectedProjectStorageKey,
  startRouteFor,
  switchProjectHash,
  visibleNavGroups,
} from '../shared/project-nav';
import { readRoute } from '../src/navigation';

const noAi: Generate = async () => {
  throw new Error('This suite must never call a provider.');
};

test('visibleNavGroups returns exact v2 workspace, project and More items in order for admin, researcher and sales', () => {
  const adminGroups = visibleNavGroups('admin');
  const researcherGroups = visibleNavGroups('researcher');
  const salesGroups = visibleNavGroups('sales');

  for (const groups of [adminGroups, researcherGroups, salesGroups]) {
    assert.deepEqual(
      groups.map((g) => g.id),
      ['workspace', 'project', 'more'],
    );
    const workspace = groups.find((g) => g.id === 'workspace')!;
    assert.deepEqual(
      workspace.items.map((item) => [item.id, item.label]),
      [
        ['today', 'Today'],
        ['projects', 'Projects'],
        ['settings', 'Settings'],
      ],
    );
  }

  // Manager (admin) project items: exact order, labels and badges
  const adminProject = adminGroups.find((g) => g.id === 'project')!;
  assert.deepEqual(
    adminProject.items.map((item) => [item.id, item.label, item.badge ?? null]),
    [
      ['leads', 'Companies', null],
      ['lead-library', 'Lead Library', null],
      ['campaigns', 'Campaigns', null],
      ['signals', 'Signals', null],
      ['pipeline', 'Pipeline', null],
      ['tasks', 'My tasks', null],
      ['funnels', 'Sequences', null],
      ['inbox', 'Inbox', 'inbox-waiting'],
      ['calls', 'Calls', 'calls-due'],
      ['sales', 'Sales leads', 'sales-new'],
      ['training', 'Training', null],
    ],
  );

  // BDA (researcher) project items: exact order, labels and badges (no Sales leads)
  const researcherProject = researcherGroups.find((g) => g.id === 'project')!;
  assert.deepEqual(
    researcherProject.items.map((item) => [item.id, item.label, item.badge ?? null]),
    [
      ['leads', 'Companies', null],
      ['lead-library', 'Lead Library', null],
      ['campaigns', 'Campaigns', null],
      ['signals', 'Signals', null],
      ['pipeline', 'Pipeline', null],
      ['tasks', 'My tasks', null],
      ['funnels', 'Sequences', null],
      ['inbox', 'Inbox', 'inbox-waiting'],
      ['calls', 'Calls', 'calls-due'],
      ['training', 'Training', null],
    ],
  );

  // Sales project items: exact order, labels and badges
  const salesProject = salesGroups.find((g) => g.id === 'project')!;
  assert.deepEqual(
    salesProject.items.map((item) => [item.id, item.label, item.badge ?? null]),
    [
      ['sales', 'Sales leads', 'sales-new'],
      ['calls', 'Calls', 'calls-due'],
      ['leads', 'Companies', null],
      ['pipeline', 'Pipeline', null],
      ['tasks', 'My tasks', null],
    ],
  );

  // "More" lists only existing pages each role may already open
  const adminMore = adminGroups.find((g) => g.id === 'more')!;
  assert.deepEqual(
    adminMore.items.map((item) => item.id),
    [
      'overview',
      'review',
      'mailbox',
      'activity',
      'inquiries',
      'duplicates',
      'assign-rules',
      'website-forms',
      'check-outcomes',
      'answers',
    ],
  );

  const researcherMore = researcherGroups.find((g) => g.id === 'more')!;
  assert.deepEqual(
    researcherMore.items.map((item) => item.id),
    ['overview', 'review', 'activity', 'inquiries', 'duplicates', 'answers'],
  );
  for (const forbidden of ['mailbox', 'sales', 'assign-rules', 'website-forms', 'check-outcomes'] as const) {
    assert.ok(!researcherMore.items.some((item) => item.id === forbidden));
  }

  const salesMore = salesGroups.find((g) => g.id === 'more')!;
  assert.deepEqual(
    salesMore.items.map((item) => item.id),
    ['overview', 'campaigns', 'answers'],
  );
  for (const forbidden of [
    'lead-library',
    'review',
    'signals',
    'funnels',
    'inbox',
    'mailbox',
    'training',
    'activity',
    'inquiries',
    'duplicates',
    'assign-rules',
    'website-forms',
    'check-outcomes',
  ] as const) {
    assert.ok(!salesProject.items.some((item) => item.id === forbidden));
    assert.ok(!salesMore.items.some((item) => item.id === forbidden));
  }

  // Base definition remains untouched
  assert.ok(
    projectNavGroups
      .find((g) => g.id === 'more')
      ?.items.some((item) => item.id === 'mailbox'),
  );
});

test('home start route: every role lands on Today after sign-in and #projects opens the library', () => {
  // Empty or root hash resolves to Today (not Projects)
  assert.deepEqual(readRoute(''), {
    view: 'today',
    projectId: null,
    leadId: null,
    tab: 'profile',
    query: '',
  });
  assert.equal(readRoute('#').view, 'today');
  assert.equal(readRoute('#/').view, 'today');
  assert.equal(readRoute('#today').view, 'today');
  assert.equal(readRoute('#/today').view, 'today');

  // Explicit workspace routes still work
  assert.equal(readRoute('#projects').view, 'projects');
  assert.equal(readRoute('#/projects').view, 'projects');
  assert.equal(readRoute('#settings').view, 'settings');
  assert.equal(readRoute('#settings?activity=today').query, 'activity=today');

  // Project routes including Pipeline and legacy views
  assert.equal(readRoute('#projects/3').view, 'today');
  assert.equal(readRoute('#projects/3').projectId, 3);
  assert.equal(readRoute('#projects/3/today').view, 'today');
  assert.equal(readRoute('#projects/3/pipeline').view, 'pipeline');
  assert.equal(readRoute('#projects/3/pipeline?scorecard=open').query, 'scorecard=open');
  assert.equal(readRoute('#projects/3/overview').view, 'overview');

  // startRouteFor lands on Today with stored project if accessible, otherwise first project
  const accessible = [{ id: 4 }, { id: 9 }];
  for (const role of ['admin', 'researcher', 'sales'] as const) {
    assert.deepEqual(startRouteFor(role, null, accessible), {
      view: 'today',
      projectId: 4,
      hash: 'projects/4/today',
    });
    assert.deepEqual(startRouteFor(role, 9, accessible), {
      view: 'today',
      projectId: 9,
      hash: 'projects/9/today',
    });
    assert.deepEqual(startRouteFor(role, 99, accessible), {
      view: 'today',
      projectId: 4,
      hash: 'projects/4/today',
    });
    assert.deepEqual(startRouteFor(role, null, []), {
      view: 'today',
      projectId: null,
      hash: 'today',
    });
  }
});

test('switchProjectHash keeps current page when allowed for the role, otherwise goes to role first project item', () => {
  assert.equal(firstProjectView('admin'), 'leads');
  assert.equal(firstProjectView('researcher'), 'leads');
  assert.equal(firstProjectView('sales'), 'sales');

  // Allowed project views are preserved across project switches
  for (const view of [
    'today',
    'leads',
    'lead-library',
    'campaigns',
    'signals',
    'pipeline',
    'funnels',
    'inbox',
    'calls',
    'sales',
    'training',
    'overview',
    'review',
    'mailbox',
    'activity',
  ] as const) {
    assert.equal(switchProjectHash(7, view, 'admin'), `projects/7/${view}`);
  }

  for (const view of [
    'today',
    'leads',
    'lead-library',
    'campaigns',
    'signals',
    'pipeline',
    'funnels',
    'inbox',
    'calls',
    'training',
    'overview',
    'review',
    'activity',
  ] as const) {
    assert.equal(switchProjectHash(7, view, 'researcher'), `projects/7/${view}`);
  }

  for (const view of ['today', 'sales', 'calls', 'leads', 'pipeline', 'overview', 'campaigns'] as const) {
    assert.equal(switchProjectHash(7, view, 'sales'), `projects/7/${view}`);
  }

  // Workspace-level views switch to the role's first project item
  assert.equal(switchProjectHash(7, 'projects', 'admin'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'settings', 'admin'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'projects', 'researcher'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'settings', 'researcher'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'projects', 'sales'), 'projects/7/sales');
  assert.equal(switchProjectHash(7, 'settings', 'sales'), 'projects/7/sales');

  // Disallowed views fall back to the role's first project item
  assert.equal(switchProjectHash(7, 'mailbox', 'researcher'), 'projects/7/leads');
  assert.equal(switchProjectHash(7, 'sales', 'researcher'), 'projects/7/leads');
  for (const hidden of [
    'lead-library',
    'review',
    'signals',
    'funnels',
    'inbox',
    'mailbox',
    'training',
    'activity',
  ] as const) {
    assert.equal(switchProjectHash(7, hidden, 'sales'), 'projects/7/sales');
  }
});

test('groupForView, isProjectViewVisible and ensureGroupExpanded handle primary and More views per role', () => {
  assert.equal(groupForView('today'), 'workspace');
  assert.equal(groupForView('projects'), 'workspace');
  assert.equal(groupForView('settings'), 'workspace');
  assert.equal(groupForView('leads', 'admin'), 'project');
  assert.equal(groupForView('pipeline', 'sales'), 'project');
  assert.equal(groupForView('sales', 'sales'), 'project');
  assert.equal(groupForView('campaigns', 'admin'), 'project');
  assert.equal(groupForView('campaigns', 'sales'), 'more');
  assert.equal(groupForView('overview', 'admin'), 'more');
  assert.equal(groupForView('review', 'researcher'), 'more');
  assert.equal(groupForView('mailbox', 'admin'), 'more');
  assert.equal(groupForView('activity', 'researcher'), 'more');

  assert.equal(isProjectViewVisible('pipeline', 'admin'), true);
  assert.equal(isProjectViewVisible('pipeline', 'researcher'), true);
  assert.equal(isProjectViewVisible('pipeline', 'sales'), true);
  assert.equal(isProjectViewVisible('mailbox', 'researcher'), false);
  assert.equal(isProjectViewVisible('sales', 'researcher'), false);
  assert.equal(isProjectViewVisible('inbox', 'sales'), false);
  assert.equal(isProjectViewVisible('campaigns', 'sales'), true);

  assert.equal(defaultNavGroupState.more, false);
  const expandedReview = ensureGroupExpanded(defaultNavGroupState, 'review', 'researcher');
  assert.equal(expandedReview.more, true);

  const expandedSalesCampaigns = ensureGroupExpanded(defaultNavGroupState, 'campaigns', 'sales');
  assert.equal(expandedSalesCampaigns.more, true);

  const unchanged = ensureGroupExpanded(defaultNavGroupState, 'leads', 'admin');
  assert.strictEqual(unchanged, defaultNavGroupState);
});

test('pageTitleFor formats IMT page titles and filterNavItems respects role boundaries', () => {
  assert.equal(pageTitleFor('today'), 'IMT — Today');
  assert.equal(pageTitleFor('projects'), 'IMT — Projects');
  assert.equal(pageTitleFor('settings'), 'IMT — Settings');
  assert.equal(pageTitleFor('leads'), 'IMT — Companies');
  assert.equal(pageTitleFor('pipeline'), 'IMT — Pipeline');
  assert.equal(pageTitleFor('funnels'), 'IMT — Sequences');
  assert.equal(pageTitleFor('sales'), 'IMT — Sales leads');
  assert.equal(pageTitleFor('mailbox'), 'IMT — Mailbox');

  // Role-scoped quick jump search never leaks hidden pages
  assert.ok(filterNavItems('admin', 'mail').some((item) => item.id === 'mailbox'));
  assert.ok(!filterNavItems('researcher', 'mail').some((item) => item.id === 'mailbox'));
  assert.ok(!filterNavItems('researcher', 'sales').some((item) => item.id === 'sales'));
  assert.ok(!filterNavItems('sales', 'inbox').some((item) => item.id === 'inbox'));
  assert.ok(!filterNavItems('sales', 'train').some((item) => item.id === 'training'));
  assert.ok(filterNavItems('sales', 'pipe').some((item) => item.id === 'pipeline'));
});

test('resolveSelectedProjectId validates route and user-scoped storage against accessible projects', () => {
  const accessible = [{ id: 2 }, { id: 5 }];
  assert.equal(resolveSelectedProjectId(null, 5, accessible), 5);
  assert.equal(resolveSelectedProjectId(null, 99, accessible), null);
  assert.equal(resolveSelectedProjectId(2, 5, accessible), 2);
  assert.equal(resolveSelectedProjectId(99, 5, accessible), 5);
  assert.equal(resolveSelectedProjectId(99, 88, accessible), null);
  assert.equal(resolveSelectedProjectId(null, null, accessible), null);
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

test('GET /api/projects returns role-scoped read-only nav badge counts without widening access', async () => {
  const nowMs = Date.parse('2026-12-10T08:00:00.000Z');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'innovista-nav-badges-'));
  const instance = createApp({
    dataDir: dir,
    origin: 'https://navbadges.example.com',
    generate: noAi,
    sendMail: async () => undefined,
    runJobs: false,
    clock: () => nowMs,
  });

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  const makeCaller =
    (agent: ReturnType<typeof request.agent>, csrf: string) =>
    (method: Method, url: string, body?: object) => {
      const r = agent[method]('/api' + url)
        .set('Host', 'navbadges.example.com')
        .set('X-Requested-With', 'Innovista')
        .set('X-CSRF-Token', csrf);
      return body === undefined ? r : r.send(body);
    };

  try {
    const adminAgent = request.agent(instance.app);
    const setup = await makeCaller(adminAgent, '')('post', '/auth/setup', {
      name: 'Sageer',
      username: 'nav-admin',
      password: 'Disposable-nav-admin-2026',
    });
    assert.equal(setup.status, 201, setup.text);
    const adminCall = makeCaller(adminAgent, setup.body.csrf_token);

    const pRes = await adminCall('post', '/projects', { name: 'Nav Project' });
    assert.equal(pRes.status, 201, pRes.text);
    const projectId = pRes.body.id as number;
    const stamp = new Date(nowMs).toISOString();

    const makeMember = async (name: string, username: string, role: 'researcher' | 'sales') => {
      const password = `Disposable-${username}-2026`;
      const created = await adminCall('post', '/users', { name, username, password, role });
      assert.equal(created.status, 201, created.text);
      const id = created.body.id as number;
      assert.equal(
        (await adminCall('put', `/users/${id}/projects`, { project_ids: [projectId] })).status,
        200,
      );
      const agent = request.agent(instance.app);
      const login = await makeCaller(agent, '')('post', '/auth/login', { username, password });
      assert.equal(login.status, 200, login.text);
      return { id, call: makeCaller(agent, login.body.csrf_token) };
    };

    const bda1 = await makeMember('Shahmin', 'nav-bda1', 'researcher');
    const bda2 = await makeMember('Asma', 'nav-bda2', 'researcher');
    const sales1 = await makeMember('Omar', 'nav-sales1', 'sales');

    // Create two leads: lead1 assigned to bda1, lead2 assigned to bda2.
    const l1 = (await adminCall('post', `/projects/${projectId}/leads`, { name: 'Alpha Co' })).body
      .id as number;
    const l2 = (await adminCall('post', `/projects/${projectId}/leads`, { name: 'Beta Co' })).body
      .id as number;
    instance.db
      .prepare('UPDATE leads SET assigned_to=? WHERE id=? AND project_id=?')
      .run(bda1.id, l1, projectId);
    instance.db
      .prepare('UPDATE leads SET assigned_to=? WHERE id=? AND project_id=?')
      .run(bda2.id, l2, projectId);

    // Waiting incoming replies: 1 for bda1's lead, 1 for bda2's lead, plus 1 OOO (not waiting).
    const insertMsg = instance.db.prepare(
      `INSERT INTO incoming_messages
        (project_id, lead_id, account_key, uid_validity, uid, internet_message_id, references_json, from_email, from_name, to_email, subject, body, received_at, reply_category, notice, created_at)
       VALUES (?, ?, 'acc1', '1', ?, ?, '[]', ?, 'Contact', 'team@example.com', 'Re: Hello', 'Interested', ?, ?, '', ?)`,
    );
    insertMsg.run(projectId, l1, 1, '<m1@ex>', 'a@alpha.example', stamp, 'INTERESTED', stamp);
    insertMsg.run(projectId, l2, 2, '<m2@ex>', 'b@beta.example', stamp, 'QUESTION', stamp);
    insertMsg.run(projectId, l1, 3, '<m3@ex>', 'a@alpha.example', stamp, 'OUT_OF_OFFICE', stamp);

    // Call due today for bda1 (2026-12-10) and future call for bda2 (2026-12-15).
    const insertCall = instance.db.prepare(
      `INSERT INTO call_logs (project_id, lead_id, outcome, notes, next_action_at, created_by_id, created_by, created_at)
       VALUES (?, ?, 'CALLBACK', 'Call back', ?, ?, 'Team', ?)`,
    );
    insertCall.run(projectId, l1, '2026-12-10', bda1.id, stamp);
    insertCall.run(projectId, l2, '2026-12-15', bda2.id, stamp);

    // One unassigned sales handoff (counts as sales_new_count = 1) and one scheduled sales call today for sales1.
    instance.db
      .prepare(
        `INSERT INTO sales_handoffs (project_id, lead_id, note, source, given_by_id, given_by, given_at)
         VALUES (?, ?, 'Ready to talk', 'NOTE', ?, 'Sageer', ?)`,
      )
      .run(projectId, l1, setup.body.user.id, stamp);
    instance.db
      .prepare(
        `INSERT INTO sales_calls (project_id, lead_id, scheduled_at, channel, caller_id, status, created_by_id, created_by, created_at)
         VALUES (?, ?, '2026-12-10T11:00:00.000Z', 'PHONE', ?, 'SCHEDULED', ?, 'Omar', ?)`,
      )
      .run(projectId, l2, sales1.id, sales1.id, stamp);

    const adminList = await adminCall('get', '/projects');
    assert.equal(adminList.status, 200, adminList.text);
    const adminProj = adminList.body.find((p: { id: number }) => p.id === projectId);
    assert.equal(adminProj.inbox_waiting_count, 2);
    assert.equal(adminProj.calls_due_count, 1);
    assert.equal(adminProj.sales_new_count, 1);

    const bda1List = await bda1.call('get', '/projects');
    assert.equal(bda1List.status, 200, bda1List.text);
    const bda1Proj = bda1List.body.find((p: { id: number }) => p.id === projectId);
    assert.equal(bda1Proj.inbox_waiting_count, 1);
    assert.equal(bda1Proj.calls_due_count, 1);

    const bda2List = await bda2.call('get', '/projects');
    assert.equal(bda2List.status, 200, bda2List.text);
    const bda2Proj = bda2List.body.find((p: { id: number }) => p.id === projectId);
    assert.equal(bda2Proj.inbox_waiting_count, 1);
    assert.equal(bda2Proj.calls_due_count, 0);

    const salesList = await sales1.call('get', '/projects');
    assert.equal(salesList.status, 200, salesList.text);
    const salesProj = salesList.body.find((p: { id: number }) => p.id === projectId);
    // Sales must never receive inbox reply counts
    assert.equal(salesProj.inbox_waiting_count, 0);
    assert.equal(salesProj.calls_due_count, 1);
    assert.equal(salesProj.sales_new_count, 1);
  } finally {
    instance.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
