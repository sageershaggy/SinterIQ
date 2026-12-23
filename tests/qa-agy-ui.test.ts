import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import type { Lead, Project, User } from '../shared/types';
import type { ViewAsContextValue } from '../src/ViewAs';

const source = (file: string) =>
  readFileSync(new URL('../src/' + file + '.tsx', import.meta.url), 'utf8');

const hooks = registerHooks({
  load(url, ctx, next) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, ctx);
  },
});

const { Drawer } = await import('../src/ui/Drawer');
const { DnaSourcesDrawer } = await import('../src/CompanyDna');
const { RevenueDealsDrawerView } = await import('../src/ScorecardView');
const { CommandPalette } = await import('../src/CommandPalette');
const { AccountMenu } = await import('../src/AccountMenu');
const { RichEmailEditor } = await import('../src/RichEmailEditor');
const { RecordActivity } = await import('../src/RecordActivity');
const { LeadStatus } = await import('../src/LeadStatus');
const { formatHistoryValue, historyFieldLabels } = await import('../src/Opportunities');
const { CampaignPicker } = await import('../src/CampaignPicker');
const { LaneChannelChips } = await import('../src/LaneChannelChips');
const { AssignRules } = await import('../src/AssignRules');
const { ViewAsContext } = await import('../src/ViewAs');
const { Login } = await import('../src/Login');
hooks.deregister();

const noop = () => {};

function viewAsValue(role: User['role'], readOnly: boolean): ViewAsContextValue {
  return {
    realUser: { id: 1, name: 'Maya', username: 'maya', role: 'admin' } as User,
    effectiveUser: { id: role === 'admin' ? 1 : 2, name: 'User', username: 'user', role } as User,
    viewAs: readOnly ? { id: 2, name: 'User', role, project_ids: [1] } : null,
    readOnly,
    readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    people: [],
    switching: false,
    startViewAs: async () => {},
    endViewAs: async () => {},
  };
}

test('Finding 14: Drawer, DnaSourcesDrawer, RevenueDealsDrawerView and CommandPalette expose accessible dialog/combobox structure', () => {
  const drawerHtml = render(
    h(Drawer, { ariaLabel: 'Details drawer', onClose: noop, children: h('p', null, 'Body') }),
  );
  assert.match(drawerHtml, /<dialog[^>]+aria-modal="true"/);
  assert.match(drawerHtml, /aria-label="Details drawer"/);

  const dnaDrawer = render(
    h(DnaSourcesDrawer, {
      sources: [],
      loading: false,
      error: '',
      onClose: noop,
    }),
  );
  assert.match(dnaDrawer, /<dialog[^>]+aria-modal="true"/);
  assert.match(dnaDrawer, /aria-labelledby=/);

  const revDrawer = render(
    h(RevenueDealsDrawerView, {
      projectId: 1,
      title: 'Won deals',
      from: '2026-12-01',
      to: '2026-12-31',
      tz: 'UTC',
      loading: false,
      error: '',
      data: null,
      onClose: noop,
    }),
  );
  assert.match(revDrawer, /<dialog[^>]+aria-modal="true"/);
  assert.match(revDrawer, /aria-label="Won deals"/);

  const project = { id: 1, name: 'Alpha' } as Project;
  const palette = render(
    h(CommandPalette, {
      open: true,
      role: 'admin',
      projects: [project],
      activeProject: project,
      onClose: noop,
      onNavigate: noop,
      onSwitchProject: noop,
      onOpenLead: noop,
    }),
  );
  assert.match(palette, /role="combobox"/);
  assert.match(palette, /aria-expanded="true"/);
  assert.match(palette, /aria-controls=/);
  assert.match(palette, /aria-activedescendant=/);
  assert.match(palette, /role="group"/);

  const paletteSrc = source('CommandPalette');
  assert.match(paletteSrc, /trapFocus\(/);
  assert.match(paletteSrc, /document\.activeElement === inputRef\.current/);
  assert.match(paletteSrc, /event\.stopPropagation\(\)/);
});

test('Finding 15: AccountMenu theme controls use menuitemradio and CompanyWhatsApp uses a keyboard button', () => {
  const accountSrc = source('AccountMenu');
  assert.match(accountSrc, /role="menuitemradio"/);
  assert.match(accountSrc, /aria-checked=\{themePref === option\.value\}/);
  assert.match(accountSrc, /\[role="menuitemradio"\]:not\(:disabled\)/);

  const menuBtn = render(
    h(AccountMenu, {
      user: { id: 1, name: 'Maya Patel', username: 'maya', role: 'admin' } as User,
      active: false,
      onSettings: noop,
      onLogout: noop,
    }),
  );
  assert.match(menuBtn, /aria-haspopup="menu"/);

  const waSrc = source('CompanyWhatsApp');
  assert.match(waSrc, /className="whatsapp-number-main"/);
  assert.match(waSrc, /aria-pressed=\{idx === selectedIndex\}/);
  assert.doesNotMatch(waSrc, /<li[^>]*onClick=/);
});

test('Finding 16: previously unlabeled inputs and progressbar carry explicit aria-label', () => {
  assert.match(source('AssignRules'), /aria-label="Company to test assignment rules"/);
  const brandSrc = source('BrandSettings');
  assert.match(brandSrc, /aria-label=\{`Tone rule \$\{rIdx \+ 1\}`\}/);
  assert.match(brandSrc, /aria-label=\{`Approved claim \$\{pIdx \+ 1\}`\}/);
  assert.match(brandSrc, /aria-label=\{`Proof point \$\{pIdx \+ 1\} source note`\}/);
  assert.match(brandSrc, /aria-label="Banned phrase to add"/);
  assert.match(source('Campaigns'), /aria-label="Search companies in this project"/);
  assert.match(source('HybridDiscoverySettings'), /aria-label="Tavily API key"/);
  assert.match(source('HybridDiscoverySettings'), /role="progressbar"[\s\S]{0,200}aria-label=/);
  assert.match(source('ImtListsSettings'), /aria-label="New lane name"/);
  assert.match(source('ImtListsSettings'), /aria-label="New channel name"/);
});

test('Finding 22: RichEmailEditor and write controls respect View as readOnly', () => {
  const editorHtml = render(
    h(RichEmailEditor, {
      value: '<p>Hello</p>',
      onChange: noop,
      projectId: 1,
      mergeFields: ['company_name'],
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    }),
  );
  assert.match(editorHtml, /contenteditable="false"/i);
  assert.match(editorHtml, /aria-readonly="true"/);
  const buttons = editorHtml.match(/<button\b[^>]*>/g) || [];
  assert.ok(buttons.length > 0);
  for (const btn of buttons) assert.match(btn, /disabled=""/);

  const roCtx = viewAsValue('researcher', true);
  const pickerReadOnly = render(
    h(
      ViewAsContext.Provider,
      { value: roCtx },
      h(CampaignPicker, {
        campaigns: [
          {
            id: 1,
            name: 'Follow-up',
            audience: 'Qualified',
            status: 'ACTIVE',
            fit_band: 'HIGH',
            stop_on_reply: true,
            blocked: '',
            steps: [
              {
                channel: 'email',
                subject: 'Hi',
                html: '<p>Hi</p>',
                delay_days: 0,
                send_time: '09:00',
                attachment_ids: [],
              },
            ],
          },
        ],
        suggested: { funnel_id: 1, reason: 'Matched' },
        selected: 1,
        score: 80,
        readOnly: true,
        onSelect: noop,
        onContinue: noop,
      }),
    ),
  );
  assert.match(pickerReadOnly, /<input[^>]+type="radio"[^>]*disabled=""/);

  const chipsReadOnly = render(
    h(
      ViewAsContext.Provider,
      { value: roCtx },
      h(LaneChannelChips, {
        base: '/projects/1/leads/4',
        lead: { id: 4, lane: 'Inbound', channel: 'LinkedIn' } as Lead,
        user: roCtx.effectiveUser,
        onSaved: noop,
      }),
    ),
  );
  assert.match(chipsReadOnly, /Inbound/);
  assert.doesNotMatch(chipsReadOnly, /<button/);

  const assignReadOnly = render(
    h(ViewAsContext.Provider, { value: roCtx }, h(AssignRules, { projectId: 1 })),
  );
  assert.match(assignReadOnly, /disabled=""[^>]*>.*Apply rules to unassigned/);

  // Settings hides password change form during View as
  assert.match(source('Settings'), /readOnly \? \([\s\S]{0,200}readOnlyTip/);
});

test('Finding 13 & 28: Sequences naming, DeleteProject counts, App.tsx audit labels and CODE copy fixes', () => {
  for (const file of ['Funnels', 'EmailComposer', 'CampaignPicker', 'ContactCampaigns', 'Mailbox']) {
    const src = source(file);
    assert.doesNotMatch(src, /Email funnels|New funnel/);
  }
  assert.match(source('DeleteProject'), /campaigns/);
  assert.match(source('DeleteProject'), /sequences/);
  assert.match(source('App'), /auditActionLabel/);
  assert.doesNotMatch(source('App'), /const activityLabels/);

  // Finding 28 CODE copy fixes
  assert.match(source('extensionCaptureForm'), /Send to IMT/);
  assert.doesNotMatch(source('AssistantSettings'), /read-only assistant chat/i);
  assert.match(source('Funnels'), /<VoiceWarnings\s+flags=/);
  // A formatted first email is counted too, so the page must not say otherwise.
  assert.doesNotMatch(source('Funnels'), /never the first email/i);
  assert.match(source('EmailComposer'), /<VoiceWarnings\s+flags=/);
  assert.match(source('Settings'), /email summary, calendar, Slack, and Chrome extension/);
});

test('Finding 29: RecordActivity hides Email tab for Sales, distinct tooltips, neutral Login copy, modal error', () => {
  const lead = { id: 4, name: 'Pinecrest', stage: 'REPLIED', status: 'QUALIFIED' } as Lead;
  const salesTimeline = render(
    h(
      ViewAsContext.Provider,
      { value: viewAsValue('sales', false) },
      h(RecordActivity, {
        lead,
        base: '/projects/1/leads/4',
        tasks: [],
        incoming: [],
        error: '',
        locked: false,
        onChanged: noop,
        onEmail: noop,
        onCall: noop,
      }),
    ),
  );
  assert.doesNotMatch(salesTimeline, />Email<\/button>/);
  assert.match(salesTimeline, />Call<\/button>/);

  const bdaTimeline = render(
    h(
      ViewAsContext.Provider,
      { value: viewAsValue('researcher', false) },
      h(RecordActivity, {
        lead,
        base: '/projects/1/leads/4',
        tasks: [],
        incoming: [],
        error: '',
        locked: false,
        onChanged: noop,
        onEmail: noop,
        onCall: noop,
      }),
    ),
  );
  assert.match(bdaTimeline, />Email<\/button>/);

  const archivedStatus = render(
    h(
      ViewAsContext.Provider,
      { value: viewAsValue('admin', false) },
      h(LeadStatus, {
        lead: { ...lead, stage: 'QUALIFIED' },
        base: '/projects/1/leads/4',
        userRole: 'admin',
        readOnly: true,
        disabledReason: 'This project is archived. Restore it first.',
        onSaved: noop,
      }),
    ),
  );
  assert.match(archivedStatus, /This project is archived\. Restore it first\./);
  assert.doesNotMatch(archivedStatus, /viewing as someone else/i);

  const archivedCompanyStatus = render(
    h(
      ViewAsContext.Provider,
      { value: viewAsValue('admin', false) },
      h(LeadStatus, {
        lead: { ...lead, stage: 'QUALIFIED', archived_at: '2026-12-01T00:00:00Z' },
        base: '/projects/1/leads/4',
        userRole: 'admin',
        readOnly: true,
        onSaved: noop,
      }),
    ),
  );
  assert.match(archivedCompanyStatus, /This company is archived\. Unarchive it first\./);
  assert.doesNotMatch(archivedCompanyStatus, /viewing as someone else/i);
  assert.match(source('LeadStatus'), /Only a Manager can reopen a Not a fit company\./);
  assert.match(source('LeadInsight'), /This project is archived\. Restore it first\./);

  assert.match(source('Login'), /If that email address is eligible, a link is on its way\./);
  assert.doesNotMatch(source('Login'), /If that address can sign up/);
  assert.match(source('DealFields'), /status === 409/);
  assert.match(source('CompanyOutreach'), /pauseError && <Alert/);
  assert.match(render(h(Login, { onLogin: noop })), /Sign in/);
});

test('Finding 30: UI display dictionaries replace raw enums, zengineering.in and vendor jargon', () => {
  assert.equal(historyFieldLabels.expected_close_date, 'Expected close date');
  assert.equal(historyFieldLabels.sales_next_step, 'Next step');
  assert.equal(formatHistoryValue('confidence', 'long_shot'), 'Long shot');
  assert.equal(formatHistoryValue('stage', 'WON'), 'Won');
  assert.equal(formatHistoryValue('sales_next_step', null), '—');

  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(source('SystemEmailSettings'), /zengineering\.in/i);
  assert.doesNotMatch(stripComments(source('CostPlanner')), /Sandbox|\(v40\)/);
  assert.doesNotMatch(stripComments(source('QuickDecision')), /\bJev\b/);
  assert.doesNotMatch(stripComments(source('LeadDiscovery')), /Tavily|Google Places|Apollo DB/);
  assert.doesNotMatch(stripComments(source('SignalSources')), /GraphQL API|\bATS\b|OAuth 2\.0/);
  assert.doesNotMatch(stripComments(source('HybridDiscoverySettings')), /UAE \/ NY|SQLite/);
});
