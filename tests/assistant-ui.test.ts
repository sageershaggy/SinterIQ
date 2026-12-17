import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DayBrief, DayItem } from '../shared/assistant';
import { readRoute } from '../src/navigation';
import { pageContext, requestKey } from '../src/assistant/pageContext';
import { DayBriefView } from '../src/assistant/DayBriefView';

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
  const { listFiltersFromQuery } = await import('../src/Leads');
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
