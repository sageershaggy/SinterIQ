import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CompanyDnaSummary } from '../shared/dna';
import {
  DNA_REFRESH_DEFAULTS,
  type CompanyChangeItem,
  type DnaRefreshUsage,
  type LeadDnaChangesResponse,
  type ProjectChangeItem,
} from '../shared/dna-refresh';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { CompanyProfileFacts } from '../src/CompanyTabsView';
import {
  canManualRefresh,
  canRequalifyForMaterialChange,
  changeSourceLabel,
  CompanyWhatChangedView,
  formatRefreshFootnote,
  manualRefreshDisabledReason,
  REFRESH_STARTED_TOAST,
} from '../src/CompanyWhatChanged';
import {
  dnaRefreshPauseBanner,
  DnaRefreshSettingsView,
  settingsToDraft,
  validateDnaRefreshDraft,
} from '../src/DnaRefreshSettings';
import { todayChangesPath, TodayWhatChangedView } from '../src/TodayWhatChanged';

function renderedText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

const NOW_MS = Date.parse('2026-12-13T18:00:00.000Z');

const manager = { id: 1, role: 'admin' as const };
const ownerBda = { id: 2, role: 'researcher' as const };
const otherBda = { id: 3, role: 'researcher' as const };
const salesUser = { id: 4, role: 'sales' as const };

const baseLead = {
  id: 42,
  name: 'Kestrel Valves GmbH',
  website: 'https://kestrel.example.com',
  score: 86,
  assigned_to: ownerBda.id,
  archived_at: null as string | null,
};

const sampleChanges: CompanyChangeItem[] = [
  {
    id: 106,
    text: 'Added a Tuesday evening session without online booking <script>alert(1)</script>',
    quote: 'We now run a Tuesday evening session for clinics; call our desk to book. <b>raw</b>',
    source_url: 'https://kestrel.example.com/news/sessions',
    category: 'news',
    detected_at: '2026-12-13T10:00:00.000Z',
    kind: 'PAGE',
  },
  {
    id: 105,
    text: 'Hiring a Head of Industrial Sales in Munich.',
    quote: 'Join our Munich office as Head of Industrial Sales for DACH accounts.',
    source_url: 'https://kestrel.example.com/careers',
    category: 'careers',
    detected_at: '2026-12-12T09:00:00.000Z',
    kind: 'PAGE',
  },
  {
    id: 104,
    text: "The website was rebuilt, so this company's pages read differently now.",
    quote: '',
    source_url: 'javascript:alert(9)',
    category: 'home',
    detected_at: '2026-12-11T08:00:00.000Z',
    kind: 'REDESIGN',
  },
  {
    id: 103,
    text: 'Score moved from 82 to 71.',
    quote: '',
    source_url: '',
    category: '',
    detected_at: '2026-12-10T07:00:00.000Z',
    kind: 'SCORE',
  },
  {
    id: 102,
    text: 'Fifth older change should not render in the 4-item Profile card.',
    quote: 'Older sentence five.',
    source_url: 'https://kestrel.example.com/about',
    category: 'about',
    detected_at: '2026-12-09T06:00:00.000Z',
    kind: 'PAGE',
  },
  {
    id: 101,
    text: 'Sixth older change should not render in the 4-item Profile card.',
    quote: 'Older sentence six.',
    source_url: 'https://kestrel.example.com/services',
    category: 'services',
    detected_at: '2026-12-08T05:00:00.000Z',
    kind: 'PAGE',
  },
];

test('1. Profile "What changed" card renders newest 4 notes, source · date, hover/focus quote, safeHref and XSS escaping', () => {
  const data: LeadDnaChangesResponse = {
    changes: sampleChanges,
    last_refreshed_at: '2026-12-12T10:00:00.000Z',
    next_due_at: '2026-12-16T19:00:00.000Z',
    band: 'WEEKLY',
    requalify_suggested: false,
  };

  const html = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data,
      lead: baseLead,
      user: ownerBda,
      ready: true,
      nowMs: NOW_MS,
    }),
  );
  const text = renderedText(html);

  assert.ok(text.includes('What changed'));
  assert.ok(text.includes('News · 13 Dec'));
  assert.ok(text.includes('Careers · 12 Dec'));
  assert.ok(text.includes('Website · 11 Dec'));
  assert.ok(text.includes('Qualification · 10 Dec'));

  // Only the newest 4 notes are shown.
  assert.ok(!text.includes('Fifth older change'), '5th note must be trimmed');
  assert.ok(!text.includes('Sixth older change'), '6th note must be trimmed');

  // Hover/focus quote popover and summary title carry the quote.
  assert.ok(html.includes('role="tooltip"'), 'quote popover for hover/focus must render');
  assert.ok(
    html.includes('title="We now run a Tuesday evening session for clinics; call our desk to book. &lt;b&gt;raw&lt;/b&gt;"'),
    'quote title attribute must be present and escaped',
  );
  assert.ok(
    text.includes('We now run a Tuesday evening session for clinics; call our desk to book.'),
  );

  // XSS escaping and safeHref enforcement.
  assert.ok(!html.includes('<script>'), 'script tag must be escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('javascript:alert'), 'javascript: URL must be rejected by safeHref');
  assert.ok(
    html.includes('href="https://kestrel.example.com/news/sessions"'),
    'https source URL should render as safe external link',
  );

  // Source label helper fallback checks.
  assert.equal(
    changeSourceLabel({ source_url: 'https://www.acme.example/blog/post', category: 'other', kind: 'PAGE' }),
    'acme.example/blog/post',
  );
  assert.equal(
    changeSourceLabel({ source_url: 'javascript:bad()', category: 'other', kind: 'PAGE' }),
    'Website',
  );
});

test('2. Profile refresh footnote matches weekly, monthly, below-50, unscored and archived wording', () => {
  assert.equal(
    formatRefreshFootnote({
      band: 'WEEKLY',
      nextDueAt: '2026-12-16T19:00:00.000Z',
      score: 86,
      hasWebsite: true,
    }),
    'Refreshes weekly while the score is 80 or more. Next on 16 Dec',
  );
  assert.equal(
    formatRefreshFootnote({
      band: 'MONTHLY',
      nextDueAt: '2027-01-10T19:00:00.000Z',
      score: 65,
      hasWebsite: true,
    }),
    'Refreshes monthly while the score is 50 to 79. Next on 10 Jan',
  );
  assert.equal(
    formatRefreshFootnote({
      band: null,
      nextDueAt: null,
      score: 42,
      hasWebsite: true,
    }),
    'Not refreshed: score below 50',
  );
  assert.equal(
    formatRefreshFootnote({
      band: null,
      nextDueAt: null,
      score: null,
      hasWebsite: true,
    }),
    'Not refreshed until scored 50 or more.',
  );
  assert.equal(
    formatRefreshFootnote({
      band: 'WEEKLY',
      nextDueAt: null,
      score: 90,
      hasWebsite: true,
      archived: true,
    }),
    'Not refreshed: archived company.',
  );
});

test('3. "Refresh now" button enforces roles (no Sales), 6h cooldown, caps, no-website, and View as read-only', () => {
  assert.equal(REFRESH_STARTED_TOAST, 'Refresh started. We will tell you if something changed.');
  assert.equal(canManualRefresh(manager), true);
  assert.equal(canManualRefresh(ownerBda), true);
  assert.equal(canManualRefresh(salesUser), false);

  const baseData: LeadDnaChangesResponse = {
    changes: [],
    last_refreshed_at: '2026-12-13T08:00:00.000Z', // 10 hours before NOW_MS
    next_due_at: '2026-12-20T08:00:00.000Z',
    band: 'WEEKLY',
    requalify_suggested: false,
  };

  // BDA sees enabled "Refresh now" outside cooldown.
  const bdaHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: baseData,
      lead: baseLead,
      user: ownerBda,
      ready: true,
      nowMs: NOW_MS,
    }),
  );
  assert.ok(bdaHtml.includes('Refresh now'));
  assert.doesNotMatch(bdaHtml, /what-changed-refresh-btn"[^>]*disabled/);

  // Sales NEVER sees "Refresh now".
  const salesHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: baseData,
      lead: baseLead,
      user: salesUser,
      ready: true,
      nowMs: NOW_MS,
    }),
  );
  assert.ok(!salesHtml.includes('Refresh now'), 'Sales must not see Refresh now');

  // Cooldown (< 6 hours ago) disables button with reason.
  const cooldownReason = manualRefreshDisabledReason({
    readOnly: false,
    hasWebsite: true,
    archived: false,
    lastRefreshedAt: '2026-12-13T15:30:00.000Z', // 2.5 hours before NOW_MS
    nowMs: NOW_MS,
  });
  assert.equal(cooldownReason, 'Refreshed less than 6 hours ago.');

  const cooldownHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: { ...baseData, last_refreshed_at: '2026-12-13T15:30:00.000Z' },
      lead: baseLead,
      user: manager,
      ready: true,
      nowMs: NOW_MS,
    }),
  );
  assert.match(
    cooldownHtml,
    /what-changed-refresh-btn"[^>]*disabled=""[^>]*title="Refreshed less than 6 hours ago\."/,
  );

  // Cap reached disables button with reason.
  const capHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: baseData,
      lead: baseLead,
      user: manager,
      ready: true,
      nowMs: NOW_MS,
      capOrServerReason: 'Monthly refresh token limit reached.',
    }),
  );
  assert.match(
    capHtml,
    /what-changed-refresh-btn"[^>]*disabled=""[^>]*title="Monthly refresh token limit reached\."/,
  );

  // View as read-only disables button with View as tooltip.
  const viewAsHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: baseData,
      lead: baseLead,
      user: ownerBda,
      ready: true,
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
      nowMs: NOW_MS,
    }),
  );
  assert.match(
    viewAsHtml,
    new RegExp(`what-changed-refresh-btn"[^>]*disabled=""[^>]*title="${VIEW_AS_READ_ONLY_TIP}"`),
  );

  // Missing website disables button with reason.
  assert.equal(
    manualRefreshDisabledReason({
      readOnly: false,
      hasWebsite: false,
      archived: false,
      lastRefreshedAt: null,
      nowMs: NOW_MS,
    }),
    'This company has no website to refresh.',
  );
});

test('4. Material change suggests Requalify to owner or Manager only, preserves existing qualification, blocks Sales & View as, and never runs automatically', () => {
  assert.equal(canRequalifyForMaterialChange(manager, baseLead), true);
  assert.equal(canRequalifyForMaterialChange(ownerBda, baseLead), true);
  assert.equal(canRequalifyForMaterialChange(otherBda, baseLead), false);
  assert.equal(canRequalifyForMaterialChange(salesUser, baseLead), false);
  assert.equal(
    canRequalifyForMaterialChange(manager, { ...baseLead, archived_at: '2026-12-10T00:00:00.000Z' }),
    false,
  );

  const materialData: LeadDnaChangesResponse = {
    changes: sampleChanges.slice(0, 1),
    last_refreshed_at: '2026-12-13T10:00:00.000Z',
    next_due_at: '2026-12-20T10:00:00.000Z',
    band: 'WEEKLY',
    requalify_suggested: true,
  };

  let clicked = 0;
  const onRequalify = () => {
    clicked++;
  };

  // Owning BDA sees Requalify suggestion with existing score respected and enabled button.
  const ownerHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: ownerBda,
      ready: true,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  const ownerText = renderedText(ownerHtml);
  assert.ok(ownerText.includes('Material change detected'));
  assert.ok(ownerText.includes('Current score (86) stays as-is until you choose to requalify.'));
  assert.ok(ownerText.includes('Requalify'));
  assert.equal(clicked, 0, 'rendering must NEVER trigger requalification automatically');

  // Manager also sees Requalify suggestion.
  const managerHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: manager,
      ready: true,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  assert.ok(renderedText(managerHtml).includes('Material change detected'));
  assert.ok(managerHtml.includes('>Requalify<'));

  // Non-owning BDA must NOT see Requalify suggestion or button.
  const otherBdaHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: otherBda,
      ready: true,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  assert.ok(!otherBdaHtml.includes('Material change detected'));
  assert.ok(!otherBdaHtml.includes('>Requalify<'));

  // Sales must NOT see Requalify suggestion or button.
  const salesHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: salesUser,
      ready: true,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  assert.ok(!salesHtml.includes('Material change detected'));
  assert.ok(!salesHtml.includes('>Requalify<'));

  // View as (readOnly) disables Requalify button with read-only tooltip.
  const viewAsHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: ownerBda,
      ready: true,
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  assert.match(
    viewAsHtml,
    new RegExp(`disabled=""[^>]*title="${VIEW_AS_READ_ONLY_TIP}"[^>]*>Requalify<`),
  );

  // Unpublished training (ready=false) disables Requalify button cleanly.
  const notReadyHtml = renderToStaticMarkup(
    React.createElement(CompanyWhatChangedView, {
      data: materialData,
      lead: baseLead,
      user: ownerBda,
      ready: false,
      nowMs: NOW_MS,
      onRequalify,
    }),
  );
  assert.match(
    notReadyHtml,
    /disabled=""[^>]*title="Publish the current project training before qualifying leads\."[^>]*>Requalify</,
  );

  // Verify CompanyWhatChanged.tsx never fires /qualify or /check automatically.
  const source = fs.readFileSync(
    path.resolve(process.cwd(), 'src/CompanyWhatChanged.tsx'),
    'utf8',
  );
  assert.ok(!source.includes('/qualify'), 'CompanyWhatChanged must not call /qualify directly');
  assert.ok(!source.includes('/check'), 'CompanyWhatChanged must not call /check directly');
});

test('5. CompanyProfileFacts slots in 3.5 What changed card without duplicate headings while keeping 3.4 default unchanged', () => {
  const dna: CompanyDnaSummary = {
    ready: true,
    score: 86,
    stale: false,
    facts: {
      who_they_are: [],
      how_they_sell: [],
      what_is_weak: [],
      what_changed: [
        {
          text: 'Industry set to "Valves"',
          source_label: 'Verified by research',
          source_url: 'https://kestrel.example.com/about',
          date: '2026-12-10T10:00:00.000Z',
        },
      ],
      what_to_offer: [],
    },
  };

  // Without whatChangedCard prop: 3.4 behaviour preserved, no 3.5 footnote.
  const legacyHtml = renderToStaticMarkup(
    React.createElement(CompanyProfileFacts, { dna }),
  );
  assert.ok(!legacyHtml.includes('Refreshes weekly'));

  // With whatChangedCard prop: exactly one What changed section, showing 3.5 card + fallback facts.
  const wiredHtml = renderToStaticMarkup(
    React.createElement(CompanyProfileFacts, {
      dna,
      whatChangedCard: React.createElement(CompanyWhatChangedView, {
        data: {
          changes: [],
          last_refreshed_at: null,
          next_due_at: '2026-12-16T19:00:00.000Z',
          band: 'WEEKLY',
          requalify_suggested: false,
        },
        lead: baseLead,
        user: manager,
        ready: true,
        fallbackFacts: dna.facts.what_changed,
        nowMs: NOW_MS,
      }),
    }),
  );
  const whatChangedMatches = wiredHtml.match(/data-dna-section="what_changed"/g) ?? [];
  assert.equal(whatChangedMatches.length, 1, 'must render exactly one What changed card');
  assert.ok(renderedText(wiredHtml).includes('Industry set to "Valves"'));
  assert.ok(
    renderedText(wiredHtml).includes(
      'Refreshes weekly while the score is 80 or more. Next on 16 Dec',
    ),
  );
});

test('6. Today "What changed" panel builds role-scoped 7-day queries, links to Profile tab, and escapes text', () => {
  assert.equal(todayChangesPath(7, 'manager'), '/projects/7/changes?days=7&mine=0');
  assert.equal(todayChangesPath(7, 'bda'), '/projects/7/changes?days=7&mine=1');
  assert.equal(todayChangesPath(7, 'sales'), '/projects/7/changes?days=7&mine=1');

  const items: ProjectChangeItem[] = [
    {
      id: 1,
      lead_id: 42,
      company_name: 'Kestrel <img src=x onerror=alert(1)>',
      text: 'Added a Tuesday evening session without online booking.',
      quote: 'Tuesday evening sessions are now available by phone.',
      source_url: 'https://kestrel.example.com/news',
      category: 'news',
      detected_at: '2026-12-13T10:00:00.000Z',
      kind: 'PAGE',
    },
  ];

  const mgrHtml = renderToStaticMarkup(
    React.createElement(TodayWhatChangedView, {
      projectId: 7,
      kind: 'manager',
      changes: items,
    }),
  );
  const mgrText = renderedText(mgrHtml);
  assert.ok(mgrText.includes('What changed'));
  assert.ok(mgrText.includes('Last 7 days · all companies'));
  assert.ok(mgrText.includes('Added a Tuesday evening session without online booking.'));
  assert.ok(mgrText.includes('News · 13 Dec'));
  assert.ok(mgrHtml.includes('href="#projects/7/leads/42/profile"'), 'must link to Profile tab');
  assert.ok(!mgrHtml.includes('<img'), 'HTML in company name must be escaped');
  assert.ok(mgrHtml.includes('title="Tuesday evening sessions are now available by phone."'));

  const bdaEmptyHtml = renderToStaticMarkup(
    React.createElement(TodayWhatChangedView, {
      projectId: 7,
      kind: 'bda',
      changes: [],
    }),
  );
  const bdaText = renderedText(bdaEmptyHtml);
  assert.ok(bdaText.includes('Last 7 days · your companies'));
  assert.ok(bdaText.includes('No website changes in the last 7 days.'));
});

test('7. Manager Settings "Company refresh" defaults to disabled, shows spend wording & pause banner, validates bounds, and enforces View as & admin-only mounting', () => {
  const defaultDraft = settingsToDraft({ ...DNA_REFRESH_DEFAULTS });
  assert.equal(defaultDraft.dna_refresh_enabled, false, 'scheduled refresh must start disabled');
  assert.equal(defaultDraft.dna_daily_max, '25');
  assert.equal(defaultDraft.dna_monthly_token_cap, '2000000');
  assert.equal(defaultDraft.dna_window_start, '22');
  assert.equal(defaultDraft.dna_window_end, '6');

  const usage: DnaRefreshUsage = {
    today_refreshes: 4,
    daily_max: 25,
    month_tokens: 125_000,
    monthly_token_cap: 2_000_000,
    utc_day: '2026-12-13',
    utc_month: '2026-12',
  };

  // Default disabled view: checkbox unchecked, Off badge, no pause alert banner.
  const defaultHtml = renderToStaticMarkup(
    React.createElement(DnaRefreshSettingsView, {
      draft: defaultDraft,
      usage,
      pauseReason: 'disabled',
    }),
  );
  const defaultText = renderedText(defaultHtml);
  assert.ok(defaultText.includes('Company refresh'));
  assert.ok(defaultText.includes('Off'));
  assert.ok(defaultText.includes('Spend limit for refreshes (tokens a month)'));
  assert.ok(defaultText.includes('125,000 used this month'));
  assert.ok(defaultText.includes('22:00 to 06:00 Dubai time'));
  assert.ok(defaultText.includes('suggest requalification to the owner'));
  assert.doesNotMatch(defaultHtml, /name="dna_refresh_enabled"[^>]*checked/);
  assert.ok(!defaultHtml.includes('dna-refresh-pause-banner'), 'no pause banner when simply off');

  // Monthly token cap paused banner (exact task wording).
  assert.equal(dnaRefreshPauseBanner('disabled'), null);
  assert.equal(
    dnaRefreshPauseBanner('monthly token cap'),
    'Refresh is paused: monthly limit reached. Raise it or wait for the 1st.',
  );
  const pausedHtml = renderToStaticMarkup(
    React.createElement(DnaRefreshSettingsView, {
      draft: { ...defaultDraft, dna_refresh_enabled: true },
      usage: { ...usage, month_tokens: 2_000_000 },
      pauseReason: 'monthly token cap',
    }),
  );
  const pausedText = renderedText(pausedHtml);
  assert.ok(pausedHtml.includes('dna-refresh-pause-banner'));
  assert.ok(
    pausedText.includes('Refresh is paused: monthly limit reached. Raise it or wait for the 1st.'),
  );
  assert.ok(pausedText.includes('Paused'));

  // View as read-only disables all inputs and submit button.
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(DnaRefreshSettingsView, {
      draft: defaultDraft,
      usage,
      pauseReason: 'disabled',
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    }),
  );
  const inputTags = readOnlyHtml.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputTags.length, 9, 'expected 1 checkbox + 8 number inputs');
  for (const tag of inputTags) {
    assert.ok(tag.includes('disabled=""'), `input must be disabled in View as: ${tag}`);
  }
  assert.match(
    readOnlyHtml,
    new RegExp(`type="submit"[^>]*disabled=""[^>]*title="${VIEW_AS_READ_ONLY_TIP}"`),
  );

  // Validation rejects invalid thresholds & bounds, accepts valid defaults and zero caps.
  const valid = validateDnaRefreshDraft(defaultDraft);
  assert.equal(valid.ok, true);
  const validZero = validateDnaRefreshDraft({
    ...defaultDraft,
    dna_daily_max: '0',
    dna_monthly_token_cap: '0',
  });
  assert.equal(validZero.ok, true);

  const inverted = validateDnaRefreshDraft({
    ...defaultDraft,
    dna_weekly_min_score: '40',
    dna_monthly_min_score: '60',
  });
  assert.equal(inverted.ok, false);
  const outOfRange = validateDnaRefreshDraft({
    ...defaultDraft,
    dna_window_start: '25',
  });
  assert.equal(outOfRange.ok, false);

  // Settings.tsx gates DnaRefreshSettings to admin only and wires readOnly.
  const settingsSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/Settings.tsx'),
    'utf8',
  );
  assert.match(
    settingsSource,
    /user\.role === 'admin' && \(\s*<DnaRefreshSettings[\s\S]*readOnly=\{readOnly\}/,
  );
});
