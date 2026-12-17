import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DayBrief, DayItem } from '../shared/assistant';
import { readRoute } from '../src/navigation';
import { pageContext, requestKey } from '../src/assistant/pageContext';
import { DayBriefView } from '../src/assistant/DayBriefView';
import { Answer } from '../src/assistant/Answer';
import { Chat, ChatNotice, Composer, settleChat, suggestions } from '../src/assistant/Chat';
import { ThreadList } from '../src/assistant/ThreadList';

test('pageContext identifies the open company, list and active project on Today', () => {
  for (const view of ['leads', 'review']) {
    assert.deepEqual(pageContext(readRoute(`#projects/2/${view}/7/profile`), 2), {
      view,
      project_id: 2,
      company_id: 7,
    });
  }
  assert.deepEqual(pageContext(readRoute('#projects/2/leads?stage=NEW'), 2), {
    view: 'leads',
    project_id: 2,
    company_id: null,
  });
  assert.deepEqual(pageContext(readRoute('#today'), 3), {
    view: 'today',
    project_id: 3,
    company_id: null,
  });
});

test('assistant list links replace the previous search and queue but keep explicit filters', async (t) => {
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith('.css')
        ? { format: 'module', source: '', shortCircuit: true }
        : next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { listFiltersFromQuery, defaultListFilters } = await import('../src/Leads');
  const link = 'assignee=none&lead_status=NEW';
  const filters = listFiltersFromQuery(link, false)!;
  assert.equal(filters.search, '');
  assert.equal(filters.status, 'ALL');
  assert.deepEqual(filters.facets.assignee, ['none']);
  assert.deepEqual(filters.facets.lead_status, ['NEW']);
  const explicit = listFiltersFromQuery(link + '&search=North&status=RESEARCH_QUEUE', false)!;
  assert.equal(explicit.search, 'North');
  assert.equal(explicit.status, 'RESEARCH_QUEUE');
  assert.equal(listFiltersFromQuery(link, true)?.status, 'REVIEW_QUEUE');
  assert.equal(listFiltersFromQuery('setup=import', false), null);
  assert.deepEqual(defaultListFilters(false, 'admin').facets.assignee, []);
  assert.deepEqual(defaultListFilters(false, 'researcher').facets.assignee, ['me']);
  assert.equal(defaultListFilters(true, 'researcher').status, 'REVIEW_QUEUE');
});

const source = (file: string) => readFileSync(new URL('../src/' + file + '.tsx', import.meta.url), 'utf8');

test('repeated Show and menu clicks request fresh list filters even without a hash change', () => {
  const app = source('App');
  const panel = source('assistant/AssistantPanel');
  const leads = source('Leads');
  assert.ok(app.includes('listRequest={listRequest}'));
  assert.ok(app.includes("setListRequest({ query: '' })"));
  assert.ok(app.includes('onRepeatList={() => setListRequest({ query: route.query })}'));
  assert.ok(panel.includes('link.hash === window.location.hash'));
  assert.ok(panel.includes('onRepeatList()'));
  assert.ok(leads.includes('[filters, listRequest,'));
});

test('the scoped draft stays mounted when the dialog closes and resets on identity changes', () => {
  const app = source('App');
  const panel = source('assistant/AssistantPanel');
  const mount = app.match(/<AssistantPanel\s[^>]+/)?.[0] ?? '';
  assert.ok(!app.includes('assistantContext && assistant.open &&'));
  assert.ok(mount.includes('key={`${assistantProject.id}:${user.id}:${user.role}:${viewAs?.id}`}'));
  assert.ok(mount.includes('open={assistant.open}'));
  assert.ok(/const \[draft, setDraft\] = useState\(''\);\s+if \(!open/.test(panel));
  assert.ok(!source('assistant/Chat').includes('const [draft, setDraft] = useState'));
  assert.doesNotMatch(panel, /localStorage[^\n]*draft/i);
});

test('Settings, Projects and Welcome have no assistant context', () => {
  for (const hash of ['#settings', '#projects', '#welcome']) {
    assert.equal(pageContext(readRoute(hash), 2), null);
  }
});

test('request keys separate projects, companies, views, accounts, viewed people and threads', () => {
  const context = pageContext(readRoute('#projects/2/leads/7/profile'), 2);
  assert.ok(context);
  const keys = [
    requestKey(context, 1, null, null),
    requestKey({ ...context, project_id: 3 }, 1, null, null),
    requestKey({ ...context, company_id: 8 }, 1, null, null),
    requestKey({ ...context, view: 'review' }, 1, null, null),
    requestKey(context, 2, null, null),
    requestKey(context, 1, 4, null),
    requestKey(context, 1, 5, null),
    requestKey(context, 1, null, 'one'),
    requestKey(context, 1, null, 'two'),
  ];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(requestKey({ ...context }, 1, null, null), keys[0]);
});

function item(id: string, title: string): DayItem {
  return {
    id,
    title,
    reason: 'Next on your list.',
    count: 1,
    href: '#projects/2/leads/7/profile',
    action: 'Open',
  };
}

function render(top: DayItem[], more: DayItem[] = [], empty: string | null = null) {
  const brief: DayBrief = {
    person: { id: 4, name: 'Dana', role: 'researcher' },
    today: '2026-12-17',
    top,
    more,
    empty,
  };
  return renderToStaticMarkup(createElement(DayBriefView, { brief }));
}

test('DayBriefView keeps the top three in order and puts the rest under More', () => {
  const html = render(
    [
      { ...item('replies', 'Answer 1 reply'), href: '#projects/2/inbox', action: 'Show' },
      item('hand_over', "Review North's reply"),
      item('review_check', 'Decide on West'),
    ],
    [item('to_check', 'Check East')],
  );
  assert.match(html, /Answer 1 reply.*Review North.*Decide on West.*More.*Check East/s);
  assert.match(html, /href="#projects\/2\/inbox"[^>]*>Show/);
  assert.match(html, /href="#projects\/2\/leads\/7\/profile"[^>]*>Open/);
  assert.match(html, /Next on your list\./);
});

test('DayBriefView shows the supplied empty message without a list or More', () => {
  for (const empty of ['You are all caught up.', 'Add your first companies to get started.']) {
    const html = render([], [], empty);
    assert.ok(html.includes(empty));
    assert.doesNotMatch(html, /<li\b|More/);
  }
});

test('DayBriefView escapes company names and omits More when there is no overflow', () => {
  const html = render([item('to_check', 'Check <East> & "West"')]);
  assert.match(html, /Check &lt;East&gt; &amp; &quot;West&quot;/);
  assert.doesNotMatch(html, /<East>|More/);
});

test('Answer renders paragraphs, bold and both kinds of list', () => {
  const content = 'First **check**.\n\nNext paragraph.\n- One\n* **Two**\n\n1. First\n2. Last';
  const html = renderToStaticMarkup(createElement(Answer, { content, links: [] }));
  assert.match(html, /<p>First <strong>check<\/strong>\.<\/p><p>Next paragraph\.<\/p>/);
  assert.match(html, /<ul><li>One<\/li><li><strong>Two<\/strong><\/li><\/ul>/);
  assert.match(html, /<ol><li>First<\/li><li>Last<\/li><\/ol>/);
});

test('HTML, Markdown links, images and URLs stay text. Only server company links open', () => {
  const content =
    '<img src=x> [open](javascript:alert(1)) ![pic](https://example.org) https://example.org';
  const links = [{ label: '<West>', href: '#projects/2/leads/7/profile' }];
  const html = renderToStaticMarkup(createElement(Answer, { content, links }));
  assert.ok(html.includes(content.replace('<img src=x>', '&lt;img src=x&gt;')));
  assert.doesNotMatch(html, /<img/);
  assert.equal(html.match(/<a /g)?.length, 1);
  assert.match(html, /href="#projects\/2\/leads\/7\/profile"[^>]*>&lt;West&gt;<\/a>/);
});

const today = { project_id: 2, view: 'today', company_id: null } as const;
const idle = () => {};

test('the brief is visible before chat loads and in View as', () => {
  for (const viewing of [true, false]) {
    const html = renderToStaticMarkup(
      createElement(Chat, {
        context: today, accountId: 1, viewing, draft: '', setDraft: idle, children: 'Your day',
      }),
    );
    assert.match(html, viewing ? /Your day.*viewing as/s : /Your day.*Loading chat/s);
    assert.doesNotMatch(html, /textarea|Send|Conversations/);
  }
});

test('suggestions follow the open company, search pages and day on other pages', () => {
  for (const view of ['today', 'calls', 'leads', 'review', 'pipeline'] as const) {
    const questions = suggestions({ ...today, view });
    assert.ok(questions.length > 0 && questions.length <= 3);
    assert.match(questions.join(' '), ['today', 'calls'].includes(view) ? /today/ : /companies/);
    const company = suggestions({ ...today, view, company_id: 7 });
    assert.ok(company.length > 0 && company.length <= 3);
    assert.match(company.join(' '), /this company/);
  }
});

test('chat is unavailable while loading, locked, off, viewing as someone else or after a status failure', () => {
  for (const [state, note] of [
    ['loading', /Loading/],
    ['locked', /not switched on/],
    ['off', /not switched on/],
    ['viewing', /viewing as/],
    ['failed', /Retry/],
  ] as const) {
    const html = renderToStaticMarkup(createElement(ChatNotice, { state, retry: idle }));
    assert.match(html, note);
    assert.doesNotMatch(html, /textarea|Send|Conversations/);
  }
});

function composer(draft: string, waiting = false, error = '') {
  return renderToStaticMarkup(
    createElement(Composer, {
      draft,
      waiting,
      error,
      setDraft: idle,
      send: idle,
      questions: suggestions(today),
    }),
  );
}

test('ready chat offers questions, limits text and explains what is sent', () => {
  const html = composer('');
  assert.ok(html.includes(suggestions(today)[0]));
  assert.match(html, /maxLength="4000"/i);
  assert.match(html, /disabled="">Send/);
  assert.ok(
    html.includes(
      'AI can be wrong. Check before you act. What you type, and website quotes that may include names, are sent to the AI provider.',
    ),
  );
  assert.doesNotMatch(composer('Ask me'), /disabled|Looking…/);
});

test('waiting and failed turns retain the text and only waiting blocks resubmission', () => {
  const waiting = composer('Why <East>?', true);
  assert.match(waiting, /Looking…/);
  assert.match(waiting, /Why &lt;East&gt;\?/);
  assert.match(waiting, /disabled="">Send/);
  for (const error of [
    'Wait for the current answer.',
    'Too many messages.',
    'The assistant could not answer. Your message was not lost. Try again.',
  ]) {
    const failed = composer('Why <East>?', false, error);
    assert.ok(failed.includes(error));
    assert.match(failed, /Why &lt;East&gt;\?/);
    assert.doesNotMatch(failed, /disabled|Looking…/);
  }
});

test('conversation list offers open, delete and older only when available', () => {
  const actions = { open: idle, remove: idle, older: idle, busy: false };
  const html = renderToStaticMarkup(
    createElement(ThreadList, {
      ...actions,
      threads: [{ id: 'a', title: 'Why <East>?' }],
      next_before: 'a',
    }),
  );
  assert.match(html, /Why &lt;East&gt;\?/);
  assert.match(html, /Delete/);
  assert.match(html, /Older/);
  const empty = renderToStaticMarkup(
    createElement(ThreadList, {
      ...actions,
      threads: [],
      next_before: null,
    }),
  );
  assert.match(empty, /No conversations/);
  assert.doesNotMatch(empty, /Delete|Older/);
});

test('a changed request key drops late successes and failures, even if the transport ignores abort', async () => {
  const results: string[] = [];
  const record = (value: string) => results.push(value);
  const old = new AbortController();
  const success = settleChat(old.signal, Promise.resolve('old answer'), record, record);
  const failure = settleChat(old.signal, Promise.reject(new Error('old failure')), record, record);
  old.abort();
  await Promise.all([success, failure]);
  const current = new AbortController();
  await settleChat(current.signal, Promise.resolve('answer'), record, record);
  await settleChat(current.signal, Promise.reject(new Error('failed')), record, record);
  assert.deepEqual(results, ['answer', 'failed']);
});
