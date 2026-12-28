import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { DomUtils, parseDocument } from 'htmlparser2';
import { bulkSave, type BulkConfig, type BulkImport, type BulkRun } from '../shared/bulk-import';
import { visibleSettingsGroups } from '../shared/settings-sections';
import type { View, Worker } from '../shared/ai-workers';
import type { Project } from '../shared/types';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const {
  bulkDraft,
  bulkRequests,
  requestPreview,
  selectionBody,
  withCriteria,
  workerIssue,
  CatalogChoices,
  countriesLeft,
  ImportForm,
  Workers,
  ImportLists,
  PreviewSummary,
  ConfirmImport,
} = await import('../src/BulkImport');
const { default: Settings } = await import('../src/Settings');
hooks.deregister();
const noop = () => {};
const project = { id: 3, name: 'Fernbeam Tools' } as Project;
const config: BulkConfig = {
  ...bulkDraft(3).config,
  name: 'Autumn',
  criteria: { ...bulkDraft(3).config.criteria, services: ['Milling'], countries: ['uk', 'us'] },
};
const saved: BulkImport = {
  ...config,
  id: 8,
  owner_id: 1,
  revision: 4,
  next_at: null,
  time_zone: 'Asia/Dubai',
};
const run: BulkRun = {
  id: 12,
  import_id: 8,
  project_id: 3,
  owner_id: 1,
  name: 'Autumn',
  status: 'checking',
  paused: false,
  reason: null,
  scheduled_at: 1000,
  started_at: 2000,
  finished_at: null,
  stop_at: null,
  pairs: [
    {
      service: 'Milling',
      country: 'uk',
      wanted: 1000,
      found: 990,
      imported: 990,
      missing: 10,
      reason: 'No more matches.',
    },
  ],
  imported: 990,
  carried: 3,
  checked: 10,
  qualified: 6,
  needs_review: 1,
  not_a_target: 1,
  potential_partner: 2,
  failed: 1,
  waiting: 982,
  handled_elsewhere: 0,
  companies_per_minute: 4,
  estimated_finish: 50000,
};
const worker: Worker = {
  key: 'agy',
  id: 'one',
  name: 'Worker one',
  usual_name: 'Worker one',
  kind: 'agy',
  limit: 3,
  max: 12,
  paused: false,
  state: 'ready',
  active: 0,
  done_today: 1,
  failed_today: 0,
  sign_in_ends: null,
  can_sign_in: false,
  can_delete: false,
  usage: { fiveHour: null, weekly: null },
  weekly_pace: null,
  weekly_reserved: {},
};
const view: View = {
  workers: [worker],
  all_paused: false,
  waiting: 0,
  fallbacks: { revision: 0, workers: [] },
  add: { agy: '', codex: '', claude: '' },
};
function form(data: BulkConfig, workers = view, auditRunning = false) {
  return render(
    h(ImportForm, {
      draft: { config: data },
      auditRunning,
      view: workers,
      projects: [project],
      setup: {
        zone: saved.time_zone,
        connected: true,
        catalog: {
          services: [{ service: 'Milling', countries: [] }],
          daily_cap: null,
          remaining: null,
        },
      },
      busy: false,
      error: '',
      edit: noop,
      save: noop,
      cancel: noop,
    }),
  );
}

test('running audit explains disabled starts and resumes while leaving Stop available', () => {
  const notice = 'The data audit is running. Pause it before starting a bulk import.';
  const html = render(
    h(ImportLists, {
      board: {
        saved: [saved],
        runs: [{ ...run, paused: true }],
        next_cursor: null,
        audit_running: true,
      },
      more: noop,
      projects: [project],
      zone: 'UTC',
      ready: true,
      editing: false,
      edit: noop,
      busy: false,
      confirm: noop,
      change: noop,
    }),
  );
  assert.equal(html.split(notice).length, 3);
  assert.match(html, /disabled="">Resume<.*lucide-info.*disabled="">Run now<.*lucide-info/);
  assert.doesNotMatch(html, /disabled="">Stop</);
  assert.ok(form(config, view, true).includes(notice));
});

test('services and countries have select all and clear, which keep what is already ticked', () => {
  let picked: string[] = [];
  const choices = (selected: string[]) =>
    render(
      h(CatalogChoices, {
        title: 'Countries',
        options: ['de', 'uk', 'us'],
        selected,
        change: (values) => (picked = values),
      }),
    );
  const button = (html: string, name: RegExp) =>
    html.match(/<button[^>]*>.*?<\/button>/g)!.find((b) => name.test(b))!;
  assert.doesNotMatch(button(choices(['uk']), /Select all countries \(3\)/), /disabled/);
  assert.doesNotMatch(button(choices(['uk']), /Clear countries/), /disabled/);
  assert.match(button(choices(['de', 'uk', 'us']), /Select all/), /disabled/);
  assert.match(button(choices([]), /Clear countries/), /disabled/);
  assert.deepEqual(picked, []);
  assert.match(form(config), /Select all services \(1\)/);
  const country = (name: string, n: number) => ({
    country: name,
    rows: n,
    with: n,
    website_only: 0,
    counts: { '1|A': n },
  });
  const catalog = {
    services: [
      { service: 'Milling', countries: [country('de', 10), country('uk', 30), country('us', 5)] },
      { service: 'Print', countries: [country('us', 100)] },
    ],
    daily_cap: null,
    remaining: null,
  };
  const criteria = { ...config.criteria, services: ['Milling'] };
  assert.deepEqual(
    [...countriesLeft(catalog, criteria)],
    [
      ['uk', 30],
      ['de', 10],
      ['us', 5],
    ],
  );
  assert.deepEqual(
    [...countriesLeft(catalog, { ...criteria, services: [] }).keys()],
    ['us', 'uk', 'de'],
  );
  const taken = [{ service: 'Milling', country: 'uk', count: 30 }];
  const left = countriesLeft({ ...catalog, taken }, criteria);
  assert.deepEqual(
    [...left],
    [
      ['de', 10],
      ['us', 5],
      ['uk', 0],
    ],
  );
  const listed = render(
    h(CatalogChoices, {
      title: 'Countries',
      options: [...left.keys()],
      selected: [],
      change: noop,
      left,
    }),
  );
  assert.match(listed, /Select all countries \(2\)/);
  assert.ok(listed.indexOf('10 left') < listed.indexOf('5 left') && listed.includes('0 left'));
});

test('only Managers outside View as see Bulk import just after AI workers with page help', () => {
  const ids = visibleSettingsGroups('admin').flatMap((g) => g.items.map((i) => i.id));
  assert.equal(ids[ids.indexOf('ai-workers') + 1], 'bulk-import');
  assert.ok(
    !visibleSettingsGroups('admin', true).some((g) => g.items.some((i) => i.id === 'bulk-import')),
  );
  for (const role of ['admin', 'researcher', 'sales'] as const) {
    const html = render(
      h(Settings, {
        user: { id: 1, role, name: 'Finn', username: 'finn' },
        projects: [],
        query: 'section=bulk-import',
        notify: noop,
        onCreateProject: noop,
      }),
    );
    if (role === 'admin') {
      assert.match(html, /href="#settings\?section=bulk-import" aria-current="page"/);
      assert.match(
        html,
        /id="settings-bulk-import".*data-page-help="settings:bulk-import".*aria-expanded="false".*How this page works/,
      );
    } else assert.doesNotMatch(html, /section=bulk-import|settings-bulk-import/);
  }
});

test('preview uses only valid selections with every pair and whole percentages totalling 100', () => {
  const { criteria, total, project_id } = config;
  assert.deepEqual(criteria.quality, [1, 2, 3, 4]);
  assert.deepEqual(criteria.priority, ['A', 'B', 'C']);
  assert.equal(criteria.contact, 'both');
  assert.deepEqual(JSON.parse(selectionBody(config)), {
    project_id,
    total,
    criteria,
    split: 'even',
  });
  const pairs = criteria.countries.map((country, i) => ({
    service: 'Milling',
    country,
    percent: i ? 65 : 35,
  }));
  const own = { ...config, split: pairs };
  assert.deepEqual(JSON.parse(selectionBody(own)).split, pairs);
  for (const percent of [34, 36, 35.5, -1])
    assert.equal(selectionBody({ ...own, split: [{ ...pairs[0], percent }, pairs[1]] }), '');
  assert.equal(selectionBody({ ...own, split: pairs.slice(1) }), '');
  assert.equal(selectionBody({ ...own, total: 20001 }), '');
  assert.match(
    form({ ...own, split: [{ ...pairs[0], percent: 20 }, pairs[1]] }),
    /85% assigned.*15% left/,
  );
  const services = Array.from({ length: 20 }, (_, i) => 'Cut ' + i);
  assert.equal(withCriteria(own, { ...criteria, services }).split.length, 40);
  const many = withCriteria(own, { ...criteria, services: [...services, 'Milling'] });
  assert.equal(many.split, 'even');
  assert.match(form(many), /up to 40 pairs/);
  assert.doesNotMatch(form(many), /Set my own percentages/);
});

test('chosen workers use the present limit and show unavailable states', () => {
  assert.equal(workerIssue(null), '');
  assert.ok(workerIssue([], view));
  for (const limit of [0, 1.5, 4, 12])
    assert.match(workerIssue([{ key: 'agy', limit }], view), /1 to 3/);
  const chosen: BulkConfig = { ...config, workers: [{ key: 'agy', limit: 3 }] };
  assert.equal(workerIssue(chosen.workers, view), '');
  assert.match(form(chosen), /Worker one.*min="1" max="3" value="3"/);
  assert.match(form(chosen, { ...view, all_paused: true }), /Worker one · Paused/);
  assert.match(
    form(chosen, { ...view, workers: [{ ...worker, state: 'signed_out' }] }),
    /Signed out/,
  );
  assert.match(form(chosen, { ...view, workers: [] }), /no longer there/);
  assert.ok(workerIssue(chosen.workers, { ...view, workers: [] }));
});

test('preview reports each shortage without borrowing extra matches from another pair', () => {
  const html = render(
    h(PreviewSummary, {
      data: {
        pairs: [
          { service: 'Milling', country: 'uk', wanted: 100, matching: 75 },
          { service: 'Milling', country: 'us', wanted: 100, matching: 150 },
        ],
        upper_limit: true,
        note: 'Catalogue upper limit.',
        unchecked: 0,
        estimated_minutes: 30,
      },
    }),
  );
  assert.match(
    html,
    /At least 25 short.*About 30 minutes.*upper limit.*75 matching · 25 short.*150 matching · 0 short/,
  );
});

function client(t: TestContext, hidden = true) {
  const page = Object.assign(new EventTarget(), { hidden });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document');
  });
  const state = {
    draft: bulkDraft(3, saved) as ReturnType<typeof bulkDraft> | null,
    error: '',
    notice: '',
    boards: [] as BulkImport[][],
    runs: [] as BulkRun[],
  };
  const requests = bulkRequests({
    busy: noop,
    close: noop,
    notice: (n) => {
      state.notice = n;
    },
    loadError: noop,
    edit: (d) => {
      state.draft = d;
    },
    error: (e) => {
      state.error = e;
    },
    show: (b) => {
      state.boards.push(b.saved);
      state.runs = b.runs;
    },
  });
  return { ...requests, page, state };
}
const base = '/api/bulk-imports';
function mockWrites(t: TestContext, replies: Response[]) {
  const calls: { method: string | undefined; url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push({ method: options.method, url, body: JSON.parse(String(options.body)) });
    return replies.shift();
  });
  return calls;
}

function requestId(body: unknown) {
  const id = (body as { request_id: string }).request_id;
  assert.match(id, /^[a-f0-9-]{36}$/);
  return id;
}

const schedules: BulkConfig['schedule'][] = [
  { kind: 'now', stop_time: null },
  { kind: 'once', date: '2030-02-03', time: '12:30', stop_time: '16:00' },
  { kind: 'weekdays', days: [1, 3, 7], time: '09:00', stop_time: null },
];
for (const schedule of schedules)
  test('save sends the ' + schedule.kind + ' payload and starts only now', async (t) => {
    const { change } = client(t);
    const calls = mockWrites(t, [Response.json(saved), Response.json(run)]);
    const body = { ...config, schedule };
    await change({ kind: 'save', draft: { config: body } });
    assert.deepEqual(calls[0], {
      method: 'POST',
      url: base,
      body: bulkSave.parse({ ...body, request_id: requestId(calls[0].body) }),
    });
    assert.equal(calls.length, schedule.kind === 'now' ? 2 : 1);
    if (schedule.kind === 'now')
      assert.deepEqual(calls[1], {
        method: 'POST',
        url: base + '/8/run',
        body: { revision: 4, request_id: requestId(calls[1].body) },
      });
    const html = form(body);
    assert.match(html, /Companies.*How many.*Workers.*When.*Asia\/Dubai.*Afterwards.*Preview/);
    assert.equal(
      html.includes('Companies not checked by then wait for the next run.'),
      !!schedule.stop_time,
    );
    assert.match(html, schedule.kind === 'now' ? />Save and start</ : />Save</);
  });

test('failed start keeps the saved ID and retries only the run', async (t) => {
  const { state, change } = client(t);
  const calls = mockWrites(t, [
    Response.json(saved),
    Response.json({ error: 'Try later.' }, { status: 503 }),
    Response.json(run),
  ]);
  await change({ kind: 'save', draft: { config } });
  assert.match(state.error, /Import saved.*Try later/);
  assert.equal(state.draft?.saved?.id, 8);
  await change({ kind: 'save', draft: state.draft! });
  assert.deepEqual(
    calls.map((c) => c.url),
    [base, base + '/8/run', base + '/8/run'],
  );
  assert.equal(state.draft, null);
  assert.deepEqual(calls[1].body, calls[2].body);
});

function delayed(t: TestContext) {
  const calls: { url: string; options: RequestInit; reply: (r: Response) => void }[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    (url: string, options: RequestInit) =>
      new Promise<Response>((reply) => calls.push({ url, options, reply })),
  );
  return calls;
}
test('preview waits half a second and ignores an older reply even if it resolves last', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = delayed(t);
  const answers: string[] = [];
  const load = (body: string) => requestPreview(body, (r) => answers.push(r.body));
  const cancel = load('first');
  t.mock.timers.tick(499);
  assert.equal(calls.length, 0);
  t.mock.timers.tick(1);
  cancel();
  const stop = load('second');
  t.mock.timers.tick(500);
  assert.equal(calls[1].url, base + '/preview');
  assert.equal(calls[1].options.method, 'POST');
  assert.ok(calls[0].options.signal?.aborted);
  calls[1].reply(Response.json({}));
  calls[0].reply(Response.json({}));
  await settle();
  assert.deepEqual(answers, ['second']);
  stop();
});

test('visible polls preserve a draft, a write beats a poll and 409 retains the original edit revision', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { page, state, watch, change } = client(t);
  state.draft!.config.name = 'My unsaved name';
  const original = structuredClone(state.draft);
  const calls = delayed(t);
  const stop = watch();
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 0);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  const latest = { ...saved, revision: 5 };
  const reply = (offset: number, item: BulkImport) => {
    calls[offset].reply(Response.json({ runs: [run], next_cursor: null }));
    calls[offset + 1].reply(Response.json([item]));
  };
  reply(0, latest);
  await settle();
  assert.deepEqual(state.draft, original);
  t.mock.timers.tick(5000);
  const writing = change({ kind: 'save', draft: state.draft! });
  assert.ok(calls[2].options.signal?.aborted);
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 5);
  assert.equal(calls[4].options.method, 'PUT');
  const body = JSON.parse(String(calls[4].options.body));
  assert.deepEqual(body, { ...original!.config, revision: 4, request_id: requestId(body) });
  calls[4].reply(Response.json({ error: 'This import changed.' }, { status: 409 }));
  await writing;
  reply(5, latest);
  reply(2, saved);
  await settle();
  assert.deepEqual(state.boards, [[latest], [latest]]);
  assert.match(state.error, /changed.*changes are still here/);
  assert.deepEqual(state.draft, original);
  stop();
});

test('run controls and deletion send exact routes and the displayed revision', async (t) => {
  const { change } = client(t);
  const calls = mockWrites(
    t,
    Array.from({ length: 5 }, () => Response.json(run)),
  );
  await change({ kind: 'run', item: saved });
  for (const kind of ['pause', 'resume', 'stop'] as const) await change({ kind, run });
  await change({ kind: 'delete', item: saved });
  assert.deepEqual(
    calls.slice(0, 4),
    ['/8/run', '/runs/12/pause', '/runs/12/resume', '/runs/12/stop'].map((path) => ({
      method: 'POST',
      url: base + path,
      body: path === '/8/run' ? { revision: 4, request_id: requestId(calls[0].body) } : {},
    })),
  );
  assert.deepEqual(calls[4], { method: 'DELETE', url: base + '/8', body: { revision: 4 } });
});

test('active runs precede the queue and history starts at 20. Every action has an info tip', () => {
  const history = Array.from({ length: 21 }, (_, i) => ({
    ...run,
    id: i + 20,
    status: 'finished' as const,
    finished_at: 9999,
    name: 'History ' + i,
  }));
  const board = {
    saved: [saved],
    next_cursor: 20,
    runs: [
      ...history.slice(0, 20),
      { ...run, id: 2, status: 'queued' as const, paused: true },
      run,
    ],
  };
  const html = render(
    h(ImportLists, {
      board,
      more: noop,
      projects: [project],
      zone: 'Asia/Dubai',
      ready: true,
      editing: false,
      edit: noop,
      busy: false,
      confirm: noop,
      change: noop,
    }),
  );
  assert.match(
    html,
    /In progress.*10 of 1,003 checked.*Estimated finish.*Queued.*Resume.*Saved imports.*Runs when you start it.*History 19.*10 missing.*No more matches.*Show more/,
  );
  assert.doesNotMatch(html, /History 20|Handled elsewhere/);
  const handled = render(
    h(ImportLists, {
      board: { ...board, runs: [{ ...run, handled_elsewhere: 4 }] },
      more: noop,
      projects: [project],
      zone: 'UTC',
      ready: true,
      editing: false,
      edit: noop,
      busy: false,
      confirm: noop,
      change: noop,
    }),
  );
  assert.match(handled, /Handled elsewhere<\/dt><dd>4</);
  const dialog = { busy: false, error: '', close: noop, change: noop };
  const stop = render(h(ConfirmImport, { ...dialog, dialog: { kind: 'stop', run } }));
  const remove = render(h(ConfirmImport, { ...dialog, dialog: { kind: 'delete', item: saved } }));
  assert.match(stop, /Imported companies.*schedule stay/);
  assert.match(remove, /run history stay/);
  const markup = html + stop + remove + form(config) + form({ ...config, schedule: schedules[1] });
  for (const id of [
    'new',
    'run',
    'edit',
    'delete',
    'stop',
    'pause',
    'resume',
    'start',
    'save',
    'cancel',
    'close',
    'confirm_stop',
    'confirm_delete',
    'more',
  ]) {
    assert.ok(markup.includes('data-action-help="bulk.' + id + '"'), id);
  }
  for (const btn of DomUtils.getElementsByTagName('button', parseDocument(markup).children)) {
    if (btn.attribs['data-action-help'] || btn.attribs['aria-label'] === 'Close dialog') continue;
    assert.match(
      DomUtils.nextElementSibling(btn)?.attribs['data-action-help'] ?? '',
      /^bulk\./,
      DomUtils.textContent(btn),
    );
  }
});

test('uncertain saves and starts keep their IDs until a known answer or new input', async (t) => {
  const { change } = client(t);
  const calls = mockWrites(t, [
    new Response('truncated'),
    Response.json(saved),
    Response.json(run),
    Response.json({ error: 'unknown' }, { status: 503 }),
    Response.json(run),
    Response.json(run),
    Response.json({ error: 'unknown' }, { status: 503 }),
    Response.json(saved),
    Response.json(run),
  ]);
  const save = () => change({ kind: 'save', draft: { config } });
  await save();
  await save();
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.notEqual(requestId(calls[1].body), requestId(calls[2].body));
  for (let i = 0; i < 3; i++) await change({ kind: 'run', item: saved });
  assert.deepEqual(calls[3].body, calls[4].body);
  assert.notEqual(requestId(calls[4].body), requestId(calls[5].body));
  await save();
  await change({ kind: 'save', draft: { config: { ...config, total: 50 } } });
  assert.notEqual(requestId(calls[6].body), requestId(calls[7].body));
});

test('Show more keeps the older cursor and deduplicates a shifting first page while polling', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { state, watch, more } = client(t, false);
  const calls = delayed(t);
  const history = (ids: number[], next_cursor: number | null) =>
    Response.json({
      runs: ids.map((id) => ({ ...run, id, finished_at: 123, status: 'finished' })),
      next_cursor,
    });
  const stop = watch();
  calls[0].reply(history([5, 4], 4));
  calls[1].reply(Response.json([saved]));
  await settle();
  const loading = more();
  assert.equal(calls[2].url, base + '/runs?cursor=4');
  t.mock.timers.tick(5000);
  assert.equal(calls.length, 3);
  calls[2].reply(history([3, 2], 2));
  await loading;
  t.mock.timers.tick(5000);
  assert.equal(calls[3].url, base + '/runs');
  calls[3].reply(history([6, 5], 5));
  calls[4].reply(Response.json([saved]));
  await settle();
  const last = more();
  assert.equal(calls[5].url, base + '/runs?cursor=2');
  calls[5].reply(history([1], null));
  await last;
  assert.deepEqual(
    state.runs.map((r) => r.id),
    [6, 5, 4, 3, 2, 1],
  );
  stop();
});

test('Run now sends the displayed revision and refreshes the list on conflict', async (t) => {
  const { state, change } = client(t, false);
  const calls = delayed(t);
  const writing = change({ kind: 'run', item: saved });
  assert.equal(JSON.parse(String(calls[0].options.body)).revision, 4);
  const error = 'This import changed. Check it and start again.';
  calls[0].reply(Response.json({ error }, { status: 409 }));
  await writing;
  assert.equal(state.error, error);
  calls[1].reply(Response.json({ runs: [], next_cursor: null }));
  calls[2].reply(Response.json([{ ...saved, revision: 5 }]));
  await settle();
  assert.equal(state.boards[0][0].revision, 5);
});

test('the DNA setting starts at 50 for a new import and stays off for an older one', () => {
  assert.deepEqual(bulkDraft(3).config.dna, { from_score: 50 });
  assert.equal(bulkDraft(3, { ...saved, dna: null }).config.dna, null);
  const lists = (dna: BulkRun['dna'], finished_at: number | null = null) =>
    render(
      h(ImportLists, {
        board: { runs: [{ ...run, dna, finished_at }], saved: [], next_cursor: null },
        more: noop,
        projects: [project],
        zone: 'UTC',
        ready: true,
        editing: false,
        edit: noop,
        busy: false,
        confirm: noop,
        change: noop,
      }),
    ).replace(/<[^>]*>/g, ' ');
  const dna = { from_score: 50, done: 4, failed: 0, waiting: 7, running: true };
  assert.match(lists(dna), /Running DNA checks.*DNA done +4.*DNA waiting +7/);
  assert.doesNotMatch(lists(dna), /DNA failed/);
  assert.match(lists({ ...dna, failed: 2, running: false }, 9000), /DNA done +4.*DNA failed +2/);
  assert.doesNotMatch(lists(undefined), /DNA/);
});

test('a non-stop import says whether it is still repeating', () => {
  const item = { ...saved, next_at: null, schedule: { kind: 'nonstop' as const, stop_time: null } };
  const list = (finished_at: number | null, next_at: number | null = null) =>
    render(
      h(ImportLists, {
        board: {
          saved: [{ ...item, next_at }],
          next_cursor: null,
          runs: [{ ...run, import_id: item.id, finished_at }],
        },
        more: noop,
        projects: [project],
        zone: 'Asia/Dubai',
        ready: true,
        editing: false,
        edit: noop,
        busy: false,
        confirm: noop,
        change: noop,
      }),
    );
  assert.match(list(null), /Non-stop, one run after another/);
  assert.match(list(9999), /Non-stop, now stopped/);
  assert.match(list(9999, 99999), /Non-stop, next run /);
});

test('named workers show their usual name in the import form when it differs', () => {
  const named: Worker = {
    ...worker,
    key: 'claude-4',
    id: 'claude-4-abc',
    name: 'Night shift',
    usual_name: 'Claude 4',
    kind: 'container',
  };
  const chosen: BulkConfig = { ...config, workers: [{ key: 'claude-4', limit: 3 }] };
  const both = { ...view, workers: [worker, named] };
  const html = form(chosen, both);
  assert.match(html, /Night shift <small[^>]*>\(Claude 4\)<\/small> · Ready/);
  assert.doesNotMatch(html, /Worker one <small[^>]*>\(Worker one\)/);
  assert.match(html, /aria-label="Night shift companies at a time"/);
  assert.match(workerIssue([{ key: 'claude-4', limit: 99 }], both), /for Night shift\./);
});

test('the weekly limit is kept at 20% in a new import, off in an older one, and shown on the run', () => {
  assert.deepEqual(bulkDraft(3).config.keep_weekly, { workers: { agy: 20 } });
  assert.equal(bulkDraft(3, { ...saved, keep_weekly: null }).config.keep_weekly, null);
  const later = new Date(Date.now() + 80 * 3_600_000).toISOString();
  const usage = {
    fiveHour: null,
    weekly: { used: 89, resetsAt: later, observedAt: new Date().toISOString() },
  };
  const low = { ...view, workers: [{ ...worker, usage, weekly_pace: 1 }] };
  const on = form({ ...config, workers: null, keep_weekly: { percent: 20 } }, low);
  assert.match(on, /aria-label="Worker one percent of the week to keep"[^>]*value="20"/);
  assert.match(on, /11% of its week left\. It would pause now\./);
  assert.match(form({ ...config, workers: null, keep_weekly: null }, low), /11% of its week left\. It may use all of it\./);
  // Each ticked worker shows its own percent.
  const two = { ...low, workers: [...low.workers, { ...low.workers[0], key: 'claude-4', id: 'four', name: 'Night shift' }] };
  const own = form({ ...config, workers: [{ key: 'agy', limit: 1 }, { key: 'claude-4', limit: 1 }], keep_weekly: { workers: { agy: 5, 'claude-4': 40 } } }, two);
  assert.match(own, /aria-label="Worker one percent of the week to keep"[^>]*value="5"/);
  assert.match(own, /aria-label="Night shift percent of the week to keep"[^>]*value="40"/);
  assert.match(own, /It would pause at 5%\..*It would pause now\./s);
  const html = render(
    h(ImportLists, {
      board: {
        runs: [{ ...run, kept_back: [{ key: 'claude-2', percent: 20, until: 3_600_000 }, { key: 'claude-4', name: 'Night shift', percent: 35, until: 3_600_000 }] }],
        saved: [],
        next_cursor: null,
      },
      more: noop,
      projects: [project],
      zone: 'UTC',
      ready: true,
      editing: false,
      edit: noop,
      busy: false,
      confirm: noop,
      change: noop,
    }),
  );
  assert.match(html, /Claude 2 \(the last 20%, back about 1 Jan 1970, 01:00\), Night shift \(the last 35%, back about/);
});

test('a worker keeps its percent when it is unticked and ticked again', () => {
  const two = { ...view, workers: [worker, { ...worker, key: 'claude-4', id: 'four', name: 'Night shift' }] };
  let now: BulkConfig = { ...config, workers: [{ key: 'agy', limit: 1 }], keep_weekly: { percent: 35 } };
  const inputs = () => {
    const found: any[] = [];
    const walk = (node: any): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      if (['input', 'select'].includes(node.type)) found.push(node.props);
      walk(node.props.children);
    };
    walk(Workers({ config: now, patch: (part) => (now = { ...now, ...part }), view: two }));
    return found;
  };
  const press = (n: number) => inputs().filter((i) => i.type === 'checkbox')[n].onChange();
  const kept = () => inputs().filter((i) => /to keep/.test(i['aria-label'])).map((i) => i.value);
  assert.deepEqual(kept(), [35], 'one percent saved for all still counts');
  inputs().find((i) => /to keep/.test(i['aria-label'])).onChange({ target: { valueAsNumber: 65 } });
  press(0);
  assert.equal(now.keep_weekly?.workers?.agy, 65, 'the batch in progress still uses it');
  press(0);
  assert.deepEqual(kept(), [65]);
  inputs().find((i) => /to keep/.test(i['aria-label'])).onChange({ target: { valueAsNumber: NaN } });
  press(0);
  assert.equal(now.keep_weekly?.workers?.agy, 0, 'an empty field cannot block saving');
  now = { ...now, keep_weekly: null };
  press(1);
  assert.deepEqual(kept(), [20]);
  inputs()[0].onChange({ target: { value: 'agy' } });
  assert.deepEqual([now.workers, kept()], [null, [20]]);
});
