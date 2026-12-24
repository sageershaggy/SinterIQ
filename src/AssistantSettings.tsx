import { TipButton } from './ui/InfoTip';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Info, LockKeyhole, MessageSquare, RefreshCw } from 'lucide-react';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { api, json } from './api';
import { AuditSettings } from './assistant/AuditSettings';
import { ActionWithTip, Alert, Badge, PageHelp, Spinner } from './ui';
import { useViewAs } from './viewAsContext';

export type AssistantReason =
  | 'locked'
  | 'wrong_provider'
  | 'no_key'
  | 'untested_model'
  | 'off'
  | null;

export type AssistantStateKey =
  | 'locked'
  | 'wrong_provider'
  | 'no_key'
  | 'untested_model'
  | 'off'
  | 'ready';

export interface AssistantSettingsResponse {
  enabled: boolean;
  monthly_tokens: number;
  revision: number;
  used_this_month: number;
  reason: AssistantReason;
  provider: string;
  model: string;
  /** The tested live engine for in-house projects on agy: agy, and Codex until agy has passed or as a fallback. */
  engines?: Array<{ engine: 'agy' | 'codex'; model: string }>;
}

export interface AssistantSettingsSaved {
  enabled: boolean;
  monthly_tokens: number;
  revision: number;
}

export interface AssistantSettingsDraft {
  enabled: boolean;
  monthly_tokens: string;
}

export const ASSISTANT_TOKEN_MIN = 10_000;
export const ASSISTANT_TOKEN_MAX = 100_000_000;
export const ASSISTANT_TOKEN_DEFAULT = 5_000_000;

export const ASSISTANT_STATE_TEXT: Record<AssistantStateKey, string> = {
  locked: 'Chat is locked on this server.',
  wrong_provider: 'Chat needs an OpenAI-compatible provider. Choose one under AI provider.',
  no_key: 'Add an AI key first.',
  untested_model: 'This model has not passed the chat test yet, so chat stays locked.',
  off: 'Chat is ready. Turn it on for your team.',
  ready: 'Chat is on.',
};

export function assistantStateKey(reason: AssistantReason): AssistantStateKey {
  return reason === null ? 'ready' : reason;
}

export function assistantStateText(reason: AssistantReason): string {
  return ASSISTANT_STATE_TEXT[assistantStateKey(reason)];
}

export function canToggleAssistantSwitch(reason: AssistantReason): boolean {
  return reason === 'off' || reason === null;
}

export function formatAssistantProvider(provider: string): string {
  if (provider === 'openai_compatible') return 'OpenAI-compatible';
  if (provider === 'gemini') return 'Google Gemini';
  return provider.trim() || 'Not set';
}

export function validateMonthlyTokens(
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `Monthly token limit must be a whole number between ${ASSISTANT_TOKEN_MIN.toLocaleString('en-US')} and ${ASSISTANT_TOKEN_MAX.toLocaleString('en-US')}.`,
    };
  }
  const parsed = Number(trimmed);
  if (
    !Number.isInteger(parsed) ||
    parsed < ASSISTANT_TOKEN_MIN ||
    parsed > ASSISTANT_TOKEN_MAX
  ) {
    return {
      ok: false,
      error: `Monthly token limit must be between ${ASSISTANT_TOKEN_MIN.toLocaleString('en-US')} and ${ASSISTANT_TOKEN_MAX.toLocaleString('en-US')}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function isRevisionConflict(message: string): boolean {
  return /changed in another session|refresh before saving/i.test(message);
}

export function buildAssistantSavePayload(
  data: AssistantSettingsResponse,
  draft: AssistantSettingsDraft,
):
  | { ok: true; payload: { enabled: boolean; monthly_tokens: number; revision: number } }
  | { ok: false; error: string } {
  const tokens = validateMonthlyTokens(draft.monthly_tokens);
  if (!tokens.ok) return tokens;
  return {
    ok: true,
    payload: {
      enabled: canToggleAssistantSwitch(data.reason) ? draft.enabled : data.enabled,
      monthly_tokens: tokens.value,
      revision: data.revision,
    },
  };
}

export function applyProviderRefresh(
  data: AssistantSettingsResponse,
  { provider, model, reason }: AssistantSettingsResponse,
): AssistantSettingsResponse {
  return { ...data, provider, model, reason };
}

export function applyAssistantSave(
  data: AssistantSettingsResponse,
  saved: AssistantSettingsSaved,
): AssistantSettingsResponse {
  const nextReason: AssistantReason = canToggleAssistantSwitch(data.reason)
    ? saved.enabled
      ? null
      : 'off'
    : data.reason;
  return {
    ...data,
    enabled: saved.enabled,
    monthly_tokens: saved.monthly_tokens,
    revision: saved.revision,
    reason: nextReason,
  };
}

export interface AssistantSettingsViewProps {
  data: AssistantSettingsResponse | null;
  draft: AssistantSettingsDraft;
  loading?: boolean;
  saving?: boolean;
  error?: string;
  stale?: boolean;
  readOnly?: boolean;
  readOnlyTip?: string;
  onDraftChange?: (patch: Partial<AssistantSettingsDraft>) => void;
  onSubmit?: (event: FormEvent) => void;
  onRefresh?: () => void;
}

/**
 * Pure presentation of Settings -> "Assistant" (Manager only).
 * Shows lock/readiness state, usage, active provider/model, switch and monthly token limit.
 */
export function AssistantSettingsView({
  data,
  draft,
  loading = false,
  saving = false,
  error = '',
  stale = false,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  onDraftChange,
  onSubmit,
  onRefresh,
}: AssistantSettingsViewProps) {
  const stateKey = data ? assistantStateKey(data.reason) : null;
  const stateText = data ? assistantStateText(data.reason) : '';
  const switchAllowed = data ? canToggleAssistantSwitch(data.reason) : false;
  const formDisabled = readOnly || saving;
  const switchDisabled = formDisabled || !switchAllowed;
  const switchChecked = data ? (switchAllowed ? draft.enabled : data.enabled) : false;

  const badge =
    stateKey === 'ready'
      ? { value: 'ready', label: 'On' }
      : stateKey === 'off'
        ? { value: 'draft', label: 'Off' }
        : stateKey
          ? { value: 'paused', label: 'Locked' }
          : null;

  return (
    <section className="panel assistant-settings" aria-labelledby="assistant-settings-heading">
      <div className="section-title">
        <h2 id="assistant-settings-heading">
          <MessageSquare size={19} aria-hidden="true" />
          Assistant
        </h2>
        {badge && <Badge value={badge.value}>{badge.label}</Badge>}
      </div>

      <p className="muted">
        Control assistant chat for your team and set the monthly token limit.
      </p>
      <PageHelp id="settings:assistant" role="admin" compact />

      {error && (
        <div className="assistant-settings-error">
          <Alert>{error}</Alert>
          {(stale || !data) && onRefresh && (
            <TipButton
              tip="Reload the latest assistant settings."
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

      {loading ? (
        <Spinner text="Loading assistant settings…" />
      ) : (
        data &&
        stateKey && (
          <form
            className="form-stack"
            onSubmit={(e) => {
              if (readOnly) {
                e.preventDefault();
                return;
              }
              onSubmit?.(e);
            }}
          >
            <div
              className={`assistant-settings-status is-${stateKey}`}
              role="status"
              aria-live="polite"
            >
              {stateKey === 'ready' ? (
                <CheckCircle2 size={16} aria-hidden="true" />
              ) : stateKey === 'off' ? (
                <Info size={16} aria-hidden="true" />
              ) : (
                <LockKeyhole size={16} aria-hidden="true" />
              )}
              <span>{stateText}</span>
            </div>

            <div className="assistant-settings-summary" aria-label="Assistant status">
              <div className="assistant-settings-cell">
                <span className="assistant-settings-label">Tokens used this month</span>
                <strong className="assistant-settings-value">
                  {data.used_this_month.toLocaleString('en-US')}
                </strong>
                <small>
                  of {data.monthly_tokens.toLocaleString('en-US')} tokens
                </small>
              </div>
              <div className="assistant-settings-cell">
                <span className="assistant-settings-label">Chat model</span>
                <strong className="assistant-settings-value">
                  {data.model.trim() || 'Not set'}
                </strong>
                <small>
                  {formatAssistantProvider(data.provider)} · Set under Models by task. Must pass
                  the Assistant AI test before chat can be switched on.
                </small>
                {data.engines?.length ? (
                  <small>
                    Projects on agy chat on{' '}
                    {data.engines.map((e) => (e.engine === 'agy' ? 'agy' : 'Codex') + ' (' + e.model + ')').join(', ')}
                    , never on a paid key.
                    {data.engines[0].engine === 'codex' && ' They move to agy once it passes the Assistant AI test.'}
                  </small>
                ) : null}
              </div>
            </div>

            <label
              className={`checkbox-label assistant-settings-switch${switchDisabled ? ' is-disabled' : ''}`}
              htmlFor="assistant-chat-enabled"
              title={readOnly ? readOnlyTip : !switchAllowed ? stateText : undefined}
            >
              <input
                id="assistant-chat-enabled"
                type="checkbox"
                role="switch"
                name="assistant_enabled"
                checked={switchChecked}
                aria-checked={switchChecked}
                disabled={switchDisabled}
                onChange={(e) => {
                  if (!switchAllowed || formDisabled) return;
                  onDraftChange?.({ enabled: e.target.checked });
                }}
              />
              <span>
                <strong>Enable assistant chat</strong>{' '}
                <small>
                  {switchAllowed
                    ? 'When on, team members can ask questions in active projects.'
                    : 'This switch can be changed only when chat is unlocked and tested.'}
                </small>
              </span>
            </label>

            <label htmlFor="assistant-monthly-tokens">
              Monthly token limit
              <input
                id="assistant-monthly-tokens"
                type="number"
                name="monthly_tokens"
                min={ASSISTANT_TOKEN_MIN}
                max={ASSISTANT_TOKEN_MAX}
                step={1}
                required
                disabled={formDisabled}
                value={draft.monthly_tokens}
                aria-describedby="assistant-monthly-tokens-hint"
                onChange={(e) => onDraftChange?.({ monthly_tokens: e.target.value })}
              />
              <small id="assistant-monthly-tokens-hint">
                Chat stops for everyone at this limit and starts again next month. Choose{' '}
                {ASSISTANT_TOKEN_MIN.toLocaleString('en-US')} to{' '}
                {ASSISTANT_TOKEN_MAX.toLocaleString('en-US')} tokens.
              </small>
            </label>

            <div className="form-actions">
              <ActionWithTip id="settings.assistant_save">
                <button
                  type="submit"
                  className="button primary"
                  disabled={formDisabled}
                  title={readOnly ? readOnlyTip : undefined}
                >
                  {saving ? <Spinner text="Saving…" /> : 'Save assistant settings'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        )
      )}
    </section>
  );
}

export function AssistantSettings({
  notify,
  providerSaves,
  taskModelSaves = 0,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  onSaved,
}: {
  notify: (message: string) => void;
  providerSaves: number;
  taskModelSaves?: number;
  readOnly?: boolean;
  readOnlyTip?: string;
  onSaved?: () => void;
}) {
  const { realUser, viewAs } = useViewAs();
  const [data, setData] = useState<AssistantSettingsResponse | null>(null);
  const [draft, setDraft] = useState<AssistantSettingsDraft>({
    enabled: false,
    monthly_tokens: String(ASSISTANT_TOKEN_DEFAULT),
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const mounted = useRef(true);
  const requestSeq = useRef(0);
  const lastConfigSave = useRef(providerSaves + taskModelSaves);

  const load = useCallback(async (providerOnly = false) => {
    const seq = ++requestSeq.current;
    setLoading(true);
    if (!providerOnly) setError('');
    try {
      const res = await api<AssistantSettingsResponse>('/settings/assistant');
      if (!mounted.current || seq !== requestSeq.current) return;
      if (providerOnly) {
        setData((current) => current && applyProviderRefresh(current, res));
        return;
      }
      setData(res);
      setDraft({ enabled: res.enabled, monthly_tokens: String(res.monthly_tokens) });
      setStale(false);
    } catch (e) {
      if (!mounted.current || seq !== requestSeq.current) return;
      setError((e as Error).message);
    } finally {
      if (mounted.current && seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const configSaves = providerSaves + taskModelSaves;
  useEffect(() => {
    if (loading || saving || configSaves === lastConfigSave.current) return;
    lastConfigSave.current = configSaves;
    void load(data !== null);
  }, [configSaves, loading, saving, data, load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (readOnly || saving || !data) return;
    const built = buildAssistantSavePayload(data, draft);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const seq = ++requestSeq.current;
    setSaving(true);
    setError('');
    setStale(false);
    try {
      const saved = await api<AssistantSettingsSaved>('/settings/assistant', {
        method: 'PUT',
        body: json(built.payload),
      });
      if (!mounted.current || seq !== requestSeq.current) return;
      const updated = applyAssistantSave(data, saved);
      setData(updated);
      setDraft({ enabled: updated.enabled, monthly_tokens: String(updated.monthly_tokens) });
      notify('Assistant settings saved.');
      onSaved?.();
      const fresh = await api<AssistantSettingsResponse>('/settings/assistant').catch(() => null);
      if (fresh && mounted.current && seq === requestSeq.current) {
        setData(fresh);
        setDraft({ enabled: fresh.enabled, monthly_tokens: String(fresh.monthly_tokens) });
      }
    } catch (e) {
      if (!mounted.current || seq !== requestSeq.current) return;
      const message = (e as Error).message;
      setError(message);
      if (isRevisionConflict(message)) setStale(true);
    } finally {
      if (mounted.current && seq === requestSeq.current) setSaving(false);
    }
  }

  return (
    <>
      <AssistantSettingsView
        data={data}
        draft={draft}
        loading={loading}
        saving={saving}
        error={error}
        stale={stale}
        readOnly={readOnly}
        readOnlyTip={readOnlyTip}
        onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
        onSubmit={(e) => void save(e)}
        onRefresh={() => void load()}
      />
      {realUser.role === 'admin' && !viewAs && !readOnly && <AuditSettings />}
    </>
  );
}
