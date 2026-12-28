import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GuideContext } from '../src/GuideContext';
import { renderGuideMarkdown } from '../server/guides';
import { inquiryGroupKeys } from '../shared/inbound-escalation';
import { pageHelp, type PageHelpEntry, type PageHelpId } from '../shared/page-help';
import { pageTitles, visibleNavGroups, type View } from '../shared/project-nav';
import { roles, type Role } from '../shared/roles';
import { SALES_TABS } from '../shared/sales';
import type { Project, User } from '../shared/types';
import type { MailboxPublic } from '../shared/mailbox';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { PageHelp } = await import('../src/ui/PageHelp');
const { MailboxPausedNotice } = await import('../src/MailboxesSettings');
const { AppearanceSettings } = await import('../src/AppearanceSettings');
const { ProjectBadge, ProjectChip, ProjectColours } = await import('../src/ProjectBadge');
const { default: Leads } = await import('../src/Leads');
const { default: Pipeline } = await import('../src/Pipeline');
const { default: SalesLeads } = await import('../src/SalesLeads');
const { MyTasks } = await import('../src/MyTasks');
const { AssignRules } = await import('../src/AssignRules');
const { InquiriesInbox } = await import('../src/InquiriesInbox');
const { CheckOutcomes } = await import('../src/CheckOutcomes');
hooks.deregister();

const project = {
  id: 12,
  name: 'Demo project',
  active_version: 1,
  revision: 1,
  trained_revision: 1,
} as Project;
const adminUser: User = { id: 1, name: 'Alex', username: 'alex', role: 'admin' };
const noop = () => {};

test('Both mailbox pages explain cooldown and show the reason, controls and reduced restart cap', () => {
  for (const id of ['mailbox', 'settings:mailboxes'] as const) {
    assert.match(pageHelp[id].how.join(' '), /Resume now.*Keep paused/);
  }
  const detail = '3 of the last 12 emails bounced';
  const notice = (state: Partial<MailboxPublic>) =>
    renderToStaticMarkup(
      h(MailboxPausedNotice, {
        mailbox: state as MailboxPublic,
        busy: false,
        onResume: noop,
        onKeepPaused: noop,
      }),
    );
  const cooling = notice({
    paused: { at: '2026-12-13T10:00:00Z', reason: 'BOUNCE_RECENT', detail },
    cooldown_until: '2026-12-15T10:00:00Z',
  });
  assert.match(cooling, /Cooling down until/);
  assert.ok(cooling.includes(detail));
  assert.match(cooling, /Resume now/);
  assert.match(cooling, /Keep paused/);
  const restarting = notice({ restart: { percent: 25, detail }, effective_cap: 6 });
  assert.match(restarting, /Restarting at 25% \(6 a day\)/);
  assert.ok(restarting.includes(detail));
  assert.doesNotMatch(restarting, /Resume now|Keep paused/);
});

function walkSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkSourceFiles(full));
    else if (full.endsWith('.tsx') || full.endsWith('.ts')) files.push(full);
  }
  return files;
}

test('every main nav, project nav, and key sub-nav route has a page-help entry', () => {
  // Every View defined in shared/project-nav.ts
  for (const view of Object.keys(pageTitles) as View[]) {
    assert.ok(view in pageHelp, `Missing pageHelp entry for view "${view}"`);
  }

  // Every nav item visible to any role
  for (const role of roles) {
    for (const group of visibleNavGroups(role)) {
      for (const item of group.items) {
        assert.ok(
          item.id in pageHelp,
          `Missing pageHelp entry for ${role} nav item "${item.id}"`,
        );
      }
    }
  }

  // Sub-nav & tab routes across the app
  const requiredSubRoutes: PageHelpId[] = [
    'pipeline:kanban',
    'pipeline:table',
    'funnels:sequences',
    'funnels:templates',
    'funnels:snippets',
    'funnels:outbox',
    'funnels:reports',
    'inbox:waiting',
    'inbox:interested',
    'inbox:all',
    ...SALES_TABS.map(([step]) => `sales:${step}` as PageHelpId),
    'company',
    'company:profile',
    'company:outreach',
    'company:outreach:email',
    'company:outreach:sequences',
    'company:outreach:calls',
    'company:qualification',
    'company:activity',
    ...inquiryGroupKeys.map((group) => `inquiries:${group}` as PageHelpId),
    'check-outcomes:score_band',
    'check-outcomes:training_version',
    'check-outcomes:service',
    'check-outcomes:source',
    'check-outcomes:month',
    'assistant',
    'extension-capture',
    'extension-capture:signal',
    'extension-capture:dna',
    'extension-capture:lead',
    'extension-capture:contact',
    'settings:account',
    'settings:team',
    'settings:workspace',
    'settings:appearance',
    'settings:guide-book',
    'settings:mailboxes',
    'settings:ai',
    'settings:assistant',
    'settings:assistant-quality',
    'settings:flow-usage',
    'settings:ai-service-log',
    'settings:audit',
    'settings:brands',
    'settings:lists',
    'settings:dna',
    'settings:outreach',
    'settings:discovery',
    'settings:alerts',
    'settings:system-email',
    'settings:integrations',
  ];

  for (const id of requiredSubRoutes) {
    assert.ok(id in pageHelp, `Missing pageHelp entry for sub-route "${id}"`);
  }
});

test('every page-help entry has plain-English what/how text and no stray jargon', () => {
  const jargonRe = /\b(funnel|funnels|jev|tavily|apollo|sqlite)\b/i;

  for (const [id, entry] of Object.entries(pageHelp) as Array<[PageHelpId, PageHelpEntry]>) {
    assert.ok(entry.title.trim().length > 0, `${id}: title must be non-empty`);
    assert.ok(entry.short.trim().length >= 12, `${id}: short description is too brief`);
    assert.ok(entry.what.trim().length >= 25, `${id}: "what" prose must be descriptive`);
    assert.ok(
      entry.how.length >= 3 && entry.how.length <= 6,
      `${id}: "how" should have 3–6 steps (got ${entry.how.length})`,
    );
    for (const step of entry.how) {
      assert.ok(step.trim().length >= 10, `${id}: step "${step}" is too brief`);
    }

    const proseFields = [
      entry.title,
      entry.short,
      entry.what,
      ...entry.how,
      ...(entry.roles ? Object.values(entry.roles) : []),
    ];

    for (const text of proseFields) {
      assert.doesNotMatch(
        text,
        jargonRe,
        `${id}: user-facing help text must not contain internal jargon ("${text}")`,
      );

      // Screens show "companies", never "leads" — only allow the exact screen name "Sales leads"
      // on Sales pages/sub-pages.
      const withoutSalesScreenName =
        id === 'sales' || id.startsWith('sales:') ? text.replace(/\bSales leads\b/g, '') : text;
      assert.doesNotMatch(
        withoutSalesScreenName,
        /\bleads?\b/i,
        `${id}: use "companies" instead of "lead/leads" ("${text}")`,
      );
    }
  }
});

test('every page-help link reaches a rendered Team Guide Book heading', () => {
  const md = fs.readFileSync(path.join(repoRoot, 'docs/guides/imt-guide-book.md'), 'utf8');
  const html = renderGuideMarkdown(md, 'book');
  const targets = new Set(
    Array.from(html.matchAll(/<h[1-6] id="([^"]+)">/g), (match) => `/api/guides/book#${match[1]}`),
  );
  for (const [id, { guide }] of Object.entries(pageHelp)) {
    if (!guide) continue;
    assert.ok(guide.label.trim(), `${id}: guide label must be non-empty`);
    assert.ok(targets.has(guide.href), `${id}: missing guide heading for ${guide.href}`);
  }
});

test('expanded PageHelp follows the guide mode supplied by the server', () => {
  const render = (mode: 'reader' | 'sandbox' | 'off') =>
    renderToStaticMarkup(
      h(GuideContext.Provider, { value: { mode, setEnabled: noop } },
        h(PageHelp, { id: 'today', defaultOpen: true })),
    );
  for (const mode of ['reader', 'sandbox'] as const) {
    const html = render(mode);
    assert.match(html, /Team Guide Book/);
    assert.ok(html.includes('href="/api/guides/book#your-daily-routine"'));
    assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  }
  assert.doesNotMatch(render('off'), /Team Guide Book|\/api\/guides|ui-page-help-guide/);
});

test('every static PageHelp id and PageHeader helpId used in src/ exists in shared/page-help.ts', () => {
  const re = /(?:<PageHelp\b[^>]*?\bid=|\bhelpId=)(?:\s*'([^']+)'|\s*"([^"]+)")/g;
  let checked = 0;
  for (const file of walkSourceFiles(path.join(repoRoot, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const match of src.matchAll(re)) {
      const id = match[1] || match[2];
      checked++;
      assert.ok(id in pageHelp, `${path.relative(repoRoot, file)} references unknown pageHelp id "${id}"`);
    }
  }
  assert.ok(checked >= 35, `Expected at least 35 static PageHelp references, found ${checked}`);
});

test('PageHelp renders collapsed by default with accessible disclosure button', () => {
  const html = renderToStaticMarkup(h(PageHelp, { id: 'leads', role: 'admin' }));
  assert.match(html, /data-page-help="leads"/);
  assert.match(html, /<button[^>]*type="button"[^>]*aria-expanded="false"/);
  assert.match(html, /aria-controls="[^"]+"/);
  assert.match(html, /How this page works/);
  assert.match(html, /hidden=""/);
  assert.doesNotMatch(html, /What it does/);
  assert.doesNotMatch(html, /How to use it/);
});

test('PageHelp role notes render only for the active role', () => {
  const rolesToCheck: Role[] = ['admin', 'researcher', 'sales'];
  const leadsRoles = pageHelp.leads.roles!;
  assert.ok(leadsRoles.admin && leadsRoles.researcher && leadsRoles.sales);

  for (const role of rolesToCheck) {
    const html = renderToStaticMarkup(h(PageHelp, { id: 'leads', role, defaultOpen: true }));
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, /What it does/);
    assert.match(html, /How to use it/);
    assert.match(html, new RegExp(`data-role-note="${role}"`));
    assert.ok(html.includes(leadsRoles[role]!), `Expected ${role} note to render`);

    for (const other of rolesToCheck) {
      if (other === role) continue;
      assert.doesNotMatch(html, new RegExp(`data-role-note="${other}"`));
      assert.ok(
        !html.includes(leadsRoles[other]!),
        `Role ${role} should not see ${other} role note`,
      );
    }
  }
});

test('Appearance keeps browser preferences available and limits company themes to Managers', () => {
  const render = (role: Role, readOnly = false) =>
    renderToStaticMarkup(h(AppearanceSettings, { role, readOnly, notify: noop }));
  const manager = render('admin');
  assert.match(manager, /Company theme/);
  assert.equal(manager.match(/class="appearance-preview"/g)?.length, 6);
  assert.match(manager, /aria-pressed="true"[^>]*><span class="appearance-preview"/);
  for (const html of [render('sales'), render('researcher'), render('admin', true)]) {
    assert.doesNotMatch(html, /Company theme|settings\.company_theme/);
    assert.match(html, /Match my computer/);
    assert.match(html, /Compact/);
    assert.match(html, /data-page-help="settings:appearance"/);
    assert.match(html, /How this page works/);
    assert.match(html, /aria-expanded="false"/);
  }
});

test('project badges and chips use the project colour, logo version and theme fallback', () => {
  const branded = { ...project, brand_colour: '#123456', logo_version: 'v 2', has_logo: false };
  const initials = renderToStaticMarkup(h(ProjectBadge, { project: branded }));
  assert.match(initials, /background-color:#123456/);
  assert.match(initials, />DP<\/span>/);
  const logo = renderToStaticMarkup(h(ProjectBadge, { project: { ...branded, has_logo: true } }));
  assert.match(logo, /<img [^>]*src="\/api\/projects\/12\/logo\?v=v%202"/);
  assert.doesNotMatch(renderToStaticMarkup(h(ProjectBadge, { project })), /style=/);
  const chips = renderToStaticMarkup(
    h(ProjectColours.Provider, { value: new Map([[12, branded.brand_colour]]) },
      h(ProjectChip, { id: 12, name: 'A' }),
      h(ProjectChip, { id: 99, name: 'B' }),
    ),
  );
  assert.match(chips, /--chip-colour:#123456">A/);
  assert.match(chips, /--chip-colour:var\(--action\)">B/);
});

test('representative pages render PageHelp collapsed by default', () => {
  const samples: Array<{ name: string; expectedId: PageHelpId; html: string }> = [
    {
      name: 'Companies',
      expectedId: 'leads',
      html: renderToStaticMarkup(
        h(Leads, {
          project,
          user: adminUser,
          notify: noop,
          onChange: noop,
          onTraining: noop,
          queue: false,
          detailId: null,
          detailTab: 'profile',
          refresh: 1,
        }),
      ),
    },
    {
      name: 'Pipeline',
      expectedId: 'pipeline',
      html: renderToStaticMarkup(
        h(Pipeline, {
          project,
          user: adminUser,
          refresh: 1,
        }),
      ),
    },
    {
      name: 'Sales leads',
      expectedId: 'sales',
      html: renderToStaticMarkup(
        h(SalesLeads, {
          project,
          user: adminUser,
          refresh: 1,
          onChange: noop,
          notify: noop,
        }),
      ),
    },
    {
      name: 'My tasks',
      expectedId: 'tasks',
      html: renderToStaticMarkup(
        h(MyTasks, {
          project,
          readOnly: false,
          isManager: true,
          currentUserId: adminUser.id,
          refresh: 1,
        }),
      ),
    },
    {
      name: 'Assignment rules',
      expectedId: 'assign-rules',
      html: renderToStaticMarkup(
        h(AssignRules, {
          projectId: project.id,
        }),
      ),
    },
    {
      name: 'Inquiries',
      expectedId: 'inquiries',
      html: renderToStaticMarkup(
        h(InquiriesInbox, {
          projectId: project.id,
          user: adminUser,
        }),
      ),
    },
    {
      name: 'Do our checks find good customers?',
      expectedId: 'check-outcomes',
      html: renderToStaticMarkup(
        h(CheckOutcomes, {
          projectId: project.id,
        }),
      ),
    },
  ];

  for (const sample of samples) {
    assert.match(
      sample.html,
      new RegExp(`data-page-help="${sample.expectedId}"`),
      `${sample.name} should render PageHelp for "${sample.expectedId}"`,
    );
    assert.match(
      sample.html,
      /How this page works/,
      `${sample.name} should include the "How this page works" disclosure`,
    );
    assert.match(
      sample.html,
      /aria-expanded="false"/,
      `${sample.name} PageHelp should start collapsed`,
    );
  }

  // Sales leads also renders the active sub-tab PageHelp collapsed below the tab bar.
  const salesSample = samples.find((s) => s.expectedId === 'sales')!;
  assert.match(salesSample.html, /data-page-help="sales:new"/);
});
