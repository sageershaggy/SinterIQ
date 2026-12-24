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
// against origin/production. Snapshot taken at d83a9b3. Normal test runs need no Git remote.
const production = 'origin/production';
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
  CompanyVideo: {
    data: "({eligible:true, can_manage:!isSales, hosts:[], video:{status:'SCRIPT',video_url:''}})",
  },
  IntroVideos: {
    data: "({eligible:true, services:[{name:'Repair',reason:'',fit:'GOOD'}], videos:[]})",
  },
  Calls: { queue: JSON.stringify({ rows: [lead], people: [] }), loading: 'false' },
  Today: {
    data:
      '({...' +
      JSON.stringify(today) +
      ',...(project.id === 99 ? {due_tasks:{total:0,rows:[]},unassigned_count:1}:{} )' +
      ",kind:({admin:'manager',researcher:'bda',sales:'sales'})[user.role]})",
    loading: 'false',
  },
  Forecast: {
    summary: JSON.stringify({
      months: [],
      moved: { offers: 1, pushed: 0, won: 0, lost: 0 },
      monday: '2026-01-05',
      today: '2026-01-06',
      tz: 'UTC',
    }),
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
  GuidedDecision: { loadedProject: '3' },
  CompanyOverview: { loadedBase: "'/projects/3/leads/12'", loading: 'false' },
  RecordActivity: { tasksBase: "'/projects/3/leads/12'", incomingBase: "'/projects/3/leads/12'" },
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
      'BulkImport',
      'LeadStatus',
      'VideoSettings',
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
        'const data = projectId === 99 ? {next:null,also:[],source:"rules"} : ' +
          JSON.stringify(reading) +
          ';',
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
const { ScorecardTodayLineView } = await import('../src/ScorecardView');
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
    outreach: h(Leads, { ...props, detailId: 12, detailTab: 'outreach' }),
    videos: h(Settings, {
      user,
      projects: [project],
      notify: noop,
      onCreateProject: noop,
      query: 'section=video',
    }),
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
          !capture && page === 'settings'
            ? h(Settings, {
                ...pages.settings.props,
                query: role === 'admin' ? 'section=workspace' : 'section=password',
              })
            : element,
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
      const doc = parseDocument(html);
      const byClass = (name: string) => {
        const node = DomUtils.findOne(
          (el) => el.attribs.class?.split(' ').includes(name),
          doc.children,
        );
        assert.ok(node, name);
        return node;
      };
      if (page === 'companies') {
        const row = byClass('company-main');
        const facts = byClass('company-fact-row');
        const headers = DomUtils.getElementsByTagName('th', doc);
        assert.equal(headers.length, role === 'sales' ? 6 : 7);
        assert.equal(
          DomUtils.getElementsByTagName('td', facts)[0].attribs.colspan,
          String(headers.length),
        );
        assert.match(
          DomUtils.textContent(headers[role === 'sales' ? 0 : 1]),
          /Company.*Industry \/ location/,
        );
        assert.match(DomUtils.textContent(row), /Workshop.*Repairs, Dubai.*81.*Alex.*Marine/s);
        assert.doesNotMatch(DomUtils.textContent(row), /workshop.example|Buyer|in stage/);
        const details = DomUtils.textContent(facts);
        for (const fact of [
          'workshop.example',
          'in stage',
          'Qualified',
          'Buyer',
          'Service fit',
          'UAE',
        ])
          assert.ok(details.includes(fact), details);
        assert.equal(byClass('brand-chip').attribs.title, 'Marine');
      }
      if (page === 'company') {
        const heading = DomUtils.getElementsByTagName('header', byClass('ui-record'))[0];
        assert.match(
          DomUtils.textContent(heading),
          /Workshop.*workshop.example.*Dubai, UAE.*Repairs.*Marine.*See why/s,
        );
        assert.doesNotMatch(
          DomUtils.getOuterHTML(heading),
          /Choose brand for|Open training|Run AI qualification|Why contact this/,
        );
        assert.equal(
          DomUtils.textContent(byClass('next-label')),
          'Next step, 2 left before first email',
        );
        assert.match(
          DomUtils.textContent(byClass('step-list')),
          /Qualified.*Owner.*Brand.*First email/s,
        );
        assert.equal(DomUtils.textContent(byClass('hide-guidance')), 'Hide');
        const fields = DomUtils.getElementsByTagName('dt', byClass('ui-record')).map((el) =>
          DomUtils.textContent(el),
        );
        assert.ok(fields.includes('Lane'));
        assert.ok(!fields.includes('Owner') && !fields.includes('Fit score'));
        if (role !== 'sales')
          assert.match(DomUtils.textContent(byClass('lead-status')), /Run AI qualification again/);
        assert.match(
          html,
          /class="ui-record".*class="ui-layout".*company-tab-bar.*<aside aria-label="Activity"/s,
        );
      }
      if (page === 'pipeline') {
        const header = DomUtils.getOuterHTML(byClass('ui-header'));
        assert.match(
          header,
          /pipeline-controls.*Filter by owner.*No activity for.*Sort companies.*Kanban.*Table.*Full screen/s,
        );
        assert.doesNotMatch(header, /pipeline:kanban/);
        assert.match(
          html,
          /ui-board.*What moved since Monday.*data-page-help="pipeline:kanban".*Forecast/s,
        );
      }
      if (page === 'outreach') {
        assert.match(
          html,
          /company-outreach.*aria-label="Company video".*section-title.*Help for Company video.*Edit script/s,
        );
        assert.equal(html.includes('aria-label="Intro videos"'), role !== 'sales');
      }
      if (page === 'videos') {
        assert.equal(html.includes('class="video-settings"'), role === 'admin');
        if (role === 'admin')
          assert.match(html, /Sender details.*Video rules.*Video hosts.*Save video settings/s);
      }
      if (page === 'calls') {
        assert.match(html, /Call now.*Workshop.*Start the call/s);
        assert.equal(
          DomUtils.getElementsByTagName('input', byClass('calls-dates')).filter(
            (el) => el.attribs.type === 'date',
          ).length,
          2,
        );
      }
      if (page === 'settings') {
        assert.match(html, /All settings/);
        assert.match(html, /settings-browser/);
        const overview = render(pages.settings);
        assert.doesNotMatch(
          overview,
          /settings-browser|settings-nav|settings-workspace|current_password/,
        );
        const cards = overview.match(/class="settings-groups".*?<\/nav>/s)?.[0] ?? '';
        if (role === 'admin') {
          assert.equal(cards.match(/<a /g)?.length, 8);
          assert.match(cards, /AI workers/);
          assert.match(cards, /Bulk import/);
          assert.match(cards, /Company videos/);
        } else assert.doesNotMatch(cards, /AI workers|Bulk import|Company videos/);
        for (const anchor of DomUtils.getElementsByTagName('a', byClass('settings-links')))
          assert.ok(cards.includes(DomUtils.textContent(anchor)), DomUtils.textContent(anchor));
      }
    });
  }
}
if (capture)
  test.after(() => {
    if (Object.keys(original).length === 24)
      writeFileSync(inventory, JSON.stringify(original, null, 2) + '\n');
  });

if (!capture) {
  const manager: User = { id: 1, name: 'Alex', username: 'alex', role: 'admin' };
  test('Today falls back to an actionable unassigned count and a reason', () => {
    const html = render(
      h(Today, {
        project: { ...project, id: 99 },
        user: manager,
        refresh: 1,
        notify: noop,
        onChange: noop,
      }),
    );
    assert.match(
      html,
      /Start here.*Give 1 company an owner.*1 company has nobody looking after it\..*Open Companies/s,
    );
  });
  test('An unknown reply rate is omitted and zero is a real rate', () => {
    const week = (reply_rate: number | null) =>
      render(
        h(ScorecardTodayLineView, {
          projectId: 3,
          week: {
            total: { contacts: 0, positive: 1, replied: 0, calls_booked: 0, reply_rate },
          } as import('../shared/scorecard').ScorecardWeek,
        }),
      );
    assert.match(week(null), />1 positive reply</);
    assert.doesNotMatch(week(null), /– replies|Â|â€|%/);
    assert.match(week(0), /0(?:\.0)?% replies/);
  });
  test('Title, breadcrumb, phone and help styles keep controls together', () => {
    const css = readFileSync('src/CalmLayout.css', 'utf8');
    assert.match(css, /\.ui-header \.ui-title\s*\{[^}]*flex: 1 0 max-content/);
    assert.match(css, /\.topbar \.breadcrumb > strong\s*\{[^}]*flex: none/);
    assert.match(css, /\.today-page > \.ui-header\s*\{[^}]*margin-bottom: var\(--page-space\)/);
    assert.match(css, /\.today-page \.festive-scene\s*\{[^}]*bottom: 50%/);
    assert.match(css, /\.next-label\s*\{[^}]*white-space: normal/);
    assert.match(css, /\.pipeline-page \.pipeline-controls\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(css, /\.calls-dates input\[type='date'\]\s*\{[^}]*grid-row: 2/);
    assert.match(css, /\.ui-action-tip\s*\{[^}]*flex-wrap: nowrap/);
    assert.match(css, /\.ui-info-tip-btn:not\(:hover, :focus,/);
    assert.match(css, /\.brand-name\s*\{[^}]*text-overflow: ellipsis/);
  });
  test('The light next-step label meets 4.5:1 on each light card surface', () => {
    const css = readFileSync('src/CalmLayout.css', 'utf8');
    const light = readFileSync('src/index.css', 'utf8')
      .split("[data-theme='dark']")[0]
      .split('[data-theme="dark"] {')[0];
    const panels = Array.from(light.matchAll(/--panel:\s*#([a-f0-9]{6})/gi), (m) => m[1]);
    const ink = css.match(/--attention:\s*#([a-f0-9]{6})/i)?.[1];
    assert.ok(ink && panels.length);
    assert.match(css, /\.next-label\s*\{[^}]*color: var\(--attention\)/);
    const luminance = (hex: string) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, w, i) => {
        const c = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
        return sum + w * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
    for (const panel of panels)
      assert.ok((luminance(panel) + 0.05) / (luminance(ink) + 0.05) >= 4.5, panel);
  });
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
    const noTraining = render(
      h(LeadHeader, {
        ...props,
        lead: checked,
        ready: false,
        onQualify: noop,
        next: flowGuide(flowInputFromLead(checked, brands), manager),
        brief: 'Why contact this company now?',
      }),
    );
    assert.match(
      noTraining,
      /First email.*Stage history.*Open training.*Why contact this company now/s,
    );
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
    assert.match(
      render(h(Settings, props)),
      /settings-groups.*setup-reminders.*Mailbox.*Team.*Open setup guide/s,
    );
    const direct = render(h(Settings, { ...props, query: 'section=brands' }));
    assert.match(direct, /href="#settings\?section=brands" aria-current="page"/);
    assert.doesNotMatch(direct, /settings-groups/);
  });
}
