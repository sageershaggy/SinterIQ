import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project, Lead, User } from '../shared/types';
import { allowedStageMoves, stages, stageLabels } from '../shared/stages';
import { flowGuide } from '../shared/flow';

// The page modules load their CSS through Vite in the app.
const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { LeadStatus } = await import('../src/LeadStatus');
const { LeadHeader } = await import('../src/LeadInsight');
const { default: Leads } = await import('../src/Leads');
const { default: Pipeline } = await import('../src/Pipeline');
hooks.deregister();

const project = {
  id: 12,
  name: 'Demo',
  active_version: 1,
  revision: 1,
  trained_revision: 1,
} as Project;
const user: User = { id: 1, name: 'Alex', username: 'alex', role: 'admin' };
const noop = () => {};
test('Companies keeps the role default and reports the active sort and view', () => {
  const props = {
    project,
    user,
    notify: noop,
    onChange: noop,
    onTraining: noop,
    queue: false,
    detailId: null,
    detailTab: 'profile' as const,
    refresh: 1,
  };
  const html = renderToStaticMarkup(h(Leads, { ...props, user: { ...user, role: 'researcher' } }));
  assert.match(html, /selected="">Mine/);
  assert.match(html, /Sorted by Recently updated/);
  assert.match(html, /Summary/);
  assert.match(html, /Add companies/);
  assert.match(html, /Archive/);
  assert.match(html, /More actions and export/);
  const sales = renderToStaticMarkup(
    h(Leads, { ...props, user: { ...user, role: 'sales' }, initialQuery: 'sort=score_desc' }),
  );
  assert.match(sales, /Sorted by Fit score/);
  assert.doesNotMatch(sales, /More actions and export|>Archive</);
});

test('company header preserves the Sales route, step guidance and read-only state', () => {
  const lead = {
    id: 3,
    project_id: 12,
    name: 'Example Co',
    stage: 'REPLIED',
    assigned_to_name: 'Alex',
    score: 76,
    status: 'QUALIFIED',
  } as Lead;
  const next = flowGuide(
    { stage: 'REPLIED', assigned_to: 1, has_check: true, sales: { owner_id: 2, step: 'schedule' } },
    user,
  );
  const props = {
    project,
    lead,
    next,
    status: {
      base: '/projects/12/leads/3',
      projectBase: '/projects/12',
      onSaved: noop,
      userRole: 'admin' as const,
    },
    owner: 'Alex',
    brand: 'Example',
    lane: 'Partner',
    canExport: true,
    onEmail: noop,
    onQualify: noop,
    ready: true,
    missing: 0,
    busy: false,
    researching: false,
  };
  const html = renderToStaticMarkup(h(LeadHeader, props));
  for (const field of ['Stage', 'Owner', 'Brand', 'Fit score', 'Lane', 'Service'])
    assert.ok(html.includes('<dt>' + field + '</dt>'));
  assert.match(html, /aria-current="step">Replied/);
  assert.match(html, /Step 7 of 7/);
  assert.match(html, /href="#projects\/12\/sales"/);
  assert.match(html, /Run AI qualification/);
  const readOnly = renderToStaticMarkup(h(LeadHeader, { ...props, readOnly: true }));
  assert.doesNotMatch(readOnly, /href="#projects\/12\/sales"/);
  assert.match(readOnly, /disabled=""[^>]+aria-label="Create email/);
  const sales = renderToStaticMarkup(
    h(LeadHeader, {
      ...props,
      status: { ...props.status, userRole: 'sales' },
      onEmail: undefined,
      onQualify: undefined,
      canExport: false,
      children: [false, false],
    }),
  );
  assert.match(sales, /value="PROPOSAL"/);
  assert.doesNotMatch(sales, /value="CONTACTED"|Set the qualification/);
  assert.match(html, /Mark as current stage/);
  assert.match(readOnly, /<select[^>]+disabled/);
  const locked = renderToStaticMarkup(
    h(LeadHeader, {
      ...props,
      lead: {
        ...lead,
        stage: 'NEW',
        status: 'UNREVIEWED',
        assigned_to: null,
        contact_locked: true,
      },
      next: null,
    }),
  );
  assert.doesNotMatch(locked, /value="CONTACTED"|value="ASSIGNED"|Schedule call/);
  assert.match(locked, /disabled=""[^>]+aria-label="Create email/);
  assert.doesNotMatch(sales, /Create email|Run AI qualification|More company actions/);
});
test('Path and stage selector share the allowed moves for every role and stage', () => {
  for (const userRole of ['admin', 'researcher', 'sales'] as const) {
    for (const stage of stages) {
      const lead = {
        stage,
        assigned_to: 1,
        latest_run_id: 4,
        status: 'QUALIFIED',
        stale: false,
      } as Lead;
      const props = {
        lead,
        userRole,
        base: '/projects/12/leads/3',
        projectBase: '/projects/12',
        onSaved: noop,
      };
      const html = renderToStaticMarkup(h(LeadStatus, props));
      const allowed = allowedStageMoves(lead, stage, userRole);
      assert.deepEqual(
        Array.from(html.matchAll(/<option value="([A-Z_]+)"/g), (match) => match[1]),
        allowed,
      );
      const path = html.split('</ol>')[0];
      assert.ok(path.includes('aria-current="step">' + stageLabels[stage]));
      for (const button of path.matchAll(/<button [^>]*>(.*?)<\/button>/g)) {
        const text = button[1].replace(/<[^>]+>/g, '');
        assert.ok(
          allowed.some((target) => target !== stage && stageLabels[target] === text),
          text,
        );
      }
      const readOnly = renderToStaticMarkup(h(LeadStatus, { ...props, readOnly: true }));
      assert.doesNotMatch(readOnly.split('</ol>')[0], /<button/);
      assert.match(readOnly, /aria-label="Stage history"/);
    }
  }
});
test('Pipeline starts on Kanban and keeps owner filtering and Companies drilldown', () => {
  const html = renderToStaticMarkup(h(Pipeline, { project, user, refresh: 1 }));
  assert.match(html, /aria-label="Filter by owner"/);
  assert.match(html, /aria-selected="true"[^>]*>Kanban/);
  assert.match(html, />Table</);
  assert.match(html, /Open in Companies/);
});
