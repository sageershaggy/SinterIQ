import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import {
  changedLimit,
  moveFallback,
  signInLink,
  signInWarning,
  skipReason,
  usageLines,
  type View,
  type Worker,
} from '../shared/ai-workers';
import { visibleSettingsGroups } from '../shared/settings-sections';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const { Fallbacks, WorkerList, WorkerDialog, workerRequests } = await import('../src/AiWorkers');
const { default: Settings } = await import('../src/Settings');
hooks.deregister();

const worker: Worker = {
  key: 'claude-2',
  id: 'claude-2-abc',
  name: 'Claude 2',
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
  const codex: Worker = { ...worker, key: 'codex', id: 'codex', name: 'Codex', kind: 'codex', state: 'ready' };
  const computer: Worker = { ...worker, key: 'computer', id: 'computer', name: 'Owner computer', kind: 'computer' };
  const agy: Worker = { ...worker, key: 'agy', id: 'agy', name: 'agy', kind: 'agy' };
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
  assert.match(empty, /When agy can’t answer.*No fallback is chosen, so all daily work waits for agy/);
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
  const second: Worker = { ...agy, key: 'agy-2', id: 'agy-2-abc', name: 'agy 2' };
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

const extraAgy: Worker = { ...worker, key: 'agy-2', id: 'agy-2-abc', name: 'agy 2', kind: 'agy', state: 'signed_out' };
const extraCodex: Worker = { ...extraAgy, key: 'codex-2', id: 'codex-2-abc', name: 'Codex 2', kind: 'codex' };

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
