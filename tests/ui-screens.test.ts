import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Project, Lead, Run, User } from '../shared/types';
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
const { FitQualification, LeadCounts } = await import('../src/LeadFilters');
const { CompanyQualification } = await import('../src/CompanyQualification');
const { CompanyDetailsCard } = await import('../src/CompanyOverview');
const { GuidedDecision } = await import('../src/GuidedDecision');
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
  for (const field of ['Stage', 'Lane', 'Service'])
    assert.ok(html.includes('<dt>' + field + '</dt>'));
  assert.match(html, /Fit score.*See why.*Owner.*Alex.*Brand.*Example/s);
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
  assert.match(sales, /<button[^>]*>Proposal<\/button>/);
  assert.doesNotMatch(sales, /<button[^>]*>Contacted<\/button>|Set the qualification/);
  assert.match(html, /Mark as current stage/);
  assert.doesNotMatch(readOnly, /<select/);
  assert.match(readOnly, /aria-label="Stage history"/);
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
  assert.doesNotMatch(locked, /<button[^>]*>(Contacted|Assigned)<\/button>|Schedule call/);
  assert.match(locked, /disabled=""[^>]+aria-label="Create email/);
  assert.doesNotMatch(sales, /Create email|Run AI qualification|More company actions/);
});
test('Path offers only allowed moves for every role and stage', () => {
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
      assert.doesNotMatch(html, /<select/);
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

test('company page uses Back to companies, hides Training version labels for Sales, and separates mobile tabs from utility dock', () => {
  const detailHtml = renderToStaticMarkup(
    h(Leads, {
      project,
      user: { ...user, role: 'sales' },
      notify: noop,
      onChange: noop,
      onTraining: noop,
      queue: false,
      detailId: 3,
      detailTab: 'profile',
      refresh: 1,
    }),
  );
  assert.match(detailHtml, /Back to companies/);
  assert.doesNotMatch(detailHtml, /Back to leads/);

  const scoredLead = {
    id: 3,
    project_id: 12,
    name: 'Example Co',
    stage: 'REPLIED',
    status: 'QUALIFIED',
    score: 85,
    training_version: 1,
    reviewed: true,
    latest_run_id: 9,
    next_step: 'NONE',
  } as Lead;
  const run = {
    id: 9,
    training_version: 1,
    lead_revision: 2,
    model: 'test-model',
    created_by: 'Alex',
    created_at: '2026-12-18T00:00:00Z',
    evidence: [],
    result: {
      decision: 'QUALIFIED',
      score: 85,
      confidence: 90,
      summary: 'Strong fit.',
      criteria: [],
      exclusions: [],
      gaps: [],
      next_steps: [],
      outreach: { contact_name: '', contact_role: '', contact_source_ids: [], why_qualified: '', call_script: '' },
    },
  } as unknown as Run;
  const leadWithRun = { ...scoredLead, runs: [run] } as Lead;

  assert.match(renderToStaticMarkup(h(FitQualification, { lead: scoredLead })), /Training v1/);
  assert.doesNotMatch(
    renderToStaticMarkup(h(FitQualification, { lead: scoredLead, showTrainingVersion: false })),
    /Training v1/i,
  );
  assert.match(
    renderToStaticMarkup(
      h(LeadCounts, { summary: null, active: 'total', onPick: noop, trainingVersion: 1 }),
    ),
    /On training v1/,
  );
  const salesCounts = renderToStaticMarkup(
    h(LeadCounts, {
      summary: null,
      active: 'total',
      onPick: noop,
      trainingVersion: null,
      hideTraining: true,
    }),
  );
  assert.doesNotMatch(salesCounts, /training/i);
  assert.match(salesCounts, /Total companies/);
  assert.match(salesCounts, /Current qualification results/);
  assert.match(salesCounts, /Previous check is out of date\./);
  const qualProps = {
    project,
    base: '/projects/12/leads/3',
    lead: leadWithRun,
    ready: true,
    readOnly: false,
    readOnlyTip: '',
    run,
    runId: 9,
    onSelectRun: noop,
    onEraseContact: noop,
    onQualify: noop,
    onTraining: noop,
    onTab: noop,
    onLeadPatch: noop,
    onChanged: noop,
    notify: noop,
  };
  const qualBda = renderToStaticMarkup(
    h(CompanyQualification, { ...qualProps, user: { ...user, role: 'researcher' } }),
  );
  assert.match(qualBda, /<small>TRAINING<\/small><strong>v1<\/strong>/);
  const qualBdaHistory = renderToStaticMarkup(
    h(CompanyQualification, {
      ...qualProps,
      user: { ...user, role: 'researcher' },
      section: 'history',
    }),
  );
  assert.match(qualBdaHistory, /Training v1 · lead revision 2/);
  const qualSales = renderToStaticMarkup(
    h(CompanyQualification, { ...qualProps, user: { ...user, role: 'sales' } }),
  );
  assert.doesNotMatch(qualSales, /TRAINING|Training v1|training version/i);
  const qualSalesHistory = renderToStaticMarkup(
    h(CompanyQualification, {
      ...qualProps,
      user: { ...user, role: 'sales' },
      section: 'history',
    }),
  );
  assert.match(qualSalesHistory, /Qualification check/);
  assert.doesNotMatch(qualSalesHistory, /Training v1|lead revision/i);
  assert.match(
    renderToStaticMarkup(
      h(GuidedDecision, {
        run,
        lead: leadWithRun,
        threshold: 60,
        canDecide: false,
        readOnly: false,
        base: '/projects/12/leads/3',
        stage: 'ASSIGNED',
        onChanged: noop,
        onQualified: noop,
        notify: noop,
        showTrainingVersion: true,
      }),
    ),
    /Training v1/,
  );
  assert.doesNotMatch(
    renderToStaticMarkup(
      h(GuidedDecision, {
        run,
        lead: leadWithRun,
        threshold: 60,
        canDecide: false,
        readOnly: false,
        base: '/projects/12/leads/3',
        stage: 'ASSIGNED',
        onChanged: noop,
        onQualified: noop,
        notify: noop,
        showTrainingVersion: false,
      }),
    ),
    /Training v1/i,
  );
  const detailsProps = {
    base: '/projects/12/leads/3',
    lead: leadWithRun,
    profile: null,
    research: {
      missing: [],
      outcome: null,
      running: false,
      busy: false,
      ready: true,
      onRun: noop,
      onQualify: noop,
    },
    readOnly: false,
    readOnlyTip: '',
    onOpenQualification: noop,
    onChanged: noop,
    notify: noop,
  };
  assert.match(
    renderToStaticMarkup(h(CompanyDetailsCard, { ...detailsProps, isSales: false })),
    /Training v1/,
  );
  assert.doesNotMatch(
    renderToStaticMarkup(h(CompanyDetailsCard, { ...detailsProps, isSales: true })),
    /Training v1/i,
  );
  const appSrc = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(appSrc, /effectiveUser\.role !== 'sales' && \(\s*<Badge/);
  const profileCss = readFileSync(new URL('../src/CompanyProfile.css', import.meta.url), 'utf8');
  assert.match(profileCss, /@media \(max-width: 760px\)/);
  assert.match(profileCss, /\.main-shell:has\(\.company-tab-bar\) > \.ui-utilities/);
});
