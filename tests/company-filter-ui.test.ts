import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement as h, type ComponentProps } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import {
  companyFilterFields,
  draftFromFilter,
  newCondition,
  type CompanyFilter,
} from '../shared/company-filter';
import { emptyFacets, type LeadFacetOptions } from '../shared/lead-filters';

const hooks = registerHooks({
  load: (url, ctx, next) =>
    url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, ctx),
});
const { CompanyFilterBuilder } = await import('../src/CompanyFilterBuilder');
const { LeadFilterBar, LeadFilterChips } = await import('../src/LeadFilters');
const { conditionTitles, describeCompanyFilter, noOptions } = await import(
  '../src/companyFilterLabels'
);
const { SharePeople } = await import('../src/DailyShare');
hooks.deregister();

const noop = () => {};
const options: LeadFacetOptions = {
  ...noOptions,
  country: [{ value: 'India', count: 4 }, { value: '', count: 1 }],
  brand: [{ value: '3', label: 'Harbour', count: 2 }],
};
const filter: CompanyFilter = {
  match: 'any',
  groups: [
    {
      match: 'all',
      conditions: [
        { field: 'country', op: 'is', values: ['UAE', 'India'] },
        { field: 'fit_score', op: 'at_least', value: 60 },
      ],
    },
    {
      match: 'all',
      conditions: [
        { field: 'industry', op: 'is', values: ['Real estate'] },
        { field: 'qualification', op: 'is_not', values: ['QUALIFIED'] },
        { field: 'brand', op: 'is', values: ['3'] },
      ],
    },
  ],
};
const builder = (props: Partial<ComponentProps<typeof CompanyFilterBuilder>> = {}) =>
  render(h(CompanyFilterBuilder, { value: draftFromFilter(filter), onChange: noop, options, ...props }));

/** Every select and input needs a name: its own aria-label, or a label around or beside it. */
function unnamed(html: string) {
  return [...html.matchAll(/<(?:select|input)\b[^>]*>/g)].filter(([tag]) => {
    if (tag.includes('aria-label=') || tag.includes('type="checkbox"')) return false;
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    return !id || !html.includes(`for="${id}"`);
  });
}

test('the filter reads back in plain words', () => {
  assert.equal(
    describeCompanyFilter(filter, options),
    '(Country is UAE or India, and Score is 60 or more) or ' +
      '(Industry is Real estate, and AI qualification is not Qualified, and Brand is Harbour)',
  );
  assert.equal(
    describeCompanyFilter({ match: 'any', groups: [filter.groups[0]] }, options),
    'Country is UAE or India, and Score is 60 or more',
  );
});

test('the builder shows every group and names every control', () => {
  const html = builder();
  assert.match(html, /How groups combine/);
  assert.equal(html.match(/How conditions in group \d combine/g)?.length, 2);
  assert.match(html, /UAE or India/);
  assert.match(html, /Group 1, condition 2: score/);
  assert.deepEqual(unnamed(html), []);
  assert.ok(!/<button(?![^>]*type="button")/.test(html), 'a builder button would submit the form');
  // Empty, it is one quiet button.
  const empty = builder({ value: draftFromFilter(null) });
  assert.match(empty, /Add group/);
  assert.doesNotMatch(empty, /<select/);
});

test('every field can be drawn, and stored rules offer no owner or "Me"', () => {
  for (const field of companyFilterFields) {
    assert.ok(conditionTitles[field], field);
    const value = { match: 'any' as const, groups: [{ match: 'all' as const, conditions: [newCondition(field)] }] };
    assert.deepEqual(unnamed(builder({ value })), [], field);
  }
  const creator = { match: 'any' as const, groups: [{ match: 'all' as const, conditions: [newCondition('creator')] }] };
  assert.match(builder({ value: creator }), />Me</);
  const stored = builder({ value: creator, stored: true });
  assert.doesNotMatch(stored, />Me</);
  assert.doesNotMatch(stored, /value="assignee"/);
});

test('the Companies filter bar and chips carry the groups', () => {
  const facets = { ...emptyFacets, match: JSON.stringify(filter) };
  const bar = render(h(LeadFilterBar, { id: 'bar', facets, options, onApply: noop, onClose: noop }));
  assert.match(bar, /UAE or India/);
  assert.deepEqual(unnamed(bar), []);
  const seen: Array<string | undefined> = [];
  const chips = (match: string) =>
    render(
      h(LeadFilterChips, {
        facets: { ...emptyFacets, match },
        options,
        extra: [],
        onChange: (next) => seen.push(next.match),
        onClearAll: noop,
      }),
    );
  assert.match(chips(facets.match), /Country is UAE or India, and Score is 60 or more/);
  assert.match(chips(facets.match), /or Industry is Real estate/);
  assert.match(chips('{broken'), /A filter that cannot be read/);
});

test('the daily share shows a percentage per person and says why it cannot be saved', () => {
  const people = [
    { id: 1, name: 'Ada' },
    { id: 2, name: 'Bea' },
    { id: 3, name: 'Cleo' },
  ];
  const show = (percents: number[], even = false) =>
    render(
      h(SharePeople, {
        people,
        percents: percents.map((percent, i) => ({ account_id: i + 1, percent })),
        even,
        disabled: false,
        onChoose: noop,
        onPercents: noop,
      }),
    );
  const good = show([70, 30]);
  assert.match(good, /aria-label="Percent for Ada"[^>]*value="70"/);
  assert.doesNotMatch(good, /Percent for Cleo/);
  assert.match(good, /Total 100%</);
  assert.match(show([70, 20]), /Total 90%\. Make it 100% to save\./);
  assert.match(show([100, 0]), /Give each person at least 1%\./);
  assert.match(show([50, 50], true), /disabled=""[^>]*>Split evenly/);
  assert.match(good, />Split evenly/);
});

test('one builder serves all three screens, with its styles loaded once', () => {
  const source = (file: string) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  for (const file of ['LeadFilters.tsx', 'AssignRules.tsx', 'DailyShare.tsx'])
    assert.match(source(file), /<CompanyFilterBuilder/, file);
  assert.match(source('main.tsx'), /CompanyFilterBuilder\.css/);
  assert.doesNotMatch(source('CompanyFilterBuilder.tsx'), /\.css'/);
});
