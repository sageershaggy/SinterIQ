import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plannerDefaults, projectCosts, plannerCsv } from '../shared/cost-planner';

function only(...names: string[]) {
  const state = plannerDefaults();
  for (const f of state.features) f.enabled = names.includes(f.name);
  return state;
}

test('Default workload and all six comparisons use the same observed and assumed work', () => {
  const state = plannerDefaults();
  const { volume, selected, totals, unpriced } = projectCosts(state);
  assert.equal(volume.lead, 550);
  assert.equal(volume.candidate, 2750);
  assert.equal(selected.length, state.features.length);
  assert.equal(totals.length, 6);
  assert.deepEqual(
    totals.map(({ total }) => total.toFixed(2)),
    ['10.87', '14.67', '37.76', '10.87', '14.67', '39.00'],
  );
  assert.equal(unpriced.length, 4);
  assert.equal(selected.find((row) => row.feature.name === 'Candidate screening')?.uses, 2750);
  const publication = selected.find(
    (row) => row.feature.name === 'Search templates at publication',
  )!;
  assert.equal(publication.uses, 2);
  assert.equal(publication.costs[0], (2 * (1522 * 0.25 + 1241 * 1.5)) / 1e6);
  const check = selected.find((row) => row.feature.name === 'Research + qualification')!;
  assert.equal(check.costs[1], (550 * (23387 * 0.4 + 2748 * 1.6)) / 1e6);
  assert.equal(selected.find((row) => row.feature.name === 'Extra research')?.uses, 55);
});

test('Clearing features removes them from totals and CSV, with no minimum credit charge', () => {
  const state = only();
  const result = projectCosts(state);
  assert.equal(result.selected.length, 0);
  assert.equal(result.unpriced.length, 0);
  assert.ok(result.totals.every((t) => t.total === 0 && t.fee === 0));
  assert.doesNotMatch(plannerCsv(state), /Company DNA|Candidate screening|Unpriced/);
});

test('Jev, web and routed tokens share one monthly fee. External costs are excluded from the fee basis', () => {
  const state = only(
    'Jev fast decisions',
    'OpenRouter web lookup',
    'Company DNA',
    'Google Places requests',
  );
  state.features.find((f) => f.kind === 'web')!.price = 0.01;
  state.features.find((f) => f.name === 'Company DNA')!.uses = 4;
  state.features.find((f) => f.name === 'Google Places requests')!.price = 100;
  const result = projectCosts(state);
  assert.equal(result.totals[0].fee, 0.8);
  assert.equal(result.totals[3].fee, 0.8);
  const routed = result.totals[5];
  assert.ok(routed.fee > 0.8);
  assert.ok(Math.abs(routed.fee - routed.creditSpend * 0.055) < 1e-9);
  assert.equal(routed.subtotal - result.totals[2].subtotal, 0);
  state.cardFee = false;
  assert.ok(projectCosts(state).totals.every((t) => t.fee === 0));
});

test('Edits change uses, direct and routed rates, free credits and export without changing defaults', () => {
  const state = only('Candidate screening', 'Tavily basic searches');
  state.days = 2;
  state.ratio = 3;
  state.leads = 10;
  const f = state.features.find((f) => f.name === 'Candidate screening')!;
  f.uses = 0.5;
  f.input = 1000;
  f.output = 0;
  state.rates[0] = { input: 2, output: null };
  state.credits = 8;
  const result = projectCosts(state);
  assert.equal(result.selected[0].uses, 30);
  assert.equal(result.selected[0].costs[0], 0.06);
  assert.equal(result.selected[0].costs[3], 0.06);
  assert.equal(result.selected[1].costs[0], 0.016);
  assert.equal(result.totals[0].fee, 0);
  assert.match(plannerCsv(state), /Candidate screening,Assumption,0.5,candidate,30,1000,0/);
  f.enabled = false;
  assert.doesNotMatch(plannerCsv(state), /Candidate screening/);
  assert.equal(projectCosts(state).totals[3].fee, 0);
  assert.equal(projectCosts(plannerDefaults()).volume.lead, 550);
});

test('Blank rates differ from zero prices and zero billable usage', () => {
  const state = only('Google Places requests', 'Tavily basic searches', 'Company DNA');
  state.rates[0].input = null;
  state.features.find((f) => f.kind === 'tavily')!.price = null;
  assert.equal(projectCosts(state).unpriced.length, 2);
  state.features.find((f) => f.name === 'Google Places requests')!.price = 0;
  assert.equal(projectCosts(state).unpriced.length, 1);
  state.days = 0;
  assert.equal(projectCosts(state).unpriced.length, 0);
  assert.ok(projectCosts(state).totals.every((t) => t.total === 0));
});
