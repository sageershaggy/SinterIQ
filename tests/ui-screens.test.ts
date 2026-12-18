import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project, Lead, User } from '../shared/types';
import { flowGuide } from '../shared/flow';

// The page modules load their CSS through Vite in the app.
const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { CompanyHeader } = await import('../src/CompanyProfile');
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
    stage: 'Replied',
    owner: 'Alex',
    brand: 'Example',
    lane: 'Partner',
    canSchedule: true,
    canExport: true,
    onEmail: noop,
    onQualify: noop,
    ready: true,
    missing: 0,
    busy: false,
    researching: false,
  };
  const html = renderToStaticMarkup(h(CompanyHeader, props));
  for (const field of ['Stage', 'Owner', 'Brand', 'Fit score', 'Lane', 'Service'])
    assert.ok(html.includes('<dt>' + field + '</dt>'));
  assert.match(html, /aria-current="step">Replied/);
  assert.match(html, /Step 7 of 7/);
  assert.match(html, /href="#projects\/12\/sales"/);
  assert.match(html, /Run AI qualification/);
  const readOnly = renderToStaticMarkup(h(CompanyHeader, { ...props, readOnly: true }));
  assert.doesNotMatch(readOnly, /href="#projects\/12\/sales"/);
  assert.match(readOnly, /disabled=""[^>]+aria-label="Create email/);
  const sales = renderToStaticMarkup(
    h(CompanyHeader, { ...props, onEmail: undefined, onQualify: undefined, canExport: false }),
  );
  assert.doesNotMatch(sales, /Create email|Run AI qualification|More company actions/);
});
test('Pipeline starts on Kanban and keeps owner filtering and Companies drilldown', () => {
  const html = renderToStaticMarkup(h(Pipeline, { project, user, refresh: 1 }));
  assert.match(html, /aria-label="Filter by owner"/);
  assert.match(html, /aria-selected="true"[^>]*>Kanban/);
  assert.match(html, />Table</);
  assert.match(html, /Open in Companies/);
});
