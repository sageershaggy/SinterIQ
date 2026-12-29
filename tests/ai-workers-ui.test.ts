import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import * as RealReact from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import {
  changedLimit,
  changedName,
  moveFallback,
  signInLink,
  signInWarning,
  skipReason,
  usageLines,
  type View,
  type Worker,
} from '../shared/ai-workers';
import { visibleSettingsGroups } from '../shared/settings-sections';

type HookHost = {
  useState<T>(init?: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void];
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useRef<T>(init?: T): { current: T };
  useMemo<T>(fn: () => T): T;
  useCallback<T>(fn: T): T;
  useId(): string;
  useContext<T>(ctx: RealReact.Context<T>): T;
};
const reactBridge: {
  RealReact: typeof RealReact;
  defaults: WeakMap<object, unknown>;
  host: HookHost | null;
} = { RealReact, defaults: new WeakMap(), host: null };
(globalThis as Record<string, unknown>).__imtAiWorkersUiBridge__ = reactBridge;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    const from = context.parentURL?.startsWith('file://')
      ? fileURLToPath(context.parentURL).replace(/\\/g, '/')
      : '';
    if (specifier === 'react' && from.includes('/src/'))
      return { url: 'ai-workers-test:react', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    if (url === 'ai-workers-test:react')
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const B = globalThis.__imtAiWorkersUiBridge__;
const R = B.RealReact;
export const {
  Fragment, StrictMode, Suspense, Component, PureComponent, Children,
  createElement, cloneElement, isValidElement, createRef, forwardRef, memo, lazy, startTransition,
} = R;
export const createContext = (def) => { const c = R.createContext(def); B.defaults.set(c, def); return c; };
export const useContext = (c) => (B.host ? B.host.useContext(c) : R.useContext(c));
export const useMemo = (fn, d) => (B.host ? B.host.useMemo(fn) : R.useMemo(fn, d));
export const useCallback = (fn, d) => (B.host ? B.host.useCallback(fn) : R.useCallback(fn, d));
export const useId = () => (B.host ? B.host.useId() : R.useId());
export const useState = (init) => (B.host ? B.host.useState(init) : R.useState(init));
export const useEffect = (fn, d) => (B.host ? B.host.useEffect(fn, d) : R.useEffect(fn, d));
export const useLayoutEffect = (fn, d) => (B.host ? B.host.useLayoutEffect(fn, d) : R.useLayoutEffect(fn, d));
export const useRef = (init) => (B.host ? B.host.useRef(init) : R.useRef(init));
export default {
  ...R, createContext, useContext, useMemo, useCallback, useId, useState, useEffect, useLayoutEffect, useRef,
};
`,
      };
    return next(url, context);
  },
});
const { AiWorkers, Fallbacks, WorkerList, WorkerDialog, workerRequests } = await import('../src/AiWorkers');
const { default: Settings } = await import('../src/Settings');
hooks.deregister();
const h = RealReact.createElement;

const worker: Worker = {
  key: 'claude-2',
  id: 'claude-2-abc',
  name: 'Claude 2',
  usual_name: 'Claude 2',
  kind: 'container',
  state: 'working',
  paused: false,
  active: 5,
  limit: 8,
  max: 12,
  done_today: 95,
  failed_today: 3,
  sign_in_ends: '2025-01-01T00:00:00Z',
  can_sign_in: true,
  can_delete: true,
  usage: { fiveHour: null, weekly: null },
  weekly_pace: null,
  weekly_reserved: {},
};
const view: View = {
  all_paused: false,
  waiting: 42,
  add: { agy: '', codex: '', claude: '' },
  fallbacks: { revision: 0, workers: [] },
  workers: [worker],
};
const change = async () => true;
const noop = () => {};

test('only Managers outside View as see AI workers beside the service log with collapsed help', () => {
  const ids = visibleSettingsGroups('admin').flatMap((g) => g.items.map((item) => item.id));
  assert.equal(ids[ids.indexOf('ai-service-log') + 1], 'ai-workers');
  assert.ok(
    !visibleSettingsGroups('admin', true).some((g) => g.items.some((i) => i.id === 'ai-workers')),
  );
  for (const role of ['admin', 'researcher', 'sales'] as const) {
    const html = render(
      h(Settings, {
        user: { id: 1, name: 'Alex', username: 'alex', role },
        projects: [],
        query: 'section=ai-workers',
        notify: noop,
        onCreateProject: noop,
      }),
    );
    if (role !== 'admin') {
      assert.doesNotMatch(html, /section=ai-workers|settings-ai-workers/);
      continue;
    }
    assert.match(html, /href="#settings\?section=ai-workers" aria-current="page"/);
    assert.match(html, /id="settings-ai-workers"/);
    assert.match(
      html,
      /data-page-help="settings:ai-workers".*?aria-expanded="false".*?How this page works/,
    );
  }
});

test('cards sum active checks, show limits and results, and respect capabilities', () => {
  const second: Worker = {
    ...worker,
    key: 'codex',
    id: 'codex',
    name: 'Codex',
    usual_name: 'Codex',
    kind: 'codex',
    active: 2,
    paused: true,
    state: 'finishing',
    can_delete: false,
    can_sign_in: false,
    sign_in_ends: null,
  };
  const list = (data: View) =>
    render(
      h(WorkerList, {
        view: data,
        busy: false,
        adding: false,
        change,
        confirmDelete: noop,
      }),
    );
  const html = list({
    ...view,
    workers: [worker, second],
    add: { agy: 'No space left.', codex: '', claude: 'Not this one.' },
  });
  assert.match(html, /Waiting for bulk checks<\/dt><dd>42/);
  assert.match(html, /Being checked now<\/dt><dd>7/);
  assert.match(html, /Pause all.*Chat, DNA, drafts and single checks continue/);
  assert.match(
    html,
    /Claude 2.*Working.*Checking 5 of 8.*Done today.*95.*Failed today.*3.*Expired/,
  );
  assert.match(
    html,
    /Companies at a time.*type="number".*min="1" max="12".*value="8".*disabled="">Save/,
  );
  assert.match(html, /Codex.*Finishing.*Resume/);
  assert.match(html, /Add a worker.*Kind of worker<select.*<option value="agy" selected="">agy<.*<option value="codex">Codex<.*<option value="claude">Claude</);
  assert.match(html, /disabled="" aria-describedby="worker-add-note">Add worker.*No space left\./);
  assert.doesNotMatch(html, /Not this one/, 'only the note of the chosen kind');
  assert.match(html, /same Google, ChatGPT or Claude account.*adds places, not more usage/);
  assert.doesNotMatch(list(view), /disabled=""[^>]*>Add worker/);
  assert.equal(html.match(/>Sign in( again)?</g)?.length, 1);
  assert.equal(html.match(/>Delete</g)?.length, 1);
  for (const action of [
    'workers_pause',
    'worker_pause',
    'worker_resume',
    'worker_save',
    'worker_limit',
    'worker_add',
    'worker_kind',
    'worker_sign_in',
    'worker_delete',
  ]) {
    assert.ok(html.includes('data-action-help="settings.' + action + '"'));
  }
  const removing = list({ ...view, all_paused: true, workers: [{ ...worker, state: 'removing' }] });
  assert.match(removing, /Resume all.*Removing/);
  assert.doesNotMatch(removing, />Delete<|>Save<|>Sign in/);
});

test('usage lines count down, name the local time and say when a reading is old or over', () => {
  // Local times, so the test does not depend on the computer's time zone.
  const now = new Date(2030, 0, 1, 8, 20).getTime();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const lines = (resets: number, age = 0, used = 61.6) =>
    usageLines({ fiveHour: { used, resetsAt: at(resets), observedAt: at(-age) }, weekly: null }, now, 'en-GB');
  assert.deepEqual(lines(190), [
    { name: '5-hour limit', used: 62, note: 'Renews in 3 h 10 min, 11:30 am today' },
  ]);
  const note = (...args: Parameters<typeof lines>) => lines(...args)[0].note;
  assert.equal(note(0.5), 'Renews in 1 min, 8:20 am today');
  assert.equal(note(60), 'Renews in 1 h, 9:20 am today');
  assert.equal(note(24 * 60 * 4 + 60), 'Renews in 4 d 1 h, Sat 5 Jan, 9:20 am');
  assert.equal(note(190, 5), 'Renews in 3 h 10 min, 11:30 am today');
  assert.equal(note(190, 25), 'Renews in 3 h 10 min, 11:30 am today · Last reading 25 min ago');
  assert.equal(note(190, -3), 'Renews in 3 h 10 min, 11:30 am today');
  assert.deepEqual(lines(0, 125), [
    {
      name: '5-hour limit',
      used: null,
      note: 'Renewed, waiting for the next reading · Last reading 2 h 5 min ago',
    },
  ]);
  assert.deepEqual(usageLines({ fiveHour: null, weekly: null }, now), []);
});

test('cards show a labelled bar for each reported limit and say so when there is no reading', () => {
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const card = (usage: Worker['usage'], state: Worker['state'] = 'ready') =>
    render(
      h(WorkerList, {
        view: { ...view, workers: [{ ...worker, state, usage }] },
        busy: false,
        adding: false,
        change,
        confirmDelete: noop,
      }),
    );
  const weekly = { used: 47, resetsAt: at(3000), observedAt: at(0) };
  const both = card({ fiveHour: { ...weekly, used: 100, resetsAt: at(100) }, weekly });
  assert.match(
    both,
    /5-hour limit.*100% used.*<progress class="high" aria-label="Claude 2, 5-hour limit used" max="100" value="100">.*Weekly limit.*47% used.*Renews in/,
  );
  const one = card({ fiveHour: null, weekly });
  assert.doesNotMatch(one, /5-hour/);
  const over = card({ fiveHour: { ...weekly, resetsAt: at(-1) }, weekly: null });
  assert.match(over, /Renewed, waiting for the next reading/);
  assert.doesNotMatch(over, /47%|<progress/);
  assert.match(card({ fiveHour: null, weekly: null }), /No usage reading yet/);
  assert.match(card({ fiveHour: null, weekly: null }, 'offline'), /Usage cannot be read while/);
});

test('only a changed whole number in range can be saved', () => {
  for (const invalid of ['', '0', '-1', '8', '8.0', '1.5', '13', 'NaN']) {
    assert.equal(changedLimit(invalid, worker), null);
  }
  assert.equal(changedLimit('1', worker), 1);
  assert.equal(changedLimit('12', worker), 12);
});

test('sign-in warnings start seven days before the end, including the boundary', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(signInWarning('2026-01-08T00:00:01Z', now), null);
  assert.equal(signInWarning('2026-01-08T00:00:00Z', now), 'Ends soon');
  assert.equal(signInWarning('2026-01-01T00:00:00Z', now), 'Expired');
});

test('each kind of worker accepts only its own provider as a sign-in link', () => {
  const google = 'https://accounts.google.com/o/oauth2/auth?x=1', openai = 'https://auth.openai.com/codex/device';
  assert.equal(signInLink(google, 'agy'), google);
  assert.equal(signInLink(openai, 'codex'), openai);
  assert.deepEqual([signInLink(google, 'codex'), signInLink(openai, 'agy'), signInLink(google), signInLink('https://claude.ai/x', 'agy')], [null, null, null, null]);
  assert.equal(signInLink('https://accounts.google.com.example.org/', 'agy'), null);
});

test('only exact Claude HTTPS hosts are accepted without credentials or custom ports', () => {
  for (const host of ['claude.ai', 'claude.com', 'anthropic.com']) {
    const url = 'https://' + host + '/login?state=abc';
    assert.equal(signInLink(url), url);
  }
  for (const invalid of [
    'http://claude.ai',
    '//claude.com',
    'javascript:alert(1)',
    'https://claude.ai.example.org',
    'https://fakeclaude.com',
    'https://evil@claude.ai',
    'https://claude.ai@evil.test',
    'https://anthropic.com:4567',
    'https://sub.claude.ai',
    'bad link',
  ])
    assert.equal(signInLink(invalid), null);
});

test('sign-in has three steps and a fresh link after failure, deletion explains what stays', () => {
  const props = { view, busy: '', error: '', change, close: noop };
  const dialog = { kind: 'sign-in' as const, worker, url: 'https://claude.ai/start' };
  const html = render(h(WorkerDialog, { ...props, dialog }));
  assert.equal(html.match(/<li>/g)?.length, 3);
  assert.match(html, /href="https:\/\/claude.ai\/start" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Approve access.*Paste the code.*type="password" autoComplete="off"/i);
  assert.doesNotMatch(html, /<input[^>]* (?:value|name)=/);
  const retry = render(h(WorkerDialog, { ...props, dialog, error: 'Code expired.' }));
  assert.match(retry, /Code expired\..*Get a new link/);
  assert.doesNotMatch(retry, /href=/);
  const remove = render(h(WorkerDialog, { ...props, dialog: { kind: 'delete', worker } }));
  assert.match(
    remove,
    /Delete Claude 2\?.*finish checking.*container and its sign-in.*company data stays/,
  );
  assert.match(remove, /data-action-help="settings.worker_confirm"/);
  const stale = render(
    h(WorkerDialog, {
      ...props,
      dialog: { kind: 'delete', worker },
      view: { ...view, workers: [{ ...worker, can_delete: false }] },
    }),
  );
  assert.match(stale, /no longer available/);
  assert.doesNotMatch(stale, /settings.worker_confirm/);
});

test('the fallback section starts empty, shows the order and says who is skipped and why', () => {
  const codex: Worker = { ...worker, key: 'codex', id: 'codex', name: 'Codex', usual_name: 'Codex', kind: 'codex', state: 'ready' };
  const computer: Worker = { ...worker, key: 'computer', id: 'computer', name: 'Owner computer', usual_name: 'Owner computer', kind: 'computer' };
  const agy: Worker = { ...worker, key: 'agy', id: 'agy', name: 'agy', usual_name: 'agy', kind: 'agy' };
  const show = (workers: Worker[], order: string[], all_paused = false) =>
    render(
      h(Fallbacks, {
        view: { ...view, all_paused, workers, fallbacks: { revision: 3, workers: order } },
        busy: false,
        change,
      }),
    );
  const all = [worker, computer, agy, codex];
  const empty = show(all, []);
  assert.match(empty, /When agy can’t answer.*No fallback is chosen, so daily work waits for agy/);
  assert.match(empty, /Flow kits use Codex when agy Claude’s weekly allowance runs out and return to agy when it renews.*Project settings/);
  assert.doesNotMatch(empty, /<select|Save order/);
  assert.match(empty, /Bulk imports keep to the workers attached to them.*chat.*never Claude/);
  const html = show(all, ['codex', 'claude-2']);
  assert.match(html, /agy is full or fails, the work goes at once to the first worker below with a free place/);
  assert.match(html, /Fallback 1<select.*value="codex" selected="".*Fallback 2<select.*value="claude-2" selected=""/);
  assert.doesNotMatch(html, /Owner computer|<option value="agy"|Skipped/);
  assert.match(html, /aria-label="Move Codex up" disabled=""/);
  assert.match(html, /aria-label="Move Claude 2 down" disabled=""/);
  assert.match(html, /disabled=""[^>]*>Add fallback/, 'everyone is on the list');
  for (const action of ['worker', 'up', 'down', 'remove', 'add'])
    assert.ok(html.includes('data-action-help="settings.fallback_' + action + '"'), action);
  const second: Worker = { ...agy, key: 'agy-2', id: 'agy-2-abc', name: 'agy 2', usual_name: 'agy 2' };
  assert.match(show([agy, second, codex], ['codex']), /agy and agy 2 share the daily work\. When they are full or fail/);
  const listed = show([agy, second, codex], ['codex', 'agy-2']);
  assert.match(listed, /agy does the daily work.*Fallback 2<select.*value="agy-2" selected=""/);
  assert.match(show([{ ...codex, state: 'signed_out' }], ['codex']), /Signed out\. Skipped for now/);
  assert.match(show([codex], ['codex'], true), /Paused\. Skipped for now/);
  assert.match(show([], ['codex']), /No longer on this server\. Skipped for now/);
  assert.equal(skipReason({ ...codex, state: 'limited' }, false), 'At its limit');
  assert.equal(skipReason({ ...codex, state: 'offline' }, false), 'Offline');
  assert.equal(skipReason({ ...codex, state: 'working' }, false), null);
  assert.deepEqual(moveFallback(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b']);
  assert.deepEqual(moveFallback(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c']);
  assert.deepEqual(moveFallback(['a', 'b'], 0, -1), ['a', 'b']);
});

function client() {
  const results = { views: [] as View[], loadError: '', error: '', busy: '', link: '', dialog: '', userCode: '', note: '' };
  const requests = workerRequests({
    show: (v) => results.views.push(v),
    loadError: (value) => {
      results.loadError = value;
    },
    busy: (value) => {
      results.busy = value;
    },
    showDialog: (value) => {
      results.dialog = value?.worker.key ?? '';
    },
    showLink: ({ url, user_code }) => {
      results.link = url;
      results.userCode = user_code ?? '';
    },
    showNote: (value) => {
      results.note = value;
    },
    actionError: (value) => {
      results.error = value;
    },
  });
  return { ...requests, results };
}

const extraAgy: Worker = { ...worker, key: 'agy-2', id: 'agy-2-abc', name: 'agy 2', usual_name: 'agy 2', kind: 'agy', state: 'signed_out' };
const extraCodex: Worker = { ...extraAgy, key: 'codex-2', id: 'codex-2-abc', name: 'Codex 2', usual_name: 'Codex 2', kind: 'codex' };

test('agy signs in at Google with a code to paste, Codex at OpenAI with a code to type there', () => {
  const props = { view: { ...view, workers: [extraAgy, extraCodex] }, busy: '', error: '', change, close: noop };
  const agy = render(h(WorkerDialog, { ...props,
    dialog: { kind: 'sign-in', worker: extraAgy, url: 'https://accounts.google.com/x', attempt: 'one' } }));
  assert.match(agy, /Open the Google sign-in link.*Google account.*Paste the code here.*type="password"/);
  assert.doesNotMatch(agy, /Claude/);
  const codex = { kind: 'sign-in' as const, worker: extraCodex, url: 'https://auth.openai.com/codex/device', attempt: 'one', user_code: 'ABCD-12345' };
  const html = render(h(WorkerDialog, { ...props, dialog: codex }));
  assert.match(html, /Open the OpenAI sign-in link.*ABCD-12345.*Check sign-in/);
  assert.equal(html.match(/<li>/g)?.length, 3);
  assert.doesNotMatch(html, /<input|Claude/);
  const waiting = render(h(WorkerDialog, { ...props, dialog: { ...codex, note: 'Not confirmed yet.' } }));
  assert.match(waiting, /ABCD-12345.*Not confirmed yet\..*Check sign-in/, 'the link and code stay');
  // The worker may hear of the sign-in before the person comes back. It still has to be checked here.
  const known = { ...view, workers: [{ ...extraCodex, state: 'ready' as const, can_sign_in: false }] };
  assert.match(render(h(WorkerDialog, { ...props, view: known, dialog: codex })), /ABCD-12345.*Check sign-in/);
  assert.match(render(h(WorkerDialog, { ...props, dialog: codex, error: 'Too late.' })), /Too late\..*Get a new link/);
});

test('adding a Codex worker shows its code, and an early check keeps it', async (t) => {
  const { change, results } = client();
  const calls: unknown[] = [];
  const url = 'https://auth.openai.com/codex/device';
  const after = { ...view, workers: [extraCodex] };
  const replies = [
    Response.json({ ...after, added: 'codex-2' }, { status: 201 }),
    Response.json({ url, attempt: 'one', user_code: 'ABCD-12345' }),
    Response.json({ error: 'Not confirmed yet.' }, { status: 409 }),
    Response.json({ error: 'It took too long.' }, { status: 400 }),
    Response.json(after),
  ];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push([options.method, path, JSON.parse(String(options.body))]);
    return replies.shift();
  });
  await change({ kind: 'add', add: 'codex' });
  assert.deepEqual([results.link, results.userCode], [url, 'ABCD-12345']);
  const check = () => change({ kind: 'check', worker: extraCodex, attempt: 'one' });
  assert.equal(await check(), false);
  assert.deepEqual([results.note, results.error], ['Not confirmed yet.', '']);
  assert.equal(await check(), false);
  assert.equal(results.error, 'It took too long.');
  assert.equal(await check(), true);
  assert.equal(results.dialog, '');
  const one = '/api/ai-workers/codex-2';
  assert.deepEqual(calls.slice(0, 3), [
    ['POST', '/api/ai-workers', { kind: 'codex' }],
    ['POST', one + '/sign-in', {}],
    ['POST', one + '/sign-in/check', { attempt: 'one' }],
  ]);
});

test('writes use the fixed routes, add starts sign-in, and a rejected code can be retried', async (t) => {
  const { change, results } = client();
  const calls: unknown[] = [];
  const url = 'https://claude.ai/start';
  const replies = [
    Response.json(view),
    Response.json(view),
    Response.json(view),
    Response.json(view),
    Response.json({ ...view, added: worker.key }, { status: 201 }),
    Response.json({ url, attempt: 'one' }),
    Response.json({ error: 'The code expired.' }, { status: 400 }),
    Response.json({ url, attempt: 'one' }),
    Response.json(view),
    Response.json(view),
  ];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    calls.push([options.method, path, JSON.parse(String(options.body))]);
    return replies.shift();
  });
  await change({ kind: 'all', paused: true });
  await change({ kind: 'pause', worker });
  await change({ kind: 'limit', worker, limit: 3 });
  await change({ kind: 'fallbacks', revision: 2, workers: ['codex', 'claude-2'] });
  const adding = change({ kind: 'add', add: 'claude' });
  assert.match(results.busy, /30 seconds/);
  await adding;
  assert.equal(results.dialog, worker.key);
  assert.equal(results.link, url);
  assert.equal(await change({ kind: 'code', worker, code: 'example', attempt: 'one' }), false);
  assert.equal(results.error, 'The code expired.');
  assert.equal(results.dialog, worker.key);
  await change({ kind: 'sign-in', worker });
  assert.equal(results.error, '');
  await change({ kind: 'code', worker, code: 'new-example', attempt: 'one' });
  assert.equal(results.dialog, '');
  await change({ kind: 'delete', worker });
  const base = '/api/ai-workers';
  const one = base + '/claude-2';
  assert.deepEqual(calls, [
    ['PUT', base + '/all', { paused: true }],
    ['PUT', one, { paused: true }],
    ['PUT', one, { limit: 3 }],
    ['PUT', base + '/fallbacks', { revision: 2, workers: ['codex', 'claude-2'] }],
    ['POST', base, { kind: 'claude' }],
    ['POST', one + '/sign-in', {}],
    ['POST', one + '/sign-in/code', { code: 'example', attempt: 'one' }],
    ['POST', one + '/sign-in', {}],
    ['POST', one + '/sign-in/code', { code: 'new-example', attempt: 'one' }],
    ['DELETE', one, { confirm: 'claude-2-abc' }],
  ]);
});

test('visible polling skips busy ticks, ignores stale replies and keeps the last view on error', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = Object.assign(new EventTarget(), { hidden: true });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
  });
  const calls: { signal: AbortSignal; reply: (response: Response) => void }[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    (_url: string, options: RequestInit) =>
      new Promise<Response>((reply) => calls.push({ signal: options.signal!, reply })),
  );
  const { watch, change, results } = client();
  const stop = watch();
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 0);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 1);
  const saving = change({ kind: 'pause', worker });
  assert.ok(calls[0].signal.aborted);
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 2);
  calls[1].reply(Response.json(view));
  await saving;
  calls[0].reply(Response.json({ ...view, waiting: 99 }));
  await settle();
  assert.deepEqual(results.views, [view]);
  t.mock.timers.tick(4999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  calls[2].reply(Response.json({ error: 'Try later.' }, { status: 503 }));
  await settle();
  assert.equal(results.loadError, 'Try later.');
  assert.deepEqual(results.views, [view]);
  t.mock.timers.tick(5000);
  calls[3].reply(Response.json({ ...view, waiting: 12 }));
  await settle();
  assert.equal(results.loadError, '');
  assert.equal(results.views.at(-1)?.waiting, 12);
  t.mock.timers.tick(5000);
  stop();
  assert.ok(calls[4].signal.aborted);
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 5);
});

test('a custom worker name appears on the card, fallback select, dialogs and aria labels, with usual name when it differs', () => {
  const named: Worker = { ...worker, key: 'claude-4', id: 'claude-4-abc', name: 'Night shift', usual_name: 'Claude 4' };
  const agy: Worker = { ...worker, key: 'agy', id: 'agy', name: 'Day shift', usual_name: 'agy', kind: 'agy', can_delete: false, can_sign_in: false };
  const codex: Worker = { ...worker, key: 'codex', id: 'codex', name: 'Codex', usual_name: 'Codex', kind: 'codex', can_delete: false, can_sign_in: false };
  assert.equal(changedName('', codex), null);
  assert.equal(changedName('   ', codex), null);
  assert.equal(changedName('Codex', codex), null);
  assert.equal(changedName('  Night   shift  ', codex), 'Night shift');
  assert.equal(changedName('a'.repeat(40), codex), 'a'.repeat(40));
  assert.equal(changedName('a'.repeat(41), codex), null);
  assert.equal(changedName('Night\nshift', codex), null);
  assert.equal(changedName('Night\u202Eshift', codex), null);
  assert.equal(changedName('Night shift', named), null);
  assert.equal(changedName('', named), '');
  assert.equal(changedName('   ', named), '');
  assert.equal(changedName('Claude 4', named), '');

  const data: View = {
    ...view,
    workers: [agy, codex, named],
    fallbacks: { revision: 1, workers: ['claude-4', 'codex'] },
  };
  const html = render(
    h(WorkerList, {
      view: data,
      busy: false,
      adding: false,
      change,
      confirmDelete: noop,
    }),
  );
  assert.match(html, /<article class="worker-card" aria-label="Night shift"><div class="worker-row"><h3>Night shift <small class="worker-usual">\(Claude 4\)<\/small><\/h3>/);
  assert.doesNotMatch(html, /Codex <small[^>]*>\(Codex\)/);
  assert.match(html, /data-action-help="settings\.worker_name"/);
  assert.match(html, /Name<input type="text"[^>]*placeholder="Claude 4" value="Night shift"/);
  assert.match(html, /Name<input type="text"[^>]*placeholder="Codex" value=""/);
  assert.match(html, /<option value="claude-4" selected="">Night shift \(Claude 4\)<\/option>/);
  assert.match(html, /<option value="codex">Codex<\/option>/);
  assert.match(html, /aria-label="Move Night shift down"/);
  assert.match(html, /aria-label="Remove Night shift from the list"/);
  assert.match(html, /Day shift does the daily work\. When Day shift is full or fails/);

  const deleteHtml = render(
    h(WorkerDialog, { view: data, busy: '', error: '', change, close: noop, dialog: { kind: 'delete', worker: named } }),
  );
  assert.match(deleteHtml, /Delete Night shift\?/);
  const signInHtml = render(
    h(WorkerDialog, { view: data, busy: '', error: '', change, close: noop, dialog: { kind: 'sign-in', worker: named, url: 'https://claude.ai/start' } }),
  );
  assert.match(signInHtml, /Sign in to Night shift/);
});

type VNode = { tag: unknown; props: Record<string, any>; children: (VNode | string)[] };
function mountAiWorkers() {
  const states = new Map<string, unknown[]>();
  const effects = new Map<string, { deps?: readonly unknown[]; clean?: () => void }[]>();
  let pending: (() => void)[] = [];
  let tree: VNode[] = [];
  function walk(node: unknown, path: string): (VNode | string)[] {
    if (node === null || node === undefined || typeof node === 'boolean') return [];
    if (typeof node === 'string' || typeof node === 'number') return [String(node)];
    if (Array.isArray(node)) return node.flatMap((child, i) => walk(child, path + '.' + i));
    const el = node as { type: any; props: Record<string, any>; key?: string | null };
    if (el.type === RealReact.Fragment || typeof el.type === 'symbol')
      return walk(el.props?.children, path);
    if (typeof el.type === 'object' && el.type !== null) {
      if (typeof el.type.render === 'function')
        return walk(el.type.render(el.props, null), path + '/fwd');
      return walk(el.props?.children, path);
    }
    const id = path + '/' + (el.key ?? (typeof el.type === 'function' ? el.type.name : String(el.type)));
    if (typeof el.type === 'function') {
      const hooks = states.get(id) ?? [];
      states.set(id, hooks);
      const effs = effects.get(id) ?? [];
      effects.set(id, effs);
      let sIdx = 0;
      let eIdx = 0;
      let ids = 0;
      const prev = reactBridge.host;
      const scheduleEffect = (fn: () => void | (() => void), deps?: readonly unknown[]) => {
        const i = eIdx++;
        const old = effs[i];
        const same = old && deps && old.deps && deps.length === old.deps.length && deps.every((d, k) => Object.is(d, old.deps![k]));
        if (!same) {
          pending.push(() => {
            old?.clean?.();
            const clean = fn();
            effs[i] = { deps, clean: typeof clean === 'function' ? clean : undefined };
          });
        }
      };
      reactBridge.host = {
        useState<T>(init?: T | (() => T)) {
          const i = sIdx++;
          if (!(i in hooks)) hooks[i] = typeof init === 'function' ? (init as () => T)() : init;
          const set = (next: T | ((p: T) => T)) => {
            const cur = hooks[i] as T;
            const val = typeof next === 'function' ? (next as (p: T) => T)(cur) : next;
            if (!Object.is(cur, val)) {
              hooks[i] = val;
              rerender();
            }
          };
          return [hooks[i] as T, set];
        },
        useRef<T>(init?: T) {
          const i = sIdx++;
          if (!(i in hooks)) hooks[i] = { current: init };
          return hooks[i] as { current: T };
        },
        useEffect: scheduleEffect,
        useLayoutEffect: scheduleEffect,
        useMemo: (fn) => fn(),
        useCallback: (fn) => fn,
        useId: () => id + ':' + ids++,
        useContext: (ctx) => reactBridge.defaults.get(ctx) as any,
      };
      try {
        return walk((el.type as (p: unknown) => unknown)(el.props), id);
      } finally {
        reactBridge.host = prev;
      }
    }
    return [{ tag: el.type, props: el.props ?? {}, children: walk(el.props?.children, id) }];
  }
  function rerender() {
    pending = [];
    tree = walk(h(AiWorkers), 'root') as VNode[];
    const run = pending;
    pending = [];
    for (const fn of run) fn();
  }
  rerender();
  const findAll = (pred: (n: VNode) => boolean, nodes: (VNode | string)[] = tree): VNode[] =>
    nodes.flatMap((n) => (typeof n === 'string' ? [] : [...(pred(n) ? [n] : []), ...findAll(pred, n.children)]));
  const textOf = (nodes: (VNode | string)[] = tree): string =>
    nodes.map((n) => (typeof n === 'string' ? n : textOf(n.children))).join('');
  return {
    findAll,
    text: () => textOf(),
    unmount() {
      for (const list of effects.values()) for (const item of list) item?.clean?.();
    },
  };
}

test('audit progress still renders before the server reports re-checks after repair', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const progress = {
    project_id: 1, projects: [{ id: 1, name: 'Example project' }], running: false, at_once: 1,
    stages: [], total: 5, done: 2, queued: 3, checked: 2, held: 0, failed: 0, working: 0, today: 2,
  };
  let audit = progress;
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url === '/api/settings/data-audit' ? audit : view),
  );
  const ui = mountAiWorkers();
  t.after(() => {
    ui.unmount();
    Reflect.deleteProperty(globalThis, 'document');
  });
  await settle();
  assert.match(ui.text(), /Example project/);
  assert.doesNotMatch(ui.text(), /Re-checks after repair/);
  audit = Object.assign({}, progress, { rechecks: { done: 2, pending: 3 } });
  t.mock.timers.tick(5000);
  await settle();
  assert.match(ui.text(), /Re-checks after repair\s*2 done \/ 3 pending/);
});

test('audit worker picks and keep percentages survive polls and save independently while running', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const codex: Worker = {
    ...worker,
    key: 'codex',
    kind: 'codex',
    name: 'Codex',
    usual_name: 'Codex',
    id: 'codex',
  };
  const calls: unknown[] = [];
  const progress = {
    project_id: 1,
    projects: [{ id: 1, name: 'Example' }],
    running: true,
    at_once: 2,
    stages: [],
    total: 2,
    done: 0,
    queued: 1,
    checked: 0,
    held: 0,
    failed: 0,
    working: 1,
    today: 0,
    companies_per_hour: null,
    config: { workers: null, keep_weekly: { percent: 20 } },
  };
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    if (url !== '/api/settings/data-audit')
      return Response.json({ ...view, workers: [worker, codex] });
    if (options.method === 'PUT') {
      const body = JSON.parse(String(options.body));
      calls.push(body);
      progress.config = body.config;
    }
    return Response.json(progress);
  });
  const ui = mountAiWorkers();
  t.after(() => {
    ui.unmount();
    Reflect.deleteProperty(globalThis, 'document');
  });
  await settle();
  const field = () =>
    ui.findAll((n) => n.props['aria-label'] === 'Claude 2 percent of the week to keep')[0];
  const picks = () => ui.findAll((n) => n.tag === 'input' && n.props.type === 'checkbox');
  assert.deepEqual(
    picks().map((n) => n.props.checked),
    [true, true, true, true, true],
  );
  assert.equal(field().props.value, 20);
  assert.match(ui.text(), /reader families.*Claude.*Codex.*Gemini/);
  picks()[2].props.onChange({ target: { checked: false } });
  field().props.onChange({ target: { valueAsNumber: 0 } });
  picks()[4].props.onChange({ target: { checked: false } });
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(field().props.value, 0);
  assert.equal(picks()[2].props.checked, false);
  assert.equal(picks()[4].props.checked, false);
  ui.findAll((n) => n.tag === 'form' && n.props.className === 'bulk-editor')[0].props.onSubmit({
    preventDefault: noop,
  });
  await settle();
  assert.deepEqual(calls, [
    { config: { families: ['claude', 'codex'], workers: ['claude-2'], keep_weekly: { percent: 20, workers: { 'claude-2': 0 } } } },
  ]);
  assert.equal(field().props.value, 0);
  assert.match(ui.text(), /Running/);
});

test('unsaved worker name is kept over a refresh, Enter/form submission saves it, and duplicate errors show on the page', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const calls: { method: string; url: string; body: unknown }[] = [];
  const named: Worker = { ...worker, name: 'Night shift' };
  const replies = [
    Response.json(view),
    Response.json({ ...view, waiting: 99, workers: [{ ...worker, active: 7 }] }),
    Response.json({ error: 'Another AI worker already uses that name.' }, { status: 409 }),
    Response.json({ ...view, waiting: 99, workers: [named] }),
  ];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit = {}) => {
    if (url === '/api/settings/data-audit') return Response.json({});
    calls.push({ method: options.method ?? 'GET', url, body: options.body ? JSON.parse(String(options.body)) : null });
    return replies.shift()!;
  });

  const ui = mountAiWorkers();
  t.after(() => {
    ui.unmount();
    Reflect.deleteProperty(globalThis, 'document');
  });

  await settle();
  assert.match(ui.text(), /Could not refresh audit progress/);
  assert.match(ui.text(), /Waiting for bulk checks42/);

  const nameInput = () => ui.findAll((n) => n.tag === 'input' && n.props.type === 'text')[0];
  nameInput().props.onChange({ target: { value: '  Night   shift  ' } });
  assert.equal(nameInput().props.value, '  Night   shift  ');

  // Auto-refresh updates live counts without wiping the unsaved name draft.
  t.mock.timers.tick(5000);
  await settle();
  assert.match(ui.text(), /Waiting for bulk checks99/);
  assert.equal(nameInput().props.value, '  Night   shift  ');

  const nameForm = () => ui.findAll((n) => n.tag === 'form')[0];
  let prevented = false;
  await nameForm().props.onSubmit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.match(ui.text(), /Another AI worker already uses that name\./);
  assert.equal(nameInput().props.value, '  Night   shift  ');

  await nameForm().props.onSubmit({ preventDefault: noop });
  assert.deepEqual(calls.slice(-2), [
    { method: 'PUT', url: '/api/ai-workers/claude-2', body: { name: 'Night shift', id: 'claude-2-abc' } },
    { method: 'PUT', url: '/api/ai-workers/claude-2', body: { name: 'Night shift', id: 'claude-2-abc' } },
  ]);
  assert.match(ui.text(), /Night shift \(Claude 2\)/);
  assert.equal(nameInput().props.value, 'Night shift');
});

test('workers are grouped by provider, agy first and open, and a provider without workers is not shown', () => {
  const base: Worker = { ...worker, paused: false, state: 'ready', active: 0 };
  const agy: Worker = { ...base, key: 'agy', id: 'agy', name: 'Main', usual_name: 'agy', kind: 'agy', limit: 20, max: 50, active: 7 };
  const second: Worker = { ...agy, key: 'agy-2', id: 'agy-2-abc', name: 'Second', usual_name: 'agy 2', limit: 4, max: 4, active: 1 };
  const codex: Worker = { ...base, key: 'codex', id: 'codex', name: 'Codex', usual_name: 'Codex', kind: 'codex', state: 'paused', paused: true };
  const show = (workers: Worker[]) =>
    render(h(WorkerList, { view: { ...view, all_paused: false, workers }, busy: false, adding: false, change, confirmDelete: () => {} }));
  const html = show([agy, second, codex]);
  const groups = html.match(/<details class="worker-group".*?<\/details>/g)!;
  assert.equal(groups.length, 2, 'no Claude workers, no Claude group');
  assert.match(groups[0], /^<details class="worker-group" open=""><summary><h3>agy<\/h3><span>2 workers<\/span><strong>Checking 8 of 24/);
  assert.ok(groups[0].indexOf('aria-label="Main"') < groups[0].indexOf('aria-label="Second"'));
  assert.match(groups[0], /max="50"/);
  assert.match(groups[1], /^<details class="worker-group"><summary><h3>Codex<\/h3><span>1 worker<\/span>.*?Paused.*?Checking 0</);
  const claude = show([agy, { ...base, state: 'signed_out' }]);
  assert.match(claude, /<h3>Claude<\/h3><span>1 worker<\/span>.*?1 needs a look/);
});
