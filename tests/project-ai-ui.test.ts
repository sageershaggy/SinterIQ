import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { DomUtils, parseDocument } from 'htmlparser2';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { actionHelp } from '../shared/action-help';
import type { ProjectAiManagerResponse, ProjectAiMemberResponse } from '../shared/project-ai';

const hooks = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});

const {
  ProjectAiHeaderBadge,
  ProjectAiSettingsView,
  buildProjectAiSavePayload,
  draftFromProjectAi,
  projectAiSourceSummary,
  validateReservePct,
} = await import('../src/ProjectAiSettings');
const { ChatNotice, statusFromAssistantResponse } = await import('../src/assistant/Chat');
hooks.deregister();

function renderedText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function sampleManagerData(
  overrides: Partial<ProjectAiManagerResponse> = {},
): ProjectAiManagerResponse {
  return {
    project_id: 1,
    ai_uid: '0123456789abcdef0123456789abcdef',
    funding_mode: 'strict',
    in_house: false,
    agy_granted: false,
    ai_suspended: false,
    source: 'project_key',
    stored_source: 'project_key',
    source_allowed: true,
    allowed_sources: ['project_key'],
    provider: 'openai_compatible',
    preset: 'openrouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1-mini',
    has_api_key: true,
    has_tavily_key: true,
    has_places_key: false,
    assistant_enabled: false,
    assistant_monthly_tokens: 5_000_000,
    revision: 2,
    updated_at: '2026-12-20T10:00:00Z',
    updated_by: 'Manager',
    api_key_preview: '••••1234',
    tavily_key_preview: '••••5678',
    places_key_preview: '',
    ai_ready: true,
    ai_message: '',
    assistant_ready: false,
    assistant_tested: false,
    assistant_reason: 'untested_model',
    assistant_used_this_month: 12_500,
    ...overrides,
  };
}

test('ProjectAiSettingsView shows ai_uid copy button, collapsed PageHelp, info icons, Uses AI label on Test, and client search keys without raw key echo', () => {
  const data = sampleManagerData();
  const draft = draftFromProjectAi(data);
  const html = renderToStaticMarkup(
    React.createElement(ProjectAiSettingsView, {
      data,
      draft,
      testState: { state: 'idle' },
      copiedUid: false,
    }),
  );
  const text = renderedText(html);

  // Project AI ID + copy button with ActionWithTip.
  assert.ok(text.includes(data.ai_uid), 'must display project ai_uid');
  assert.ok(html.includes('data-action-help="project.ai_copy_uid"'), 'copy button needs info icon');

  // Collapsed "How this page works" PageHelp panel.
  assert.ok(html.includes('data-page-help="project:ai"'));
  assert.match(html, /How this page works/);
  assert.match(html, /aria-expanded="false"/);

  // Info icons on Save and Test, plus "Uses AI" label on Test.
  assert.ok(html.includes('data-action-help="project.ai_save"'));
  assert.ok(html.includes('data-action-help="project.ai_test"'));
  assert.ok(html.includes('data-action-help="project.ai_assistant_switch"'));
  assert.ok(text.includes('Uses AI'), 'Test button must carry "Uses AI" label');

  // Disallowed sources (workspace_key, agy) are completely absent for strict client project.
  assert.doesNotMatch(html, /value="workspace_key"/);
  assert.doesNotMatch(html, /value="agy"/);

  // agy reserve fields are completely absent when agy_granted is false.
  assert.doesNotMatch(html, /agy_reserve_weekly|agy_reserve_5h|Weekly reserve|5-hour reserve/i);

  // Client search keys render with password inputs (empty value, masked preview in placeholder).
  assert.match(html, /name="project_tavily_key"[^>]*value=""/);
  assert.match(html, /name="project_places_key"[^>]*value=""/);
  assert.ok(html.includes('••••5678'));
  assert.ok(html.includes('••••1234'));

  // Assistant switch is off and disabled for an untested model with clear reason.
  assert.ok(text.includes('This model has not passed the Assistant test yet.'));
  const switchTag = html.match(/<input[^>]*name="project_assistant_enabled"[^>]*>/)?.[0] ?? '';
  assert.ok(switchTag.includes('role="switch"'));
  assert.ok(switchTag.includes('disabled=""'));
  assert.ok(!switchTag.includes('checked=""'));

  // Plain-English help text avoids technical jargon.
  assert.doesNotMatch(text, /immutable AI ID|server grants|bound endpoint|never echoed/i);
  assert.ok(text.includes('Test the saved key with its provider.'));
  assert.ok(text.includes('Saved keys are encrypted and hidden.'));
  assert.doesNotMatch(
    actionHelp['project.ai_copy_uid'],
    /immutable AI ID|server grants/i,
  );
  assert.match(actionHelp['project.ai_copy_uid'], /permanent AI ID/i);
  assert.doesNotMatch(actionHelp['project.ai_test'], /bound endpoint/i);
  assert.match(actionHelp['project.ai_test'], /Test the saved key with its provider/i);
});

test('ProjectAiSettingsView monthly token budget uses step=1 so the unchanged 5,000,000 default passes HTML5 validation and includes ai_uid on save', () => {
  const freshClient = sampleManagerData({
    provider: '',
    preset: '',
    base_url: '',
    model: '',
    has_api_key: false,
    has_tavily_key: false,
    has_places_key: false,
    api_key_preview: '',
    tavily_key_preview: '',
    places_key_preview: '',
    assistant_enabled: false,
    assistant_monthly_tokens: 5_000_000,
    assistant_reason: 'no_key',
    assistant_used_this_month: 0,
    revision: 0,
  });
  const draft = draftFromProjectAi(freshClient);
  const html = renderToStaticMarkup(
    React.createElement(ProjectAiSettingsView, {
      data: freshClient,
      draft,
      testState: { state: 'idle' },
      copiedUid: false,
    }),
  );

  const root = parseDocument(html);
  const budgetInput = DomUtils.getElementsByTagName('input', root).find(
    (el) => el.attribs.name === 'project_assistant_monthly_tokens',
  );
  assert.ok(budgetInput, 'monthly token budget input must render');
  assert.equal(budgetInput.attribs.type, 'number');
  assert.equal(budgetInput.attribs.min, '1');
  assert.equal(budgetInput.attribs.step, '1');
  assert.equal(budgetInput.attribs.value, '5000000');

  // Native HTML5 constraint validation step rule: (value - min) must be a multiple of step.
  const min = Number(budgetInput.attribs.min);
  const max = Number(budgetInput.attribs.max);
  const step = Number(budgetInput.attribs.step);
  const value = Number(budgetInput.attribs.value);
  assert.ok(value >= min && value <= max, 'default budget must lie within min..max');
  assert.equal((value - min) % step, 0, 'unchanged default budget must not fail stepMismatch');

  // Building a save payload without changing the default budget succeeds and carries ai_uid.
  const built = buildProjectAiSavePayload(freshClient, {
    ...draft,
    preset: 'openrouter',
    model: 'openai/gpt-4.1-mini',
    api_key: 'sk-or-v1-fresh-client-default-budget-1234',
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.payload.assistant_monthly_tokens, 5_000_000);
    assert.equal(built.payload.ai_uid, freshClient.ai_uid);
    assert.equal(built.payload.revision, 0);
  }
});

test('ProjectAiSettingsView enables Assistant switch only for a tested project key and renders agy reserves only when agy_granted is true', () => {
  const testedClient = sampleManagerData({
    assistant_tested: true,
    assistant_reason: 'off',
    assistant_enabled: false,
  });
  const testedHtml = renderToStaticMarkup(
    React.createElement(ProjectAiSettingsView, {
      data: testedClient,
      draft: draftFromProjectAi(testedClient),
      testState: { state: 'idle' },
      copiedUid: false,
    }),
  );
  const testedSwitch =
    testedHtml.match(/<input[^>]*name="project_assistant_enabled"[^>]*>/)?.[0] ?? '';
  assert.ok(testedSwitch.includes('role="switch"'));
  assert.ok(!testedSwitch.includes('disabled=""'), 'tested client project switch must be enabled');

  // In-house project without agy: workspace_key and project_key shown, agy absent, search keys & client Assistant absent, reserves absent.
  const inHouse = sampleManagerData({
    in_house: true,
    source: 'workspace_key',
    stored_source: 'workspace_key',
    allowed_sources: ['workspace_key', 'project_key'],
    agy_granted: false,
  });
  const inHouseHtml = renderToStaticMarkup(
    React.createElement(ProjectAiSettingsView, {
      data: inHouse,
      draft: draftFromProjectAi(inHouse),
      testState: { state: 'idle' },
      copiedUid: false,
    }),
  );
  assert.match(inHouseHtml, /value="workspace_key"/);
  assert.match(inHouseHtml, /value="project_key"/);
  assert.doesNotMatch(inHouseHtml, /value="agy"/);
  assert.doesNotMatch(inHouseHtml, /project_tavily_key|project_places_key/);
  assert.doesNotMatch(inHouseHtml, /project_assistant_enabled/);
  assert.doesNotMatch(inHouseHtml, /agy_reserve_weekly|agy_reserve_5h|flow_kit_codex/);

  // In-house project WITH agy_granted: shows agy option AND weekly/5h reserve % inputs (5-90).
  const agyProject = sampleManagerData({
    in_house: true,
    agy_granted: true,
    source: 'agy',
    stored_source: 'agy',
    allowed_sources: ['workspace_key', 'project_key', 'agy'],
    agy_reserve_weekly: 0.2,
    agy_reserve_5h: 0.15,
  });
  const agyHtml = renderToStaticMarkup(
    React.createElement(ProjectAiSettingsView, {
      data: agyProject,
      draft: draftFromProjectAi(agyProject),
      testState: { state: 'idle' },
      copiedUid: false,
    }),
  );
  assert.match(agyHtml, /value="agy"/);
  assert.match(agyHtml, /name="flow_kit_codex"[^>]*checked/);
  assert.equal(draftFromProjectAi({ ...agyProject, flow_kit_codex: false }).flow_kit_codex, false);
  assert.match(agyHtml, /name="agy_reserve_weekly_pct"[^>]*value="20"/);
  assert.match(agyHtml, /name="agy_reserve_5h_pct"[^>]*value="15"/);

  // Reserve range validator enforces 5-90%.
  assert.deepEqual(validateReservePct('5'), { ok: true, fraction: 0.05 });
  assert.deepEqual(validateReservePct('90'), { ok: true, fraction: 0.9 });
  assert.equal(validateReservePct('4').ok, false);
  assert.equal(validateReservePct('91').ok, false);

  // Save payload omits reserve fields when agy_granted is false, includes fractions when true.
  const clientPayload = buildProjectAiSavePayload(testedClient, {
    ...draftFromProjectAi(testedClient),
    assistant_enabled: true,
  });
  assert.equal(clientPayload.ok, true);
  if (clientPayload.ok) {
    assert.equal('agy_reserve_weekly' in clientPayload.payload, false);
    assert.equal('flow_kit_codex' in clientPayload.payload, false);
    assert.equal('agy_reserve_5h' in clientPayload.payload, false);
    assert.equal(clientPayload.payload.assistant_enabled, true);
  }

  const agyPayload = buildProjectAiSavePayload(agyProject, {
    ...draftFromProjectAi(agyProject),
    agy_reserve_weekly_pct: '25',
    flow_kit_codex: false,
    agy_reserve_5h_pct: '10',
  });
  assert.equal(agyPayload.ok, true);
  if (agyPayload.ok) {
    assert.equal(agyPayload.payload.agy_reserve_weekly, 0.25);
    assert.equal(agyPayload.payload.flow_kit_codex, false);
    assert.equal(agyPayload.payload.agy_reserve_5h, 0.1);
  }

  // Saving a new project API key without a model is rejected cleanly.
  const emptyClient = sampleManagerData({
    provider: '',
    preset: '',
    base_url: '',
    model: '',
    has_api_key: false,
    api_key_preview: '',
    assistant_reason: 'no_key',
  });
  assert.equal(
    buildProjectAiSavePayload(emptyClient, {
      ...draftFromProjectAi(emptyClient),
      api_key: 'sk-or-v1-new-project-secret-1111',
      model: '',
    }).ok,
    false,
  );
  // Saving only a search key on a fresh client project succeeds without requiring an LLM key.
  const searchOnly = buildProjectAiSavePayload(emptyClient, {
    ...draftFromProjectAi(emptyClient),
    tavily_key: 'tvly-dev-project-only-1234',
  });
  assert.equal(searchOnly.ok, true);
  if (searchOnly.ok) {
    assert.equal(searchOnly.payload.tavily_key, 'tvly-dev-project-only-1234');
    assert.equal(searchOnly.payload.provider, undefined);
  }
  // Switching model on a previously enabled client project turns assistant_enabled off in the payload.
  const enabledClient = sampleManagerData({
    assistant_enabled: true,
    assistant_tested: true,
    assistant_ready: true,
    assistant_reason: null,
  });
  const switchedModel = buildProjectAiSavePayload(enabledClient, {
    ...draftFromProjectAi(enabledClient),
    model: 'openai/gpt-4.1',
  });
  assert.equal(switchedModel.ok, true);
  if (switchedModel.ok) {
    assert.equal(switchedModel.payload.assistant_enabled, false);
  }
});

test('ProjectAiHeaderBadge renders clear source summaries for all roles without secrets', () => {
  const base: ProjectAiMemberResponse = {
    project_id: 1,
    ai_uid: '0123456789abcdef0123456789abcdef',
    funding_mode: 'strict',
    in_house: false,
    agy_granted: false,
    ai_suspended: false,
    source: 'project_key',
    stored_source: 'project_key',
    source_allowed: true,
    allowed_sources: ['project_key'],
    provider: 'openai_compatible',
    preset: 'openrouter',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1-mini',
    has_api_key: true,
    has_tavily_key: false,
    has_places_key: false,
    assistant_enabled: false,
    assistant_monthly_tokens: 5_000_000,
    revision: 1,
    updated_at: '',
    updated_by: '',
    ai_ready: true,
    ai_message: '',
    assistant_ready: false,
  };

  assert.equal(projectAiSourceSummary(base).label, 'AI: Project key');
  assert.equal(
    projectAiSourceSummary({ ...base, has_api_key: false, ai_ready: false }).label,
    'AI off · Key needed',
  );
  assert.equal(
    projectAiSourceSummary({ ...base, in_house: true, source: 'workspace_key', ai_ready: true })
      .label,
    'AI: Workspace key',
  );
  assert.equal(
    projectAiSourceSummary({
      ...base,
      in_house: true,
      agy_granted: true,
      source: 'agy',
      ai_ready: true,
    }).label,
    'AI: agy',
  );
  assert.equal(projectAiSourceSummary({ ...base, ai_suspended: true }).label, 'AI paused');

  const html = renderToStaticMarkup(React.createElement(ProjectAiHeaderBadge, { summary: base }));
  assert.ok(renderedText(html).includes('AI: Project key'));
  assert.doesNotMatch(html, /••••/);
});

test('Onboarding ProjectStep uses project AI readiness instead of workspace /settings/llm, and Chat uses project assistant readiness', () => {
  const onboardingSrc = readFileSync(new URL('../src/Onboarding.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(onboardingSrc, /\/settings\/llm/);
  assert.match(onboardingSrc, /\/projects\/'\s*\+\s*active\.id\s*\+\s*'\/ai/);

  // Assistant Chat readiness maps untested/no_key/off client projects to non-ready notices.
  assert.deepEqual(statusFromAssistantResponse({ ready: true, reason: null }), {
    state: 'ready',
    reason: null,
  });
  assert.deepEqual(statusFromAssistantResponse({ ready: false, reason: 'off' }), {
    state: 'off',
    reason: 'off',
  });
  assert.deepEqual(statusFromAssistantResponse({ ready: false, reason: 'untested_model' }), {
    state: 'locked',
    reason: 'untested_model',
  });
  const untestedNotice = renderToStaticMarkup(
    React.createElement(ChatNotice, { state: 'locked', reason: 'untested_model', retry: () => {} }),
  );
  assert.match(untestedNotice, /not switched on/i);
  assert.match(untestedNotice, /Assistant test/i);
});
