import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProviderModel } from '../shared/ai-providers';
import {
  aiTaskIds,
  aiTaskInfo,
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
  validateTaskModelsDraft,
  wouldLockAssistantChat,
} from '../src/AiTaskModels';
import { ApiError } from '../src/api';
import type { AssistantSettingsResponse } from '../src/AssistantSettings';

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
    'Will need AI test after saving',
  );

  // Renders both inline warning and confirmation modal when confirmingLock=true.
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
  assert.ok(lockText.includes('will lock Assistant chat'));
  assert.ok(lockText.includes('Lock Assistant chat?'));
  assert.ok(lockText.includes('Save and lock chat'));
  assert.ok(lockText.includes('Save to estimate'));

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
