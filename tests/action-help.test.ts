import { DomUtils, parseDocument } from 'htmlparser2';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { actionHelp, getActionHelp, type ActionHelpId } from '../shared/action-help';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { ActionWithTip, InfoTip } = await import('../src/ui/InfoTip');
const { default: Today } = await import('../src/Today');
const { default: Leads } = await import('../src/Leads');
const { default: SalesLeads } = await import('../src/SalesLeads');
const { default: Pipeline } = await import('../src/Pipeline');
const { CompanyCheck, CompanyCheckNotice } = await import('../src/CompanyCheck');
hooks.deregister();

test('the sending reminder appears only for Qualified companies without a current company check', () => {
  const render = (stage: 'NEW' | 'QUALIFIED', checked: boolean) =>
    renderToStaticMarkup(h(CompanyCheckNotice, {
      lead: { stage, company_check: { checked } } as import('../shared/types').Lead,
      onOpen: () => {},
    }));
  assert.match(render('QUALIFIED', false), /Check the company before sending/);
  assert.equal(render('QUALIFIED', true), '');
  assert.equal(render('NEW', false), '');
});

test('company check shows a collapsed date or reason and limits evidence and actions by contact access', () => {
  const render = (writable: boolean, locked: boolean, checked: boolean) =>
    renderToStaticMarkup(h(CompanyCheck, {
      base: '/projects/1/leads/1',
      refresh: () => {},
      writable,
      lead: {
        name: 'Example Workshop',
        country: 'France',
        website: 'https://workshop.example',
        contact_locked: locked,
        company_check: {
          checked,
          reason: checked ? '' : 'No company check yet.',
          checked_at: checked ? '2026-12-20T00:00:00Z' : null,
          checked_by: 'Manager',
          method: 'person',
          recipients: ['desk@workshop.example'],
          readings: [{
            model: 'Reader', site_v: 'own', site_quote: 'Example Workshop',
            country_v: 'yes', country_quote: 'Our office in France', why: 'Reader explanation',
          }],
          evidence: [
            { field: 'website', url: 'https://workshop.example', quote: 'Private quote', date: '2026-12-20' },
          ],
          dna_run_id: 11,
        },
      } as import('../shared/types').Lead,
    }));
  const manager = render(true, false, true);
  assert.match(manager, /<summary>Checked on /);
  assert.doesNotMatch(manager, /<details[^>]* open/);
  assert.match(manager, /Record company check/);
  assert.match(manager, /I checked the latest DNA/);
  assert.match(manager, /Private quote/);
  assert.match(manager, /Reader explanation/);
  assert.match(manager, /desk@workshop/);
  assert.match(render(true, false, false), /Not checked: No company check yet/);
  assert.doesNotMatch(render(false, false, true), /<form/);
  assert.doesNotMatch(render(false, true, true), /<form|Private quote|desk@workshop|Reader explanation/);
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

function collectUsedActionIds(): { used: Set<string>; callSites: number } {
  const used = new Set<string>();
  let callSites = 0;

  const propRe =
    /(?:<(?:ActionWithTip|InfoTip)\b[^>]*?\bid=|<(?:MenuItem|Menu)\b[^>]*?\btip=|\bnewTip=)(?:\s*'([^']+)'|\s*"([^"]+)"|\s*\{([^}]+)\})/gs;
  const varRe = /\b(?:tipId|actionTip)\s*(?::\s*ActionHelpId)?\s*=\s*([^;\n]+)/g;
  const objPropRe = /\b(?:tip|tipId|actionTip)\s*:\s*['"]([a-z0-9_]+\.[a-z0-9_]+)['"]/g;
  const actionIdLiteralRe = /['"]([a-z0-9_]+\.[a-z0-9_]+)['"]/g;

  for (const file of walkSourceFiles(path.join(repoRoot, 'src'))) {
    const src = fs.readFileSync(file, 'utf8');

    for (const match of src.matchAll(/\bgetActionHelp\(['"]([a-z0-9_]+\.[a-z0-9_]+)['"]\)/g)) {
      callSites++;
      used.add(match[1]);
    }

    for (const match of src.matchAll(propRe)) {
      callSites++;
      if (match[1] || match[2]) {
        used.add(match[1] || match[2]);
      } else if (match[3]) {
        for (const lit of match[3].matchAll(actionIdLiteralRe)) {
          used.add(lit[1]);
        }
      }
    }

    for (const match of src.matchAll(varRe)) {
      for (const lit of match[1].matchAll(actionIdLiteralRe)) {
        used.add(lit[1]);
      }
    }

    for (const match of src.matchAll(objPropRe)) {
      callSites++;
      used.add(match[1]);
    }
  }

  return { used, callSites };
}

test('every action id used in src/ exists in shared/action-help.ts and every registry id is used', () => {
  const defined = new Set(Object.keys(actionHelp));
  const { used, callSites } = collectUsedActionIds();

  const unknown = [...used].filter((id) => !defined.has(id)).sort();
  const unused = [...defined].filter((id) => !used.has(id)).sort();

  assert.deepEqual(
    unknown,
    [],
    `Found unknown action help ids used in src/: ${unknown.join(', ')}`,
  );
  assert.deepEqual(
    unused,
    [],
    `Found unused action help ids in shared/action-help.ts: ${unused.join(', ')}`,
  );
  assert.ok(
    defined.size >= 250,
    `Expected comprehensive action coverage, found ${defined.size} ids`,
  );
  assert.ok(callSites >= 400, `Expected at least 400 action tip call sites, found ${callSites}`);
});

test('every action help entry is plain English without internal jargon or stray lead wording', () => {
  const jargonRe = /\b(funnel|funnels|jev|tavily|apollo|sqlite)\b/i;

  for (const [id, text] of Object.entries(actionHelp) as Array<[ActionHelpId, string]>) {
    assert.ok(text.trim().length >= 15, `${id}: explanation is too brief ("${text}")`);
    assert.equal(getActionHelp(id), text);
    assert.doesNotMatch(text, jargonRe, `${id}: contains internal jargon ("${text}")`);

    const withoutSalesScreenName = text.replace(/\bSales leads\b/g, '');
    assert.doesNotMatch(
      withoutSalesScreenName,
      /\bleads?\b/i,
      `${id}: use "companies" instead of "lead/leads" ("${text}")`,
    );
  }
});

test('InfoTip renders a real button closed by default and accessible tooltip when open', () => {
  const closed = renderToStaticMarkup(h(InfoTip, { id: 'companies.add_upload' }));
  assert.match(closed, /<button[^>]*type="button"/);
  assert.match(closed, /data-readonly-allow="1"/);
  assert.match(closed, /data-action-help="companies\.add_upload"/);
  assert.match(closed, /aria-expanded="false"/);
  assert.doesNotMatch(closed, /role="tooltip"/);

  const opened = renderToStaticMarkup(
    h(InfoTip, { id: 'companies.add_upload', defaultOpen: true }),
  );
  assert.match(opened, /aria-expanded="true"/);
  const described = opened.match(/aria-describedby="([^"]+)"/);
  assert.ok(described, 'Opened InfoTip must link button to tooltip via aria-describedby');
  assert.match(
    opened,
    new RegExp(
      `<span[^>]*id="${described[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*role="tooltip"`,
    ),
  );
  assert.ok(opened.includes(actionHelp['companies.add_upload']));
});

test('ActionWithTip places InfoTip as a sibling outside a disabled action button without losing its title', () => {
  const html = renderToStaticMarkup(
    h(ActionWithTip, {
      id: 'company.qualify',
      children: h(
        'button',
        { type: 'button', disabled: true, title: 'Read-only preview' },
        'Run AI qualification',
      ),
    }),
  );

  // Disabled button keeps its disabled attribute and disabled-reason title
  assert.match(
    html,
    /<button[^>]*disabled=""[^>]*title="Read-only preview"[^>]*>Run AI qualification<\/button>/,
  );
  // InfoTip is rendered as a sibling button right after the action button (never nested inside it)
  assert.match(
    html,
    /<\/button><button[^>]*type="button"[^>]*class="ui-info-tip-btn"[^>]*data-readonly-allow="1"/,
  );
});

test('main screens explain visible actions and menu triggers', () => {
  const project = { id: 1, name: 'Demo' } as import('../shared/types').Project;
  const user = { id: 1, name: 'Alex', username: 'alex', role: 'admin' as const };
  const noop = () => {};
  const props = { project, user, notify: noop, onChange: noop, refresh: 1 };
  const list = { ...props, detailId: null, detailTab: 'profile' as const, onTraining: noop };
  // The Today manager menu mounts only after the request completes.
  assert.match(
    fs.readFileSync(path.join(repoRoot, 'src/Today.tsx'), 'utf8'),
    /<Menu\s+tip="companies.add_menu"\s+label="Add companies"/,
  );
  const screens = [
    ['Today', h(Today, props), []],
    [
      'Companies',
      h(Leads, { ...list, queue: false }),
      ['companies.add_menu', 'companies.export_menu', 'companies.archive_menu', 'views.actions'],
    ],
    ['Review', h(Leads, { ...list, queue: true }), ['companies.add_menu', 'companies.export_menu']],
    ['Pipeline', h(Pipeline, props), ['views.actions']],
    ['Sales', h(SalesLeads, { ...props, user: { ...user, role: 'sales' } }), ['views.actions']],
  ] as const;
  const missing: string[] = [];
  for (const [name, screen, expected] of screens) {
    const root = parseDocument(renderToStaticMarkup(screen));
    const buttons = DomUtils.getElementsByTagName('button', root);
    for (const id of expected) {
      const info = buttons.find((b) => b.attribs['data-action-help'] === id);
      assert.equal(
        info && DomUtils.prevElementSibling(info)?.name,
        'button',
        name + ' needs ' + id,
      );
    }
    for (const button of buttons) {
      const label = DomUtils.textContent(button).trim();
      const attrs = button.attribs;
      if (!label || /^(Cancel|Close)$/.test(label) || attrs.role === 'tab') continue;
      if (
        /(^| )(ui-page-help-toggle|lead-count|lead-chip|lead-pager-step)( |$)/.test(
          attrs.class ?? '',
        )
      )
        continue;
      if (
        attrs['data-hover-tip'] ||
        DomUtils.nextElementSibling(button)?.attribs['data-action-help']
      )
        continue;
      missing.push(name + ' / ' + label + ' (' + attrs.class + ')');
    }
  }
  assert.deepEqual(missing, []);
});
