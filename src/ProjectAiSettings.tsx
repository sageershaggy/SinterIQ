import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Info,
  KeyRound,
  LockKeyhole,
  PlugZap,
  RefreshCw,
  Save,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  cleanKey,
  presetInfo,
  providerPresets,
  type ProviderPreset,
} from '../shared/ai-providers';
import {
  DEFAULT_AGY_RESERVE_5H,
  DEFAULT_AGY_RESERVE_WEEKLY,
  DEFAULT_ASSISTANT_MONTHLY_TOKENS,
  MAX_AGY_RESERVE,
  MIN_AGY_RESERVE,
  type AssistantMembersResponse,
  type ProjectAiManagerResponse,
  type ProjectAiMemberResponse,
  type ProjectAiSource,
  type ProjectAiTestResponse,
  type ProjectAssistantReason,
  type SaveProjectAiInput,
} from '../shared/project-ai';
import { roleLabels } from '../shared/roles';
import type { Project } from '../shared/types';
import { api, ApiError, json } from './api';
import { ActionWithTip, Alert, Badge, InfoTip, PageHelp, Spinner, TipButton } from './ui';
import { NbaLimitSetting } from './NbaLimitSettings';
import './ProjectAiSettings.css';

const notACredential = {
  'data-lpignore': 'true',
  'data-1p-ignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

const MIN_RESERVE_PCT = Math.round(MIN_AGY_RESERVE * 100);
const MAX_RESERVE_PCT = Math.round(MAX_AGY_RESERVE * 100);
const MAX_ASSISTANT_TOKENS = 1_000_000_000;

export interface ProjectAiDraft {
  source: ProjectAiSource;
  preset: ProviderPreset;
  base_url: string;
  model: string;
  api_key: string;
  clear_api_key: boolean;
  tavily_key: string;
  clear_tavily_key: boolean;
  places_key: string;
  clear_places_key: boolean;
  assistant_enabled: boolean;
  assistant_monthly_tokens: string;
  agy_reserve_weekly_pct: string;
  flow_kit_codex: boolean;
  agy_reserve_5h_pct: string;
}

export type ProjectAiTestState =
  | { state: 'idle' }
  | { state: 'testing' }
  | { state: 'ok'; result: ProjectAiTestResponse }
  | { state: 'error'; message: string };

export interface ProjectAiSourceDisplay {
  label: string;
  tone: 'ready' | 'draft' | 'blocked';
  detail: string;
}

export function projectAiSourceSummary(summary: ProjectAiMemberResponse): ProjectAiSourceDisplay {
  if (summary.ai_suspended) {
    return {
      label: 'AI paused',
      tone: 'blocked',
      detail: 'AI is paused on this server.',
    };
  }
  if (!summary.source_allowed) {
    return {
      label: 'AI off · Key needed',
      tone: 'blocked',
      detail: summary.ai_message || "Add this project's AI key in Project settings.",
    };
  }
  if (summary.source === 'agy') {
    return {
      label: 'AI: agy',
      tone: 'ready',
      detail: 'All daily AI work for this project runs on agy.',
    };
  }
  if (summary.source === 'workspace_key') {
    return summary.ai_ready
      ? {
          label: 'AI: Workspace key',
          tone: 'ready',
          detail: 'Uses the workspace AI key configured in Settings.',
        }
      : {
          label: 'AI: Workspace key needed',
          tone: 'draft',
          detail: summary.ai_message || 'Configure an AI provider in Settings first.',
        };
  }
  if (summary.has_api_key && summary.ai_ready) {
    const presetLabel = summary.preset ? presetInfo(summary.preset).label : '';
    return {
      label: 'AI: Project key',
      tone: 'ready',
      detail: presetLabel
        ? `Uses this project’s own ${presetLabel} key.`
        : 'Uses this project’s own AI key.',
    };
  }
  return {
    label: 'AI off · Key needed',
    tone: 'draft',
    detail: summary.ai_message || "Add this project's AI key in Project settings.",
  };
}

/**
 * Compact AI source summary badge shown in the project header and Overview for all roles.
 * Never includes key material or masked previews.
 */
export function ProjectAiHeaderBadge({
  summary,
  compact = false,
}: {
  summary: ProjectAiMemberResponse | null;
  compact?: boolean;
}) {
  if (!summary) return null;
  const display = projectAiSourceSummary(summary);
  return (
    <span
      className={'project-ai-header-badge' + (compact ? ' is-compact' : '')}
      title={display.detail}
      aria-label={`${display.label}. ${display.detail}`}
    >
      <Badge value={display.tone}>{display.label}</Badge>
    </span>
  );
}

function normalizeUrlForCompare(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).href.replace(/\/+$/, '');
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export function draftFromProjectAi(data: ProjectAiManagerResponse): ProjectAiDraft {
  const source: ProjectAiSource = data.allowed_sources.includes(data.source)
    ? data.source
    : (data.allowed_sources[0] ?? 'project_key');
  const preset: ProviderPreset = data.preset || 'openrouter';
  const info = presetInfo(preset);
  return {
    source,
    preset,
    base_url: preset === 'custom' ? data.base_url : info.base_url,
    model: data.model || '',
    api_key: '',
    clear_api_key: false,
    tavily_key: '',
    clear_tavily_key: false,
    places_key: '',
    clear_places_key: false,
    assistant_enabled: data.assistant_enabled,
    assistant_monthly_tokens: String(
      data.assistant_monthly_tokens || DEFAULT_ASSISTANT_MONTHLY_TOKENS,
    ),
    flow_kit_codex: data.flow_kit_codex ?? true,
    agy_reserve_weekly_pct: String(
      Math.round((data.agy_reserve_weekly ?? DEFAULT_AGY_RESERVE_WEEKLY) * 100),
    ),
    agy_reserve_5h_pct: String(
      Math.round((data.agy_reserve_5h ?? DEFAULT_AGY_RESERVE_5H) * 100),
    ),
  };
}

export function validateReservePct(
  raw: string,
): { ok: true; fraction: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return {
      ok: false,
      error: `agy reserve must be a percentage between ${MIN_RESERVE_PCT}% and ${MAX_RESERVE_PCT}%.`,
    };
  }
  const pct = Number(trimmed);
  if (!Number.isFinite(pct) || pct < MIN_RESERVE_PCT || pct > MAX_RESERVE_PCT) {
    return {
      ok: false,
      error: `agy reserve must be between ${MIN_RESERVE_PCT}% and ${MAX_RESERVE_PCT}%.`,
    };
  }
  return { ok: true, fraction: Math.round(pct * 100) / 10_000 };
}

export function validateProjectAssistantTokens(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Assistant monthly token limit must be a positive whole number.',
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ASSISTANT_TOKENS) {
    return {
      ok: false,
      error: `Assistant monthly token limit must be between 1 and ${MAX_ASSISTANT_TOKENS.toLocaleString('en-US')}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function connectionIdentityChanged(
  data: ProjectAiManagerResponse,
  draft: ProjectAiDraft,
): boolean {
  if (draft.source !== data.source) return true;
  if (draft.source !== 'project_key') return false;
  const info = presetInfo(draft.preset);
  if ((data.provider || '') !== info.provider) return true;
  if ((data.preset || '') !== draft.preset) return true;
  if (draft.preset === 'custom') {
    if (normalizeUrlForCompare(draft.base_url) !== normalizeUrlForCompare(data.base_url)) {
      return true;
    }
  }
  if (draft.model.trim() !== (data.model || '').trim()) return true;
  return false;
}

export function hasUnsavedConnectionChange(
  data: ProjectAiManagerResponse,
  draft: ProjectAiDraft,
): boolean {
  if (connectionIdentityChanged(data, draft)) return true;
  if (draft.source !== 'project_key') return false;
  return cleanKey(draft.api_key).length > 0 || draft.clear_api_key;
}

export function keyBindingNeedsRepaste(
  data: ProjectAiManagerResponse,
  draft: ProjectAiDraft,
): boolean {
  if (draft.source !== 'project_key') return false;
  if (!data.has_api_key || cleanKey(draft.api_key).length > 0 || draft.clear_api_key) return false;
  const info = presetInfo(draft.preset);
  if (data.provider !== info.provider || data.preset !== draft.preset) return true;
  if (
    draft.preset === 'custom' &&
    normalizeUrlForCompare(draft.base_url) !== normalizeUrlForCompare(data.base_url)
  ) {
    return true;
  }
  return false;
}

export function canToggleProjectAssistant(
  data: ProjectAiManagerResponse,
  draft: ProjectAiDraft,
): boolean {
  if (data.in_house) return false;
  if (!data.assistant_tested) return false;
  if (data.assistant_reason !== 'off' && data.assistant_reason !== null) return false;
  if (draft.clear_api_key || hasUnsavedConnectionChange(data, draft)) return false;
  return true;
}

export function projectAssistantStateText(
  reason: ProjectAssistantReason,
  unsavedConnection: boolean,
): string {
  if (unsavedConnection) {
    return 'Save the updated connection first before changing Assistant chat.';
  }
  switch (reason) {
    case 'locked':
      return 'Assistant chat is locked on this server.';
    case 'no_key':
      return "Add and save this project's AI key first.";
    case 'wrong_provider':
      return 'Assistant needs an OpenAI-compatible provider.';
    case 'untested_model':
      return 'This model has not passed the Assistant test yet.';
    case 'unavailable':
      return 'Assistant chat is unavailable right now. agy is not ready for chat on this server.';
    case 'off':
      return 'Assistant is ready. Turn it on for this project.';
    case null:
      return 'Assistant is on for this project.';
  }
}

export function buildProjectAiSavePayload(
  data: ProjectAiManagerResponse,
  draft: ProjectAiDraft,
): { ok: true; payload: SaveProjectAiInput } | { ok: false; error: string } {
  if (!data.allowed_sources.includes(draft.source)) {
    return { ok: false, error: 'Choose an allowed AI source for this project.' };
  }

  const payload: SaveProjectAiInput = {
    source: draft.source,
    ai_uid: data.ai_uid,
    revision: data.revision,
  };

  if (draft.source === 'project_key') {
    const info = presetInfo(draft.preset);
    const typedApiKey = cleanKey(draft.api_key);
    if (keyBindingNeedsRepaste(data, draft)) {
      return {
        ok: false,
        error:
          'Paste the API key again when changing the provider, preset or endpoint, or clear the saved key.',
      };
    }
    if (typedApiKey && !draft.model.trim()) {
      return {
        ok: false,
        error: 'Enter a model ID before saving this project’s AI key.',
      };
    }
    if (draft.preset === 'custom' && (typedApiKey || data.has_api_key || draft.model.trim())) {
      if (!draft.base_url.trim()) {
        return { ok: false, error: 'Enter a public HTTPS base URL for this endpoint.' };
      }
    }
    const sendingProjectConfig =
      Boolean(typedApiKey) ||
      draft.clear_api_key ||
      Boolean(draft.model.trim()) ||
      Boolean(data.provider) ||
      Boolean(data.has_api_key);
    if (sendingProjectConfig) {
      payload.provider = info.provider;
      payload.preset = draft.preset;
      if (draft.preset === 'custom') {
        payload.base_url = draft.base_url.trim();
      } else if (info.provider === 'openai_compatible') {
        payload.base_url = info.base_url;
      } else {
        payload.base_url = '';
      }
      payload.model = draft.model.trim();
    }
    if (draft.clear_api_key) {
      payload.clear_api_key = true;
    } else if (typedApiKey) {
      payload.api_key = typedApiKey;
    }
  }

  if (!data.in_house) {
    const typedTavily = cleanKey(draft.tavily_key);
    const typedPlaces = cleanKey(draft.places_key);
    if (draft.clear_tavily_key) payload.clear_tavily_key = true;
    else if (typedTavily) payload.tavily_key = typedTavily;
    if (draft.clear_places_key) payload.clear_places_key = true;
    else if (typedPlaces) payload.places_key = typedPlaces;

    const tokens = validateProjectAssistantTokens(draft.assistant_monthly_tokens);
    if (!tokens.ok) return tokens;
    payload.assistant_monthly_tokens = tokens.value;

    if (canToggleProjectAssistant(data, draft)) {
      payload.assistant_enabled = draft.assistant_enabled;
    } else if (
      draft.clear_api_key ||
      connectionIdentityChanged(data, draft) ||
      !draft.assistant_enabled
    ) {
      payload.assistant_enabled = false;
    }
  }

  if (data.agy_granted) {
    const weekly = validateReservePct(draft.agy_reserve_weekly_pct);
    if (!weekly.ok) return weekly;
    const fiveHour = validateReservePct(draft.agy_reserve_5h_pct);
    if (!fiveHour.ok) return fiveHour;
    payload.agy_reserve_weekly = weekly.fraction;
    payload.flow_kit_codex = draft.flow_kit_codex;
    payload.agy_reserve_5h = fiveHour.fraction;
  }

  return { ok: true, payload };
}

function isRevisionConflict(message: string): boolean {
  return /changed in another session|changed or was replaced|refresh before saving/i.test(message);
}

export interface ProjectAiSettingsViewProps {
  data: ProjectAiManagerResponse | null;
  draft: ProjectAiDraft | null;
  loading?: boolean;
  saving?: boolean;
  disabled?: boolean;
  error?: string;
  stale?: boolean;
  statusMessage?: string;
  testState: ProjectAiTestState;
  copiedUid: boolean;
  onDraftChange?: (patch: Partial<ProjectAiDraft>) => void;
  onPresetChange?: (preset: ProviderPreset) => void;
  onCopyUid?: () => void;
  onTest?: () => void;
  onSubmit?: (event: FormEvent) => void;
  onRefresh?: () => void;
}

const SOURCE_OPTIONS: ReadonlyArray<{
  value: ProjectAiSource;
  title: string;
  detail: string;
}> = [
  {
    value: 'workspace_key',
    title: 'Workspace AI key',
    detail: 'Uses the workspace AI provider and models configured in Settings.',
  },
  {
    value: 'project_key',
    title: 'This project’s own AI key',
    detail: 'Uses an encrypted API key saved only for this project.',
  },
  {
    value: 'agy',
    title: 'agy (owner subscription)',
    detail: 'Runs daily AI work on agy. Codex and Claude can help through the fallback list or a bulk import. Flow kits have a separate Codex switch below.',
  },
];

export type ToggleAssistantMemberResult =
  | { status: 'saved'; data: AssistantMembersResponse }
  | { status: 'conflict'; error: string; data: AssistantMembersResponse | null }
  | { status: 'error'; error: string };

export async function toggleAssistantMember(
  projectId: number,
  current: AssistantMembersResponse,
  memberId: number,
  signal?: AbortSignal,
): Promise<ToggleAssistantMemberResult> {
  const path = `/projects/${projectId}/assistant/members`;
  const account_ids = current.members
    .filter((m) => m.role !== 'admin' && (m.id === memberId ? !m.allowed : m.allowed))
    .map((m) => m.id);
  try {
    const updated = await api<AssistantMembersResponse>(path, {
      method: 'PUT',
      body: json({ account_ids, revision: current.revision }),
      signal,
    });
    return { status: 'saved', data: updated };
  } catch (e) {
    if (signal?.aborted) throw e;
    if (e instanceof ApiError && e.status === 409) {
      const message = e.message || 'Someone else changed this list. Reload and try again.';
      try {
        const reloaded = await api<AssistantMembersResponse>(path, { signal });
        return { status: 'conflict', error: message, data: reloaded };
      } catch (reloadErr) {
        if (signal?.aborted) throw reloadErr;
        return { status: 'conflict', error: message, data: null };
      }
    }
    return { status: 'error', error: (e as Error).message };
  }
}

function AssistantMembers({ projectId, disabled }: { projectId: number; disabled: boolean }) {
  const path = `/projects/${projectId}/assistant/members`;
  const [data, setData] = useState<AssistantMembersResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    api<AssistantMembersResponse>(path, { signal })
      .then((res) => {
        if (!signal.aborted) setData(res);
      })
      .catch((e) => {
        if (!signal.aborted) setError((e as Error).message);
      });
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [path, attempt]);

  async function toggle(id: number) {
    if (!data || saving || disabled) return;
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const { signal } = controller;
    setSaving(true);
    setError('');
    try {
      const result = await toggleAssistantMember(projectId, data, id, signal);
      if (signal.aborted) return;
      if (result.status === 'saved') {
        setData(result.data);
      } else if (result.status === 'conflict') {
        setData(result.data);
        setError(result.error);
      } else {
        // Reload before replacing the list again if the team changed or the response was lost.
        setData(null);
        setError(result.error);
      }
    } catch {
      if (signal.aborted) return;
    } finally {
      if (!signal.aborted) {
        if (pending.current === controller) pending.current = null;
        setSaving(false);
      }
    }
  }

  const members = data?.members ?? null;

  return (
    <fieldset>
      <legend>
        Who can use the Assistant
        <InfoTip id="project.ai_assistant_members" />
      </legend>
      {error && (
        <Alert>
          {error}{' '}
          <TipButton
            type="button"
            className="text-button"
            tip="Reload the project team."
            onClick={() => setAttempt((n) => n + 1)}
          >
            Reload
          </TipButton>
        </Alert>
      )}
      {!members && !error && <Spinner text="Loading team…" />}
      {members && (
        <small className="muted" role="status">
          {saving ? 'Saving access…' : 'Access changes save immediately.'}
        </small>
      )}
      {members?.map((member) => (
        <label className="checkbox-label" key={member.id}>
          <input
            type="checkbox"
            checked={member.allowed}
            disabled={disabled || saving || member.role === 'admin'}
            onChange={() => void toggle(member.id)}
          />
          {member.name} ({roleLabels[member.role]})
        </label>
      ))}
    </fieldset>
  );
}

export function ProjectAiSettingsView({
  data,
  draft,
  loading = false,
  saving = false,
  disabled = false,
  error = '',
  stale = false,
  statusMessage = '',
  testState,
  copiedUid,
  onDraftChange,
  onPresetChange,
  onCopyUid,
  onTest,
  onSubmit,
  onRefresh,
}: ProjectAiSettingsViewProps) {
  const tokensHintId = useId();
  const reserveHintId = useId();
  const openGroup = providerPresets.filter((item) => item.open_models && item.id !== 'custom');
  const otherGroup = providerPresets.filter(
    (item) => !item.open_models && item.id !== 'gemini' && item.id !== 'openai',
  );

  const summaryDisplay = data ? projectAiSourceSummary(data) : null;
  const allowedOptions = data
    ? SOURCE_OPTIONS.filter((opt) => data.allowed_sources.includes(opt.value))
    : [];
  const formDisabled = disabled || saving || testState.state === 'testing';
  const assistantMembers = data && (
    <AssistantMembers key={data.ai_uid} projectId={data.project_id} disabled={formDisabled} />
  );
  const preset = draft?.preset ?? 'openrouter';
  const info = presetInfo(preset);
  const unsavedConnection = data && draft ? hasUnsavedConnectionChange(data, draft) : false;
  const needsRepaste = data && draft ? keyBindingNeedsRepaste(data, draft) : false;
  const assistantAllowed = data && draft ? canToggleProjectAssistant(data, draft) : false;
  const assistantStateKey = data
    ? unsavedConnection
      ? 'locked'
      : data.assistant_reason === null
        ? 'ready'
        : data.assistant_reason
    : 'locked';
  const assistantBadge =
    assistantStateKey === 'ready'
      ? { value: 'ready', label: 'On' }
      : assistantStateKey === 'off'
        ? { value: 'draft', label: 'Off' }
        : { value: 'paused', label: 'Locked' };

  const testDisabled =
    !data ||
    formDisabled ||
    data.source !== 'project_key' ||
    !data.has_api_key ||
    unsavedConnection ||
    data.ai_suspended;
  const testTitle = !data
    ? undefined
    : data.ai_suspended
      ? 'AI is paused on this server.'
      : data.source !== 'project_key' || !data.has_api_key
        ? 'Save a project AI key before testing.'
        : unsavedConnection
          ? 'Save your changes first so Test checks the updated key.'
          : 'Uses AI to test the saved key with its provider.';

  return (
    <form className="project-ai-settings" onSubmit={onSubmit} autoComplete="off" aria-label="AI">
      <fieldset disabled={disabled || saving}>
        <div className="project-ai-header">
          <legend>
            <KeyRound size={17} aria-hidden="true" />
            AI for this project
          </legend>
          {summaryDisplay && <Badge value={summaryDisplay.tone}>{summaryDisplay.label}</Badge>}
        </div>

        <PageHelp id="project:ai" role="admin" compact />

        {error && (
          <div className="project-ai-error">
            <Alert>{error}</Alert>
            {(stale || !data) && onRefresh && (
              <TipButton
                tip="Reload the latest project AI settings."
                type="button"
                className="button secondary small"
                disabled={loading || saving}
                onClick={onRefresh}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Refresh
              </TipButton>
            )}
          </div>
        )}

        {loading || !data || !draft ? (
          loading ? (
            <Spinner text="Loading project AI settings…" />
          ) : null
        ) : (
          <>
            {data.ai_suspended && (
              <Alert>
                AI is currently paused on this server. No AI calls will run until the pause is
                lifted.
              </Alert>
            )}

            {!data.source_allowed && (
              <Alert>
                This project’s previous AI source is no longer allowed by the server. Choose an
                allowed source below and save.
              </Alert>
            )}

            <div className="project-ai-uid-row">
              <div className="project-ai-uid-meta">
                <span className="project-ai-field-label">Project AI ID</span>
                <code className="project-ai-uid">{data.ai_uid}</code>
              </div>
              <ActionWithTip id="project.ai_copy_uid">
                <button
                  type="button"
                  className="button secondary small"
                  onClick={onCopyUid}
                >
                  {copiedUid ? (
                    <>
                      <Check size={14} aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      Copy ID
                    </>
                  )}
                </button>
              </ActionWithTip>
            </div>

            <div className="project-ai-sources" role="radiogroup" aria-label="AI source">
              <span className="project-ai-field-label">AI source</span>
              {allowedOptions.map((opt) => (
                <label
                  key={opt.value}
                  className={
                    'project-ai-source-option' + (draft.source === opt.value ? ' is-selected' : '')
                  }
                >
                  <input
                    type="radio"
                    name="project_ai_source"
                    value={opt.value}
                    checked={draft.source === opt.value}
                    onChange={() => onDraftChange?.({ source: opt.value })}
                  />
                  <span>
                    <strong>{opt.title}</strong>
                    <small>{opt.detail}</small>
                  </span>
                </label>
              ))}
            </div>

            {draft.source === 'project_key' && (
              <div className="project-ai-block">
                <div className="project-ai-provider-row">
                  <label>
                    Provider
                    <select
                      name="project_ai_preset"
                      value={draft.preset}
                      onChange={(e) => onPresetChange?.(e.target.value as ProviderPreset)}
                    >
                      <option value="gemini">Google Gemini</option>
                      <option value="openai">OpenAI</option>
                      <optgroup label="Open models">
                        {openGroup.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Other">
                        {otherGroup.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                        <option value="custom">Other OpenAI-compatible endpoint</option>
                      </optgroup>
                    </select>
                  </label>
                  <label>
                    Model
                    <input
                      name="project_ai_model"
                      value={draft.model}
                      onChange={(e) => onDraftChange?.({ model: e.target.value })}
                      maxLength={120}
                      autoComplete="off"
                      spellCheck={false}
                      {...notACredential}
                      placeholder={info.recommended[0] || 'model-id'}
                    />
                  </label>
                </div>

                {draft.preset === 'custom' ? (
                  <label>
                    API base URL
                    <input
                      type="url"
                      name="project_ai_base_url"
                      value={draft.base_url}
                      onChange={(e) => onDraftChange?.({ base_url: e.target.value })}
                      maxLength={2000}
                      autoComplete="off"
                      {...notACredential}
                      placeholder="https://your-endpoint.example.com/v1"
                    />
                    <small className="muted">
                      Public HTTPS OpenAI-compatible endpoint without query parameters.
                    </small>
                  </label>
                ) : (
                  info.provider === 'openai_compatible' && (
                    <p className="fine-print project-ai-endpoint">
                      Endpoint <code>{info.base_url}</code>
                    </p>
                  )
                )}

                <label>
                  Project API key
                  <input
                    type="password"
                    name="project_ai_api_key"
                    value={draft.api_key}
                    onChange={(e) => onDraftChange?.({ api_key: e.target.value })}
                    maxLength={1000}
                    autoComplete="new-password"
                    spellCheck={false}
                    {...notACredential}
                    placeholder={
                      data.has_api_key
                        ? `Saved ${data.preset ? presetInfo(data.preset).label : ''} key ${data.api_key_preview} · paste a new key to replace it`
                        : 'Paste this project’s API key'
                    }
                  />
                  <small className="muted">
                    Saved keys are encrypted and hidden, and are only used with this provider.
                  </small>
                </label>

                {needsRepaste && (
                  <p className="fine-print project-ai-warning" role="status">
                    Paste the API key again when changing the provider, preset, or endpoint, or
                    clear the saved key.
                  </p>
                )}

                {data.has_api_key && (
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      name="project_ai_clear_api_key"
                      checked={draft.clear_api_key}
                      onChange={(e) => onDraftChange?.({ clear_api_key: e.target.checked })}
                    />
                    Clear the saved project AI key on save
                  </label>
                )}

                <div
                  className={
                    'project-ai-connection' +
                    (testState.state === 'ok'
                      ? ' is-ok'
                      : testState.state === 'error'
                        ? ' is-error'
                        : '')
                  }
                  aria-live="polite"
                >
                  {testState.state === 'testing' ? (
                    <Spinner text="Testing saved project AI key…" />
                  ) : testState.state === 'ok' ? (
                    <>
                      <CheckCircle2 size={16} aria-hidden="true" />
                      <span>
                        Connected to {presetInfo(testState.result.preset).label} ·{' '}
                        {testState.result.model} · {testState.result.latency_ms} ms
                      </span>
                    </>
                  ) : testState.state === 'error' ? (
                    <>
                      <XCircle size={16} aria-hidden="true" />
                      <span>Not connected: {testState.message}</span>
                    </>
                  ) : data.has_api_key && data.source === 'project_key' ? (
                    <>
                      <PlugZap size={16} aria-hidden="true" />
                      <span>
                        {unsavedConnection
                          ? 'Save changes first, then test the saved project key.'
                          : 'Test the saved key with its provider.'}
                      </span>
                    </>
                  ) : (
                    <>
                      <PlugZap size={16} aria-hidden="true" />
                      <span>Save a project AI key to test the connection.</span>
                    </>
                  )}
                </div>
              </div>
            )}

            {!data.in_house && (
              <>
                <div className="project-ai-block">
                  <h3>Search keys for this project</h3>
                  <p className="muted">
                    Client projects use only their own search keys for web discovery, research
                    search, and local business lookups. Saved keys are encrypted and hidden.
                  </p>

                  <label>
                    Tavily API key
                    <input
                      type="password"
                      name="project_tavily_key"
                      value={draft.tavily_key}
                      onChange={(e) => onDraftChange?.({ tavily_key: e.target.value })}
                      maxLength={1000}
                      autoComplete="new-password"
                      spellCheck={false}
                      {...notACredential}
                      placeholder={
                        data.has_tavily_key
                          ? `Saved key ${data.tavily_key_preview} · paste a new key to replace it`
                          : 'Paste this project’s Tavily API key'
                      }
                    />
                  </label>
                  {data.has_tavily_key && (
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        name="project_clear_tavily_key"
                        checked={draft.clear_tavily_key}
                        onChange={(e) => onDraftChange?.({ clear_tavily_key: e.target.checked })}
                      />
                      Clear the saved Tavily key on save
                    </label>
                  )}

                  <label>
                    Google Places API key
                    <input
                      type="password"
                      name="project_places_key"
                      value={draft.places_key}
                      onChange={(e) => onDraftChange?.({ places_key: e.target.value })}
                      maxLength={1000}
                      autoComplete="new-password"
                      spellCheck={false}
                      {...notACredential}
                      placeholder={
                        data.has_places_key
                          ? `Saved key ${data.places_key_preview} · paste a new key to replace it`
                          : 'Paste this project’s Google Places API key'
                      }
                    />
                  </label>
                  {data.has_places_key && (
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        name="project_clear_places_key"
                        checked={draft.clear_places_key}
                        onChange={(e) => onDraftChange?.({ clear_places_key: e.target.checked })}
                      />
                      Clear the saved Google Places key on save
                    </label>
                  )}
                </div>

                <div className="project-ai-block">
                  <div className="project-ai-subhead">
                    <h3>Assistant for this project</h3>
                    <Badge value={assistantBadge.value}>{assistantBadge.label}</Badge>
                  </div>

                  <div
                    className={`project-ai-assistant-status is-${assistantStateKey}`}
                    role="status"
                    aria-live="polite"
                  >
                    {assistantStateKey === 'ready' ? (
                      <CheckCircle2 size={15} aria-hidden="true" />
                    ) : assistantStateKey === 'off' ? (
                      <Info size={15} aria-hidden="true" />
                    ) : (
                      <LockKeyhole size={15} aria-hidden="true" />
                    )}
                    <span>{projectAssistantStateText(data.assistant_reason, unsavedConnection)}</span>
                  </div>

                  <div className="project-ai-switch-row">
                    <label
                      className={
                        'checkbox-label project-ai-switch' +
                        (!assistantAllowed ? ' is-disabled' : '')
                      }
                    >
                      <input
                        type="checkbox"
                        role="switch"
                        name="project_assistant_enabled"
                        checked={assistantAllowed ? draft.assistant_enabled : data.assistant_enabled}
                        disabled={formDisabled || !assistantAllowed}
                        onChange={(e) => onDraftChange?.({ assistant_enabled: e.target.checked })}
                      />
                      <span>Enable Assistant chat for this project</span>
                    </label>
                    <InfoTip id="project.ai_assistant_switch" />
                  </div>
                  {assistantMembers}

                  <label>
                    Monthly Assistant token budget
                    <input
                      type="number"
                      name="project_assistant_monthly_tokens"
                      min={1}
                      max={MAX_ASSISTANT_TOKENS}
                      step={1}
                      value={draft.assistant_monthly_tokens}
                      aria-describedby={tokensHintId}
                      onChange={(e) =>
                        onDraftChange?.({ assistant_monthly_tokens: e.target.value })
                      }
                    />
                    <small id={tokensHintId} className="muted">
                      Used this month: {data.assistant_used_this_month.toLocaleString('en-US')} /{' '}
                      {data.assistant_monthly_tokens.toLocaleString('en-US')} tokens.
                    </small>
                  </label>
                </div>
              </>
            )}

            {data.in_house && assistantMembers}
            <NbaLimitSetting
              key={'nba:' + data.ai_uid}
              projectId={data.project_id}
              disabled={formDisabled}
            />
            {data.agy_granted && (
              <div className="project-ai-block">
                <h3>Flow kits</h3>
                <div className="project-ai-switch-row">
                  <label className="checkbox-label project-ai-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      name="flow_kit_codex"
                      checked={draft.flow_kit_codex}
                      disabled={formDisabled}
                      onChange={(e) => onDraftChange?.({ flow_kit_codex: e.target.checked })}
                    />
                    <span>Use Codex for Flow kits when agy Claude’s weekly allowance runs out</span>
                  </label>
                  <InfoTip id="project.flow_kit_codex" />
                </div>
                <h3>agy quota reserve</h3>
                <p id={reserveHintId} className="muted">
                  Pause agy calls for this project once remaining account quota drops to these
                  shares ({MIN_RESERVE_PCT}%–{MAX_RESERVE_PCT}%). It is kept only when the team, at work
                  from 10 am to 8 pm India time, still works before that quota renews. At other
                  times agy goes down to {MIN_RESERVE_PCT}%, so nothing is lost.
                </p>
                <div className="project-ai-provider-row">
                  <label>
                    Weekly reserve (%)
                    <input
                      type="number"
                      name="agy_reserve_weekly_pct"
                      min={MIN_RESERVE_PCT}
                      max={MAX_RESERVE_PCT}
                      step={1}
                      value={draft.agy_reserve_weekly_pct}
                      aria-describedby={reserveHintId}
                      onChange={(e) => onDraftChange?.({ agy_reserve_weekly_pct: e.target.value })}
                    />
                  </label>
                  <label>
                    5-hour reserve (%)
                    <input
                      type="number"
                      name="agy_reserve_5h_pct"
                      min={MIN_RESERVE_PCT}
                      max={MAX_RESERVE_PCT}
                      step={1}
                      value={draft.agy_reserve_5h_pct}
                      aria-describedby={reserveHintId}
                      onChange={(e) => onDraftChange?.({ agy_reserve_5h_pct: e.target.value })}
                    />
                  </label>
                </div>
              </div>
            )}

            <div className="form-actions project-ai-actions">
              <span className="project-ai-status-msg" role="status">
                {saving ? 'Saving…' : statusMessage}
              </span>
              <div className="project-ai-action-buttons">
                {draft.source === 'project_key' && (
                  <ActionWithTip id="project.ai_test">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={testDisabled}
                      title={testTitle}
                      onClick={onTest}
                    >
                      {testState.state === 'testing' ? (
                        <Spinner text="Testing…" />
                      ) : (
                        <>
                          <Sparkles size={15} aria-hidden="true" />
                          <span>Test connection</span>
                          <span className="project-ai-uses-ai">Uses AI</span>
                        </>
                      )}
                    </button>
                  </ActionWithTip>
                )}
                <ActionWithTip id="project.ai_save">
                  <button
                    type="submit"
                    className="button primary"
                    disabled={formDisabled || needsRepaste}
                  >
                    {saving ? (
                      <Spinner text="Saving…" />
                    ) : (
                      <>
                        <Save size={15} aria-hidden="true" />
                        Save AI settings
                      </>
                    )}
                  </button>
                </ActionWithTip>
              </div>
            </div>
          </>
        )}
      </fieldset>
    </form>
  );
}

/**
 * Manager-only AI settings section embedded inside Project settings.
 */
export function ProjectAiSettings({
  project,
  busy,
  setBusy,
  disabled,
  notify,
  onUpdated,
}: {
  project: Project;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  disabled: boolean;
  notify: (message: string) => void;
  onUpdated: () => void;
}) {
  const [data, setData] = useState<ProjectAiManagerResponse | null>(null);
  const [draft, setDraft] = useState<ProjectAiDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [testState, setTestState] = useState<ProjectAiTestState>({ state: 'idle' });
  const [copiedUid, setCopiedUid] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setStale(false);
    try {
      const fresh = await api<ProjectAiManagerResponse>(`/projects/${project.id}/ai`);
      setData(fresh);
      setDraft(draftFromProjectAi(fresh));
      setTestState({ state: 'idle' });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setStale(false);
    api<ProjectAiManagerResponse>(`/projects/${project.id}/ai`)
      .then((fresh) => {
        if (!active) return;
        setData(fresh);
        setDraft(draftFromProjectAi(fresh));
        setTestState({ state: 'idle' });
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [project.id]);

  function patchDraft(patch: Partial<ProjectAiDraft>) {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      if (patch.api_key && cleanKey(patch.api_key)) next.clear_api_key = false;
      if (patch.clear_api_key) next.api_key = '';
      if (patch.tavily_key && cleanKey(patch.tavily_key)) next.clear_tavily_key = false;
      if (patch.clear_tavily_key) next.tavily_key = '';
      if (patch.places_key && cleanKey(patch.places_key)) next.clear_places_key = false;
      if (patch.clear_places_key) next.places_key = '';
      return next;
    });
    setStatusMessage('');
    setError('');
  }

  function changePreset(preset: ProviderPreset) {
    const info = presetInfo(preset);
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        preset,
        base_url:
          preset === 'custom' ? (data?.preset === 'custom' ? data.base_url : '') : info.base_url,
        model: preset === data?.preset ? data.model : info.recommended[0] || '',
      };
    });
    setStatusMessage('');
    setError('');
  }

  async function copyUid() {
    if (!data?.ai_uid) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(data.ai_uid);
      } else {
        const el = document.createElement('textarea');
        el.value = data.ai_uid;
        el.setAttribute('readonly', '');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        el.remove();
      }
      setCopiedUid(true);
      notify('Project AI ID copied.');
      window.setTimeout(() => setCopiedUid(false), 2500);
    } catch {
      setError('Could not copy the Project AI ID.');
    }
  }

  async function runTest() {
    if (!data || busy || disabled || testState.state === 'testing') return;
    setTestState({ state: 'testing' });
    setError('');
    try {
      const result = await api<ProjectAiTestResponse>(`/projects/${project.id}/ai/test`, {
        method: 'POST',
        body: json({ ai_uid: data.ai_uid, revision: data.revision }),
      });
      setTestState({ state: 'ok', result });
      notify(`Connected to ${presetInfo(result.preset).label} · ${result.model}.`);
    } catch (e) {
      setTestState({ state: 'error', message: (e as Error).message });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!data || !draft || busy || disabled || testState.state === 'testing') return;
    const built = buildProjectAiSavePayload(data, draft);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setBusy(true);
    setError('');
    setStale(false);
    setStatusMessage('');
    try {
      const saved = await api<ProjectAiManagerResponse>(`/projects/${project.id}/ai`, {
        method: 'PUT',
        body: json(built.payload),
      });
      setData(saved);
      setDraft(draftFromProjectAi(saved));
      setTestState({ state: 'idle' });
      setStatusMessage(saved.message || 'Saved');
      notify(saved.message || 'Project AI settings saved.');
      onUpdated();
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      if (isRevisionConflict(msg)) setStale(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ProjectAiSettingsView
      data={data}
      draft={draft}
      loading={loading}
      saving={busy}
      disabled={disabled}
      error={error}
      stale={stale}
      statusMessage={statusMessage}
      testState={testState}
      copiedUid={copiedUid}
      onDraftChange={patchDraft}
      onPresetChange={changePreset}
      onCopyUid={() => void copyUid()}
      onTest={() => void runTest()}
      onSubmit={(e) => void submit(e)}
      onRefresh={() => void load()}
    />
  );
}
