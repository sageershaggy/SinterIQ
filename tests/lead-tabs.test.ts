import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  leadTabs,
  legacyTabs,
  nextTabIndex,
  resolveTab,
  type LeadSection,
  type LeadTab,
} from '../shared/lead-tabs';
import type { CompanyDnaSummary } from '../shared/dna';
import { leadLink, readRoute } from '../src/navigation';
import {
  CompanyOutreachView,
  CompanyProfileFacts,
  CompanyQualificationView,
  CompanyTabBar,
} from '../src/CompanyTabsView';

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

function collectSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSrcFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('1. resolveTab maps all legacy tab names, preserves the 4 new tab names, and defaults unknown values to profile', () => {
  assert.deepEqual([...leadTabs], ['profile', 'outreach', 'qualification', 'activity']);

  const expectedLegacy: Record<string, { tab: LeadTab; section?: LeadSection }> = {
    overview: { tab: 'profile' },
    dna: { tab: 'profile' },
    email: { tab: 'outreach', section: 'email' },
    campaigns: { tab: 'outreach', section: 'sequences' },
    calls: { tab: 'outreach', section: 'calls' },
    reasoning: { tab: 'qualification', section: 'reasoning' },
    evidence: { tab: 'qualification', section: 'evidence' },
    history: { tab: 'qualification', section: 'history' },
    feedback: { tab: 'qualification', section: 'feedback' },
    comments: { tab: 'activity', section: 'comments' },
  };
  for (const [oldName, expected] of Object.entries(expectedLegacy)) {
    assert.deepEqual(resolveTab(oldName), expected, `legacy tab "${oldName}"`);
  }

  for (const tab of leadTabs) {
    const resolved = resolveTab(tab);
    assert.deepEqual(resolved, { tab });
    assert.equal(resolved.section, undefined);
  }

  for (const invalid of ['', undefined, '../x', 'PROFILE', 'OUTREACH', 'toString', 'constructor']) {
    assert.deepEqual(resolveTab(invalid), { tab: 'profile' }, `invalid tab ${String(invalid)}`);
  }
});

test('2. readRoute resolves legacy and new company tab routes and keeps the review queue view', () => {
  const callsRoute = readRoute('#projects/3/leads/9/calls');
  assert.equal(callsRoute.view, 'leads');
  assert.equal(callsRoute.projectId, 3);
  assert.equal(callsRoute.leadId, 9);
  assert.equal(callsRoute.tab, 'outreach');
  assert.equal(callsRoute.section, 'calls');

  const overviewRoute = readRoute('#projects/3/leads/9/overview');
  assert.equal(overviewRoute.tab, 'profile');
  assert.equal(overviewRoute.section, undefined);

  const dnaRoute = readRoute('#projects/3/leads/9/dna');
  assert.equal(dnaRoute.tab, 'profile');
  assert.equal(dnaRoute.section, undefined);

  const bareRoute = readRoute('#projects/3/leads/9');
  assert.equal(bareRoute.tab, 'profile');
  assert.equal(bareRoute.section, undefined);

  const reviewRoute = readRoute('#projects/3/review/9/reasoning');
  assert.equal(reviewRoute.view, 'review');
  assert.equal(reviewRoute.projectId, 3);
  assert.equal(reviewRoute.leadId, 9);
  assert.equal(reviewRoute.tab, 'qualification');
  assert.equal(reviewRoute.section, 'reasoning');

  const explicitSection = readRoute('#projects/3/leads/9/outreach/sequences');
  assert.equal(explicitSection.tab, 'outreach');
  assert.equal(explicitSection.section, 'sequences');

  const querySection = readRoute('#projects/3/leads/9/qualification?section=evidence');
  assert.equal(querySection.tab, 'qualification');
  assert.equal(querySection.section, 'evidence');

  const mismatchedSection = readRoute('#projects/3/leads/9/profile/calls');
  assert.equal(mismatchedSection.tab, 'profile');
  assert.equal(mismatchedSection.section, undefined);
});

test('3. leadLink defaults to /profile and no caller in src/ passes a legacy tab name', () => {
  assert.equal(leadLink(3, 9), '#projects/3/leads/9/profile');
  assert.equal(leadLink(3, 9, 'outreach', false, 'calls'), '#projects/3/leads/9/outreach/calls');
  assert.equal(
    leadLink(3, 9, 'qualification', true, 'reasoning'),
    '#projects/3/review/9/qualification/reasoning',
  );

  const legacyNames = new Set(Object.keys(legacyTabs));
  const srcDir = path.resolve(process.cwd(), 'src');
  const files = collectSrcFiles(srcDir);
  const violations: string[] = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    // Match leadLink(arg1, arg2, 'tabName' ...) including multiline calls.
    const pattern = /\bleadLink\s*\(\s*[^,]+,\s*[^,]+,\s*(['"`])([a-zA-Z0-9_-]+)\1/g;
    for (const match of content.matchAll(pattern)) {
      const tabArg = match[2];
      if (legacyNames.has(tabArg)) {
        violations.push(`${path.relative(process.cwd(), file)}: leadLink(..., '${tabArg}')`);
      }
    }
    // Also check raw legacy hash links like #projects/:p/leads/:id/overview in src/.
    const rawHashPattern =
      /#projects\/[^'"`\s]+\/(?:leads|review)\/[^'"`\s]+\/(overview|email|campaigns|calls|reasoning|evidence|history|feedback|comments|dna)\b/g;
    for (const match of content.matchAll(rawHashPattern)) {
      violations.push(`${path.relative(process.cwd(), file)}: raw hash link "${match[0]}"`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found callers in src/ still using legacy lead tab names:\n${violations.join('\n')}`,
  );
});

test('10. UI renders exactly 4 tabs, supports arrow-key tab navigation, renders DNA facts with source+date & locked state, and hides Outreach composer/sequences from Sales', () => {
  // Four tabs rendered, none of the old nine tab labels present.
  const tabHtml = renderToStaticMarkup(
    React.createElement(CompanyTabBar, {
      activeTab: 'profile',
      onSelect: () => undefined,
    }),
  );
  const tabMatches = tabHtml.match(/role="tab"/g) ?? [];
  assert.equal(tabMatches.length, 4, 'Expected exactly 4 role="tab" elements');
  for (const title of ['Profile', 'Outreach', 'Qualification', 'Activity']) {
    assert.ok(tabHtml.includes(`>${title}<`), `Expected tab label "${title}"`);
  }
  for (const removed of [
    '>Overview<',
    '>Email &amp; templates<',
    '>Campaigns<',
    '>Source evidence<',
    '>Analysis history<',
    '>Training feedback<',
    '>Comments<',
  ]) {
    assert.ok(!tabHtml.includes(removed), `Old tab label ${removed} must be gone`);
  }
  assert.match(tabHtml, /id="company-tab-profile"[^>]*aria-selected="true"/);
  assert.match(tabHtml, /id="company-tab-outreach"[^>]*aria-selected="false"/);

  // Arrow-key navigation wraps around all 4 tabs and handles Home/End.
  assert.equal(nextTabIndex(0, 4, 'ArrowRight'), 1);
  assert.equal(nextTabIndex(3, 4, 'ArrowRight'), 0);
  assert.equal(nextTabIndex(0, 4, 'ArrowLeft'), 3);
  assert.equal(nextTabIndex(2, 4, 'ArrowLeft'), 1);
  assert.equal(nextTabIndex(2, 4, 'Home'), 0);
  assert.equal(nextTabIndex(1, 4, 'End'), 3);
  assert.equal(nextTabIndex(1, 4, 'Enter'), null);

  // Sales sees no composer, no outcome form, and no Sequences section on Outreach.
  const salesOutreach = renderToStaticMarkup(
    React.createElement(CompanyOutreachView, {
      isSales: true,
      locked: false,
      activeSection: 'calls',
      onJump: () => undefined,
      emailHeader: React.createElement('div', null, 'AI cost'),
      composer: React.createElement('div', { 'data-test': 'email-composer' }, 'Email composer'),
      outcomeForm: React.createElement('div', { 'data-test': 'outcome-form' }, 'Outcome form'),
      replies: React.createElement('div', { 'data-test': 'replies' }, 'Incoming replies'),
      whatsapp: React.createElement('div', null, 'WhatsApp'),
      emailHistory: React.createElement('div', null, 'Email history'),
      sequences: React.createElement('div', { 'data-test': 'sequences-body' }, 'Sequences'),
      calls: React.createElement('div', { 'data-test': 'calls-body' }, 'Calls'),
    }),
  );
  assert.ok(!salesOutreach.includes('data-test="email-composer"'), 'Sales must not see email composer');
  assert.ok(!salesOutreach.includes('data-test="outcome-form"'), 'Sales must not see outcome form');
  assert.ok(!salesOutreach.includes('lead-section-sequences'), 'Sales must not see Sequences section');
  assert.ok(salesOutreach.includes('data-test="replies"'), 'Sales sees replies');
  assert.ok(salesOutreach.includes('data-test="calls-body"'), 'Sales sees calls');

  // BDA sees Email composer, Sequences (greyed out when locked), and Calls.
  const bdaLockedOutreach = renderToStaticMarkup(
    React.createElement(CompanyOutreachView, {
      isSales: false,
      locked: true,
      activeSection: 'sequences',
      onJump: () => undefined,
      composer: React.createElement('div', { 'data-test': 'locked-card' }, 'Contact is locked'),
      outcomeForm: React.createElement('div', { 'data-test': 'outcome-form' }, 'Outcome form'),
      replies: React.createElement('div', null, 'Incoming replies'),
      sequences: React.createElement('div', { 'data-test': 'sequences-body' }, 'Sequences'),
      calls: React.createElement('div', null, 'Calls'),
    }),
  );
  assert.ok(bdaLockedOutreach.includes('lead-section-email'));
  assert.ok(bdaLockedOutreach.includes('lead-section-sequences'));
  assert.ok(bdaLockedOutreach.includes('is-locked'));
  assert.ok(bdaLockedOutreach.includes('lead-section-calls'));
  assert.ok(!bdaLockedOutreach.includes('Campaigns'), 'Word "Campaigns" dropped in Outreach');

  // Qualification hides Training feedback from Sales and exposes section ids for deep links.
  const salesQual = renderToStaticMarkup(
    React.createElement(CompanyQualificationView, {
      isSales: true,
      openSections: { reasoning: true, evidence: true, history: false, feedback: false },
      onToggleSection: () => undefined,
      reasoning: React.createElement('div', null, 'Reasoning body'),
      evidence: React.createElement('div', null, 'Evidence body'),
      history: React.createElement('div', null, 'History body'),
      feedback: React.createElement('div', { 'data-test': 'feedback-body' }, 'Feedback body'),
    }),
  );
  assert.ok(salesQual.includes('lead-section-reasoning'));
  assert.ok(salesQual.includes('lead-section-evidence'));
  assert.ok(salesQual.includes('lead-section-history'));
  assert.ok(!salesQual.includes('lead-section-feedback'), 'Sales must not see Training feedback');

  // Profile 5 DNA cards render facts with source + date, stale notice, and locked notice in What to offer.
  const sampleDna: CompanyDnaSummary = {
    ready: false,
    score: 82,
    stale: true,
    facts: {
      who_they_are: [
        {
          text: 'Industry: Precision pumps <script>bad()</script>',
          source_label: 'Verified by research',
          source_url: 'https://acme.example/about',
          date: '2026-12-10T10:00:00.000Z',
          quote: 'Acme builds precision pumps in Munich.',
        },
        {
          // Fact missing source_label must not be rendered.
          text: 'Should be omitted',
          source_label: '',
          source_url: '',
          date: '2026-12-10T10:00:00.000Z',
        },
      ],
      how_they_sell: [
        {
          text: 'Serves industrial buyers — Confirmed on products page.',
          source_label: 'acme.example/products',
          source_url: 'https://acme.example/products',
          date: '2026-12-11T09:00:00.000Z',
          quote: 'Confirmed on products page.',
          stale: true,
        },
      ],
      what_is_weak: [
        {
          text: 'No booking form on the site.',
          source_label: 'Website health',
          source_url: 'https://acme.example/',
          date: '2026-12-11T09:00:00.000Z',
          stale: true,
        },
      ],
      what_changed: [
        {
          text: 'Industry changed from "Manufacturing" to "Precision pumps"',
          source_label: 'Verified by research',
          source_url: 'https://acme.example/about',
          date: '2026-12-10T10:00:00.000Z',
        },
      ],
      what_to_offer: [
        {
          text: 'Modernise online quote flow.',
          source_label: 'acme.example/products',
          source_url: 'https://acme.example/products',
          date: '2026-12-11T09:00:00.000Z',
          stale: true,
        },
      ],
    },
  };
  const profileHtml = renderToStaticMarkup(
    React.createElement(CompanyProfileFacts, {
      dna: sampleDna,
      lockedMessage: 'Check and qualify this company first.',
      onOpenCheck: () => undefined,
    }),
  );
  const profileText = renderedText(profileHtml);
  for (const heading of ['Who they are', 'How they sell', "What's weak", 'What changed', 'What to offer']) {
    assert.ok(profileText.includes(heading), `Expected DNA card heading "${heading}"`);
  }
  assert.ok(profileText.includes('These facts are from an earlier analysis.'));
  assert.ok(profileText.includes('Verified by research · 10 Dec'));
  assert.ok(profileText.includes('Acme builds precision pumps in Munich.'));
  assert.ok(!profileText.includes('Should be omitted'), 'Facts without source/date must not render');
  assert.ok(!profileHtml.includes('<script>'), 'XSS must be escaped');
  assert.ok(profileHtml.includes('&lt;script&gt;bad()&lt;/script&gt;'), 'XSS text must remain escaped');
  assert.ok(profileText.includes('Check and qualify this company first.'));
  assert.ok(!profileText.includes('Refreshes weekly'), '3.5 footnote stays hidden until 3.5 ships');
});
