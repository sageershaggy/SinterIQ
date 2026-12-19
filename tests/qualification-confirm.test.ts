import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { ApiError } from '../src/api';
import { ViewAsContext, type ViewAsContextValue } from '../src/viewAsContext';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const {
  shouldRefreshEstimate,
  QualificationCodeStep,
  QualificationCost,
  SelectedQualification,
  QualificationConfirm,
} = await import('../src/QualificationConfirm');
const { ProjectQualification } = await import('../src/QualificationJob');
hooks.deregister();

const source = (name: string) =>
  readFileSync(new URL('../src/' + name + '.tsx', import.meta.url), 'utf8');
const noop = () => {};
const props = { projectId: 1, onClose: noop, onStarted: noop };
function pendingDialog(html: string) {
  assert.match(html, /<dialog\b/);
  assert.match(html, /Estimating cost/);
  assert.match(html, /<button[^>]*class="button primary"[^>]*disabled/);
  assert.match(html, /data-action-help="companies.confirm_qualification"/);
}

test('project-wide requalification shows the estimate dialog for the chosen scope', () => {
  const html = render(
    h(ProjectQualification, {
      ...props,
      initial: 'all',
      state: {
        ready: true,
        job: null,
        training_version: 2,
        can_start_project_wide: true,
        counts: { total: 100, qualified: 40, raw: 10, requalify: 10 },
      },
    }),
  );
  pendingDialog(html);
  assert.match(html, /Requalify 60 leads/);
  assert.match(source('QualificationJob'), /canStart && starting && \(\s*<ProjectQualification/);
});

test('Companies selection and both file import screens open the same selected-company dialog', () => {
  const leads = source('Leads');
  assert.match(leads, /onClick=\{ready \? \(\) => setQualifyingIds\(\[\.\.\.selected\]\)/);
  assert.match(leads, /<SelectedQualification[^>]+ids=\{qualifyingIds\}/);
  assert.doesNotMatch(leads, /startBrowserAnalysis|qualifyOnce/);
  const uploaded = source('LeadImport');
  assert.match(
    uploaded,
    /onClick=\{\(\) => setConfirming\(true\)\}[\s\S]{0,150}Qualify imported leads/,
  );
  assert.match(
    uploaded,
    /confirming && result && \(\s*<SelectedQualification[^>]+ids=\{result.created_ids\}/,
  );
  for (const page of [leads, source('Today')]) {
    assert.match(page, /<ImportModal/);
    assert.doesNotMatch(page, /\/qualification-jobs/);
  }
  assert.match(source('QualificationConfirm'), /scope: 'ids', lead_ids: ids/);
  pendingDialog(render(h(SelectedQualification, { ...props, ids: [7, 8] })));
});

test('Discovery and Signals keep their combined actions behind confirmation', () => {
  for (const [name, title, call] of [
    ['LeadDiscovery', 'Import and qualify', 'importSelected(true, token)'],
    ['Signals', 'Accept and qualify', "runBulk('accept_and_qualify', token)"],
  ]) {
    const code = source(name);
    assert.ok(code.includes('onClick={() => setConfirming(true)}'));
    assert.ok(code.includes('title="' + title + '"'));
    assert.ok(code.includes('onConfirm={(token) => ' + call + '}'));
    assert.equal(code.split(call).length, 2);
    pendingDialog(
      render(
        h(QualificationConfirm, {
          ...props,
          selection: { signal_ids: [1, 2, 3] },
          count: 3,
          title,
          label: 'Start',
          onConfirm: noop,
        }),
      ),
    );
  }
});

test('the dialog shows tokens, model and budget, and links to prices only for unknown costs', () => {
  const estimate = {
    model: 'judge-2',
    tokens: 52270,
    cost_usd: 0.25,
    remaining_usd: 4,
    batch_limit: 10,
  };
  const priced = render(h(QualificationCost, { count: 2, estimate }));
  assert.match(priced, /Check 2 companies with AI/);
  assert.ok(priced.includes(estimate.tokens.toLocaleString()));
  assert.match(priced, /about \$0.25 on judge-2/);
  assert.match(priced, /\$4.00/);
  assert.doesNotMatch(priced, /Price not set/);
  const unknown = render(
    h(QualificationCost, {
      count: 2,
      estimate: { ...estimate, cost_usd: null, remaining_usd: null },
    }),
  );
  assert.match(unknown, /tokens on judge-2/);
  assert.match(unknown, /No price is set for model judge-2. Add it in Settings → AI cost before running a bulk check/);
  assert.match(unknown, /href="#settings\?section=ai-cost"/);
  assert.match(unknown, /No limit/);
  assert.doesNotMatch(unknown, /\$0.00/);
});

test('Sales and read-only viewers cannot confirm even an already-open selection', () => {
  for (const role of ['sales', 'researcher']) {
    const value = { readOnly: role !== 'sales', effectiveUser: { role } } as ViewAsContextValue;
    assert.equal(
      render(
        h(ViewAsContext.Provider, { value }, h(SelectedQualification, { ...props, ids: [1, 2] })),
      ),
      '',
    );
  }
});

test('Signals uses the eligible company count for the limit and Today keeps Discovery warnings visible', () => {
  assert.match(source('Signals'), /signal_ids: \[\.\.\.selectedIds\]/);
  assert.match(source('QualificationConfirm'), /companies = estimate\?\.count/);
  assert.match(source('QualificationConfirm'), /companies > cap/);
  assert.match(source('LeadDiscovery'), /onImported\(\[\.\.\.parts, res\.qualify_warning\]/);
  const today = source('Today').split('<LeadDiscovery')[1].split('/>')[0];
  assert.match(today, /notify\(message\)/);
  assert.doesNotMatch(today.split('onImported=')[1], /setDiscovering\(false\)/);
});

test('a busy project preserves the estimate and entered code, stale selections refresh', () => {
  assert.equal(
    shouldRefreshEstimate(new ApiError('Another run is in progress; try again when it ends', 409)),
    false,
  );
  assert.equal(
    shouldRefreshEstimate(new ApiError('The selection changed; review the new estimate.', 409)),
    true,
  );
  assert.equal(shouldRefreshEstimate(new ApiError('Incorrect verification code.', 422)), false);
});

test('the email step renders a six-digit one-time code field, expiry and resend control', () => {
  const html = render(
    h(QualificationCodeStep, { busy: false, code: '', onChange: noop, onResend: noop }),
  );
  assert.match(html, /account email/);
  assert.match(html, /10 minutes/);
  assert.match(html, /Verification code/);
  assert.match(html, /autoComplete="one-time-code"/i);
  assert.match(html, /maxLength="6"/i);
  assert.match(html, /Resend available after 60 seconds/);
  assert.match(html, /data-action-help="companies.qualification_code"/);
});
