import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Composer } from '../src/assistant/Composer';
import { contextLabel } from '../src/assistant/ContextChip';
import { greeting, pageLine, partOfDay } from '../src/assistant/Greeting';
import {
  PanelBridgeContext,
  PanelStatus,
  panelState,
  READY,
  type PanelBridge,
} from '../src/assistant/PanelStatus';
import { groupThreads, ThreadList } from '../src/assistant/ThreadList';
import { followUps, StarterRows, starters } from '../src/assistant/Starters';
import { editQuestion, UserMessage } from '../src/assistant/UserMessage';
import { ChoiceCard, choiceKey } from '../src/assistant/ChoiceCard';
import { expiryLine, minutesLeft, undoLabel, failureSentence } from '../src/assistant/cardCopy';
import { waitUntilOnline, LiveTurnView, type LiveStep } from '../src/assistant/Chat';

const idle = () => {};
const css = (file: string) =>
  readFileSync(new URL('../src/assistant/' + file, import.meta.url), 'utf8');
const today = { view: 'today' as const, company_id: null };
const step = (tool: string, state: LiveStep['state'] = 'running'): LiveStep => ({
  tool,
  label: tool,
  state,
});

test('the header status follows real turn events', () => {
  assert.deepEqual(panelState(null, null, false), READY);
  assert.deepEqual(panelState('loading', null, false), READY);
  assert.deepEqual(panelState('sending', null, false), { text: 'Thinking', tone: 'busy' });
  for (const phase of ['connecting', 'thinking'] as const)
    assert.deepEqual(panelState('sending', { phase, steps: [] }, false), {
      text: 'Thinking',
      tone: 'busy',
    });
  assert.deepEqual(
    panelState('sending', { phase: 'thinking', steps: [step('get_company')] }, false),
    { text: 'Looking up company', tone: 'busy' },
  );
  // The latest running step wins; finished steps no longer count.
  assert.deepEqual(
    panelState(
      'sending',
      { phase: 'thinking', steps: [step('get_company', 'done'), step('get_pipeline')] },
      false,
    ),
    { text: 'Looking up pipeline', tone: 'busy' },
  );
  assert.deepEqual(
    panelState('sending', { phase: 'thinking', steps: [step('get_company', 'done')] }, false),
    { text: 'Thinking', tone: 'busy' },
  );
  assert.deepEqual(
    panelState('sending', { phase: 'thinking', steps: [step('propose_stage')] }, false),
    { text: 'Preparing a change', tone: 'busy' },
  );
  for (const unknown of ['toString', 'new_tool'])
    assert.equal(
      panelState('sending', { phase: 'thinking', steps: [step(unknown)] }, false).text,
      'Looking things up',
    );
  assert.deepEqual(
    panelState('sending', { phase: 'answering', steps: [step('get_company')] }, true),
    { text: 'Writing', tone: 'busy' },
  );
  assert.deepEqual(panelState('sending', { phase: 'reconnecting', steps: [] }, false), {
    text: 'Reconnecting',
    tone: 'waiting',
  });
  // A card waiting for a decision shows only when no answer is on its way.
  assert.deepEqual(panelState(null, null, true), { text: 'Waiting for you', tone: 'waiting' });
});

test('the status slot is a live status region with its tone', () => {
  const html = renderToStaticMarkup(
    createElement(PanelStatus, { state: { text: 'Waiting for you', tone: 'waiting' } }),
  );
  assert.match(html, /class="assistant-status is-waiting"[^>]*role="status"/);
  assert.match(html, /Waiting for you/);
});

test('the greeting follows the time of day and uses the first name only', () => {
  assert.equal(partOfDay(0), 'morning');
  assert.equal(partOfDay(11), 'morning');
  assert.equal(partOfDay(12), 'afternoon');
  assert.equal(partOfDay(17), 'afternoon');
  assert.equal(partOfDay(18), 'evening');
  assert.equal(partOfDay(23), 'evening');
  assert.equal(greeting('Omar Khan', new Date(2026, 11, 22, 9)), 'Good morning, Omar');
  assert.equal(greeting('  Priya ', new Date(2026, 11, 22, 14)), 'Good afternoon, Priya');
  assert.equal(greeting('', new Date(2026, 11, 22, 20)), 'Good evening');
  const base = { view: 'today' as const, company_id: null };
  assert.match(pageLine({ ...base, company_id: 5 }), /this company/);
  assert.match(pageLine({ ...base, view: 'leads' }), /list/);
  assert.match(pageLine(base), /today/);
});

test('the context chip names the record and its stage, or the page', () => {
  assert.deepEqual(contextLabel('leads', { name: 'Acme Pumps GmbH', status: 'QUALIFIED' }), {
    record: 'Acme Pumps GmbH',
    detail: 'Qualified',
  });
  assert.deepEqual(contextLabel('leads', { name: 'Acme', status: 'toString' }), {
    record: 'Acme',
    detail: null,
  });
  assert.deepEqual(contextLabel('pipeline', null), { record: 'Pipeline', detail: null });
});

test('history groups conversations by the local day they were last used', () => {
  const now = new Date(2026, 11, 22, 10);
  const at = (days: number, hour = 9) => new Date(2026, 11, 22 - days, hour).toISOString();
  const groups = groupThreads(
    [
      { id: 'a', title: 'Today', updated_at: at(0) },
      { id: 'b', title: 'Last night', updated_at: at(1, 23) },
      { id: 'c', title: 'Three days', updated_at: at(3) },
      { id: 'd', title: 'Six days', updated_at: at(6) },
      { id: 'e', title: 'Old', updated_at: at(7) },
      { id: 'f', title: 'Unknown' },
      { id: 'g', title: 'Bad date', updated_at: 'soon' },
    ],
    now,
  );
  assert.deepEqual(
    groups.map((group) => [group.name, group.threads.map((thread) => thread.id)]),
    [
      ['Today', ['a']],
      ['Yesterday', ['b']],
      ['This week', ['c', 'd']],
      ['Older', ['e', 'f', 'g']],
    ],
  );
  assert.deepEqual(groupThreads([], now), []);
});

test('history offers search and labelled day groups, with no Pinned or rename', () => {
  const html = renderToStaticMarkup(
    createElement(ThreadList, {
      threads: [{ id: 'a', title: 'Why <East>?', updated_at: new Date().toISOString() }],
      next_before: null,
      busy: false,
      open: idle,
      remove: idle,
      older: idle,
    }),
  );
  assert.match(html, /<section[^>]*aria-label="Conversations"/);
  assert.match(html, /type="search"/);
  assert.match(html, /data-action-help="assistant.threads"/);
  assert.match(html, /role="group" aria-label="Today"/);
  assert.match(html, /aria-label="Delete Why &lt;East&gt;\?"/);
  // Delete no longer asks first: it shows Undo for a few seconds instead.
  assert.doesNotMatch(readFileSync('src/assistant/ThreadList.tsx', 'utf8'), /window\.confirm/);
  assert.doesNotMatch(html, /Pinned|Rename/);
});

test('a question bubble offers Copy and Edit, and Edit only fills the composer', async (t) => {
  const html = renderToStaticMarkup(
    createElement(UserMessage, { content: 'Who is <next>?', setDraft: idle }),
  );
  assert.match(
    html,
    /class="assistant-question"><span class="visually-hidden">You: <\/span>Who is &lt;next&gt;\?/,
  );
  assert.match(html, /aria-label="Copy question"/);
  assert.match(html, /aria-label="Edit question"/);

  const focused: string[] = [];
  const box = {
    value: 'Who is next?',
    focus: () => focused.push('focus'),
    setSelectionRange: (from: number, to: number) => focused.push(`${from}-${to}`),
  };
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { document: scope.document, requestAnimationFrame: scope.requestAnimationFrame };
  t.after(() => Object.assign(scope, saved));
  scope.document = {
    querySelector: (selector: string) => (selector === '#assistant-input' ? box : null),
  };
  scope.requestAnimationFrame = (run: () => void) => {
    run();
    return 0;
  };
  const drafts: string[] = [];
  editQuestion('Who is next?', (value) => drafts.push(value));
  assert.deepEqual(drafts, ['Who is next?']);
  assert.deepEqual(focused, ['focus', '12-12']);
});

test('inside the panel the composer waits for the footer slot', () => {
  const bridge: PanelBridge = {
    composerSlot: null,
    report: idle,
    history: { current: null },
    newChat: { current: null },
  };
  const props = {
    draft: '',
    setDraft: idle,
    questions: [{ text: 'What should I do first today?', label: 'First today' }],
    waiting: false,
    error: '',
    send: idle,
  };
  const inPanel = renderToStaticMarkup(
    createElement(PanelBridgeContext.Provider, { value: bridge }, createElement(Composer, props)),
  );
  assert.equal(inPanel, '');
  const alone = renderToStaticMarkup(createElement(Composer, props));
  assert.match(alone, /role="group" aria-label="Suggested questions"/);
  assert.match(alone, /class="assistant-chip"/);
  assert.match(alone, />First today</);
  // One slim line below the box, and the full privacy text stays one click away.
  assert.match(
    alone,
    /<summary>.*AI can be wrong\. Nothing changes until you confirm\..*What is sent to the AI/s,
  );
  assert.match(alone, /id="assistant-privacy".*are sent to the AI provider/s);
  assert.match(alone, /<textarea[^>]*rows="1"/);
  assert.doesNotMatch(alone, /Enter to send/);
  assert.match(alone, /id="assistant-input"/);
});

test('the panel docks as a card with room around it and goes full screen on phones', () => {
  const panel = css('AssistantPanel.css');
  assert.match(panel, /grid-template-columns:\s*minmax\(0, 1fr\) 472px/);
  assert.match(panel, /margin: 12px 16px 16px 0;[^}]*border-radius:\s*20px/);
  // The bottom bar is gone, so nothing reserves dead space under the message box.
  const shell = readFileSync(new URL('../src/Shell.css', import.meta.url), 'utf8');
  assert.doesNotMatch(shell, /ui-utilities/);
  assert.match(panel, /@media \(width < 600px\)[^@]*inset:\s*0;[^@]*env\(safe-area-inset-bottom\)/);
  assert.match(panel, /height:\s*100dvh/);
});

test('one motion curve and three speeds, reduced to fades under Reduce Motion', () => {
  const tokens = css('panel-tokens.css');
  assert.match(tokens, /--ai-ease:\s*cubic-bezier\(0\.22, 1, 0\.36, 1\)/);
  assert.match(tokens, /--ai-fast:\s*100ms/);
  assert.match(tokens, /--ai-mid:\s*200ms/);
  assert.match(tokens, /--ai-slow:\s*280ms/);
  assert.match(tokens, /translateY\(4px\)/);
  const reduced = tokens.slice(tokens.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(reduced.length > 40, 'a reduced-motion block exists');
  assert.match(reduced, /animation-name:\s*ai-fade/);
  assert.match(reduced, /\.assistant-status-dot \{\s*animation:\s*none/);
  assert.match(reduced, /transform:\s*none/);
  const shell = css('PanelShell.css');
  assert.match(shell, /button:active:not\(:disabled\) \{\s*transform:\s*scale\(0\.97\)/);
  assert.match(shell, /outline:\s*2px solid var\(--ai-teal\);\s*outline-offset:\s*2px/);
  assert.match(shell, /@media \(pointer: coarse\)[\s\S]*min-height:\s*44px/);
});

test('dark mode has its own panel token values', () => {
  const tokens = css('panel-tokens.css');
  const dark = tokens.slice(tokens.indexOf("[data-theme='dark'] .assistant-panel"));
  for (const token of ['--ai-ink-2', '--ai-busy-bg', '--ai-bubble', '--ai-wash', '--ai-field-line'])
    assert.match(dark, new RegExp(token + ':'));
});

test('relative card and undo times round up and expire at the deadline', () => {
  assert.equal(expiryLine(840001, 1), 'Expires in 14 min');
  assert.equal(expiryLine(500, 501), 'Expired');
  assert.equal(minutesLeft(500, 501), 0);
  assert.equal(undoLabel(600001, 1), 'Undo · 10 min');
  assert.equal(undoLabel(600001, 600000), 'Undo · 1 min');
  for (const code of [
    'limit',
    'provider_error',
    'stale',
    'not_found',
    'invalid_input',
    'permission',
    'expired',
    'secret_code',
  ]) {
    assert.doesNotMatch(
      failureSentence(code),
      /Failed|secret_code|provider_error|invalid_input|not_found/i,
    );
  }
});

test('choices report waiting, distinguish fit zero, wrap focus and submit only the selection', () => {
  const question = {
    question_id: 'q',
    question: 'Which?',
    multi: false,
    options: [
      { id: 'a', label: 'A', fit_score: 0 },
      { id: 'b', label: 'B' },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(ChoiceCard, {
      question,
      disabled: false,
      onAnswer: idle,
      onSkip: idle,
      position: 1,
      total: 2,
    }),
  );
  assert.match(html, /data-state="waiting"/);
  assert.match(html, /legend.*Which\?.*1 of 2/s);
  assert.match(html, /type="radio".*fit 0.*Skip.*Pick, or type your own answer/s);
  assert.deepEqual(choiceKey('ArrowUp', 0, question, []), { focus: 1 });
  assert.deepEqual(choiceKey('ArrowRight', 1, question, []), { focus: 0 });
  assert.deepEqual(choiceKey('Enter', 1, question, []), { answer: ['b'] });
  question.multi = true;
  assert.deepEqual(choiceKey(' ', 0, question, ['a', 'b']), { picked: ['b'] });
  assert.deepEqual(choiceKey(' ', 1, question, []), { picked: ['b'] });
  assert.deepEqual(choiceKey('Enter', 0, question, ['b']), { answer: ['b'] });
  assert.deepEqual(choiceKey('Enter', 0, question, []), {});
});

test('one queued message waits for connectivity once and Stop drops it', async () => {
  const events = new EventTarget();
  for (const stop of [true, false]) {
    const controller = new AbortController();
    const sends: boolean[] = [];
    const pending = waitUntilOnline(controller.signal, events, () => false).then((ok) => {
      if (ok) sends.push(ok);
    });
    await Promise.resolve();
    assert.deepEqual(sends, []);
    if (stop) controller.abort();
    events.dispatchEvent(new Event('online'));
    events.dispatchEvent(new Event('online'));
    await pending;
    assert.equal(sends.length, stop ? 0 : 1);
  }
  assert.equal(await waitUntilOnline(new AbortController().signal, events, () => true), true);
  const html = renderToStaticMarkup(
    createElement(LiveTurnView, {
      live: {
        clientTurnId: 'id',
        question: 'Hi',
        steps: [],
        phase: 'queued',
        provisional: '',
        freshThread: false,
      },
    }),
  );
  assert.match(html, /Hi.*Queued · sends when you’re back/s);
  assert.doesNotMatch(html, /Thinking|Writing/);
});

test('connection status takes precedence over waiting cards and preserves light and dark edges', () => {
  assert.deepEqual(panelState('sending', { phase: 'queued', steps: [] }, true, 'offline'), {
    text: 'Offline · 1 waiting',
    tone: 'offline',
  });
  assert.deepEqual(panelState(null, null, true, 'back'), { text: 'Back online', tone: 'back' });
  assert.match(
    css('panel-tokens.css'),
    /--ai-field-line: #7d8a85;[\s\S]*--ai-field-line: #6b7a74;/i,
  );
  for (const selector of ['assistant-compose-box', 'assistant-threads-search'])
    assert.match(
      css('PanelShell.css'),
      new RegExp(selector + ' \\{[^}]*border: 1px solid var\\(--ai-field-line\\)'),
    );
});

test('a new chat lists questions for the open page, and follow-ups skip the one just asked', () => {
  const company = { view: 'leads' as const, company_id: 7 };
  const html = renderToStaticMarkup(
    createElement(StarterRows, { items: starters(today), pick: idle }),
  );
  assert.match(html, /aria-label="Suggested questions"/);
  assert.equal(html.match(/class="assistant-starter-row"/g)?.length, 5);
  assert.match(html, /How is this week’s scorecard\?/);
  assert.match(html, /What can I do\?/);
  assert.match(starters(company)[0].text, /this company/);

  const texts = (asked?: string) => followUps(today, asked).map((item) => item.text);
  assert.equal(texts().length, 3);
  assert.ok(!texts("how is this week's scorecard?").some((text) => /scorecard/.test(text)));
  assert.equal(texts('How is this week’s scorecard?').at(-1), 'What can I do?');
  assert.ok(!texts('What can I do?').includes('What can I do?'));
});

test('starter questions never replace words the person typed', () => {
  const rows = (draft: string) =>
    renderToStaticMarkup(
      createElement(StarterRows, { items: starters(today), draft, pick: idle }),
    ).match(/disabled=""/g)?.length ?? 0;
  assert.equal(rows(''), 0);
  assert.equal(rows(starters(today)[0].text), 0, 'another question may replace a question');
  assert.equal(rows('Call Mr Khan about'), starters(today).length);
});

test('Sales is not offered the Inbox question', () => {
  const inbox = (sales: boolean) => starters(today, sales).some((s) => /inbox/i.test(s.text));
  assert.equal(inbox(false), true);
  assert.equal(inbox(true), false);
  const next = (sales: boolean) =>
    followUps(today, 'What should I do first today?', sales).some((s) => /inbox/i.test(s.text));
  assert.equal(next(false), true);
  assert.equal(next(true), false);
});
