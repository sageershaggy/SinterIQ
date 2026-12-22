import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DayBrief, DayItem } from '../shared/assistant';
import { ActionCard, ActionView, saveAction, type Action, type CardState } from '../src/assistant/ActionCard';
import {
  api,
  ApiError,
  createSseParser,
  setSession,
  StreamError,
  streamPost,
  type StreamEvent,
} from '../src/api';
import { readRoute } from '../src/navigation';
import { chatDestination, consumeChatLink, keepsConversation, pageContext, requestKey } from '../src/assistant/pageContext';
import { DayBriefView } from '../src/assistant/DayBriefView';
import { Answer } from '../src/assistant/Answer';
import { BriefButton, BriefLauncher } from '../src/assistant/CompanyBrief';
import {
  applyLiveEvent,
  Chat,
  ChatNotice,
  Composer,
  LiveTurnView,
  pollSavedTurn,
  sendLiveTurn,
  settleChat,
  TOOL_LABELS,
  toolStepLabel,
  updateCard,
  type LiveTurn,
} from '../src/assistant/Chat';
import { followUps, starters } from '../src/assistant/Starters';
import { ThreadList } from '../src/assistant/ThreadList';
import { ChoiceCard } from '../src/assistant/ChoiceCard';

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
  assert.match(app, /onRepeatList=\{\(\) => \{[^]*?setListRequest\(\{ query: route.query \}\)[^]*?setListVisit/);
  assert.match(app, /const listKey = .*route.query.*listVisit/);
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

test('moving to another record keeps the conversation when a card is open or a chat link was used', () => {
  const card = (status: string) => ({ author: 'assistant', action: { status } });
  assert.equal(keepsConversation([card('waiting')], false), true);
  assert.equal(keepsConversation([card('processing')], false), true);
  assert.equal(keepsConversation([card('done')], false), false);
  assert.equal(keepsConversation([card('expired')], false), false);
  assert.equal(keepsConversation([{ author: 'person' }], false), false);
  assert.equal(keepsConversation([], true), true);
  const chat = source('assistant/Chat');
  assert.doesNotMatch(chat, /<Conversation key=\{page\.context\.company_id\}/);
  assert.match(chat, /keepsConversation\(/);
});

test('only a chat link to the next company and view keeps a thread, once', () => {
  const context = (hash: string) => pageContext(readRoute(hash), 2)!;
  const company = context('#projects/2/leads/7/profile');
  const list = context('#projects/2/leads');
  const next = context('#projects/2/leads/8/profile');
  for (const target of [
    chatDestination('#projects/2/leads/7/calls', company),
    chatDestination('#projects/2/leads?stage=NEW', list),
    chatDestination('#projects/2/leads/9/profile', company),
    chatDestination('#projects/2/review/8/profile', company),
  ]) {
    const link = { current: target };
    assert.equal(keepsConversation([], consumeChatLink(link, next)), false);
    assert.equal(link.current, null);
  }
  const link = { current: chatDestination('#projects/2/leads/8/profile', company) };
  assert.equal(keepsConversation([], consumeChatLink(link, next)), true);
  assert.equal(keepsConversation([], consumeChatLink(link, company)), false);
});

test('server expiry on confirm or decline retains a renewable proposal in the conversation', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'This change expired. Ask again.' }, { status: 409 }),
  );
  for (const command of ['confirm', 'cancel'] as const) {
    const action = { ...proposal, retry_thread_id: 'thread' };
    let history: Parameters<typeof updateCard>[0] = {
      messages: [{ author: 'assistant', action, content: 'Proposal', links: [] }],
      next_before: null,
    };
    let state: CardState = { action };
    await saveAction(base, state, command, undefined, new AbortController().signal,
      (next) => (state = next), idle, (next) => (history = updateCard(history, next)));
    assert.equal(keepsConversation(history.messages, false), false);
    assert.equal(state.action.status, 'expired');
    assert.equal(history.messages.length, 1);
    const card = renderToStaticMarkup(createElement(ActionCard, {
      action: history.messages[0].action!, base, onChanged: idle, onRetry: idle,
    }));
    assert.match(card, /This proposal expired.*Prepare updated proposal/s);
    assert.doesNotMatch(card, />Confirm</);
  }
});

test('navigating to another company retains a pending card only until confirm or cancel', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/brief')) return Response.json({ top: [] });
    return Response.json({
      action: { ...proposal, status: url.endsWith('/confirm') ? 'done' : 'cancelled' },
    });
  });
  for (const command of ['confirm', 'cancel'] as const) {
    let history: Parameters<typeof updateCard>[0] = {
      messages: [{ author: 'assistant', action: proposal, content: '', links: [] }],
      next_before: null,
    };
    assert.equal(keepsConversation(history.messages, false), true);
    await saveAction(
      base,
      { action: proposal },
      command,
      undefined,
      new AbortController().signal,
      idle,
      idle,
      (saved) => {
        history = updateCard(history, saved);
      },
    );
    assert.equal(keepsConversation(history.messages, false), false);
  }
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

test('brief buttons follow the active role and company stage', () => {
  const render = (stage: string, canAskWhy: boolean) =>
    renderToStaticMarkup(
      createElement(
        BriefLauncher.Provider,
        { value: { canAskWhy, launch: () => {} } },
        createElement(BriefButton, { id: 5, stage }),
      ),
    );
  for (const stage of ['NEW', 'ASSIGNED', 'QUALIFIED']) {
    assert.match(render(stage, true), /Why contact this company now/);
    assert.equal(render(stage, false), '');
  }
  assert.match(render('CALL_BOOKED', false), /Prepare for this call/);
  assert.equal(render('LOST', true), '');
  assert.equal(renderToStaticMarkup(createElement(BriefButton, { id: 5, booked: true })), '');
});

test('brief cards show headings and sources, drop unsourced rows and offer copy', () => {
  const content =
    '## Why now\n- Hiring [Signal #4]\n- Unsupported\n\n## Next step\n- Take it [Company flow]';
  const html = renderToStaticMarkup(
    createElement(Answer, { skill: 'why-now', content, links: [] }),
  );
  assert.match(html, /<h3>Why now<\/h3>.*Hiring.*Signal #4.*<h3>Next step<\/h3>.*Take it/s);
  assert.match(html, /Copy brief/);
  assert.doesNotMatch(html, /Unsupported/);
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
        canAssign: false, onChanged: idle,
      }),
    );
    assert.match(html, viewing ? /Your day.*viewing as/s : /Your day.*Loading chat/s);
    assert.doesNotMatch(html, /textarea|Send|Conversations/);
  }
});

test('suggestions follow the open company, search pages and day on other pages', () => {
  for (const view of ['today', 'calls', 'leads', 'review', 'pipeline'] as const) {
    const questions = starters({ ...today, view }).map((s) => s.text);
    assert.ok(questions.length > 0 && questions.length <= 5);
    assert.match(questions.join(' '), ['today', 'calls'].includes(view) ? /today/ : /companies/);
    const company = starters({ ...today, view, company_id: 7 }).map((s) => s.text);
    assert.ok(company.length > 0 && company.length <= 5);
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
      questions: followUps(today, undefined),
    }),
  );
}

test('ready chat offers questions, limits text and explains what is sent', () => {
  const html = composer('');
  assert.ok(html.includes(followUps(today, undefined)[0].label));
  assert.match(html, /maxLength="4000"/i);
  assert.match(html, /<button[^>]*type="submit"[^>]*aria-label="Send"[^>]*disabled=""/);
  assert.ok(
    html.includes(
      'AI can be wrong. Check before you act. What you type, and website quotes that may include names, are sent to the AI provider.',
    ),
  );
  assert.doesNotMatch(composer('Ask me'), /disabled|aria-busy/);
});

test('waiting and failed turns retain the text and only waiting blocks resubmission', () => {
  const waiting = composer('Why <East>?', true);
  // Without a way to stop, Send stays in place as a disabled, busy button.
  assert.match(
    waiting,
    /<button[^>]*type="submit"[^>]*aria-label="Waiting for the answer"[^>]*aria-busy="true"[^>]*disabled=""/,
  );
  assert.match(waiting, /Why &lt;East&gt;\?/);
  for (const error of [
    'Wait for the current answer.',
    'Too many messages.',
    'The assistant could not answer. Your message was not lost. Try again.',
  ]) {
    const failed = composer('Why <East>?', false, error);
    assert.ok(failed.includes(error));
    assert.match(failed, /Why &lt;East&gt;\?/);
    assert.doesNotMatch(failed, /disabled|aria-busy/);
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

const sami = { account_id: 5, name: 'Sami Sales', open_count: 2 };
const dana = { account_id: 6, name: 'Dana', open_count: 1 };
const pine = { id: 7, name: 'Pinecrest Machinery' };
const proposal: Action = {
  id: 'one',
  kind: 'sales',
  status: 'waiting',
  left_out: 0,
  groups: [{ ...sami, companies: [pine] }],
  choices: [sami, dana],
};
const base = '/projects/2/assistant';

async function card(state: CardState, selected?: number) {
  return renderToStaticMarkup(
    createElement(ActionView, { ...state, selected, choose: idle, save: idle }),
  );
}

test('API errors preserve HTTP status and the server message', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'Taken.' }, { status: 409 }),
  );
  await assert.rejects(
    api(base),
    (e) =>
      e instanceof Error && e instanceof ApiError && e.status === 409 && e.message === 'Taken.',
  );
});

test('one company follows Someone else, which is hidden when nobody else can take it', async () => {
  const html = await card({ action: proposal });
  assert.match(html, /Give Pinecrest Machinery to Sami Sales \(2 open companies\)/);
  assert.match(html, /IMT wants to: assign.*<dl.*<dt.*<dd/s);
  assert.match(html, /Someone else.*<select.*Confirm.*Decline/s);
  assert.doesNotMatch(html, /left out|#5/);
  const changed = await card({ action: proposal }, 6);
  assert.match(changed, /Give Pinecrest Machinery to Dana \(1 open company\)/);
  const alone = await card({ action: { ...proposal, choices: [sami] } });
  assert.match(alone, /to Sami Sales \(2 open companies\).*Confirm/s);
  assert.doesNotMatch(alone, /<select|Someone else/);
});

test('card claims are labelled as IMT’s and never invented', async () => {
  assert.doesNotMatch(await card({ action: proposal }), /Confidence/);
  const html = await card({ action: { ...proposal, reason: 'Found <proof>', confidence: 0 } });
  assert.match(html, /IMT’s assessment · Found &lt;proof&gt; · Confidence 0/);
});

test('batches group escaped company names by person and show the number left out', async () => {
  const html = await card({
    action: {
      ...proposal,
      kind: 'bda',
      choices: [],
      left_out: 3,
      groups: [
        { ...sami, companies: [pine, { id: 8, name: '<East>' }] },
        { ...dana, companies: [{ id: 9, name: 'West' }] },
      ],
    },
  });
  assert.match(html, /Sami Sales.*Pinecrest Machinery.*&lt;East&gt;.*Dana.*West/s);
  assert.match(html, /3 more are left out/);
  assert.doesNotMatch(html, /<select|Someone else|<East>/);
});

test('partial assignments show the saved reason beside the skipped company', async () => {
  const html = await card({
    action: {
      ...proposal,
      status: 'done',
      groups: [{ ...sami, companies: [pine, { id: 8, name: 'East', skip: 'Company changed.' }] }],
    },
  });
  assert.match(html, /East.*Skipped. Company changed/);
  assert.match(html, /Assigned 1 of 2. Skipped 1/);
});

test('saving disables both buttons and the list, settled and expired cards have no controls', async () => {
  const saving = await card({ action: proposal, saving: true });
  assert.match(saving, /<select[^>]*disabled/);
  assert.equal(saving.match(/<button[^>]*disabled/g)?.length, 2);
  for (const status of ['done', 'expired', 'cancelled'] as const) {
    const html = await card({ action: { ...proposal, status, choices: [] } });
    assert.match(html, new RegExp(status, 'i'));
    assert.doesNotMatch(html, /<button|<select|Nothing else/);
  }
});

test('Confirm posts only the changed person, shows the saved result, refreshes and fetches Next once', async (t) => {
  const events: string[] = [];
  const done = {
    ...proposal,
    status: 'done',
    groups: [{ ...dana, companies: [pine] }],
    choices: [],
  };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    events.push(url);
    if (options.method === 'POST') {
      events.push(String(options.body));
      return Response.json({ action: done });
    }
    return Response.json({ top: [item('first', 'Call East'), item('second', 'Call West')] });
  });
  let state: CardState = { action: proposal };
  await saveAction(
    base,
    state,
    'confirm',
    6,
    new AbortController().signal,
    (value) => {
      state = value;
      events.push(value.action.status);
    },
    () => events.push('refresh'),
  );
  assert.deepEqual(events, [
    '/api' + base + '/actions/one/confirm',
    '{"account_id":6}',
    'done',
    'refresh',
    '/api' +
      base +
      '/brief?tz=' +
      encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
    'done',
  ]);
  const html = await card(state);
  assert.match(html, /✓ Confirmed ·/);
  assert.match(html, /Dana/);
  assert.match(html, /Next.*href="#projects\/2\/leads\/7\/profile".*Call East/s);
  assert.doesNotMatch(html, /Call West|Sami Sales|<button/);
});

test('Confirm keeps Done on a failed day request and explains an empty day', async (t) => {
  for (const fails of [true, false]) {
    const mock = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
      if (options.method === 'POST')
        return Response.json({ action: { ...proposal, status: 'done' } });
      if (fails) throw new TypeError('offline');
      return Response.json({ top: [] });
    });
    let state: CardState = { action: proposal };
    await saveAction(
      base,
      state,
      'confirm',
      5,
      new AbortController().signal,
      (s) => (state = s),
      idle,
    );
    assert.equal(mock.mock.calls[0].arguments[1]?.body, '{}');
    assert.equal(mock.mock.callCount(), 2);
    const html = await card(state);
    assert.match(html, /✓ Confirmed ·/);
    assert.equal(html.includes('Nothing else is waiting.'), !fails);
    assert.doesNotMatch(html, /<button|offline/);
    mock.mock.restore();
  }
});

test('Decline ignores the selection and respects a Confirm from another tab', async (t) => {
  for (const status of ['cancelled', 'done']) {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ action: { ...proposal, status }, top: [] }),
    );
    let state: CardState = { action: proposal };
    let changes = 0;
    await saveAction(
      base,
      state,
      'cancel',
      6,
      new AbortController().signal,
      (s) => (state = s),
      () => changes++,
    );
    const [url, options] = mock.mock.calls[0].arguments;
    assert.equal(url, '/api' + base + '/actions/one/cancel');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.body, '{}');
    assert.equal(state.action.status, status);
    assert.equal(changes, status === 'done' ? 1 : 0);
    assert.equal(mock.mock.callCount(), 1 + changes);
    mock.mock.restore();
  }
});

test('400 and network errors allow another Confirm, 409 leaves only Decline enabled', async (t) => {
  for (const status of [400, 409, 0]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      if (!status) throw new TypeError('offline');
      return Response.json({ error: 'The person changed.' }, { status });
    });
    let state: CardState = { action: proposal };
    await saveAction(
      base,
      state,
      'confirm',
      undefined,
      new AbortController().signal,
      (s) => (state = s),
      () => assert.fail('failed action refreshed'),
    );
    const html = await card(state);
    assert.match(html, status ? /The person changed\./ : /try again/i);
    assert.equal(/<button[^>]*disabled[^>]*>Confirm/.test(html), status === 409);
    assert.match(html, />Confirm<.*>Decline</s);
    assert.doesNotMatch(html, /<button[^>]*disabled[^>]*>Decline/);
    mock.mock.restore();
  }
});

test('only managers get assignment cards while owners can see other changes, keyed by action across older messages', () => {
  const panel = source('assistant/AssistantPanel');
  const chat = source('assistant/Chat');
  assert.ok(panel.includes("canAssign={realUser.role === 'admin' && !viewAs}"));
  assert.ok(chat.includes('key={message.action?.id ?? i}'));
  assert.ok(chat.includes('canAssign || message.action.change'));
  assert.match(source('assistant/ActionCard'), /\.focus\(\)/);
});

test('after assignment the panel refreshes the open page including company details', () => {
  const app = source('App');
  assert.match(app, /<AssistantPanel\s[\s\S]*?onChanged=\{reload\}/);
  for (const name of ['Today', 'Leads', 'SalesLeads', 'Calls', 'Campaigns']) {
    assert.match(app, new RegExp('<' + name + '\\s[^>]*refresh=\\{refresh\\}'), name);
  }
  // An open reply draft must survive, and an assignment changes nothing in the inbox.
  assert.doesNotMatch(app, /<Inbox\s[^>]*refresh=/);
  assert.match(source('Leads'), /<LeadDetail\s[\s\S]*?refresh=\{refresh\}/);
});

test('Confirm never sends a stale choice absent from the displayed list or a batch override', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'No longer available.' }, { status: 409 }),
  );
  for (const action of [
    { ...proposal, choices: [sami] },
    { ...proposal, groups: [{ ...sami, companies: [pine, { id: 9, name: 'West' }] }], choices: [] },
  ]) {
    await saveAction(base, { action }, 'confirm', 6, new AbortController().signal, idle, idle);
  }
  assert.deepEqual(
    mock.mock.calls.map((call) => call.arguments[1]?.body),
    ['{}', '{}'],
  );
});

test('an unreadable Confirm reply keeps the proposal available for retry', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(''));
  let state: CardState = { action: proposal };
  await saveAction(
    base,
    state,
    'confirm',
    undefined,
    new AbortController().signal,
    (s) => (state = s),
    () => assert.fail('unknown result refreshed'),
  );
  const html = await card(state);
  assert.match(html, /try again/i);
  assert.match(html, />Confirm</);
  assert.doesNotMatch(html, /disabled|Done/);
});

test('the selector, Confirm and Decline invoke their respective handlers', async () => {
  const events: (string | number)[] = [];
  const record = (value: string | number) => events.push(value);
  const view = ActionView({ action: proposal, choose: record, save: record });
  function visit(node: ReactNode) {
    Children.forEach(node, (child) => {
      if (
        !isValidElement<{
          children?: ReactNode;
          onChange: (event: { target: { value: string } }) => void;
          onClick: () => void;
        }>(child)
      )
        return;
      if (child.type === 'select') child.props.onChange({ target: { value: '6' } });
      if (child.type === 'button') {
        events.push(String(child.props.children));
        child.props.onClick();
      }
      visit(child.props.children);
    });
  }
  visit(view);
  assert.deepEqual(events, [6, 'Confirm', 'confirm', 'Decline', 'cancel']);
});

test('closing the panel during Confirm still refreshes the page and leaves the card alone', async (t) => {
  const controller = new AbortController();
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort();
    return Response.json({ action: { ...proposal, status: 'done' } });
  });
  let changed = 0;
  await saveAction(base, { action: proposal }, 'confirm', undefined, controller.signal, () => assert.fail('closed'), () => {
    changed++;
  });
  assert.equal(changed, 1);
  assert.equal(mock.mock.callCount(), 1);
});

test('change cards show both values, skipped rows, forms and the draft boundary',()=>{
 function render(request:NonNullable<Action['change']>['request']){
 const action:Action={kind:request.kind,id:'1',status:'waiting',groups:[],choices:[],left_out:0,
 change:{title:'Proposal',request,rows:[{id:1,name:'Alpha',before:'Assigned',after:'Qualified'},{id:2,name:'Beta',before:'New',after:'',skip:'Check first'}]}};
 return renderToStaticMarkup(createElement(ActionCard,{action,base,onChanged:idle}));
 }
 const handoff=render({kind:'handoff',note:'Ask about samples'});
 assert.match(handoff,/IMT wants to: proposal.*<dl.*<dt.*Alpha.*<dd/s);
 assert.match(handoff,/Assigned → Qualified/);
 assert.match(handoff,/Skip — Check first/);
 assert.match(handoff,/<textarea[^>]*required.*Ask about samples/);
 assert.match(render({kind:'stage',to:'NOT_A_FIT'}),/name="reason"/);
 assert.match(render({kind:'later'}),/type="date"/);
 const draft=render({kind:'draft',mode:'first',subject:'Samples',body:'<script>test</script>'});
 assert.match(draft,/Confirm and open composer/);
 assert.doesNotMatch(draft,/<script>|>Send</);
});

test('Undo appears on recent eligible change and assignment cards and disappears on expiry', () => {
  const task: Action = {
    kind: 'task_create', id: '1', status: 'done', groups: [], choices: [], left_out: 0,
    change: {
      title: 'Create task', request: { kind: 'task_create', title: 'Review samples' },
      rows: [{ id: 1, name: 'Alpha', before: 'New task', after: 'Review samples' }],
    },
  };
  for (const card of [task, proposal]) {
    const render = (undo_until?: number, status: Action['status'] = 'done') =>
      renderToStaticMarkup(createElement(ActionCard, {
        action: { ...card, status, undo_until }, base, onChanged: idle,
      }));
    assert.match(render(Date.now() + 600000), />Undo · 10 min</);
    assert.doesNotMatch(render(), />Undo/);
    assert.doesNotMatch(render(Date.now() - 1), />Undo/);
    assert.match(render(undefined, 'undone'), /Undone/);
  }
});

test('SSE parser handles chunks split mid-line, CRLF, comments and ignores unknown events', () => {
  const seen: StreamEvent[] = [];
  const parser = createSseParser((event) => seen.push(event));
  const chunks = [
    ': keepalive\r\n\r\n',
    'ev',
    'ent: ack\r\ndata: {"type":"a',
    'ck"}\r\n\r\nevent: future_notice\ndata: {"x":1}\n\n',
    'event: step\ndata: {"tool":"get_company","state":"running"}\n\n',
    'event: delta\ndata: {"text":"Hel',
    'lo"}\n\nevent: delta_reset\ndata: {}\n\n',
    'event: final\ndata: {"thread_id":"t1","message":{"author":"assistant","content":"Done","links":[]}}\r',
    '\n\r\n',
  ];
  for (const chunk of chunks) parser.feed(chunk);
  parser.end();
  assert.deepEqual(
    seen.map((e) => e.event),
    ['ack', 'step', 'delta', 'delta_reset', 'final'],
  );
  assert.deepEqual(seen[2].data, { text: 'Hello' });
  assert.equal(parser.hasTerminal, true);
});

test('SSE parser rejects malformed frames and EOF without a terminal event', () => {
  for (const bad of [
    'not a valid sse line\n\n',
    'data: {"no_event":true}\n\n',
    'event: delta\ndata: {broken\n\n',
    'event: step\n\n',
    'event: step\ndata: {"tool":123,"state":"running"}\n\n',
  ]) {
    const parser = createSseParser(() => {});
    assert.throws(
      () => parser.feed(bad),
      (err) => err instanceof StreamError && err.code === 'malformed',
      bad,
    );
  }
  const missingTerminal = createSseParser(() => {});
  missingTerminal.feed('event: ack\ndata: {"type":"ack"}\n\nevent: thinking\ndata: {"pass":1}\n\n');
  assert.throws(
    () => missingTerminal.end(),
    (err) => err instanceof StreamError && err.code === 'incomplete',
  );
  const truncated = createSseParser(() => {});
  truncated.feed('event: ack\ndata: {"type":"ack"}\n\nevent: delta\ndata: {"te');
  assert.throws(
    () => truncated.end(),
    (err) => err instanceof StreamError && err.code === 'incomplete',
  );
});

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

test('streamPost sends CSRF/Accept headers, streams split chunks, and falls back to JSON', async (t) => {
  setSession({ user: null, csrf_token: 'csrf-123', setup_required: false, view_as: null });
  t.after(() => setSession({ user: null, csrf_token: '', setup_required: false, view_as: null }));

  let captured: { url: string; init: RequestInit } | null = null;
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    captured = { url, init };
    return sseResponse([
      'event: ack\ndata: {"type":"ack"}\n\nevent: ste',
      'p\ndata: {"tool":"get_my_day","state":"running"}\n\n',
      'event: unknown_evt\ndata: {"ignored":true}\n\n',
      'event: final\ndata: {"thread_id":"t-1","message":{"author":"assistant","content":"Ready","links":[]}}\n\n',
    ]);
  });
  const events: string[] = [];
  const res = await streamPost<{ thread_id: string; message: { content: string } }>(
    base + '/messages',
    { text: 'Hi' },
    { onEvent: (e) => events.push(e.event) },
  );
  assert.equal(captured!.url, '/api' + base + '/messages');
  assert.equal(captured!.init.credentials, 'same-origin');
  const headers = new Headers(captured!.init.headers);
  assert.equal(headers.get('X-Requested-With'), 'Innovista');
  assert.equal(headers.get('X-CSRF-Token'), 'csrf-123');
  assert.equal(headers.get('Accept'), 'text/event-stream');
  assert.deepEqual(events, ['ack', 'step', 'final']);
  assert.equal(res.streamed, true);
  if (res.streamed && res.terminal === 'final') {
    assert.equal(res.data.thread_id, 't-1');
    assert.equal(res.data.message.content, 'Ready');
  } else {
    assert.fail('expected final stream result');
  }
  mock.mock.restore();

  const jsonMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ thread_id: 't-2', message: { author: 'assistant', content: 'Plain', links: [] } }),
  );
  const fallback = await streamPost<{ thread_id: string }>(
    base + '/messages',
    { text: 'Hi' },
    { onEvent: () => assert.fail('non-streaming response should not emit SSE events') },
  );
  assert.equal(fallback.streamed, false);
  if (!fallback.streamed) assert.equal(fallback.data.thread_id, 't-2');
  jsonMock.mock.restore();
});

test('streamPost surfaces server SSE error events as ApiError and rejects missing terminal', async (t) => {
  const errMock = t.mock.method(globalThis, 'fetch', async () =>
    sseResponse(['event: ack\ndata: {}\n\nevent: error\ndata: {"status":429,"error":"Too many messages."}\n\n']),
  );
  await assert.rejects(
    streamPost(base + '/messages', { text: 'Hi' }, { onEvent: () => {} }),
    (e) => e instanceof ApiError && e.status === 429 && e.message === 'Too many messages.',
  );
  errMock.mock.restore();

  const eofMock = t.mock.method(globalThis, 'fetch', async () =>
    sseResponse(['event: ack\ndata: {}\n\nevent: delta\ndata: {"text":"Partial"}\n\n']),
  );
  await assert.rejects(
    streamPost(base + '/messages', { text: 'Hi' }, { onEvent: () => {} }),
    (e) => e instanceof StreamError && e.code === 'incomplete',
  );
  eofMock.mock.restore();
});

test('tool label map gives friendly labels for known tools and a safe fallback for unknown ones', () => {
  assert.equal(toolStepLabel('get_company'), 'Reading the company');
  assert.equal(toolStepLabel('get_my_day'), 'Checking your day');
  assert.equal(toolStepLabel('find_companies'), 'Searching for companies');
  for (const [tool, label] of Object.entries(TOOL_LABELS)) {
    assert.equal(toolStepLabel(tool), label);
    assert.ok(label.length > 0 && !label.includes('_'));
  }
  for (const unknown of ['unknown', 'new_future_tool', 'toString', 'constructor', '']) {
    assert.equal(toolStepLabel(unknown), 'Looking something up');
  }
});

test('live turn state tracks steps, provisional deltas, reset and accessible Stop/live region', () => {
  let live: LiveTurn = {
    clientTurnId: 'turn-12345678',
    question: 'Check <Acme>?',
    freshThread: false,
    phase: 'connecting',
    steps: [],
    provisional: '',
  };
  live = applyLiveEvent(live, { event: 'ack', data: {} });
  assert.equal(live.phase, 'thinking');
  live = applyLiveEvent(live, { event: 'step', data: { tool: 'get_company', state: 'running' } });
  assert.equal(live.steps.length, 1);
  assert.equal(live.steps[0].label, 'Reading the company');
  assert.equal(live.steps[0].state, 'running');
  live = applyLiveEvent(live, { event: 'step', data: { tool: 'get_company', state: 'done' } });
  assert.equal(live.steps.length, 1);
  assert.equal(live.steps[0].state, 'done');
  live = applyLiveEvent(live, { event: 'delta', data: { text: 'First part' } });
  assert.equal(live.phase, 'answering');
  assert.equal(live.provisional, 'First part');
  live = applyLiveEvent(live, { event: 'delta_reset', data: {} });
  assert.equal(live.phase, 'thinking');
  assert.equal(live.provisional, '');
  live = applyLiveEvent(live, { event: 'delta', data: { text: 'Clean answer' } });

  const html = renderToStaticMarkup(createElement(LiveTurnView, { live }));
  assert.match(html, /Check &lt;Acme&gt;\?/);
  assert.match(html, /<ul[^>]*class="assistant-steps"[^>]*aria-live="polite"/);
  assert.match(html, /<details[^>]*><summary>✓ 1 lookup done · Show.*Reading the company/s);
  assert.match(html, /Clean answer/);

  const thinkingHtml = renderToStaticMarkup(
    createElement(LiveTurnView, { live: { ...live, phase: 'thinking', provisional: '' } }),
  );
  assert.match(thinkingHtml, /Thinking…/);

  const composerHtml = renderToStaticMarkup(
    createElement(Composer, {
      draft: 'Check Acme?',
      waiting: true,
      error: '',
      setDraft: idle,
      send: idle,
      stop: idle,
      questions: [],
    }),
  );
  // While answering, the round Send button becomes Stop, and Send is gone.
  assert.match(
    composerHtml,
    /<button[^>]*class="assistant-send is-stop"[^>]*type="button"[^>]*aria-label="Stop generating answer"/,
  );
  assert.doesNotMatch(composerHtml, /type="submit"/);
  for (const state of ['failed', 'refused']) {
    const next = applyLiveEvent(
      { ...live, steps: [] },
      { event: 'step', data: { tool: 'get_company', state } },
    );
    const view = renderToStaticMarkup(createElement(LiveTurnView, { live: next }));
    assert.doesNotMatch(view, /✓/);
    assert.match(view, state === 'failed' ? /couldn’t complete/ : /couldn’t use/);
    // Retry appears once the answer has finished, never as a dead button during it.
    assert.doesNotMatch(view, /Retry/);
    assert.doesNotMatch(view, /Failed|Refused/);
  }
});

test('choice controls and expired cards have keyboard actions and no stale Confirm', () => {
  const question = {
    question_id: 'id',
    question: 'Which companies?',
    multi: true,
    options: [
      { id: '1', label: 'Acme' },
      { id: '2', label: 'Beta' },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(ChoiceCard, { question, disabled: false, onAnswer: idle }),
  );
  assert.match(html, /type="checkbox"/);
  assert.match(html, /Prepare for 0 selected/);
  for (const status of ['expired', 'failed'] as const) {
    const card = renderToStaticMarkup(
      createElement(ActionCard, {
        action: { ...proposal, status, retry_thread_id: 'thread', retry_source_id: 1, failure_code: 'provider_error' },
        base,
        onChanged: idle,
        onRetry: idle,
        onEditRetry: idle,
      }),
    );
    assert.doesNotMatch(card, />Confirm</);
    assert.doesNotMatch(card, /Failed|provider_error/);
    assert.match(card, status === 'expired' ? /This proposal expired/ : /This assignment didn’t finish/);
    assert.match(card, status === 'expired' ? /Prepare updated proposal/ : /Try again.*Edit and retry/s);
  }
});

test('pollSavedTurn retries on 202, resolves on 200, and reports Ask again on 404 without POSTing', async (t) => {
  const calls: { url: string; method: string }[] = [];
  let attempt = 0;
  const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET' });
    attempt++;
    if (attempt < 3) return Response.json({ pending: true }, { status: 202 });
    return Response.json({
      thread_id: 't-saved',
      message: { author: 'assistant', content: 'Recovered', links: [] },
    });
  });
  const found = await pollSavedTurn(base, 'turn-12345678', new AbortController().signal, {
    intervalMs: 1,
    maxWaitMs: 500,
  });
  assert.equal(found.status, 'found');
  if (found.status === 'found') assert.equal(found.data.thread_id, 't-saved');
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.method === 'GET' && c.url === '/api' + base + '/turns/turn-12345678'));
  mock.mock.restore();

  const missingMock = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'This question has no saved answer. Ask again.' }, { status: 404 }),
  );
  const missing = await pollSavedTurn(base, 'turn-12345678', new AbortController().signal, {
    intervalMs: 1,
    maxWaitMs: 500,
  });
  assert.equal(missing.status, 'missing');
  if (missing.status === 'missing') assert.match(missing.error, /Ask again/);
  missingMock.mock.restore();
});

test('streamPost classifies definite server rejections as ApiError and gateway or unreadable responses as StreamError', async (t) => {
  for (const status of [400, 403, 409, 429]) {
    const mock = t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: `Rejected ${status}` }, { status }),
    );
    await assert.rejects(
      streamPost(base + '/messages', { text: 'Hi' }, { onEvent: () => {} }),
      (e) => e instanceof ApiError && e.status === status && e.message === `Rejected ${status}`,
    );
    mock.mock.restore();
  }

  for (const responseFactory of [
    () => new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
    () => Response.json({ error: 'Service Unavailable' }, { status: 503 }),
    () => new Response('', { status: 504 }),
    () => Response.json({ error: 'Internal Server Error' }, { status: 500 }),
    () => new Response('<html>Forbidden by proxy</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }),
    () => new Response('<html>Not JSON</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    () => new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => responseFactory());
    await assert.rejects(
      streamPost(base + '/messages', { text: 'Hi' }, { onEvent: () => {} }),
      (e) => e instanceof StreamError && !(e instanceof ApiError),
    );
    mock.mock.restore();
  }
});

test('sendLiveTurn recovers by polling GET /turns/:clientTurnId and never resends on non-definite failures', async (t) => {
  const saved = {
    thread_id: 't-recovered',
    message: { author: 'assistant', content: 'Recovered answer', links: [] },
  };
  const failures: Array<{ name: string; post: () => Promise<Response> }> = [
    {
      name: '502 HTML gateway',
      post: async () => new Response('<html>502</html>', { status: 502 }),
    },
    {
      name: '503 JSON gateway',
      post: async () => Response.json({ error: 'Unavailable' }, { status: 503 }),
    },
    {
      name: '504 empty gateway',
      post: async () => new Response('', { status: 504 }),
    },
    {
      name: 'unreadable 200 body',
      post: async () => new Response('<html>proxy</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    },
    {
      name: 'unreadable 403 body',
      post: async () => new Response('<html>proxy 403</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }),
    },
    {
      name: 'malformed SSE frame',
      post: async () => sseResponse(['event: ack\ndata: {}\n\nnot a valid sse line\n\n']),
    },
    {
      name: 'incomplete SSE stream',
      post: async () => sseResponse(['event: ack\ndata: {}\n\nevent: delta\ndata: {"text":"Part"}\n\n']),
    },
    {
      name: 'malformed final payload',
      post: async () => sseResponse(['event: final\ndata: {}\n\n']),
    },
    {
      name: 'network error',
      post: async () => {
        throw new TypeError('Failed to fetch');
      },
    },
  ];

  for (const scenario of failures) {
    const calls: Array<{ url: string; method: string }> = [];
    let pollCount = 0;
    let reconnecting = 0;
    const mock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const method = (init.method ?? 'GET').toUpperCase();
      calls.push({ url, method });
      if (method === 'POST') return scenario.post();
      pollCount++;
      if (pollCount === 1) return new Response('<html>502</html>', { status: 502 });
      if (pollCount === 2) return Response.json({ pending: true }, { status: 202 });
      return Response.json(saved);
    });
    const outcome = await sendLiveTurn<typeof saved>(
      base,
      { text: 'Check Acme', client_turn_id: 'turn-recover-1' },
      new AbortController().signal,
      {
        onReconnecting: () => reconnecting++,
        pollOptions: { intervalMs: 1, maxWaitMs: 500 },
      },
    );
    assert.equal(outcome.status, 'done', scenario.name);
    if (outcome.status === 'done') assert.deepEqual(outcome.data, saved, scenario.name);
    assert.equal(reconnecting, 1, scenario.name);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1, `${scenario.name}: never resend POST`);
    assert.equal(calls.filter((c) => c.method === 'GET').length, 3, scenario.name);
    assert.ok(
      calls
        .filter((c) => c.method === 'GET')
        .every((c) => c.url === '/api' + base + '/turns/turn-recover-1'),
      scenario.name,
    );
    mock.mock.restore();
  }
});

test('sendLiveTurn does not poll on definite server rejections or when stopped', async (t) => {
  const rejections: Array<{ name: string; post: () => Promise<Response>; expected: string }> = [
    {
      name: 'SSE error event 429',
      post: async () =>
        sseResponse(['event: ack\ndata: {}\n\nevent: error\ndata: {"status":429,"error":"Too many messages."}\n\n']),
      expected: 'Too many messages.',
    },
    {
      name: 'SSE error event 502',
      post: async () =>
        sseResponse(['event: error\ndata: {"status":502,"error":"The assistant could not answer."}\n\n']),
      expected: 'The assistant could not answer.',
    },
    {
      name: 'HTTP 400 JSON reply',
      post: async () => Response.json({ error: 'Invalid request.' }, { status: 400 }),
      expected: 'Invalid request.',
    },
    {
      name: 'HTTP 409 JSON reply',
      post: async () => Response.json({ error: 'Wait for the current answer.' }, { status: 409 }),
      expected: 'Wait for the current answer.',
    },
  ];

  for (const scenario of rejections) {
    let calls = 0;
    let reconnecting = 0;
    const mock = t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return scenario.post();
    });
    const outcome = await sendLiveTurn(
      base,
      { text: 'Check Acme', client_turn_id: 'turn-reject-1' },
      new AbortController().signal,
      {
        onReconnecting: () => reconnecting++,
        pollOptions: { intervalMs: 1, maxWaitMs: 500 },
      },
    );
    assert.deepEqual(outcome, { status: 'error', error: scenario.expected }, scenario.name);
    assert.equal(calls, 1, `${scenario.name}: must not poll`);
    assert.equal(reconnecting, 0, scenario.name);
    mock.mock.restore();
  }

  // Stop (abort) during POST must not poll or report an error.
  const controller = new AbortController();
  let calls = 0;
  const abortMock = t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    controller.abort();
    throw new DOMException('Aborted', 'AbortError');
  });
  const aborted = await sendLiveTurn(
    base,
    { text: 'Stop me', client_turn_id: 'turn-stop-1' },
    controller.signal,
    { pollOptions: { intervalMs: 1, maxWaitMs: 500 } },
  );
  assert.deepEqual(aborted, { status: 'aborted' });
  assert.equal(calls, 1);
  abortMock.mock.restore();

  // Stop (abort) while polling must exit cleanly without resending.
  const pollController = new AbortController();
  const methods: string[] = [];
  const pollAbortMock = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const method = (init.method ?? 'GET').toUpperCase();
    methods.push(method);
    if (method === 'POST') return new Response('<html>502</html>', { status: 502 });
    pollController.abort();
    return Response.json({ pending: true }, { status: 202 });
  });
  const pollAborted = await sendLiveTurn(
    base,
    { text: 'Stop during poll', client_turn_id: 'turn-stop-2' },
    pollController.signal,
    { pollOptions: { intervalMs: 1, maxWaitMs: 500 } },
  );
  assert.deepEqual(pollAborted, { status: 'aborted' });
  assert.deepEqual(methods, ['POST', 'GET']);
  pollAbortMock.mock.restore();
});

test('toggleAssistantMember sends revision and reloads the list on 409 conflict', async (t) => {
  const hooks = registerHooks({
    load(url, context, next) {
      return url.endsWith('.css')
        ? { format: 'module', source: '', shortCircuit: true }
        : next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { toggleAssistantMember } = await import('../src/ProjectAiSettings');

  const initial = {
    members: [
      { id: 1, name: 'Manager', role: 'admin' as const, allowed: true },
      { id: 2, name: 'Dana', role: 'researcher' as const, allowed: true },
      { id: 3, name: 'Sami', role: 'sales' as const, allowed: false },
    ],
    revision: 'rev-1',
  };
  const updated = {
    members: [
      { id: 1, name: 'Manager', role: 'admin' as const, allowed: true },
      { id: 2, name: 'Dana', role: 'researcher' as const, allowed: true },
      { id: 3, name: 'Sami', role: 'sales' as const, allowed: true },
    ],
    revision: 'rev-2',
  };

  // Normal save sends account_ids and revision.
  const saveCalls: Array<{ url: string; method: string; body?: string }> = [];
  const saveMock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    saveCalls.push({
      url,
      method: (init.method ?? 'GET').toUpperCase(),
      body: typeof init.body === 'string' ? init.body : undefined,
    });
    return Response.json(updated);
  });
  const saved = await toggleAssistantMember(2, initial, 3);
  assert.deepEqual(saved, { status: 'saved', data: updated });
  assert.deepEqual(saveCalls, [
    {
      url: '/api/projects/2/assistant/members',
      method: 'PUT',
      body: JSON.stringify({ account_ids: [2, 3], revision: 'rev-1' }),
    },
  ]);
  saveMock.mock.restore();

  // 409 conflict shows server message and immediately reloads the fresh list via GET.
  const reloaded = {
    members: [
      { id: 1, name: 'Manager', role: 'admin' as const, allowed: true },
      { id: 2, name: 'Dana', role: 'researcher' as const, allowed: false },
      { id: 3, name: 'Sami', role: 'sales' as const, allowed: false },
    ],
    revision: 'rev-3',
  };
  const conflictCalls: Array<{ url: string; method: string; body?: string }> = [];
  const conflictMock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const method = (init.method ?? 'GET').toUpperCase();
    conflictCalls.push({
      url,
      method,
      body: typeof init.body === 'string' ? init.body : undefined,
    });
    if (method === 'PUT') {
      return Response.json(
        { error: 'Someone else changed this list. Reload and try again.' },
        { status: 409 },
      );
    }
    return Response.json(reloaded);
  });
  const conflict = await toggleAssistantMember(2, initial, 3);
  assert.deepEqual(conflict, {
    status: 'conflict',
    error: 'Someone else changed this list. Reload and try again.',
    data: reloaded,
  });
  assert.deepEqual(conflictCalls, [
    {
      url: '/api/projects/2/assistant/members',
      method: 'PUT',
      body: JSON.stringify({ account_ids: [2, 3], revision: 'rev-1' }),
    },
    {
      url: '/api/projects/2/assistant/members',
      method: 'GET',
      body: undefined,
    },
  ]);
  conflictMock.mock.restore();
});
