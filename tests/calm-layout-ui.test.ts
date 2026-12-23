import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { DomUtils, parseDocument } from 'htmlparser2';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import ts from 'typescript';
import { flowGuide, flowInputFromLead } from '../shared/flow';
import type { Lead, Project, User } from '../shared/types';
import type { Brand } from '../shared/brands';
import { stages } from '../shared/stages';

const noop = () => {};
const project = {
  id: 3,
  name: 'Project',
  revision: 1,
  trained_revision: 1,
  active_version: 1,
} as Project;
const lead = {
  id: 12,
  lead_id: 12,
  project_id: 3,
  name: 'Workshop',
  website: 'https://workshop.example',
  city: 'Dubai',
  country: 'UAE',
  industry: 'Repairs',
  stage: 'QUALIFIED',
  status: 'QUALIFIED',
  assigned_to: 1,
  assigned_to_name: 'Alex',
  latest_run_id: 1,
  is_first_email: true,
  score: 81,
  revision: 1,
  contact_name: 'Buyer',
  contact_email: 'buyer@example.test',
  contact_phone: '1234',
  contact_role: '',
  notes: '',
  service_fit: [],
  runs: [],
  calls: [],
  emails: [],
  reviews: [],
  feedback: [],
  brand_id: null,
  brand: { suggested: 2, in_use: 2, scores: [{ brand_id: 2, score: 90 }] },
  call_status: 'CALLBACK',
  call_stage: 'FOLLOW_UP_REQUIRED',
  next_action_at: '2020-01-02',
  next_action: 'Call back',
  last_call_at: null,
  next_action_label: 'Send email',
  created_at: '2026-01-01',
  entered_at: '2026-01-01',
  updated_at: '2026-01-01',
  note: 'Interested',
  waiting_minutes: 1,
  owner: null,
};
const brands = [
  { id: 2, name: 'Marine', services: [], colour: '#009988', sort_order: 1 },
  { id: 3, name: 'Land', services: [], colour: '#110099', sort_order: 2 },
] as unknown as Brand[];
const group = { total: 1, rows: [lead] };
const today = {
  person: { name: 'Alex' },
  tz: 'UTC',
  today: '2026-01-01',
  strip: { NEW: 1 },
  no_person: group,
  sales: [],
  bda: [],
  tasks: { check: group, ready: group, give_to_sales: group },
  new_leads: [lead],
  calls_today: [],
  to_schedule: [],
  offers_waiting: [],
  calls_due_today_count: 0,
  due_tasks: {
    total: 1,
    rows: [{ id: 7, title: 'Call the buyer', due_at: '2026-01-01T12:00:00Z' }],
  },
};
const suggestion = {
  id: 'one',
  title: 'Reply to Workshop',
  why: 'A reply is waiting',
  action: { kind: 'link', href: '#projects/3/inbox' },
};
const reading = {
  source: 'rules',
  next: suggestion,
  also: [{ ...suggestion, id: 'two', title: 'Check Workshop' }],
};

// Seed the data that normally arrives in effects, without a browser, API or production-only props.
// To regenerate the checked-in control inventory, run this file with IMT_CAPTURE_CONTROLS=1
// against the original origin/production (21c873c5). Normal test runs need no Git remote.
const production = '21c873c510513fc750809a72eda75c8a252ff7e3';
const capture = process.env.IMT_CAPTURE_CONTROLS === '1';
const inventory = new URL('./calm-controls.json', import.meta.url);
const initial: Record<string, Record<string, string>> = {
  Leads: {
    leads: JSON.stringify([lead]),
    lead: JSON.stringify(lead),
    brands: JSON.stringify(brands),
    loading: 'false',
    total: '1',
  },
  Calls: { queue: JSON.stringify({ rows: [lead], people: [] }), loading: 'false' },
  Today: {
    data:
      '({...' +
      JSON.stringify(today) +
      ",kind:({admin:'manager',researcher:'bda',sales:'sales'})[user.role]})",
    loading: 'false',
  },
  Pipeline: {
    columns: JSON.stringify(
      stages.map((stage) => ({
        stage,
        totals: [],
        count: stage === 'QUALIFIED' ? 1 : 0,
        cards: stage === 'QUALIFIED' ? [lead] : [],
      })),
    ),
  },
  Scorecard: {
    week: JSON.stringify({
      total: { contacts: 2, replied: 1, positive: 1, calls_booked: 1, reply_rate: 50 },
    }),
  },
  WorkspaceSettings: { profile: JSON.stringify({ company_name: 'Demo', stage_labels: {} }) },
};
const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const path = relative(process.cwd(), fileURLToPath(url)).replaceAll('\\', '/');
    if (!path.startsWith('src/')) return next(url, context);
    const name = path.slice(4, -4);
    const changed = [
      'CompanyProfile',
      'DealFields',
      'Settings',
      'SettingsNav',
      'BrandPanel',
      'LeadInsight',
      'LeadFilters',
      'CallStatus',
      'ScorecardView',
      'ui/PageHeader',
      'ui/PageHelp',
      'ui/Path',
      'ui/RecordHeader',
      'ui/Tabs',
    ];
    if (!(capture && changed.includes(name)) && !initial[name] && name !== 'assistant/NextAction')
      return next(url, context);
    let source = capture
      ? execFileSync('git', ['show', production + ':' + path], { encoding: 'utf8' })
      : readFileSync(path, 'utf8');
    for (const [key, value] of Object.entries(initial[name] ?? {})) {
      const state = new RegExp(
        '(\\[' + key + ',\\s*\\w+\\]\\s*=\\s*useState(?:<[^>]+>)?\\()[^)]*\\)',
      );
      assert.match(source, state);
      source = source.replace(state, '$1' + value + ')');
    }
    if (name === 'assistant/NextAction')
      source = source.replace(
        'const data = visibleReading(state, key);',
        'const data = ' + JSON.stringify(reading) + ';',
      );
    return {
      format: 'module',
      shortCircuit: true,
      source: ts.transpileModule(source, {
        fileName: path,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      }).outputText,
    };
  },
});
const { ViewAsContext } = await import('../src/viewAsContext');
const { LeadHeader } = await import('../src/LeadInsight');
const { default: Today } = await import('../src/Today');
const { default: Leads } = await import('../src/Leads');
const { default: Calls } = await import('../src/Calls');
const { default: Pipeline } = await import('../src/Pipeline');
const { default: Settings } = await import('../src/Settings');
const brandPanel = await import('../src/BrandPanel');
const nba = await import('../src/assistant/NextAction');
hooks.deregister();

function controls(html: string) {
  const doc = parseDocument(html);
  const elements = DomUtils.findAll(() => true, doc.children);
  const names: string[] = [];
  for (const element of elements) {
    const { name, attribs: a } = element;
    if (
      !['a', 'button', 'summary', 'input', 'select', 'textarea'].includes(name) ||
      a.type === 'hidden'
    )
      continue;
    let parent = element.parent,
      label = '',
      hidden = false;
    while (parent && 'attribs' in parent) {
      if (
        'hidden' in parent.attribs ||
        (parent.name === 'details' && !('open' in parent.attribs) && name !== 'summary')
      )
        hidden = true;
      if (parent.name === 'label')
        label = parent.children
          .filter((c) => c.type === 'text')
          .map((c) => DomUtils.textContent(c))
          .join(' ');
      parent = parent.parent;
    }
    if (hidden) continue;
    const ref = elements.find(
      (el) => a['aria-labelledby'] && el.attribs.id === a['aria-labelledby'],
    );
    const text =
      (ref && DomUtils.textContent(ref)) ||
      a['aria-label'] ||
      label.trim() ||
      DomUtils.textContent(element) ||
      a.placeholder ||
      a.title ||
      '';
    // The explanatory sentence beside the help label was deliberately removed.
    const normalized = text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^How this page works.*/, 'How this page works');
    names.push(
      (a.role || name) +
        ' ' +
        normalized +
        (a['data-action-help'] ? ' ' + a['data-action-help'] : ''),
    );
  }
  return names.sort();
}

const original: Record<string, string[]> = capture
  ? {}
  : JSON.parse(readFileSync(inventory, 'utf8'));
for (const role of ['admin', 'researcher', 'sales'] as const) {
  const user: User = { id: 1, name: 'Alex', username: 'alex', role };
  const props = {
    project,
    user,
    refresh: 1,
    notify: noop,
    onChange: noop,
    onTraining: noop,
    queue: false,
    detailTab: 'profile' as const,
  };
  const pages = {
    today: h(Today, props),
    companies: h(Leads, { ...props, detailId: null }),
    company: h(Leads, { ...props, detailId: 12 }),
    calls: h(Calls, props),
    pipeline: h(Pipeline, props),
    settings: h(Settings, { user, projects: [project], notify: noop, onCreateProject: noop }),
  };
  for (const [page, element] of Object.entries(pages)) {
    const key = role + ' ' + page;
    test(key + ' preserves production controls by accessible name', () => {
      const html = render(
        h(
          ViewAsContext.Provider,
          {
            value: {
              realUser: user,
              effectiveUser: user,
              readOnly: false,
              viewAs: null,
              people: [],
              switching: false,
              readOnlyTip: '',
              startViewAs: async () => {},
              endViewAs: async () => {},
            },
          },
          element,
        ),
      );
      const current = controls(html);
      if (capture) {
        original[key] = current;
        return;
      }
      const missing = original[key].filter((name) => {
        const index = current.indexOf(name);
        if (index < 0) return true;
        current.splice(index, 1);
        return false;
      });
      assert.deepEqual(missing, []);
      if (page === 'today') {
        assert.match(html, /Start here.*Reply to Workshop.*After that.*Call the buyer/s);
        assert.equal(html.includes('Reply waiting'), role !== 'sales');
      }
      if (page === 'company')
        assert.match(html, /Next step.*Qualified.*Owner.*Brand.*First email/s);
      if (page === 'calls') assert.match(html, /Call now.*Workshop.*Start the call/s);
      if (page === 'settings' && role === 'admin')
        assert.equal(
          (html.match(/class="settings-groups".*?<\/nav>/s)?.[0].match(/<a /g) ?? []).length,
          8,
        );
    });
  }
}
if (capture)
  test.after(() => {
    if (Object.keys(original).length === 18)
      writeFileSync(inventory, JSON.stringify(original, null, 2) + '\n');
  });

if (!capture) {
  const manager: User = { id: 1, name: 'Alex', username: 'alex', role: 'admin' };
  const base = '/projects/3/leads/12';
  const checked = lead as unknown as Lead;
  const before = {
    ...checked,
    stage: 'ASSIGNED' as const,
    contact_locked: true,
    latest_run_id: null,
    score: null,
    brand: undefined,
  };
  const choice = (record: Lead, user: User, options: Brand[] = brands, disabled = false) =>
    h(brandPanel.BrandChoice, {
      lead: record,
      user,
      base,
      brands: options,
      disabled,
      onSaved: noop,
    });

  test('Brand remains selectable before and after a check for the Manager and owning BDA', () => {
    for (const record of [before, checked]) {
      for (const role of ['admin', 'researcher'] as const) {
        const user = { ...manager, role };
        const html = render(choice(record, user));
        assert.match(html, /aria-label="Choose brand for Workshop"/);
        assert.match(html, /aria-haspopup="menu"/);
        assert.match(html, record === before ? /Brand not chosen/ : /Suggested: Marine/);
        const profile = render(
          h(brandPanel.BrandPanel, { lead: record, user, base, brands, onSaved: noop }),
        );
        assert.match(profile, /Choose brand for Workshop/);
        assert.match(
          render(choice(record, user, [])),
          role === 'admin'
            ? /href="#settings\?section=brands">Add a brand/
            : /Ask a Manager to add a brand/,
        );
      }
    }
    const rows = render(
      h(brandPanel.BrandOptions, { lead: checked, brands, busy: false, choose: noop }),
    );
    assert.match(rows, /#009988.*Marine.*90 \/ 100.*Suggested.*#110099.*Land/s);
    assert.doesNotMatch(rows, /Land.*0 \/ 100/);
  });
  test('A fixed brand, Sales, a different BDA, archives and View as cannot choose', () => {
    for (const item of [
      choice({ ...checked, brand_id: 2, brand_fixed_at: '2026-01-01' }, manager),
      choice(checked, { ...manager, id: 7, role: 'researcher' }),
      choice(checked, { ...manager, role: 'sales' }),
      choice({ ...checked, archived_at: '2026-01-01' }, manager),
      choice(checked, manager, brands, true),
      h(
        ViewAsContext.Provider,
        { value: { readOnly: true } as React.ContextType<typeof ViewAsContext> },
        choice(checked, manager),
      ),
    ]) {
      const html = render(item);
      assert.match(html, /Marine/);
      assert.doesNotMatch(html, /button|href|Choose brand/);
    }
    assert.match(
      render(choice(before, manager, [{ ...brands[0], archived_at: '2026-01-01' }])),
      /Add a brand/,
    );
  });

  test('Next step handles an unowned qualified company, completed first email and locked contact', () => {
    const props = {
      project,
      owner: 'Alex',
      brand: 'Marine',
      lane: 'Partner',
      missing: 0,
      ready: true,
      busy: false,
      researching: false,
      status: { base, userRole: manager.role, onSaved: noop },
      onNext: noop,
      onCheck: noop,
      onOpenMail: noop,
    };
    const header = (record: Lead) =>
      render(
        h(LeadHeader, {
          ...props,
          lead: record,
          next: flowGuide(flowInputFromLead(record, brands), manager),
        }),
      );
    assert.match(header({ ...checked, assigned_to: null }), /Assign an owner.*Not sent/s);
    assert.match(header(before), /Check the company.*Qualified.*Not yet/s);
    assert.match(
      header({
        ...checked,
        stage: 'CONTACTED',
        emails: [{ status: 'SENT' } as NonNullable<Lead['emails']>[number]],
      }),
      /First email.*Sent/s,
    );
  });
  test('An empty day has a destination and a read-only day has no dismissal action', () => {
    const layout = {
      counts: 'Tasks due today',
      due: null,
      week: 'This week',
      emptyAction: 'Open Companies',
    };
    const html = render(
      h(nba.TodayPlan, {
        layout,
        data: { next: null, also: [], source: 'rules', ranked_at: '' },
        error: '',
        readOnly: true,
        onDismiss: noop,
      }),
    );
    assert.match(html, /Nothing needs you here right now.*Open Companies.*Tasks due today/s);
    assert.doesNotMatch(html, /Not now/);
  });
  test('Settings overview uses outstanding setup checks and direct links skip it', () => {
    const props = {
      user: manager,
      projects: [project],
      notify: noop,
      onCreateProject: noop,
      setup: {
        steps: [
          { done: false, title: 'Mailbox' },
          { done: false, title: 'Team' },
          { done: true, title: 'Done' },
        ],
      } as unknown as import('../shared/onboarding').SetupState,
    };
    assert.match(render(h(Settings, props)), /Two things need you · Mailbox, Team/);
    const direct = render(h(Settings, { ...props, query: 'section=brands' }));
    assert.match(direct, /href="#settings\?section=brands" aria-current="page"/);
    assert.doesNotMatch(direct, /settings-groups/);
  });
}
