import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProviderModel } from '../shared/ai-providers';
import {
  AI_TASK_MODEL_MAX_LENGTH,
  aiTaskIds,
  aiTaskInfo,
  isValidTaskModel,
  type AiTaskEstimate,
  type AiTaskModels,
  type AiTaskSettingsResponse,
} from '../shared/ai-tasks';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import {
  AI_TASK_CONFLICT_MESSAGE,
  AI_TASK_DEFAULT_OPTION,
  AI_TASK_MANUAL_OPTION,
  AiTaskModelsView,
  assistantRowStatus,
  buildAiTaskSavePayload,
  createTaskBusyTracker,
  createTaskTestTracker,
  draftHasChanges,
  draftHasOverrides,
  effectiveTaskModel,
  emptyManualMap,
  emptyTaskModels,
  fetchAiTaskEstimates,
  fetchAiTaskSettings,
  fetchSavedProviderModels,
  formatMicrosUsd,
  initialManualMap,
  isTaskRevisionConflict,
  resetDraftToDefaults,
  saveAiTaskSettings,
  testAiTaskModel,
  validateTaskModelForTest,
  validateTaskModelsDraft,
  wouldLockAssistantChat,
} from '../src/AiTaskModels';
import { ApiError } from '../src/api';
import type { AssistantSettingsResponse } from '../src/AssistantSettings';

const cssHook = registerHooks({
  load(url, context, next) {
    if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
    return next(url, context);
  },
});
const {
  AiProviderAssistantLockModal,
  providerAssistantLockMessage,
  wouldProviderSaveLockAssistant,
} = await import('../src/AiProviderSettings');
cssHook.deregister();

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

const sampleModels: ProviderModel[] = [
  { id: 'openai/gpt-4.1-mini', open: false },
  { id: 'google/gemini-2.5-flash', open: false },
  { id: 'meta-llama/llama-3.3-70b-instruct', open: true },
];

function sampleTaskData(overrides: Partial<AiTaskSettingsResponse> = {}): AiTaskSettingsResponse {
  const defaultModel = overrides.default_model ?? 'openai/gpt-4.1-mini';
  const tasks: AiTaskModels = {
    screening: null,
    qualification: null,
    writing: null,
    dna: null,
    assistant: null,
    ...(overrides.tasks ?? {}),
  };
  return {
    revision: overrides.revision ?? 3,
    provider: overrides.provider ?? 'openai_compatible',
    default_model: defaultModel,
    tasks,
    effective: overrides.effective ?? {
      screening: tasks.screening ?? defaultModel,
      qualification: tasks.qualification ?? defaultModel,
      writing: tasks.writing ?? defaultModel,
      dna: tasks.dna ?? defaultModel,
      assistant: tasks.assistant ?? defaultModel,
    },
  };
}

function sampleEstimates(overrides: Partial<Record<string, Partial<AiTaskEstimate>>> = {}): AiTaskEstimate[] {
  const base: AiTaskEstimate[] = [
    {
      task: 'screening',
      model: 'openai/gpt-4.1-mini',
      month_micros: 1_250_000,
      unit_micros: 85_000,
      unit_label: '100 candidates',
      missing_price: false,
    },
    {
      task: 'qualification',
      model: 'openai/gpt-4.1-mini',
      month_micros: 4_500_000,
      unit_micros: 1_120_000,
      unit_label: '100 company checks',
      missing_price: false,
    },
    {
      task: 'writing',
      model: 'openai/gpt-4.1-mini',
      month_micros: 0,
      unit_micros: 120_000,
      unit_label: '100 email drafts',
      missing_price: false,
    },
    {
      task: 'dna',
      model: 'openai/gpt-4.1-mini',
      month_micros: null,
      unit_micros: null,
      unit_label: '100 DNA checks',
      missing_price: true,
    },
    {
      task: 'assistant',
      model: 'openai/gpt-4.1-mini',
      month_micros: 750_000,
      unit_micros: 210_000,
      unit_label: '100 chat turns',
      missing_price: false,
    },
  ];
  return base.map((entry) => ({ ...entry, ...(overrides[entry.task] ?? {}) }));
}

function sampleAssistantStatus(
  overrides: Partial<AssistantSettingsResponse> = {},
): AssistantSettingsResponse {
  return {
    enabled: true,
    monthly_tokens: 5_000_000,
    revision: 1,
    used_this_month: 50_000,
    reason: null,
    provider: 'openai_compatible',
    model: 'openai/gpt-4.1-mini',
    ...overrides,
  };
}

test('1. renders all five task rows with Workspace default first, resolved default model, provider list, estimates and Not priced', () => {
  const data = sampleTaskData();
  const html = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft: { ...data.tasks },
      manual: emptyManualMap(),
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: sampleAssistantStatus({ reason: 'untested_model', enabled: false }),
    }),
  );
  const text = renderedText(html);

  assert.ok(text.includes('Models by task'));
  assert.ok(text.includes('Workspace default'));
  assert.ok(text.includes('openai/gpt-4.1-mini'));
  assert.ok(text.includes('All default'));

  for (const task of aiTaskIds) {
    assert.ok(text.includes(aiTaskInfo[task].name), `missing task name ${task}`);
    assert.ok(text.includes(aiTaskInfo[task].description), `missing task description ${task}`);
    const selectMatch = html.match(
      new RegExp(`<select[^>]*id="ai-task-select-${task}"[^>]*>([\\s\\S]*?)</select>`),
    );
    assert.ok(selectMatch, `missing select for ${task}`);
    const options = [...selectMatch[1].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)];
    assert.equal(options[0]?.[1], AI_TASK_DEFAULT_OPTION, `${task}: Workspace default must be first`);
    assert.equal(options[0]?.[2], 'Workspace default');
    assert.ok(options.some(([, val]) => val === 'google/gemini-2.5-flash'));
    assert.ok(options.some(([, val]) => val === 'meta-llama/llama-3.3-70b-instruct'));
    assert.equal(
      options.at(-1)?.[1],
      AI_TASK_MANUAL_OPTION,
      `${task}: manual entry option must be present`,
    );
  }

  // Inheriting rows clearly show the resolved workspace default model.
  assert.ok(text.includes('Using workspace default: openai/gpt-4.1-mini'));

  // Estimates and month spend display properly, and missing_price renders "Not priced" (never $0.00 for null).
  assert.ok(text.includes('Estimated cost (100 candidates)'));
  assert.ok(text.includes('$0.09'));
  assert.ok(text.includes('$1.25'));
  assert.ok(text.includes('Estimated cost (100 DNA checks)'));
  assert.ok(text.includes('Not priced'));

  // Assistant chat status and all 5 action tips + PageHelp are present.
  assert.ok(text.includes('Needs AI test'));
  assert.ok(html.includes('data-page-help="settings:ai"'));
  for (const tipId of [
    'settings.ai_tasks_save',
    'settings.ai_tasks_reset',
    'settings.ai_task_test',
    'settings.ai_task_prices',
    'settings.ai_assistant_test_help',
  ]) {
    assert.ok(html.includes(`data-action-help="${tipId}"`), `missing action tip ${tipId}`);
  }
});

test('2. supports manual model entry, validation, reset to defaults, and XSS escaping', () => {
  const data = sampleTaskData({
    tasks: {
      screening: 'custom/fast-v2',
      qualification: null,
      writing: null,
      dna: null,
      assistant: null,
    },
  });
  const manual = initialManualMap(data.tasks, sampleModels);
  assert.equal(manual.screening, true);
  assert.equal(manual.qualification, false);

  const html = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft: { ...data.tasks },
      manual,
      models: sampleModels,
      estimates: sampleEstimates({
        screening: { model: 'custom/fast-v2', unit_micros: 5_000, month_micros: 40_000 },
      }),
      assistantStatus: sampleAssistantStatus(),
      showAssistantHelp: true,
      testStatus: {
        screening: { state: 'ok', model: 'custom/fast-v2', latencyMs: 320 },
        writing: { state: 'error', model: 'openai/gpt-4.1-mini', message: 'Model not found' },
      },
    }),
  );
  const text = renderedText(html);
  assert.match(html, /<input[^>]*id="ai-task-manual-screening"[^>]*value="custom\/fast-v2"/);
  assert.match(html, /<input[^>]*id="ai-task-manual-screening"[^>]*maxLength="120"/);
  assert.ok(text.includes('Custom model: custom/fast-v2'));
  assert.ok(text.includes('Responded · custom/fast-v2 · 320 ms'));
  assert.ok(text.includes('Test failed: Model not found'));
  assert.ok(text.includes('IMT_ASSISTANT_TESTED'));
  assert.ok(text.includes('1 custom'));

  // Validation catches empty manual entry, invalid chars, and API keys.
  assert.equal(
    validateTaskModelsDraft({ ...emptyTaskModels(), screening: '' }, { ...emptyManualMap(), screening: true }).ok,
    false,
  );
  assert.equal(
    validateTaskModelsDraft({ ...emptyTaskModels(), screening: 'bad model with spaces' }, emptyManualMap()).ok,
    false,
  );
  assert.equal(
    validateTaskModelsDraft({ ...emptyTaskModels(), writing: 'sk-or-v1-secretkey' }, emptyManualMap()).ok,
    false,
  );
  assert.deepEqual(
    buildAiTaskSavePayload(
      data,
      { ...emptyTaskModels(), screening: '  custom/fast-v2  ' },
      { ...emptyManualMap(), screening: true },
    ),
    {
      ok: true,
      payload: {
        revision: 3,
        tasks: {
          screening: 'custom/fast-v2',
          qualification: null,
          writing: null,
          dna: null,
          assistant: null,
        },
      },
    },
  );

  // Reset helper restores all defaults and clears manual mode.
  const reset = resetDraftToDefaults();
  assert.equal(draftHasOverrides(reset.draft, reset.manual), false);
  assert.equal(draftHasChanges(data.tasks, reset.draft, reset.manual), true);
  assert.equal(effectiveTaskModel(null, 'openai/gpt-4.1-mini'), 'openai/gpt-4.1-mini');
  assert.equal(effectiveTaskModel('custom/fast-v2', 'openai/gpt-4.1-mini'), 'custom/fast-v2');
  assert.equal(formatMicrosUsd(null), 'Not priced');
  assert.equal(formatMicrosUsd(0), '$0.00');
  assert.equal(formatMicrosUsd(2_500), '$0.0025');
  assert.equal(formatMicrosUsd(1_250_000), '$1.25');

  // Escapes unsafe characters in model IDs and unit labels.
  const xssHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data: sampleTaskData({ default_model: '<script>alert(1)</script>' }),
      draft: emptyTaskModels(),
      manual: emptyManualMap(),
      models: [],
      estimates: sampleEstimates({
        screening: { unit_label: '<img src=x onerror=alert(1)>' },
      }),
      assistantStatus: null,
    }),
  );
  assert.ok(!xssHtml.includes('<script>'));
  assert.ok(!xssHtml.includes('<img '));
  assert.ok(xssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('3. warns before saving a change that locks Assistant chat, handles 409 conflicts, and enforces View as read-only', () => {
  const data = sampleTaskData();
  const readyAssistant = sampleAssistantStatus({ reason: null, enabled: true });
  const untestedAssistant = sampleAssistantStatus({ reason: 'untested_model', enabled: false });

  // Changing screening only never locks Assistant chat.
  assert.equal(
    wouldLockAssistantChat(
      data,
      { ...emptyTaskModels(), screening: 'google/gemini-2.5-flash' },
      readyAssistant,
    ),
    false,
  );
  // Changing assistant model when chat is ready or tested-off warns before saving.
  const changedAssistantDraft = { ...emptyTaskModels(), assistant: 'google/gemini-2.5-flash' };
  assert.equal(wouldLockAssistantChat(data, changedAssistantDraft, readyAssistant), true);
  assert.equal(
    wouldLockAssistantChat(
      data,
      changedAssistantDraft,
      sampleAssistantStatus({ reason: 'off', enabled: false }),
    ),
    true,
  );
  assert.equal(wouldLockAssistantChat(data, changedAssistantDraft, null), true);
  assert.equal(wouldLockAssistantChat(data, changedAssistantDraft, untestedAssistant), false);
  assert.equal(
    assistantRowStatus(data, changedAssistantDraft, readyAssistant).text,
    'May need AI test after saving',
  );

  // Renders neutral inline warning and confirmation modal when confirmingLock=true (C#7).
  const lockHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft: changedAssistantDraft,
      manual: emptyManualMap(),
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: readyAssistant,
      confirmingLock: true,
      onCancelLockConfirm: () => undefined,
      onConfirmLockSave: () => undefined,
    }),
  );
  const lockText = renderedText(lockHtml);
  assert.ok(lockText.includes('Assistant chat may stay locked until this model passes the AI test'));
  assert.ok(lockText.includes('Change Assistant chat model?'));
  assert.ok(lockText.includes('Save model change'));
  assert.ok(!lockText.includes('will lock Assistant chat'));
  assert.ok(!lockText.includes('Lock Assistant chat?'));
  assert.ok(!lockText.includes('Save and lock chat'));
  assert.ok(lockText.includes('Save to estimate'));

  // Returning to a previously tested model while enabled=true & reason='untested_model' also uses neutral wording.
  const returnToTestedHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data: sampleTaskData({
        tasks: { ...emptyTaskModels(), assistant: 'untested/model-b' },
      }),
      draft: { ...emptyTaskModels(), assistant: 'openai/gpt-4.1-mini' },
      manual: emptyManualMap(),
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: sampleAssistantStatus({
        reason: 'untested_model',
        enabled: true,
        model: 'untested/model-b',
      }),
      confirmingLock: true,
      onCancelLockConfirm: () => undefined,
      onConfirmLockSave: () => undefined,
    }),
  );
  const returnText = renderedText(returnToTestedHtml);
  assert.ok(returnText.includes('Assistant chat may stay locked until this model passes the AI test'));
  assert.ok(!returnText.includes('Save and lock chat'));
  assert.ok(!returnText.includes('will lock Assistant chat'));

  // 409 conflict displays "Settings changed, reload" and a Reload button.
  assert.equal(isTaskRevisionConflict(new ApiError('Revision mismatch', 409)), true);
  assert.equal(isTaskRevisionConflict(new ApiError('Network error', 500)), false);
  const conflictHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft: changedAssistantDraft,
      manual: emptyManualMap(),
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: readyAssistant,
      error: AI_TASK_CONFLICT_MESSAGE,
      stale: true,
      onReload: () => undefined,
    }),
  );
  const conflictText = renderedText(conflictHtml);
  assert.ok(conflictHtml.includes('role="alert"'));
  assert.ok(conflictText.includes('Settings changed, reload'));
  assert.ok(conflictText.includes('Reload'));

  // View as read-only disables every select, manual input, Test, Reset and Save control.
  const readOnlyHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data: sampleTaskData({
        tasks: { ...emptyTaskModels(), screening: 'custom/fast-v2' },
      }),
      draft: { ...emptyTaskModels(), screening: 'custom/fast-v2' },
      manual: { ...emptyManualMap(), screening: true },
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: readyAssistant,
      readOnly: true,
      readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    }),
  );
  const selects = readOnlyHtml.match(/<select\b[^>]*>/g) ?? [];
  assert.equal(selects.length, 5);
  for (const tag of selects) {
    assert.ok(tag.includes('disabled=""'), `select must be disabled in View as: ${tag}`);
  }
  const inputs = readOnlyHtml.match(/<input\b[^>]*>/g) ?? [];
  assert.equal(inputs.length, 1);
  assert.ok(inputs[0].includes('disabled=""'));
  assert.match(
    readOnlyHtml,
    new RegExp(`type="submit"[^>]*disabled=""[^>]*title="${VIEW_AS_READ_ONLY_TIP}"`),
  );
});

test('4. mocked fetch exercises GET/PUT /api/settings/ai-tasks, estimates, 409 conflict, model test and detect', async (t) => {
  const calls: Array<{ url: string; method: string; body?: unknown; requestedWith: string | null }> = [];
  const originalFetch = globalThis.fetch;
  let putStatus = 200;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body, requestedWith: headers.get('X-Requested-With') });

    const jsonReply = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });

    if (url === '/api/settings/ai-tasks' && method === 'GET') {
      return jsonReply(200, sampleTaskData());
    }
    if (url === '/api/settings/ai-tasks' && method === 'PUT') {
      if (putStatus === 409) {
        return jsonReply(409, { error: 'Settings changed in another session.' });
      }
      const req = body as { revision: number; tasks: AiTaskModels };
      return jsonReply(200, sampleTaskData({ revision: req.revision + 1, tasks: req.tasks }));
    }
    if (url === '/api/settings/ai-tasks/estimates' && method === 'GET') {
      return jsonReply(200, { estimates: sampleEstimates() });
    }
    if (url === '/api/settings/llm/test' && method === 'POST') {
      return jsonReply(200, { ok: true, mode: 'chat', model: body.model, latency_ms: 215 });
    }
    if (url === '/api/settings/llm/detect' && method === 'POST') {
      return jsonReply(200, {
        preset: 'openrouter',
        provider: 'openai_compatible',
        base_url: 'https://openrouter.ai/api/v1',
        models: sampleModels,
        recommended: 'openai/gpt-4.1-mini',
        verified: true,
      });
    }
    return jsonReply(404, { error: 'Not found' });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const loaded = await fetchAiTaskSettings();
  assert.equal(loaded.revision, 3);
  assert.equal(loaded.default_model, 'openai/gpt-4.1-mini');

  const estimates = await fetchAiTaskEstimates();
  assert.equal(estimates.estimates.length, 5);
  assert.equal(estimates.estimates[3].missing_price, true);

  const detected = await fetchSavedProviderModels();
  assert.deepEqual(detected, sampleModels);

  const tested = await testAiTaskModel('google/gemini-2.5-flash');
  assert.deepEqual(tested, { model: 'google/gemini-2.5-flash', latency_ms: 215 });

  const saved = await saveAiTaskSettings({
    revision: 3,
    tasks: { ...emptyTaskModels(), screening: 'google/gemini-2.5-flash' },
  });
  assert.equal(saved.revision, 4);
  assert.equal(saved.effective.screening, 'google/gemini-2.5-flash');

  putStatus = 409;
  await assert.rejects(
    saveAiTaskSettings({ revision: 3, tasks: emptyTaskModels() }),
    (err: unknown) => err instanceof ApiError && err.status === 409 && isTaskRevisionConflict(err),
  );

  assert.ok(calls.every((entry) => entry.requestedWith === 'Innovista'));
  assert.deepEqual(
    calls.find((c) => c.url === '/api/settings/llm/test')?.body,
    { mode: 'chat', model: 'google/gemini-2.5-flash' },
  );
});

test('5. Settings.tsx mounts AiTaskModels for Managers only, right after AiProviderSettings and before AssistantSettings, with View as readOnly', () => {
  const settingsSource = fs.readFileSync(path.resolve(process.cwd(), 'src/Settings.tsx'), 'utf8');
  assert.match(settingsSource, /import \{ AiTaskModels \} from '\.\/AiTaskModels';/);
  assert.match(settingsSource, /import '\.\/AiTaskModels\.css';/);

  const mounts = settingsSource.match(/<AiTaskModels\b/g) ?? [];
  assert.equal(mounts.length, 1, 'AiTaskModels must be mounted once in Settings.tsx');

  const providerPos = settingsSource.indexOf('<AiProviderSettings');
  const taskPos = settingsSource.indexOf('<AiTaskModels');
  const assistantPos = settingsSource.indexOf('<AssistantSettings');
  assert.ok(providerPos > 0 && taskPos > providerPos && assistantPos > taskPos);

  assert.match(
    settingsSource,
    /user\.role === 'admin' && \(\s*<AiTaskModels[\s\S]*?notify=\{notify\}[\s\S]*?readOnly=\{readOnly\}[\s\S]*?readOnlyTip=\{readOnlyTip\}/,
    'AiTaskModels must be admin-only and receive readOnly props',
  );
});

test('6. shared isValidTaskModel enforces one rule set (A#8) and Test refuses invalid/credential-like values before any request (C#1 / A#4)', async (t) => {
  assert.equal(AI_TASK_MODEL_MAX_LENGTH, 120);
  for (const valid of [
    'openai/gpt-4.1-mini',
    'google/gemini-2.5-flash',
    'meta-llama/llama-3.3-70b-instruct',
    'sort:1',
    'model-' + 'a'.repeat(114),
  ]) {
    assert.equal(isValidTaskModel(valid), true, `expected valid: ${valid}`);
  }

  // Raw untrimmed whitespace/newlines are rejected directly by isValidTaskModel (server boundary).
  assert.equal(isValidTaskModel(' openai/gpt-4.1-mini'), false);
  assert.equal(isValidTaskModel('invalid\n'), false);

  const invalidIds = [
    '',
    '   ',
    'bad model',
    'bad\nmodel',
    '-leading-dash',
    'model-' + 'a'.repeat(115), // 121 chars
    'https://example.org/v1',
    'http://127.0.0.1/model',
    'typesafe/jev',
    'typesafe/jev-1.13',
    'TypeSafe/Jev-1.13',
    'sk-or-v1-secretkey',
    'sk-proj-secretkey',
    'sk-ant-api03-secretkey',
    'AIzaSyFakeKey12345',
    'gsk_secret123',
    'hf_secret123',
    'xai-secret123',
    'csk-secret123',
    'fw_secret123',
    'tgp_secret123',
    'Bearer',
    'Bearer_secret123',
    'Bearer sk-123',
    '0123456789abcdef'.repeat(4), // 64-hex Together key
    'AbCdEf1234567890AbCdEf1234567890', // 32-char Mistral key
  ];

  const data = sampleTaskData();
  let fetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetchCount++;
    return new Response(JSON.stringify({ ok: true, model: 'ok' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  for (const bad of invalidIds) {
    assert.equal(isValidTaskModel(bad), false, `expected invalid: ${JSON.stringify(bad)}`);
    assert.equal(
      validateTaskModelForTest('screening', bad).ok,
      false,
      `Test validation should reject: ${JSON.stringify(bad)}`,
    );
    assert.equal(
      buildAiTaskSavePayload(
        data,
        { ...emptyTaskModels(), assistant: bad },
        { ...emptyManualMap(), assistant: true },
      ).ok,
      false,
      `Save validation should reject: ${JSON.stringify(bad)}`,
    );
    await assert.rejects(
      testAiTaskModel(bad),
      /Enter a model ID|Model ID/,
      `testAiTaskModel must refuse before fetch for: ${JSON.stringify(bad)}`,
    );
  }
  assert.equal(fetchCount, 0, 'invalid model IDs must never reach fetch /api/settings/llm/test');

  // Rendering an invalid credential-like manual input disables Test and does not echo it as a custom model.
  const credHtml = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft: { ...emptyTaskModels(), screening: 'sk-or-v1-secretkey' },
      manual: { ...emptyManualMap(), screening: true },
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: sampleAssistantStatus(),
    }),
  );
  const screeningRow = credHtml.match(
    /<div class="ai-task-row" data-ai-task="screening">[\s\S]*?(?=<div class="ai-task-row" data-ai-task="qualification">)/,
  )?.[0];
  assert.ok(screeningRow, 'expected screening row markup');
  assert.match(screeningRow, /<button[^>]*disabled=""[^>]*>[\s\S]*?Test<\/button>/);
  assert.ok(renderedText(screeningRow).includes('not an API key'));
  assert.ok(!renderedText(screeningRow).includes('Custom model: sk-or-v1-secretkey'));
});

test('7. empty manual entry shows prompt, disables Test, hides cost row, and avoids default-computed lock warnings (A#5)', () => {
  const data = sampleTaskData({
    default_model: 'openai/gpt-4.1-mini',
    tasks: {
      screening: null,
      qualification: null,
      writing: null,
      dna: null,
      assistant: 'anthropic/claude-sonnet',
    },
  });
  const readyAssistant = sampleAssistantStatus({
    reason: null,
    enabled: true,
    model: 'anthropic/claude-sonnet',
  });
  const draft: AiTaskModels = {
    screening: '',
    qualification: null,
    writing: null,
    dna: null,
    assistant: '',
  };
  const manual = {
    ...emptyManualMap(),
    screening: true,
    assistant: true,
  };

  assert.equal(effectiveTaskModel('', 'openai/gpt-4.1-mini', true), '');
  assert.equal(effectiveTaskModel('   ', 'openai/gpt-4.1-mini', true), '');
  assert.equal(wouldLockAssistantChat(data, draft, readyAssistant, manual), false);
  assert.equal(
    assistantRowStatus(data, draft, readyAssistant, manual).text,
    'Chat is on (passed AI test)',
  );

  const html = renderToStaticMarkup(
    React.createElement(AiTaskModelsView, {
      data,
      draft,
      manual,
      models: sampleModels,
      estimates: sampleEstimates(),
      assistantStatus: readyAssistant,
      showAssistantHelp: true,
    }),
  );
  assert.ok(!html.includes('ai-task-lock-warning'), 'empty manual assistant entry must not warn from default');

  const screeningRow = html.match(
    /<div class="ai-task-row" data-ai-task="screening">[\s\S]*?(?=<div class="ai-task-row" data-ai-task="qualification">)/,
  )?.[0];
  assert.ok(screeningRow);
  const screeningText = renderedText(screeningRow);
  assert.ok(screeningText.includes('Enter a model ID or choose Workspace default.'));
  assert.ok(!screeningText.includes('Custom model: openai/gpt-4.1-mini'));
  assert.match(screeningRow, /<button[^>]*disabled=""[^>]*>[\s\S]*?Test<\/button>/);
  assert.ok(!screeningRow.includes('ai-task-meta'), 'empty manual row must not render cost row');

  const assistantRow = html.slice(html.indexOf('data-ai-task="assistant"'));
  const assistantText = renderedText(assistantRow);
  assert.ok(assistantText.includes('Enter a model ID or choose Workspace default.'));
  assert.match(assistantRow, /<button[^>]*disabled=""[^>]*>[\s\S]*?Test<\/button>/);
  assert.ok(!assistantRow.includes('ai-task-meta'), 'empty manual assistant row must not render cost row');
  assert.ok(assistantText.includes('switched on for this model'));
});

test('8. provider panel warns when changing workspace default while Assistant inherits it (C#8)', () => {
  const settings = {
    preset: 'openrouter' as const,
    base_url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4.1-mini',
  };
  const ready = sampleAssistantStatus({ reason: null, enabled: true });
  const testedOff = sampleAssistantStatus({ reason: 'off', enabled: false });
  const untestedEnabled = sampleAssistantStatus({ reason: 'untested_model', enabled: true });
  const locked = sampleAssistantStatus({ reason: 'locked', enabled: false });

  // Changing default model while Assistant inherits it warns when ready, tested-off, enabled, or unknown.
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: true,
      assistantStatus: ready,
    }),
    true,
  );
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: true,
      assistantStatus: testedOff,
    }),
    true,
  );
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: true,
      assistantStatus: untestedEnabled,
    }),
    true,
  );
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: true,
      assistantStatus: null,
    }),
    true,
  );

  // Unchanged default model, locked chat, or custom Assistant override without provider switch do not warn.
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'openai/gpt-4.1-mini',
      assistantInheritsDefault: true,
      assistantStatus: ready,
    }),
    false,
  );
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: true,
      assistantStatus: locked,
    }),
    false,
  );
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openrouter',
      baseUrl: settings.base_url,
      model: 'google/gemini-2.5-flash',
      assistantInheritsDefault: false,
      assistantStatus: ready,
    }),
    false,
  );

  // Switching provider clears overrides, so it warns even when Assistant had a custom model.
  assert.equal(
    wouldProviderSaveLockAssistant({
      settings,
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      assistantInheritsDefault: false,
      assistantStatus: ready,
    }),
    true,
  );

  assert.ok(providerAssistantLockMessage(false).includes('may lock Assistant chat'));
  assert.ok(
    providerAssistantLockMessage(true).includes(
      'Assistant chat may stay locked until this model passes the AI test',
    ),
  );

  const modalHtml = renderToStaticMarkup(
    React.createElement(AiProviderAssistantLockModal, {
      switchingProvider: false,
      providerLabel: 'OpenRouter',
      currentModel: 'openai/gpt-4.1-mini',
      nextModel: 'google/gemini-2.5-flash',
      onCancel: () => undefined,
      onConfirm: () => undefined,
    }),
  );
  const modalText = renderedText(modalHtml);
  assert.ok(modalText.includes('Change workspace default model?'));
  assert.ok(modalText.includes('which Assistant chat inherits'));
  assert.ok(modalText.includes('Assistant chat may stay locked until this model passes the AI test'));
  assert.ok(!modalText.includes('Save and lock chat'));

  // Settings wires Assistant inheritance/status from AiTaskModels into AiProviderSettings.
  const settingsSource = fs.readFileSync(path.resolve(process.cwd(), 'src/Settings.tsx'), 'utf8');
  assert.match(settingsSource, /onAssistantStateChange=\{setAssistantDefaultState\}/);
  assert.match(settingsSource, /assistantInheritsDefault=\{assistantDefaultState\.inheritsDefault\}/);
  assert.match(settingsSource, /assistantStatus=\{assistantDefaultState\.status\}/);
});

test('9. AssistantSettings saves refresh Assistant status in AiTaskModels independently of draft edits (C#9 / A#6)', () => {
  const settingsSource = fs.readFileSync(path.resolve(process.cwd(), 'src/Settings.tsx'), 'utf8');
  const taskSource = fs.readFileSync(path.resolve(process.cwd(), 'src/AiTaskModels.tsx'), 'utf8');
  const assistantSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/AssistantSettings.tsx'),
    'utf8',
  );

  assert.match(assistantSource, /onSaved\?: \(\) => void;/);
  assert.match(assistantSource, /onSaved\?\.\(\);/);
  assert.match(
    settingsSource,
    /<AssistantSettings[\s\S]*?onSaved=\{\(\) => setAssistantSaves\(\(count\) => count \+ 1\)\}/,
  );
  assert.match(settingsSource, /<AiTaskModels[\s\S]*?assistantSaves=\{assistantSaves\}/);
  assert.match(
    taskSource,
    /if \(assistantSaves === lastAssistantSave\.current\) return;[\s\S]*?api<AssistantSettingsResponse>\('\/settings\/assistant'\)[\s\S]*?setAssistantStatus\(res\)/,
  );
});

test('10. load and save busy tracking are independent so overlapping saves/reloads never leave the form disabled (C#10)', () => {
  const tracker = createTaskBusyTracker();

  // Save starts, then provider-triggered load overlaps and finishes before save finishes.
  const initialLoad = tracker.startLoad();
  initialLoad.finish();
  assert.deepEqual(tracker.state(), { loading: false, saving: false });

  const saveOp = tracker.startSave();
  assert.deepEqual(tracker.state(), { loading: false, saving: true });
  assert.equal(saveOp.isFresh(), true);

  const providerReload = tracker.startLoad();
  assert.deepEqual(tracker.state(), { loading: true, saving: true });
  assert.equal(saveOp.isFresh(), false, 'reload must mark older save stale for state application');

  providerReload.finish();
  assert.deepEqual(tracker.state(), { loading: false, saving: true });
  assert.equal(providerReload.isCurrent(), true);

  saveOp.finish();
  assert.deepEqual(tracker.state(), { loading: false, saving: false });

  // Overlapping saves stay busy until all saves settle, regardless of completion order.
  const saveA = tracker.startSave();
  const saveB = tracker.startSave();
  assert.equal(tracker.isSaving(), true);
  assert.equal(saveA.isCurrent(), false);
  assert.equal(saveB.isCurrent(), true);
  saveB.finish();
  assert.equal(tracker.isSaving(), true);
  saveA.finish();
  assert.equal(tracker.isSaving(), false);
  // Idempotent finish never goes negative.
  saveA.finish();
  assert.equal(tracker.isSaving(), false);

  // Out-of-order loads clear loading as soon as the latest load completes.
  const loadA = tracker.startLoad();
  const loadB = tracker.startLoad();
  assert.equal(tracker.isLoading(), true);
  assert.equal(loadA.isCurrent(), false);
  assert.equal(loadB.isCurrent(), true);
  loadB.finish();
  assert.equal(tracker.isLoading(), false);
  loadA.finish();
  assert.equal(tracker.isLoading(), false);
});

test('11. in-flight Test results are ignored if the row model changes or the panel reloads (A#7)', () => {
  const tracker = createTaskTestTracker();

  // Changing screening invalidates only screening's in-flight test.
  const screeningToken = tracker.start('screening', 'model-a');
  const writingToken = tracker.start('writing', 'model-w');
  assert.equal(screeningToken.isCurrent(), true);
  assert.equal(writingToken.isCurrent(), true);

  tracker.invalidateTask('screening');
  assert.equal(screeningToken.isCurrent(), false);
  assert.equal(writingToken.isCurrent(), true);

  // Starting a new test on the same row invalidates the previous test even for the same model.
  const writingToken2 = tracker.start('writing', 'model-w');
  assert.equal(writingToken.isCurrent(), false);
  assert.equal(writingToken2.isCurrent(), true);

  // Reloading the panel invalidates every row's in-flight test.
  const dnaToken = tracker.start('dna', 'model-d');
  tracker.invalidateAll();
  assert.equal(writingToken2.isCurrent(), false);
  assert.equal(dnaToken.isCurrent(), false);

  // Verify AiTaskModels.tsx checks token.isCurrent() on both resolve and reject and invalidates on edits/reloads.
  const taskSource = fs.readFileSync(path.resolve(process.cwd(), 'src/AiTaskModels.tsx'), 'utf8');
  const currentChecks = taskSource.match(/if \(!mounted\.current \|\| !token\.isCurrent\(\)\) return;/g) ?? [];
  assert.equal(currentChecks.length, 2, 'handleTestTask must guard both success and error branches');
  assert.match(taskSource, /function handleSelectChange[\s\S]*?testTracker\.current\.invalidateTask\(task\)/);
  assert.match(taskSource, /function handleManualChange[\s\S]*?testTracker\.current\.invalidateTask\(task\)/);
  assert.match(taskSource, /function handleResetAll[\s\S]*?testTracker\.current\.invalidateAll\(\)/);
  assert.match(taskSource, /const loadAll = useCallback[\s\S]*?testTracker\.current\.invalidateAll\(\)/);
});
