import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app';
import { getProject, leadFilter, leadQuerySchema } from '../server/lead-query';
import {
  companyFilterFields,
  companyFilterListFields,
  companyFilterSchema,
  draftFromFilter,
  filterFromDraft,
  newCondition,
  storedCompanyFilterSchema,
  type CompanyFilter,
  type CompanyFilterCondition,
  type CompanyFilterMatch,
} from '../shared/company-filter';
import {
  activeFacetCount,
  emptyFacets,
  facetParams,
  listFacets,
  parseFacetParams,
} from '../shared/lead-filters';

const cond = (field: string, values: string[], op = 'is') =>
  ({ field, op, values }) as CompanyFilterCondition;
const score = (op: 'at_least' | 'at_most', value: number): CompanyFilterCondition => ({
  field: 'fit_score',
  op,
  value,
});
const groups = (
  match: CompanyFilterMatch,
  ...lists: Array<[CompanyFilterMatch, ...CompanyFilterCondition[]]>
): CompanyFilter => ({
  match,
  groups: lists.map(([inner, ...conditions]) => ({ match: inner, conditions })),
});
const one = (...conditions: CompanyFilterCondition[]) => groups('all', ['all', ...conditions]);
const query = (filter: unknown, extra = '') =>
  'match=' + encodeURIComponent(JSON.stringify(filter)) + extra;

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imt-company-filter-'));
  const { app, db } = createApp({
    dataDir: dir,
    runJobs: false,
    generate: async () => {
      throw new Error('No AI in this suite.');
    },
  });
  const session = async (url: string, body: object) => {
    const agent = request.agent(app);
    const signed = await agent
      .post('/api/auth/' + url)
      .set('X-Requested-With', 'Innovista')
      .send(body);
    assert.ok(signed.status < 300, signed.text);
    return {
      id: signed.body.user.id as number,
      get: (path: string) => agent.get('/api' + path),
      send: (method: 'post' | 'put' | 'patch' | 'delete', path: string, data: object = {}) =>
        agent[method]('/api' + path)
          .set('X-Requested-With', 'Innovista')
          .set('X-CSRF-Token', signed.body.csrf_token)
          .send(data),
    };
  };
  const password = 'Disposable-filter-password-2026!';
  const admin = await session('setup', { name: 'Mina Manager', username: 'mina', password });
  const pid = (await admin.send('post', '/projects', { name: 'Filters' })).body.id as number;
  const other = (await admin.send('post', '/projects', { name: 'Elsewhere' })).body.id as number;
  db.prepare('UPDATE projects SET active_version=1,trained_revision=revision').run();
  const insert = db.prepare(`INSERT INTO leads
    (project_id,name,name_key,country,industry,status,score,latest_run_id,training_version,
     qualified_revision,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,1,1,'2026-12-20T00:00:00Z','2026-12-20T00:00:00Z')`);
  const add = (
    name: string,
    country: string,
    industry: string,
    status: string,
    points: number | null,
    project = pid,
  ) =>
    Number(
      insert.run(project, name, name.toLowerCase(), country, industry, status, points, points === null ? null : 1)
        .lastInsertRowid,
    );
  add('Amber', 'United Arab Emirates', 'Retail', 'QUALIFIED', 80);
  add('Birch', 'India', 'Real estate', 'NEEDS_REVIEW', 55);
  add('Cedar', 'uae', 'Real estate', 'QUALIFIED', 72);
  add('Dahlia', 'France', 'real estate', 'QUALIFIED', 90);
  add('Elm', '', '', 'UNREVIEWED', null);
  add('Hidden', 'India', 'Real estate', 'QUALIFIED', 99, other);
  const base = `/projects/${pid}`;
  const names = async (text: string, who = admin) => {
    const res = await who.get(`${base}/leads?page_size=100&sort=name_asc&${text}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.total, res.body.leads.length);
    return res.body.leads.map((lead: { name: string }) => lead.name) as string[];
  };
  async function member(username: string, role: string, projects = [pid]) {
    const made = await admin.send('post', '/users', { name: username, username, password, role });
    assert.equal(made.status, 201, made.text);
    await admin.send('put', `/users/${made.body.id}/projects`, { project_ids: projects });
    return session('login', { username, password });
  }
  return {
    db, admin, pid, other, base, add, names, member,
    dispose() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('groups and conditions combine with any or all, and the result only narrows the list', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const shape = groups(
    'any',
    ['all', cond('country', ['UAE', 'India']), score('at_least', 60)],
    ['all', cond('industry', ['Real estate']), cond('qualification', ['QUALIFIED'])],
  );
  assert.deepEqual(await f.names(query(shape)), ['Amber', 'Cedar', 'Dahlia']);
  assert.deepEqual(await f.names(query({ ...shape, match: 'all' })), ['Cedar']);
  assert.deepEqual(
    await f.names(query(groups('all', ['any', cond('country', ['France']), score('at_most', 60)]))),
    ['Birch', 'Dahlia'],
  );
  assert.deepEqual(
    await f.names(query(one({ field: 'fit_score', op: 'between', min: 55, max: 72 }))),
    ['Birch', 'Cedar'],
  );
  // "Is not" keeps companies where the value is missing.
  assert.deepEqual(await f.names(query(one(cond('country', ['UAE', 'France'], 'is_not')))), [
    'Birch',
    'Elm',
  ]);
  assert.deepEqual(await f.names(query(one(cond('country', [''])))), ['Elm']);
  // It adds to the quick filters and the search, and never replaces them.
  assert.deepEqual(await f.names(query(shape, '&industry=Real%20estate')), ['Cedar', 'Dahlia']);
  assert.deepEqual(await f.names(query(shape, '&search=dah')), ['Dahlia']);
});

test('every filter bar facet means the same in the builder, and every condition is valid SQL', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  for (const facet of listFacets.filter((key) => key !== 'pushed'))
    assert.ok((companyFilterListFields as readonly string[]).includes(facet), facet);
  const samples: Record<string, string[]> = {
    qualification: ['QUALIFIED', 'RAW', 'AI_QUALIFIED', 'AI_SAID_QUALIFIED', 'POTENTIAL_PARTNER'],
    score: ['80_100', 'BELOW_50'],
    next_step: ['CALL_READY', 'SEND_EMAIL', 'REVIEW_WITH_CLIENT'],
    call: ['NONE', 'ASSIGNED'],
    industry: ['Real estate', ''],
    country: ['UAE', ''],
    city: [''],
    assignee: ['none', 'me', 'any', '9'],
    creator: ['none', 'me', 'campaign', '9'],
    lead_status: ['NEW', 'WON'],
    contact_email: ['present', 'missing', 'any_channel', 'no_channel', 'find_contact', 'check_queue'],
    channel: ['LinkedIn'],
    inactive: ['7', '14', '30'],
    overdue: ['calls'],
    email_status: ['NOT_CONTACTED', 'REPLIED'],
    research: ['RESEARCHED', 'NOT_RESEARCHED', 'MISSING_DETAILS', 'NO_WEBSITE'],
    service_fit: ['Web design'],
    quick: ['NONE', 'UNSURE'],
  };
  for (const [facet, values] of Object.entries(samples))
    for (const value of values) {
      const quick = await f.names(facet + '=' + encodeURIComponent(value));
      assert.deepEqual(await f.names(query(one(cond(facet, [value])))), quick, `${facet}=${value}`);
      const not = one(cond(facet, [value], 'is_not'));
      if (companyFilterSchema.safeParse(not).success)
        assert.equal((await f.names(query(not))).length, 5 - quick.length, `${facet} not ${value}`);
    }
  const dates = '_from=2026-12-01&';
  for (const [condition, plain] of [
    [{ field: 'added', op: 'dates', from: '2026-12-01', to: '2026-12-20' }, 'added=CUSTOM&added_from=2026-12-01&added_to=2026-12-20'],
    [{ field: 'added', op: 'within', preset: 'TODAY' }, 'added=TODAY'],
    [{ field: 'entered', op: 'dates', from: '2026-12-01' }, 'entered' + dates],
    [{ field: 'entered', op: 'dates', from: '2026-12-01', stages: ['WON'] }, `entered${dates}lead_status=WON`],
    [{ field: 'pushed', op: 'dates' }, 'pushed=yes'],
    [{ field: 'pushed', op: 'dates', from: '2026-12-01' }, 'pushed=yes&entered' + dates],
  ] as const)
    assert.deepEqual(
      await f.names(query(one(condition as unknown as CompanyFilterCondition))),
      await f.names(plain),
      plain,
    );
  for (const own of [cond('lane', ['']), cond('campaign', ['none']), cond('brand', ['none']), cond('came_to_us', ['no'])])
    assert.equal((await f.names(query(one(own)))).length, 5, own.field);
  assert.deepEqual(await f.names(query(one(cond('came_to_us', ['yes'])))), []);
});

test('counts, pages and the CSV all use the filter, and a page without it refuses it', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const text = query(one(cond('industry', ['Real estate'])));
  const first = await f.admin.get(`${f.base}/leads?page_size=2&sort=name_asc&${text}`);
  assert.equal(first.body.total, 3);
  assert.equal(first.body.pages, 2);
  const second = await f.admin.get(`${f.base}/leads?page_size=2&page=2&sort=name_asc&${text}`);
  assert.deepEqual(second.body.leads.map((lead: { name: string }) => lead.name), ['Dahlia']);
  const csv = await f.admin.get(`${f.base}/leads/export?sort=name_asc&${text}`);
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Birch[\s\S]*Cedar[\s\S]*Dahlia/);
  assert.doesNotMatch(csv.text, /Amber|Elm|Hidden/);
  assert.equal((await f.admin.get(`${f.base}/pipeline-board?${text}`)).status, 400);
});

test('a filter never widens access and always binds its values', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const wide = groups('any', ['any', score('at_least', 0), score('at_most', 100), cond('country', ['x'], 'is_not')]);
  const all = ['Amber', 'Birch', 'Cedar', 'Dahlia', 'Elm'];
  assert.deepEqual(await f.names(query(wide)), all);
  const bda = await f.member('basil', 'researcher');
  const sales = await f.member('sorrel', 'sales');
  const outsider = await f.member('olive', 'researcher', [f.other]);
  assert.deepEqual(await f.names(query(wide), bda), all);
  assert.deepEqual(await f.names(query(wide), sales), all);
  assert.equal((await outsider.get(`${f.base}/leads?${query(wide)}`)).status, 404);
  assert.deepEqual(await f.names(query(one(cond('industry', ["x') OR 1=1 --"])))), []);
  const project = getProject(f.db, f.pid);
  const { where, params } = leadFilter(
    project,
    leadQuerySchema.parse({ match: JSON.stringify(one(cond('city', ['Quayside']))) }),
    f.admin.id,
  );
  assert.ok(!where.includes('Quayside') && params.includes('Quayside'));
  // "Me" is the viewed person in View as, as it is for the quick filter.
  f.db.prepare("UPDATE leads SET assigned_to=? WHERE name='Birch'").run(bda.id);
  const mine = query(one(cond('assignee', ['me'])));
  assert.deepEqual(await f.names(mine), []);
  assert.deepEqual(await f.names(mine, bda), ['Birch']);
  await f.admin.send('post', '/admin/view-as', { account_id: bda.id });
  assert.deepEqual(await f.names(mine), ['Birch']);
});

test('bad filters are refused with a plain message, never ignored', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const bad: unknown[] = [
    {},
    { match: 'any', groups: [] },
    groups('all', ['all']),
    one(cond('country', [])),
    one(cond('qualification', ['NOPE'])),
    one(cond('nope', ['x'])),
    one(cond('inactive', ['7'], 'is_not')),
    one(score('at_least', 101)),
    one(score('at_least', 1.5)),
    one({ field: 'fit_score', op: 'between', min: 9, max: 3 }),
    one({ field: 'added', op: 'dates' }),
    one({ field: 'added', op: 'dates', from: '2026-02-31' }),
    one({ field: 'entered', op: 'dates', from: '2026-12-02', to: '2026-12-01' }),
    { ...one(score('at_least', 1)), extra: 1 },
    groups('any', ...Array.from({ length: 6 }, () => ['all', score('at_least', 1)] as [CompanyFilterMatch, CompanyFilterCondition])),
    one(...Array.from({ length: 9 }, () => score('at_least', 1))),
    one(cond('city', Array.from({ length: 21 }, (_, i) => 'City ' + i))),
    one(cond('city', Array.from({ length: 20 }, (_, i) => i + 'é'.repeat(100)))),
  ];
  for (const filter of bad) {
    const res = await f.admin.get(`${f.base}/leads/export?${query(filter)}`);
    assert.equal(res.status, 400, JSON.stringify(filter).slice(0, 200));
    assert.doesNotMatch(res.text, /Invalid input|undefined/);
  }
  assert.equal((await f.admin.get(`${f.base}/leads?match=%7Bnope`)).status, 400);
  assert.equal((await f.admin.get(`${f.base}/leads?${query(one(score('at_least', 1)))}&match=`)).status, 400);
});

test('a saved view keeps the groups, and older views stay as they were', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const match = JSON.stringify(one(cond('country', ['UAE'])));
  const facets = parseFacetParams(new URLSearchParams({ match, country: 'UAE' }).toString());
  assert.equal(facets.match, match);
  assert.equal(activeFacetCount(facets), 2);
  assert.deepEqual(new URLSearchParams(facetParams(facets, 'UTC')).get('match'), match);
  assert.equal(facetParams(emptyFacets).length, 0);
  const url = `${f.base}/saved-views`;
  const view = { name: 'Gulf', page: 'companies', columns: [], sort: 'updated', shared: false };
  const saved = await f.admin.send('post', url, { ...view, filters: { match, tz: 'UTC' } });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.body.filters.match, match);
  const old = await f.admin.send('post', url, { ...view, filters: { country: ['UAE'], status: 'ALL' } });
  assert.deepEqual(old.body.filters, { country: ['UAE'], status: 'ALL' });
  assert.equal((await f.admin.send('post', url, { ...view, filters: { match: '{}' } })).status, 400);
});

test('facet choices include lanes, campaigns and brands of this project only', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const brand = (await f.admin.send('post', '/brands', { name: 'Harbour', services: ['Web'], colour: '#246b50' })).body;
  f.db.prepare("UPDATE leads SET lane='Exporters',brand_id=? WHERE name='Amber'").run(brand.id);
  const { body } = await f.admin.get(`${f.base}/lead-facets`);
  assert.deepEqual(body.lane, [{ value: '', count: 4 }, { value: 'Exporters', count: 1 }]);
  assert.equal(body.brand.find((b: { value: string }) => b.value === String(brand.id))?.count, 1);
  assert.deepEqual(body.campaign, []);
  assert.deepEqual(await f.names(query(one(cond('brand', [String(brand.id)])))), ['Amber']);
  assert.deepEqual(await f.names(query(one(cond('lane', ['exporters'])))), ['Amber']);
});

test('the builder draft round-trips and never drops an unfinished condition', () => {
  const full: CompanyFilter = groups(
    'any',
    ['all', cond('country', ['UAE', 'India']), score('at_least', 60)],
    [
      'any',
      { field: 'fit_score', op: 'between', min: 1, max: 5 },
      { field: 'added', op: 'within', preset: '7D' },
      { field: 'entered', op: 'dates', from: '2026-12-01', stages: ['WON'] },
      { field: 'pushed', op: 'dates' },
    ],
  );
  assert.deepEqual(filterFromDraft(draftFromFilter(full)), { filter: full, error: '' });
  assert.deepEqual(filterFromDraft(draftFromFilter(null)), { filter: null, error: '' });
  for (const field of companyFilterFields.filter((key) => key !== 'pushed')) {
    const draft = { match: 'any' as const, groups: [{ match: 'all' as const, conditions: [newCondition(field)] }] };
    const { filter, error } = filterFromDraft(draft);
    assert.equal(filter, null, field);
    assert.match(error, /empty condition in group 1/, field);
  }
  const typo = draftFromFilter(one(score('at_least', 60)));
  typo.groups[0].conditions[0].from = '600';
  assert.equal(filterFromDraft(typo).error, 'Use whole scores from 0 to 100.');
  assert.equal(storedCompanyFilterSchema.safeParse(one(cond('assignee', ['none']))).success, false);
  assert.equal(storedCompanyFilterSchema.safeParse(one(cond('creator', ['me']))).success, false);
});
