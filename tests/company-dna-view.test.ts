import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  DNA_NOT_FOUND,
  type DnaAnswerView,
  type DnaMissingProfile,
  type DnaRunView,
  type DnaSourceSummary,
  type LeadDnaResponse,
} from '../shared/dna';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import {
  canRunDna,
  CompanyDnaView,
  dnaCheckState,
  formatSourcesStrip,
  type CompanyDnaViewProps,
} from '../src/CompanyDna';
import { leadLink, leadTabs, readRoute } from '../src/navigation';

function renderDna(props: CompanyDnaViewProps): string {
  return renderToStaticMarkup(React.createElement(CompanyDnaView, props));
}

function makeAnswer(overrides: Partial<DnaAnswerView> & { question_id: number; question_key: string; question: string }): DnaAnswerView {
  return {
    answer: 'Sample verified answer.',
    found: true,
    evidence: [
      {
        source_id: 100 + overrides.question_id,
        quote: 'Sample verified quote from the website.',
        url: 'https://acme.example/about',
        title: 'About Acme',
        kind: 'website',
        date: '2026-12-13T09:00:00.000Z',
      },
    ],
    ...overrides,
  };
}

function makeRun(answers: DnaAnswerView[]): DnaRunView {
  return {
    id: 7,
    project_id: 1,
    lead_id: 42,
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    input_tokens: 1200,
    output_tokens: 340,
    created_by: 'Sageer',
    created_at: '2026-12-13T10:30:00.000Z',
    source_count: 13,
    answers,
  };
}

function makeData(overrides: Partial<LeadDnaResponse> = {}): LeadDnaResponse {
  return {
    run: null,
    missing: [],
    source_counts: { pages: 9, notes: 4, total: 13 },
    ...overrides,
  };
}

test('1. No run: gate card shows; BDA owner and Manager see "Run the DNA check"; Sales and non-owner BDA do not', () => {
  const manager = { id: 1, role: 'admin' as const };
  const ownerBda = { id: 2, role: 'researcher' as const };
  const otherBda = { id: 3, role: 'researcher' as const };
  const sales = { id: 4, role: 'sales' as const };
  const lead = { assigned_to: ownerBda.id };

  assert.equal(canRunDna(manager, lead), true);
  assert.equal(canRunDna(ownerBda, lead), true);
  assert.equal(canRunDna(otherBda, lead), false);
  assert.equal(canRunDna(ownerBda, { assigned_to: null }), false);
  assert.equal(canRunDna(sales, lead), false);

  const data = makeData({ run: null });

  const managerHtml = renderDna({ data, canRun: canRunDna(manager, lead) });
  assert.ok(managerHtml.includes('Check this company before contacting it.'));
  assert.ok(
    managerHtml.includes(
      'The DNA check reads their website and everything we have saved about them, and answers the DNA questions with quotes.',
    ),
  );
  assert.ok(managerHtml.includes('Run the DNA check'));

  const ownerHtml = renderDna({ data, canRun: canRunDna(ownerBda, lead) });
  assert.ok(ownerHtml.includes('Run the DNA check'));

  const salesHtml = renderDna({ data, canRun: canRunDna(sales, lead) });
  assert.ok(salesHtml.includes('Check this company before contacting it.'));
  assert.ok(
    salesHtml.includes(
      'The DNA check reads their website and everything we have saved about them, and answers the DNA questions with quotes.',
    ),
  );
  assert.ok(!salesHtml.includes('Run the DNA check'));
  assert.ok(!salesHtml.includes('<button'));

  const otherBdaHtml = renderDna({ data, canRun: canRunDna(otherBda, lead) });
  assert.ok(!otherBdaHtml.includes('Run the DNA check'));

  const runningHtml = renderDna({ data, canRun: true, running: true });
  assert.ok(runningHtml.includes('Reading the website and saved pages…'));
  assert.ok(!runningHtml.includes('Run the DNA check'));
});

test('2. A run with 5 built-in and 2 custom questions shows 7 cards in the configured order', () => {
  const answers: DnaAnswerView[] = [
    makeAnswer({ question_id: 1, question_key: 'who', question: 'Who are they?' }),
    makeAnswer({ question_id: 2, question_key: 'how_sell', question: 'How do they sell?' }),
    makeAnswer({ question_id: 3, question_key: 'weak', question: 'What looks weak?' }),
    makeAnswer({ question_id: 4, question_key: 'changed', question: 'What changed recently?' }),
    makeAnswer({ question_id: 5, question_key: 'offer', question: 'What could we offer?' }),
    makeAnswer({ question_id: 6, question_key: 'custom_6', question: 'Which ERP do they run?' }),
    makeAnswer({ question_id: 7, question_key: 'custom_7', question: 'Do they export to the EU?' }),
  ];
  const data = makeData({ run: makeRun(answers) });
  const html = renderDna({ data, canRun: true });

  const cardMatches = html.match(/<article class="dna-card"/g) ?? [];
  assert.equal(cardMatches.length, 7);

  let prevIndex = -1;
  for (const answer of answers) {
    const idx = html.indexOf(answer.question);
    assert.ok(idx > prevIndex, `Expected "${answer.question}" after previous question`);
    prevIndex = idx;
  }

  assert.equal(
    formatSourcesStrip(data.source_counts, data.run!.created_at),
    'Based on 9 pages and 4 notes · checked 13 Dec',
  );
  assert.ok(html.includes('Based on 9 pages and 4 notes · checked 13 Dec'));
  assert.ok(html.includes('See sources'));
  assert.ok(html.includes('Run again'));
});

test('Their brand: a light logo sits on a dark plate, and only an editor can remove it', () => {
  const brand = {
    logo: { width: 200, height: 60, light: true, version: 'abc123' },
    logo_removed: false,
    colours: ['#176358'],
    theme: 'dark' as const,
    fonts: { heading: 'Inter', body: 'Inter' },
    checked_at: '2026-12-13T10:30:00.000Z',
  };
  const base = '/projects/1/leads/42';
  const render = (canRun: boolean, readOnly = false, view: LeadDnaResponse['brand'] = brand) =>
    renderDna({ data: makeData({ run: makeRun([]), brand: view }), canRun, readOnly, base, onRemoveLogo: () => undefined });
  const owner = render(true);
  assert.match(owner, /company-brand-plate is-dark/);
  assert.match(owner, /src="\/api\/projects\/1\/leads\/42\/dna\/logo\?v=abc123"/);
  assert.match(owner, /#176358/);
  assert.match(owner, /<dt>Font<\/dt><dd>Inter<\/dd>/);
  assert.match(owner, /Not their logo/);
  assert.doesNotMatch(render(false), /Not their logo/);
  assert.match(render(true, true), /<button[^>]*disabled=""[^>]*>Not their logo/);
  assert.match(render(true, false, { ...brand, logo: null }), /No logo we can be sure of/);
  assert.match(render(true, false, { ...brand, logo: null, logo_removed: true }), /The logo was removed/);
  assert.doesNotMatch(render(true, false, null), /Their brand/);
});

test('3. An answer with found = false shows "Not found in what we have" in muted text', () => {
  const answers: DnaAnswerView[] = [
    makeAnswer({
      question_id: 1,
      question_key: 'who',
      question: 'Who are they?',
      answer: 'Industrial pump builder.',
      found: true,
    }),
    makeAnswer({
      question_id: 2,
      question_key: 'weak',
      question: 'What looks weak?',
      answer: DNA_NOT_FOUND,
      found: false,
      evidence: [],
    }),
  ];
  const html = renderDna({ data: makeData({ run: makeRun(answers) }), canRun: false });

  assert.ok(html.includes('dna-card-answer is-missing'));
  assert.ok(html.includes('Not found in what we have'));
  assert.ok(!html.includes('Run again'), 'Sales / non-owner must not see Run again');
});

test('4. Each evidence chip shows source title (or kind fallback) and date; links use rel="noopener noreferrer" and reject non-http(s)', () => {
  const answers: DnaAnswerView[] = [
    makeAnswer({
      question_id: 1,
      question_key: 'who',
      question: 'Who are they?',
      evidence: [
        {
          source_id: 10,
          quote: 'Acme builds valves in Munich.',
          url: 'https://acme.example/about',
          title: 'About Acme',
          kind: 'website',
          date: '2026-12-13T09:00:00.000Z',
        },
        {
          source_id: 11,
          quote: 'Call notes confirmed two factories.',
          url: '',
          title: '',
          kind: 'call_note',
          date: '2026-12-05T14:00:00.000Z',
        },
        {
          source_id: 12,
          quote: 'Untrusted scheme must not become a link.',
          url: 'javascript:alert(1)',
          title: 'Evil Source',
          kind: 'capture',
          date: '2026-12-06T14:00:00.000Z',
        },
        {
          source_id: 13,
          quote: 'Data URI must not become a link.',
          url: 'data:text/html,<script>alert(1)</script>',
          title: 'Data Source',
          kind: 'capture',
          date: '2026-12-07T14:00:00.000Z',
        },
      ],
    }),
  ];
  const html = renderDna({ data: makeData({ run: makeRun(answers) }), canRun: true });

  assert.ok(html.includes('About Acme · 13 Dec'));
  assert.ok(html.includes('Call note · 5 Dec'));
  assert.ok(html.includes('Acme builds valves in Munich.'));
  assert.ok(
    html.includes(
      'href="https://acme.example/about" target="_blank" rel="noopener noreferrer"',
    ),
  );
  assert.ok(!html.includes('javascript:alert'));
  assert.ok(!html.includes('href="data:'));
});

test('5. Answers, quotes, questions, and titles containing <script> or <img onerror> render as escaped plain text', () => {
  const xssScript = '<script>alert(1)</script>';
  const xssImg = '<img src=x onerror=alert(1)>';
  const answers: DnaAnswerView[] = [
    makeAnswer({
      question_id: 1,
      question_key: 'who',
      question: `Who are they? ${xssScript}`,
      answer: `Acme builds ${xssScript} and ${xssImg} turbines.`,
      evidence: [
        {
          source_id: 21,
          quote: `Quoted text ${xssScript} ${xssImg}`,
          url: 'https://acme.example/page',
          title: `Page ${xssImg}`,
          kind: 'website',
          date: '2026-12-13T09:00:00.000Z',
        },
      ],
    }),
  ];
  const html = renderDna({ data: makeData({ run: makeRun(answers) }), canRun: true });

  assert.ok(!html.includes('<script>'), 'Raw <script> tag must never appear');
  assert.ok(!html.includes('<img '), 'Raw <img> tag must never appear');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('6. Missing profiles nudge shows LinkedIn link and hint for owner/Manager; hidden for Sales and when empty; blocks untrusted URLs', () => {
  const missing: DnaMissingProfile[] = [
    {
      site: 'linkedin',
      label: 'LinkedIn',
      url: 'https://www.linkedin.com/company/acme-valves',
    },
    {
      site: 'facebook',
      label: 'Facebook',
      url: 'javascript:alert(1)',
    },
  ];
  const run = makeRun([
    makeAnswer({ question_id: 1, question_key: 'who', question: 'Who are they?' }),
  ]);

  const ownerHtml = renderDna({
    data: makeData({ run, missing }),
    canRun: true,
  });
  assert.ok(ownerHtml.includes('LinkedIn not added yet'));
  assert.ok(ownerHtml.includes('Open LinkedIn page'));
  assert.ok(
    ownerHtml.includes(
      'href="https://www.linkedin.com/company/acme-valves" target="_blank" rel="noopener noreferrer"',
    ),
  );
  assert.ok(
    ownerHtml.includes(
      'Open it, then use Save to company DNA in the IMT extension. Then run the check again.',
    ),
  );
  assert.ok(!ownerHtml.includes('javascript:alert'), 'Untrusted missing URL must not render as href');
  assert.ok(!ownerHtml.includes('Open Facebook page'), 'Untrusted missing URL must omit anchor');

  const salesHtml = renderDna({
    data: makeData({ run, missing }),
    canRun: false,
  });
  assert.ok(!salesHtml.includes('LinkedIn not added yet'));
  assert.ok(!salesHtml.includes('Open LinkedIn page'));

  const emptyMissingHtml = renderDna({
    data: makeData({ run, missing: [] }),
    canRun: true,
  });
  assert.ok(!emptyMissingHtml.includes('dna-missing-list'));
  assert.ok(!emptyMissingHtml.includes('not added yet'));
});

test('7. In "View as" (readOnly), Run buttons are disabled with tooltip while See sources stays enabled', () => {
  const gateHtml = renderDna({
    data: makeData({ run: null }),
    canRun: true,
    readOnly: true,
    readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  });
  assert.match(
    gateHtml,
    /<button[^>]*\bdisabled(?:="")?[^>]*title="Read-only while viewing as someone else"[^>]*>Run the DNA check<\/button>/,
  );

  const run = makeRun([
    makeAnswer({ question_id: 1, question_key: 'who', question: 'Who are they?' }),
  ]);
  const afterRunHtml = renderDna({
    data: makeData({ run }),
    canRun: true,
    readOnly: true,
    readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  });
  assert.match(
    afterRunHtml,
    /<button[^>]*class="button secondary small dna-run-again"[^>]*\bdisabled(?:="")?[^>]*title="Read-only while viewing as someone else"/,
  );
  assert.match(
    afterRunHtml,
    /<button type="button" class="text-button dna-see-sources">See sources<\/button>/,
  );
});

test('8. Sources drawer renders kind, title, safe http(s) URL with rel="noopener noreferrer", date, and escapes HTML', () => {
  const sources: DnaSourceSummary[] = [
    {
      id: 1,
      kind: 'website',
      url: 'https://acme.example/products',
      title: 'Products <script>bad()</script>',
      page_kind: 'products',
      size: 2400,
      http_status: 200,
      fetched_at: '2026-12-13T08:00:00.000Z',
      captured_by_id: null,
      superseded_at: null,
    },
    {
      id: 2,
      kind: 'capture',
      url: 'javascript:evil()',
      title: 'Captured page',
      page_kind: 'linkedin',
      size: 500,
      http_status: null,
      fetched_at: '2026-12-11T08:00:00.000Z',
      captured_by_id: 1,
      superseded_at: null,
    },
  ];
  const run = makeRun([
    makeAnswer({ question_id: 1, question_key: 'who', question: 'Who are they?' }),
  ]);
  const html = renderDna({
    data: makeData({ run }),
    canRun: true,
    drawerOpen: true,
    sources,
  });

  assert.ok(html.includes('Company DNA sources'));
  assert.ok(html.includes('Website'));
  assert.ok(html.includes('13 Dec 2026'));
  assert.ok(html.includes('Products &lt;script&gt;bad()&lt;/script&gt;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(
    html.includes(
      'href="https://acme.example/products" target="_blank" rel="noopener noreferrer"',
    ),
  );
  assert.ok(!html.includes('javascript:evil'));
});

test('9. Old #.../overview and #.../dna links resolve to profile while profile is the default tab', () => {
  assert.equal(leadTabs[0], 'profile');

  const oldLink = readRoute('#projects/5/leads/42/overview');
  assert.equal(oldLink.view, 'leads');
  assert.equal(oldLink.projectId, 5);
  assert.equal(oldLink.leadId, 42);
  assert.equal(oldLink.tab, 'profile');

  const noTab = readRoute('#projects/5/leads/42');
  assert.equal(noTab.view, 'leads');
  assert.equal(noTab.projectId, 5);
  assert.equal(noTab.leadId, 42);
  assert.equal(noTab.tab, 'profile');

  const explicitDna = readRoute('#projects/5/leads/42/dna');
  assert.equal(explicitDna.tab, 'profile');

  const unknownTab = readRoute('#projects/5/leads/42/nonexistent');
  assert.equal(unknownTab.tab, 'profile');

  assert.equal(leadLink(5, 42), '#projects/5/leads/42/profile');
  assert.equal(leadLink(5, 42, 'outreach', false, 'email'), '#projects/5/leads/42/outreach/email');
  assert.equal(leadLink(5, 42, 'profile', true), '#projects/5/review/42/profile');
});

test('Company DNA distinguishes the analysis from later captures and offers editing only when allowed', () => {
  const run = makeRun([
    makeAnswer({ question_id: 1, question_key: 'who', question: 'Who are they?' }),
    makeAnswer({ question_id: 2, question_key: 'how', question: 'How?', found: false, evidence: [] }),
  ]);
  run.evidence_counts = { website: 0, captures: 1, other: 2 };
  const props = {
    data: makeData({ run }),
    website: 'https://gulfline-it.example.net/',
    canRun: true,
  };
  const editable = renderDna({ ...props, onEditWebsite() {} });
  assert.match(editable, /<h2>Company DNA/);
  assert.match(editable, /1 of 2 questions answered/);
  assert.match(editable, /0 website pages/);
  assert.match(editable, /1 captured page/);
  assert.match(editable, /reserved example domain/);
  assert.match(editable, /Edit website/);
  assert.doesNotMatch(renderDna(props), /Edit website/);
  assert.doesNotMatch(renderDna({ ...props, readOnly: true, onEditWebsite() {} }), /Edit website/);
  assert.match(renderDna({ ...props, website: 'https://example.net.vendor.test' }), /Check the website address/);
  assert.match(renderDna({ ...props, website: 'https://linkedin.com/company/vendor' }), /Profile sites/);
  run.evidence_counts.website = 2;
  const corrected = renderDna({ ...props, website: 'https://vendor.test' });
  assert.match(corrected, /2 website pages/);
  assert.doesNotMatch(corrected, /dna-website-notice/);
});

test('A check that outlives the page is followed to its end, and a lost one is reported', () => {
  const since = '2026-12-13T10:00:00.000Z';
  const saved = makeRun([]);
  assert.equal(dnaCheckState(since, makeData({ running_since: since })), 'running');
  // Saved, whatever run was on screen before.
  assert.equal(dnaCheckState(since, makeData({ run: saved })), 'saved');
  assert.equal(dnaCheckState(since, makeData({ run: null })), 'lost');
  assert.equal(
    dnaCheckState(since, makeData({ run: { ...saved, created_at: '2026-12-12T10:00:00.000Z' } })),
    'lost',
  );
});
