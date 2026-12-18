import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  HelpCircle,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  XCircle,
} from 'lucide-react';
import { formatUsd } from '../shared/ai-cost';
import type { ProviderDetection, ProviderModel } from '../shared/ai-providers';
import {
  AI_TASK_MODEL_MAX_LENGTH,
  aiTaskIds,
  aiTaskInfo,
  isCredentialLikeTaskModel,
  isValidTaskModel,
  type AiTaskEstimate,
  type AiTaskEstimatesResponse,
  type AiTaskId,
  type AiTaskModels as AiTaskModelMap,
  type AiTaskSettingsRequest,
  type AiTaskSettingsResponse,
} from '../shared/ai-tasks';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { formatAssistantProvider, type AssistantSettingsResponse } from './AssistantSettings';
import { api, ApiError, json } from './api';
import { ActionWithTip, Alert, Badge, Modal, PageHelp, Spinner, TipButton } from './ui';

export const AI_TASK_DEFAULT_OPTION = '';
export const AI_TASK_MANUAL_OPTION = '__manual__';
export const AI_TASK_CONFLICT_MESSAGE = 'Settings changed, reload';

export type AiTaskManualMap = Record<AiTaskId, boolean>;

export interface AssistantInheritanceState {
  inheritsDefault: boolean;
  status: AssistantSettingsResponse | null;
}

export interface TaskBusyState {
  loading: boolean;
  saving: boolean;
}

/**
 * Tracks load and save busy states independently so overlapping reloads and saves
 * never leave the form permanently disabled while stale responses are still ignored.
 */
export function createTaskBusyTracker() {
  let loadSeq = 0;
  let loadingSeq = 0;
  let saveSeq = 0;
  let activeSaves = 0;

  return {
    startLoad() {
      const seq = ++loadSeq;
      loadingSeq = seq;
      let finished = false;
      return {
        seq,
        isCurrent: () => seq === loadSeq,
        finish: () => {
          if (finished) return;
          finished = true;
          if (seq === loadingSeq) loadingSeq = 0;
        },
      };
    },
    startSave() {
      const seq = ++saveSeq;
      const loadAtStart = loadSeq;
      activeSaves++;
      let finished = false;
      return {
        seq,
        isCurrent: () => seq === saveSeq,
        isFresh: () => seq === saveSeq && loadAtStart === loadSeq,
        finish: () => {
          if (finished) return;
          finished = true;
          activeSaves = Math.max(0, activeSaves - 1);
        },
      };
    },
    isLoading: () => loadingSeq !== 0,
    isSaving: () => activeSaves > 0,
    state: (): TaskBusyState => ({
      loading: loadingSeq !== 0,
      saving: activeSaves > 0,
    }),
  };
}

/**
 * Tracks in-flight per-row model connection tests so late responses are ignored
 * after a row's model changes, a newer test starts, or the panel reloads.
 */
export function createTaskTestTracker() {
  let generation = 0;
  const taskSeq: Record<AiTaskId, number> = {
    screening: 0,
    qualification: 0,
    writing: 0,
    dna: 0,
    assistant: 0,
  };
  const taskModel: Record<AiTaskId, string> = {
    screening: '',
    qualification: '',
    writing: '',
    dna: '',
    assistant: '',
  };

  return {
    start(task: AiTaskId, model: string) {
      const gen = generation;
      const seq = ++taskSeq[task];
      taskModel[task] = model;
      return {
        isCurrent: () =>
          gen === generation && seq === taskSeq[task] && taskModel[task] === model,
      };
    },
    invalidateTask(task: AiTaskId) {
      taskSeq[task]++;
      taskModel[task] = '';
    },
    invalidateAll() {
      generation++;
      for (const task of aiTaskIds) {
        taskSeq[task]++;
        taskModel[task] = '';
      }
    },
  };
}

export type TaskTestStatus =
  | { state: 'testing'; model: string }
  | { state: 'ok'; model: string; latencyMs: number | null }
  | { state: 'error'; model: string; message: string };

export function emptyTaskModels(): AiTaskModelMap {
  return {
    screening: null,
    qualification: null,
    writing: null,
    dna: null,
    assistant: null,
  };
}

export function emptyManualMap(): AiTaskManualMap {
  return {
    screening: false,
    qualification: false,
    writing: false,
    dna: false,
    assistant: false,
  };
}

export function initialManualMap(
  tasks: AiTaskModelMap,
  models: ProviderModel[],
): AiTaskManualMap {
  const known = new Set(models.map((item) => item.id));
  const out = emptyManualMap();
  for (const task of aiTaskIds) {
    const value = tasks[task];
    out[task] = Boolean(value && !known.has(value));
  }
  return out;
}

export function effectiveTaskModel(
  selected: string | null,
  defaultModel: string,
  isManual = false,
): string {
  const override = selected?.trim() ?? '';
  if (isManual) return override;
  return override || defaultModel.trim();
}

export function formatMicrosUsd(micros: number | null): string {
  if (micros === null || !Number.isFinite(micros)) return 'Not priced';
  return formatUsd(micros / 1_000_000);
}

export function isTaskRevisionConflict(error: unknown): boolean {
  if (error instanceof ApiError && error.status === 409) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /changed in another session|settings changed|reload|refresh before saving|revision|conflict/i.test(
    message,
  );
}

export function taskModelValidationError(raw: string, taskName?: string): string | null {
  const trimmed = raw.trim();
  const subject = taskName ? ` for ${taskName}` : '';
  if (!trimmed) {
    return `Enter a model ID${subject}, or choose Workspace default.`;
  }
  if (isValidTaskModel(trimmed)) return null;
  if (isCredentialLikeTaskModel(trimmed)) {
    return `Enter a model ID${subject}, not an API key.`;
  }
  if (trimmed.length > AI_TASK_MODEL_MAX_LENGTH) {
    return `Model ID${subject} must be ${AI_TASK_MODEL_MAX_LENGTH} characters or fewer.`;
  }
  if (trimmed.includes('://')) {
    return `Enter a model ID${subject}, not a URL.`;
  }
  if (trimmed.toLowerCase().startsWith('typesafe/jev')) {
    return `Model ID${subject} cannot use a Decisions model.`;
  }
  return `Model ID${subject} must start with a letter or digit and contain only letters, digits, and . _ : / -.`;
}

export function validateTaskModelForTest(
  task: AiTaskId,
  raw: string,
): { ok: true; model: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  const error = taskModelValidationError(trimmed, aiTaskInfo[task].name);
  if (error) return { ok: false, error };
  return { ok: true, model: trimmed };
}

export function validateTaskModelsDraft(
  draft: AiTaskModelMap,
  manual: AiTaskManualMap,
): { ok: true; tasks: AiTaskModelMap } | { ok: false; error: string } {
  const tasks = emptyTaskModels();
  for (const task of aiTaskIds) {
    const raw = draft[task];
    if (raw === null) {
      if (manual[task]) {
        return {
          ok: false,
          error: `Enter a model ID for ${aiTaskInfo[task].name}, or choose Workspace default.`,
        };
      }
      tasks[task] = null;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      if (manual[task]) {
        return {
          ok: false,
          error: `Enter a model ID for ${aiTaskInfo[task].name}, or choose Workspace default.`,
        };
      }
      tasks[task] = null;
      continue;
    }
    const error = taskModelValidationError(trimmed, aiTaskInfo[task].name);
    if (error) {
      return { ok: false, error };
    }
    tasks[task] = trimmed;
  }
  return { ok: true, tasks };
}

export function buildAiTaskSavePayload(
  data: AiTaskSettingsResponse,
  draft: AiTaskModelMap,
  manual: AiTaskManualMap,
): { ok: true; payload: AiTaskSettingsRequest } | { ok: false; error: string } {
  const validated = validateTaskModelsDraft(draft, manual);
  if (!validated.ok) return validated;
  return {
    ok: true,
    payload: {
      revision: data.revision,
      tasks: validated.tasks,
    },
  };
}

export function countCustomTaskModels(tasks: AiTaskModelMap): number {
  let count = 0;
  for (const task of aiTaskIds) {
    if (tasks[task]?.trim()) count++;
  }
  return count;
}

export function draftHasOverrides(draft: AiTaskModelMap, manual?: AiTaskManualMap): boolean {
  return aiTaskIds.some((task) => draft[task] !== null || Boolean(manual?.[task]));
}

export function draftHasChanges(
  saved: AiTaskModelMap,
  draft: AiTaskModelMap,
  manual?: AiTaskManualMap,
): boolean {
  return aiTaskIds.some((task) => {
    const left = saved[task]?.trim() || null;
    const right = draft[task]?.trim() || null;
    if (left !== right) return true;
    return Boolean(manual?.[task] && right === null);
  });
}

export function resetDraftToDefaults(): { draft: AiTaskModelMap; manual: AiTaskManualMap } {
  return {
    draft: emptyTaskModels(),
    manual: emptyManualMap(),
  };
}

export function wouldLockAssistantChat(
  data: AiTaskSettingsResponse,
  draft: AiTaskModelMap,
  assistantStatus: AssistantSettingsResponse | null,
  manual?: AiTaskManualMap,
): boolean {
  const currentModel = data.effective.assistant.trim();
  const nextModel = effectiveTaskModel(
    draft.assistant,
    data.default_model,
    Boolean(manual?.assistant),
  );
  if (!nextModel || !isValidTaskModel(nextModel) || nextModel === currentModel) return false;
  if (!assistantStatus) return true;
  return (
    assistantStatus.reason === null ||
    assistantStatus.reason === 'off' ||
    assistantStatus.enabled
  );
}

export function assistantRowStatus(
  data: AiTaskSettingsResponse,
  draft: AiTaskModelMap,
  assistantStatus: AssistantSettingsResponse | null,
  manual?: AiTaskManualMap,
): { tone: 'ok' | 'warn' | 'muted'; text: string } {
  const currentModel = data.effective.assistant.trim();
  const nextModel = effectiveTaskModel(
    draft.assistant,
    data.default_model,
    Boolean(manual?.assistant),
  );
  if (nextModel && isValidTaskModel(nextModel) && nextModel !== currentModel) {
    return { tone: 'warn', text: 'May need AI test after saving' };
  }
  if (!assistantStatus) {
    return { tone: 'muted', text: 'Needs AI test before chat can be turned on' };
  }
  switch (assistantStatus.reason) {
    case null:
      return { tone: 'ok', text: 'Chat is on (passed AI test)' };
    case 'off':
      return { tone: 'ok', text: 'Passed AI test (chat is off)' };
    case 'untested_model':
      return { tone: 'warn', text: 'Needs AI test' };
    case 'wrong_provider':
      return { tone: 'warn', text: 'Needs an OpenAI-compatible provider' };
    case 'no_key':
      return { tone: 'warn', text: 'Needs an AI key' };
    case 'locked':
      return { tone: 'muted', text: 'Chat is locked on this server' };
  }
}

export async function fetchAiTaskSettings(): Promise<AiTaskSettingsResponse> {
  return api<AiTaskSettingsResponse>('/settings/ai-tasks');
}

export async function fetchAiTaskEstimates(): Promise<AiTaskEstimatesResponse> {
  return api<AiTaskEstimatesResponse>('/settings/ai-tasks/estimates');
}

export async function saveAiTaskSettings(
  payload: AiTaskSettingsRequest,
): Promise<AiTaskSettingsResponse> {
  return api<AiTaskSettingsResponse>('/settings/ai-tasks', {
    method: 'PUT',
    body: json(payload),
  });
}

export async function testAiTaskModel(
  model: string,
): Promise<{ model: string; latency_ms: number | null }> {
  const trimmed = model.trim();
  const validationError = taskModelValidationError(trimmed);
  if (validationError) {
    throw new Error(validationError);
  }
  const result = await api<{ model: string; latency_ms?: number | null }>('/settings/llm/test', {
    method: 'POST',
    body: json({ mode: 'chat', model: trimmed }),
  });
  return {
    model: result.model || trimmed,
    latency_ms: typeof result.latency_ms === 'number' ? result.latency_ms : null,
  };
}

export async function fetchSavedProviderModels(): Promise<ProviderModel[]> {
  const detected = await api<ProviderDetection>('/settings/llm/detect', {
    method: 'POST',
    body: json({}),
  });
  return detected.models;
}

export interface AiTaskModelsViewProps {
  data: AiTaskSettingsResponse | null;
  draft: AiTaskModelMap;
  manual: AiTaskManualMap;
  models: ProviderModel[];
  estimates: AiTaskEstimate[];
  assistantStatus: AssistantSettingsResponse | null;
  testStatus?: Partial<Record<AiTaskId, TaskTestStatus>>;
  showAssistantHelp?: boolean;
  confirmingLock?: boolean;
  loading?: boolean;
  saving?: boolean;
  error?: string;
  stale?: boolean;
  readOnly?: boolean;
  readOnlyTip?: string;
  onSelectChange?: (task: AiTaskId, value: string) => void;
  onManualChange?: (task: AiTaskId, value: string) => void;
  onTestTask?: (task: AiTaskId, model: string) => void;
  onResetAll?: () => void;
  onSubmit?: (event: FormEvent) => void;
  onConfirmLockSave?: () => void;
  onCancelLockConfirm?: () => void;
  onToggleAssistantHelp?: () => void;
  onOpenPrices?: () => void;
  onReload?: () => void;
}

/**
 * Pure presentation of Settings -> AI -> "Models by task" (Manager only).
 * Lets a Manager keep tasks on the workspace default model or override each task
 * independently on the same provider and key.
 */
export function AiTaskModelsView({
  data,
  draft,
  manual,
  models,
  estimates,
  assistantStatus,
  testStatus = {},
  showAssistantHelp = false,
  confirmingLock = false,
  loading = false,
  saving = false,
  error = '',
  stale = false,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  onSelectChange,
  onManualChange,
  onTestTask,
  onResetAll,
  onSubmit,
  onConfirmLockSave,
  onCancelLockConfirm,
  onToggleAssistantHelp,
  onOpenPrices,
  onReload,
}: AiTaskModelsViewProps) {
  const controlsDisabled = readOnly || saving;
  const estimateByTask = new Map<AiTaskId, AiTaskEstimate>(
    estimates.map((entry) => [entry.task, entry]),
  );
  const customCount = data ? countCustomTaskModels(data.tasks) : 0;
  const hasOverrides = draftHasOverrides(draft, manual);
  const hasChanges = data ? draftHasChanges(data.tasks, draft, manual) : false;
  const lockWarning = data ? wouldLockAssistantChat(data, draft, assistantStatus, manual) : false;
  const assistantNextModel = data
    ? effectiveTaskModel(draft.assistant, data.default_model, Boolean(manual.assistant))
    : '';

  return (
    <section className="panel ai-task-models" aria-labelledby="ai-task-models-heading">
      <div className="section-title">
        <h2 id="ai-task-models-heading">
          <SlidersHorizontal size={19} aria-hidden="true" />
          Models by task
        </h2>
        {data && (
          <Badge value={customCount > 0 ? 'ready' : 'draft'}>
            {customCount > 0 ? `${customCount} custom` : 'All default'}
          </Badge>
        )}
      </div>

      <p className="muted">
        Choose a different model for work that needs more accuracy or costs less to run. Leave a
        task on Workspace default to use your main AI model.
      </p>
      <PageHelp id="settings:ai" role="admin" compact />

      {error && (
        <div className="ai-task-models-error">
          <Alert>{error}</Alert>
          {(stale || !data) && onReload && (
            <TipButton
              tip="Reload the latest task model settings."
              type="button"
              className="button secondary small"
              disabled={loading || saving}
              onClick={onReload}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Reload
            </TipButton>
          )}
        </div>
      )}

      {loading ? (
        <Spinner text="Loading models by task…" />
      ) : (
        data && (
          <form
            className="form-stack"
            onSubmit={(event) => {
              if (readOnly) {
                event.preventDefault();
                return;
              }
              onSubmit?.(event);
            }}
          >
            <div className="ai-task-default-bar">
              <div className="ai-task-default-info">
                <span className="ai-task-default-label">Workspace default</span>
                <strong className="ai-task-default-model">
                  {data.default_model.trim() || 'Not set'}
                </strong>
                <small className="muted">{formatAssistantProvider(data.provider)}</small>
              </div>
              <ActionWithTip id="settings.ai_task_prices">
                <button
                  type="button"
                  className="button secondary small"
                  data-readonly-allow="1"
                  onClick={onOpenPrices}
                >
                  Model prices
                </button>
              </ActionWithTip>
            </div>

            <div className="ai-task-list">
              {aiTaskIds.map((task) => {
                const info = aiTaskInfo[task];
                const rawValue = draft[task];
                const isManual = Boolean(manual[task]);
                const inList = Boolean(rawValue && models.some((item) => item.id === rawValue));
                const selectValue = isManual
                  ? AI_TASK_MANUAL_OPTION
                  : rawValue && inList
                    ? rawValue
                    : rawValue
                      ? AI_TASK_MANUAL_OPTION
                      : AI_TASK_DEFAULT_OPTION;
                const showManualInput = selectValue === AI_TASK_MANUAL_OPTION;
                const inheriting = !showManualInput && !rawValue;
                const resolved = effectiveTaskModel(rawValue, data.default_model, showManualInput);
                const emptyManual = showManualInput && !resolved;
                const modelValid = Boolean(resolved && isValidTaskModel(resolved));
                const modelError =
                  !inheriting && !emptyManual && resolved && !modelValid
                    ? (taskModelValidationError(resolved, info.name) ?? '')
                    : '';
                const estimate = estimateByTask.get(task);
                const estimateMatchesSelection = Boolean(
                  estimate && resolved && estimate.model === resolved,
                );
                const unitCostText = !estimate
                  ? 'Not priced'
                  : !estimateMatchesSelection
                    ? 'Save to estimate'
                    : estimate.missing_price || estimate.unit_micros === null
                      ? 'Not priced'
                      : formatMicrosUsd(estimate.unit_micros);
                const monthSpendText = estimate ? formatMicrosUsd(estimate.month_micros) : 'Not priced';
                const rowTest = testStatus[task];
                const chatStatus =
                  task === 'assistant'
                    ? assistantRowStatus(data, draft, assistantStatus, manual)
                    : null;

                return (
                  <div className="ai-task-row" key={task} data-ai-task={task}>
                    <div className="ai-task-row-top">
                      <div className="ai-task-row-title">
                        <label htmlFor={`ai-task-select-${task}`}>
                          <strong>{info.name}</strong>
                        </label>
                        <p className="ai-task-desc">{info.description}</p>
                      </div>
                      <div className="ai-task-controls">
                        <select
                          id={`ai-task-select-${task}`}
                          name={`ai_task_${task}`}
                          value={selectValue}
                          disabled={controlsDisabled}
                          title={readOnly ? readOnlyTip : undefined}
                          onChange={(event) => onSelectChange?.(task, event.target.value)}
                        >
                          <option value={AI_TASK_DEFAULT_OPTION}>Workspace default</option>
                          {models.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.id}
                              {item.open ? ' · open model' : ''}
                            </option>
                          ))}
                          <option value={AI_TASK_MANUAL_OPTION}>Enter model ID…</option>
                        </select>
                        <ActionWithTip id="settings.ai_task_test">
                          <button
                            type="button"
                            className="button secondary small"
                            disabled={
                              controlsDisabled ||
                              !modelValid ||
                              rowTest?.state === 'testing'
                            }
                            title={readOnly ? readOnlyTip : undefined}
                            onClick={() => modelValid && onTestTask?.(task, resolved)}
                          >
                            {rowTest?.state === 'testing' ? (
                              <Spinner text="Testing…" />
                            ) : (
                              <>
                                <FlaskConical size={14} aria-hidden="true" />
                                Test
                              </>
                            )}
                          </button>
                        </ActionWithTip>
                      </div>
                    </div>

                    {showManualInput && (
                      <div className="ai-task-manual-row">
                        <label htmlFor={`ai-task-manual-${task}`}>
                          Model ID for {info.name}
                          <input
                            id={`ai-task-manual-${task}`}
                            type="text"
                            name={`ai_task_manual_${task}`}
                            value={rawValue ?? ''}
                            maxLength={AI_TASK_MODEL_MAX_LENGTH}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={controlsDisabled}
                            title={readOnly ? readOnlyTip : undefined}
                            placeholder={data.default_model.trim() || 'model-id'}
                            onChange={(event) => onManualChange?.(task, event.target.value)}
                          />
                        </label>
                      </div>
                    )}

                    <div className="ai-task-resolved-line">
                      {inheriting ? (
                        <span className="ai-task-resolved">
                          Using workspace default:{' '}
                          <code>{data.default_model.trim() || 'Not set'}</code>
                        </span>
                      ) : emptyManual ? (
                        <span className="ai-task-resolved is-warn">
                          Enter a model ID or choose Workspace default.
                        </span>
                      ) : modelError ? (
                        <span className="ai-task-resolved is-warn">{modelError}</span>
                      ) : (
                        <span className="ai-task-resolved is-custom">
                          Custom model: <code>{resolved}</code>
                        </span>
                      )}
                    </div>

                    {rowTest && rowTest.state !== 'testing' && (
                      <div
                        className={`ai-task-test-note ${rowTest.state === 'ok' ? 'is-ok' : 'is-error'}`}
                        role="status"
                        aria-live="polite"
                      >
                        {rowTest.state === 'ok' ? (
                          <>
                            <CheckCircle2 size={14} aria-hidden="true" />
                            <span>
                              Responded · {rowTest.model}
                              {rowTest.latencyMs !== null ? ` · ${rowTest.latencyMs} ms` : ''}
                            </span>
                          </>
                        ) : (
                          <>
                            <XCircle size={14} aria-hidden="true" />
                            <span>Test failed: {rowTest.message}</span>
                          </>
                        )}
                      </div>
                    )}

                    {!emptyManual && (
                      <div className="ai-task-meta">
                        <div className="ai-task-metric">
                          <span className="ai-task-metric-label">
                            {estimate?.unit_label
                              ? `Estimated cost (${estimate.unit_label})`
                              : 'Estimated cost'}
                          </span>
                          <strong className="ai-task-metric-value">{unitCostText}</strong>
                        </div>
                        <div className="ai-task-metric">
                          <span className="ai-task-metric-label">Spent this month</span>
                          <strong className="ai-task-metric-value">{monthSpendText}</strong>
                        </div>
                      </div>
                    )}

                    {chatStatus && (
                      <div className={`ai-task-chat-status is-${chatStatus.tone}`}>
                        <div className="ai-task-chat-status-main">
                          {chatStatus.tone === 'ok' ? (
                            <CheckCircle2 size={14} aria-hidden="true" />
                          ) : (
                            <LockKeyhole size={14} aria-hidden="true" />
                          )}
                          <span>
                            Chat status: <strong>{chatStatus.text}</strong>
                          </span>
                        </div>
                        <ActionWithTip id="settings.ai_assistant_test_help">
                          <button
                            type="button"
                            className="text-button"
                            data-readonly-allow="1"
                            aria-expanded={showAssistantHelp}
                            onClick={onToggleAssistantHelp}
                          >
                            <HelpCircle size={14} aria-hidden="true" />
                            How to test
                          </button>
                        </ActionWithTip>
                      </div>
                    )}

                    {task === 'assistant' && showAssistantHelp && (
                      <div className="ai-task-assistant-help">
                        Before Assistant chat can be switched on for{' '}
                        <code>{modelValid ? resolved : 'this model'}</code>, an administrator must run the
                        Assistant evaluation script on the server for this exact provider, endpoint
                        and model, then set <code>IMT_ASSISTANT_TESTED</code> to the printed key
                        and restart the server. A connection test above checks connectivity only
                        and does not unlock chat.
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {lockWarning && (
              <div className="ai-task-lock-warning" role="status">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>
                  Changing Assistant chat from{' '}
                  <strong>{data.effective.assistant || 'current model'}</strong> to{' '}
                  <strong>{assistantNextModel}</strong>: Assistant chat may stay locked until this
                  model passes the AI test.
                </span>
              </div>
            )}

            <div className="form-actions ai-task-actions">
              <ActionWithTip id="settings.ai_tasks_reset">
                <button
                  type="button"
                  className="button secondary"
                  disabled={controlsDisabled || !hasOverrides}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={onResetAll}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  Use defaults for all
                </button>
              </ActionWithTip>
              <ActionWithTip id="settings.ai_tasks_save">
                <button
                  type="submit"
                  className="button primary"
                  disabled={controlsDisabled || !hasChanges}
                  title={readOnly ? readOnlyTip : undefined}
                >
                  {saving ? (
                    <Spinner text="Saving…" />
                  ) : (
                    <>
                      <Save size={15} aria-hidden="true" />
                      Save models
                    </>
                  )}
                </button>
              </ActionWithTip>
            </div>

            {confirmingLock && onCancelLockConfirm && onConfirmLockSave && (
              <Modal title="Change Assistant chat model?" onClose={onCancelLockConfirm}>
                <div className="form-stack">
                  <p>
                    Saving changes the Assistant chat model from{' '}
                    <strong>{data.effective.assistant || 'current model'}</strong> to{' '}
                    <strong>{assistantNextModel}</strong>.
                  </p>
                  <p className="muted">
                    Assistant chat may stay locked until this model passes the AI test and the
                    server is updated with its test key.
                  </p>
                  <div className="form-actions">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={saving}
                      onClick={onCancelLockConfirm}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="button primary"
                      disabled={saving}
                      onClick={onConfirmLockSave}
                    >
                      {saving ? <Spinner text="Saving…" /> : 'Save model change'}
                    </button>
                  </div>
                </div>
              </Modal>
            )}
          </form>
        )
      )}
    </section>
  );
}

export function AiTaskModels({
  notify,
  providerSaves = 0,
  priceSaves = 0,
  assistantSaves = 0,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  onSaved,
  onOverridesChange,
  onAssistantStateChange,
}: {
  notify: (message: string) => void;
  providerSaves?: number;
  priceSaves?: number;
  assistantSaves?: number;
  readOnly?: boolean;
  readOnlyTip?: string;
  onSaved?: () => void;
  onOverridesChange?: (hasOverrides: boolean) => void;
  onAssistantStateChange?: (state: AssistantInheritanceState) => void;
}) {
  const [data, setData] = useState<AiTaskSettingsResponse | null>(null);
  const [draft, setDraft] = useState<AiTaskModelMap>(emptyTaskModels);
  const [manual, setManual] = useState<AiTaskManualMap>(emptyManualMap);
  const [models, setModels] = useState<ProviderModel[]>([]);
  const [estimates, setEstimates] = useState<AiTaskEstimate[]>([]);
  const [assistantStatus, setAssistantStatus] = useState<AssistantSettingsResponse | null>(null);
  const [testStatus, setTestStatus] = useState<Partial<Record<AiTaskId, TaskTestStatus>>>({});
  const [showAssistantHelp, setShowAssistantHelp] = useState(false);
  const [confirmingLock, setConfirmingLock] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const mounted = useRef(true);
  const busyTracker = useRef(createTaskBusyTracker());
  const testTracker = useRef(createTaskTestTracker());
  const estimatesSeq = useRef(0);
  const assistantSeq = useRef(0);
  const lastProviderSave = useRef(providerSaves);
  const lastPriceSave = useRef(priceSaves);
  const lastAssistantSave = useRef(assistantSaves);

  const loadAll = useCallback(async () => {
    const op = busyTracker.current.startLoad();
    const estSeq = ++estimatesSeq.current;
    const asstSeq = ++assistantSeq.current;
    testTracker.current.invalidateAll();
    setLoading(busyTracker.current.isLoading());
    setError('');
    try {
      const [settingsRes, estimatesRes, assistantRes, detectedModels] = await Promise.all([
        fetchAiTaskSettings(),
        fetchAiTaskEstimates().catch(() => ({ estimates: [] })),
        api<AssistantSettingsResponse>('/settings/assistant').catch(() => null),
        readOnly ? Promise.resolve<ProviderModel[]>([]) : fetchSavedProviderModels().catch(() => []),
      ]);
      if (!mounted.current || !op.isCurrent()) return;
      testTracker.current.invalidateAll();
      setData(settingsRes);
      setDraft({ ...settingsRes.tasks });
      setModels(detectedModels);
      setManual(initialManualMap(settingsRes.tasks, detectedModels));
      if (estSeq === estimatesSeq.current) setEstimates(estimatesRes.estimates);
      if (asstSeq === assistantSeq.current) setAssistantStatus(assistantRes);
      setTestStatus({});
      setStale(false);
      onOverridesChange?.(countCustomTaskModels(settingsRes.tasks) > 0);
    } catch (e) {
      if (!mounted.current || !op.isCurrent()) return;
      setError((e as Error).message);
    } finally {
      op.finish();
      if (mounted.current) setLoading(busyTracker.current.isLoading());
    }
  }, [readOnly, onOverridesChange]);

  useEffect(() => {
    mounted.current = true;
    void loadAll();
    return () => {
      mounted.current = false;
    };
  }, [loadAll]);

  useEffect(() => {
    onAssistantStateChange?.({
      inheritsDefault: data ? data.tasks.assistant === null : false,
      status: assistantStatus,
    });
  }, [data, assistantStatus, onAssistantStateChange]);

  useEffect(() => {
    if (providerSaves === lastProviderSave.current) return;
    lastProviderSave.current = providerSaves;
    void loadAll();
  }, [providerSaves, loadAll]);

  useEffect(() => {
    if (priceSaves === lastPriceSave.current) return;
    lastPriceSave.current = priceSaves;
    const seq = ++estimatesSeq.current;
    void fetchAiTaskEstimates()
      .then((res) => {
        if (mounted.current && seq === estimatesSeq.current) setEstimates(res.estimates);
      })
      .catch(() => undefined);
  }, [priceSaves]);

  useEffect(() => {
    if (assistantSaves === lastAssistantSave.current) return;
    lastAssistantSave.current = assistantSaves;
    const seq = ++assistantSeq.current;
    void api<AssistantSettingsResponse>('/settings/assistant')
      .then((res) => {
        if (mounted.current && seq === assistantSeq.current) setAssistantStatus(res);
      })
      .catch(() => undefined);
  }, [assistantSaves]);

  function handleSelectChange(task: AiTaskId, value: string) {
    setError('');
    testTracker.current.invalidateTask(task);
    setTestStatus((current) => {
      const next = { ...current };
      delete next[task];
      return next;
    });
    if (value === AI_TASK_DEFAULT_OPTION) {
      setManual((current) => ({ ...current, [task]: false }));
      setDraft((current) => ({ ...current, [task]: null }));
      return;
    }
    if (value === AI_TASK_MANUAL_OPTION) {
      setManual((current) => ({ ...current, [task]: true }));
      setDraft((current) => ({ ...current, [task]: current[task] ?? '' }));
      return;
    }
    setManual((current) => ({ ...current, [task]: false }));
    setDraft((current) => ({ ...current, [task]: value }));
  }

  function handleManualChange(task: AiTaskId, value: string) {
    setError('');
    testTracker.current.invalidateTask(task);
    setTestStatus((current) => {
      const next = { ...current };
      delete next[task];
      return next;
    });
    setDraft((current) => ({ ...current, [task]: value }));
  }

  function handleResetAll() {
    setError('');
    testTracker.current.invalidateAll();
    const reset = resetDraftToDefaults();
    setDraft(reset.draft);
    setManual(reset.manual);
    setTestStatus({});
  }

  async function handleTestTask(task: AiTaskId, model: string) {
    if (readOnly) return;
    const validated = validateTaskModelForTest(task, model);
    if (!validated.ok) {
      testTracker.current.invalidateTask(task);
      setTestStatus((current) => ({
        ...current,
        [task]: { state: 'error', model: '', message: validated.error },
      }));
      return;
    }
    const token = testTracker.current.start(task, validated.model);
    setTestStatus((current) => ({
      ...current,
      [task]: { state: 'testing', model: validated.model },
    }));
    try {
      const result = await testAiTaskModel(validated.model);
      if (!mounted.current || !token.isCurrent()) return;
      setTestStatus((current) => ({
        ...current,
        [task]: { state: 'ok', model: result.model, latencyMs: result.latency_ms },
      }));
    } catch (e) {
      if (!mounted.current || !token.isCurrent()) return;
      setTestStatus((current) => ({
        ...current,
        [task]: { state: 'error', model: validated.model, message: (e as Error).message },
      }));
    }
  }

  async function commitSave() {
    if (readOnly || saving || !data) return;
    const built = buildAiTaskSavePayload(data, draft, manual);
    if (!built.ok) {
      setError(built.error);
      setConfirmingLock(false);
      return;
    }
    const op = busyTracker.current.startSave();
    setSaving(busyTracker.current.isSaving());
    setError('');
    setStale(false);
    setConfirmingLock(false);
    try {
      const saved = await saveAiTaskSettings(built.payload);
      if (!mounted.current || !op.isFresh()) return;
      setData(saved);
      setDraft({ ...saved.tasks });
      setManual(initialManualMap(saved.tasks, models));
      onOverridesChange?.(countCustomTaskModels(saved.tasks) > 0);
      notify('Models by task saved.');
      onSaved?.();
      const estSeq = ++estimatesSeq.current;
      const asstSeq = ++assistantSeq.current;
      const [freshEstimates, freshAssistant] = await Promise.all([
        fetchAiTaskEstimates().catch(() => null),
        api<AssistantSettingsResponse>('/settings/assistant').catch(() => null),
      ]);
      if (!mounted.current || !op.isFresh()) return;
      if (freshEstimates && estSeq === estimatesSeq.current) {
        setEstimates(freshEstimates.estimates);
      }
      if (freshAssistant && asstSeq === assistantSeq.current) {
        setAssistantStatus(freshAssistant);
      }
    } catch (e) {
      if (!mounted.current || !op.isFresh()) return;
      if (isTaskRevisionConflict(e)) {
        setError(AI_TASK_CONFLICT_MESSAGE);
        setStale(true);
      } else {
        setError((e as Error).message);
      }
    } finally {
      op.finish();
      if (mounted.current) setSaving(busyTracker.current.isSaving());
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (readOnly || saving || !data) return;
    const built = buildAiTaskSavePayload(data, draft, manual);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    if (wouldLockAssistantChat(data, draft, assistantStatus, manual)) {
      setConfirmingLock(true);
      return;
    }
    void commitSave();
  }

  function handleOpenPrices() {
    document.getElementById('ai-cost-heading')?.scrollIntoView({ behavior: 'smooth' });
  }

  return (
    <AiTaskModelsView
      data={data}
      draft={draft}
      manual={manual}
      models={models}
      estimates={estimates}
      assistantStatus={assistantStatus}
      testStatus={testStatus}
      showAssistantHelp={showAssistantHelp}
      confirmingLock={confirmingLock}
      loading={loading}
      saving={saving}
      error={error}
      stale={stale}
      readOnly={readOnly}
      readOnlyTip={readOnlyTip}
      onSelectChange={handleSelectChange}
      onManualChange={handleManualChange}
      onTestTask={(task, model) => void handleTestTask(task, model)}
      onResetAll={handleResetAll}
      onSubmit={handleSubmit}
      onConfirmLockSave={() => void commitSave()}
      onCancelLockConfirm={() => setConfirmingLock(false)}
      onToggleAssistantHelp={() => setShowAssistantHelp((open) => !open)}
      onOpenPrices={handleOpenPrices}
      onReload={() => void loadAll()}
    />
  );
}
