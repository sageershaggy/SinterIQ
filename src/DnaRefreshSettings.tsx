import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  DNA_REFRESH_ASSUMPTIONS,
  DNA_REFRESH_BOUNDS,
  DNA_REFRESH_DEFAULTS,
  type DnaRefreshPauseReason,
  type DnaRefreshSettings,
  type DnaRefreshSettingsPatch,
  type DnaRefreshSettingsResponse,
  type DnaRefreshUsage,
} from '../shared/dna-refresh';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, Spinner } from './ui';

export interface DnaRefreshDraft {
  dna_refresh_enabled: boolean;
  dna_weekly_min_score: string;
  dna_monthly_min_score: string;
  dna_weekly_days: string;
  dna_monthly_days: string;
  dna_daily_max: string;
  dna_monthly_token_cap: string;
  dna_window_start: string;
  dna_window_end: string;
}

export function settingsToDraft(settings: DnaRefreshSettings): DnaRefreshDraft {
  return {
    dna_refresh_enabled: Boolean(settings.dna_refresh_enabled),
    dna_weekly_min_score: String(settings.dna_weekly_min_score),
    dna_monthly_min_score: String(settings.dna_monthly_min_score),
    dna_weekly_days: String(settings.dna_weekly_days),
    dna_monthly_days: String(settings.dna_monthly_days),
    dna_daily_max: String(settings.dna_daily_max),
    dna_monthly_token_cap: String(settings.dna_monthly_token_cap),
    dna_window_start: String(settings.dna_window_start),
    dna_window_end: String(settings.dna_window_end),
  };
}

/**
 * Returns the pause banner text when refresh is paused due to a cap or missing AI provider,
 * or null when simply turned off or running normally.
 */
export function dnaRefreshPauseBanner(
  pauseReason: DnaRefreshPauseReason,
): string | null {
  if (pauseReason === 'monthly token cap') {
    return 'Refresh is paused: monthly limit reached. Raise it or wait for the 1st.';
  }
  if (pauseReason === 'daily limit') {
    return 'Refresh is paused: daily limit reached. Raise it or wait for tomorrow (UTC).';
  }
  if (pauseReason === 'no ai provider') {
    return 'Refresh is paused: configure an AI provider in Settings first.';
  }
  return null;
}

function parseBoundInt(
  raw: string,
  label: string,
  bounds: { min: number; max: number },
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `${label} must be a whole number between ${bounds.min.toLocaleString('en-US')} and ${bounds.max.toLocaleString('en-US')}.`,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < bounds.min || parsed > bounds.max) {
    return {
      ok: false,
      error: `${label} must be between ${bounds.min.toLocaleString('en-US')} and ${bounds.max.toLocaleString('en-US')}.`,
    };
  }
  return { ok: true, value: parsed };
}

export function validateDnaRefreshDraft(
  draft: DnaRefreshDraft,
): { ok: true; patch: DnaRefreshSettingsPatch } | { ok: false; error: string } {
  const weeklyScore = parseBoundInt(
    draft.dna_weekly_min_score,
    'Weekly refresh minimum score',
    DNA_REFRESH_BOUNDS.dna_weekly_min_score,
  );
  if (!weeklyScore.ok) return weeklyScore;

  const monthlyScore = parseBoundInt(
    draft.dna_monthly_min_score,
    'Monthly refresh minimum score',
    DNA_REFRESH_BOUNDS.dna_monthly_min_score,
  );
  if (!monthlyScore.ok) return monthlyScore;

  if (weeklyScore.value < monthlyScore.value) {
    return {
      ok: false,
      error: 'Weekly score threshold must be greater than or equal to the monthly score threshold.',
    };
  }

  const weeklyDays = parseBoundInt(
    draft.dna_weekly_days,
    'Weekly interval (days)',
    DNA_REFRESH_BOUNDS.dna_weekly_days,
  );
  if (!weeklyDays.ok) return weeklyDays;

  const monthlyDays = parseBoundInt(
    draft.dna_monthly_days,
    'Monthly interval (days)',
    DNA_REFRESH_BOUNDS.dna_monthly_days,
  );
  if (!monthlyDays.ok) return monthlyDays;

  const dailyMax = parseBoundInt(
    draft.dna_daily_max,
    'Daily refresh limit',
    DNA_REFRESH_BOUNDS.dna_daily_max,
  );
  if (!dailyMax.ok) return dailyMax;

  const monthlyTokenCap = parseBoundInt(
    draft.dna_monthly_token_cap,
    'Spend limit for refreshes (tokens a month)',
    DNA_REFRESH_BOUNDS.dna_monthly_token_cap,
  );
  if (!monthlyTokenCap.ok) return monthlyTokenCap;

  const windowStart = parseBoundInt(
    draft.dna_window_start,
    'Off-peak start hour',
    DNA_REFRESH_BOUNDS.dna_window_start,
  );
  if (!windowStart.ok) return windowStart;

  const windowEnd = parseBoundInt(
    draft.dna_window_end,
    'Off-peak end hour',
    DNA_REFRESH_BOUNDS.dna_window_end,
  );
  if (!windowEnd.ok) return windowEnd;

  return {
    ok: true,
    patch: {
      dna_refresh_enabled: draft.dna_refresh_enabled,
      dna_weekly_min_score: weeklyScore.value,
      dna_monthly_min_score: monthlyScore.value,
      dna_weekly_days: weeklyDays.value,
      dna_monthly_days: monthlyDays.value,
      dna_daily_max: dailyMax.value,
      dna_monthly_token_cap: monthlyTokenCap.value,
      dna_window_start: windowStart.value,
      dna_window_end: windowEnd.value,
    },
  };
}

function formatHour(hour: string): string {
  const n = Number(hour);
  if (!Number.isInteger(n) || n < 0 || n > 23) return hour;
  return String(n).padStart(2, '0') + ':00';
}

export interface DnaRefreshSettingsViewProps {
  draft: DnaRefreshDraft;
  usage: DnaRefreshUsage;
  pauseReason: DnaRefreshPauseReason;
  loading?: boolean;
  saving?: boolean;
  error?: string;
  readOnly?: boolean;
  readOnlyTip?: string;
  onDraftChange?: (patch: Partial<DnaRefreshDraft>) => void;
  onSubmit?: (event: FormEvent) => void;
}

/**
 * Pure presentation of Settings -> "Company refresh" (Manager only).
 * Starts disabled by default (`dna_refresh_enabled: false`) and never schedules automatic
 * requalification — material changes only suggest Requalify to the owner.
 */
export function DnaRefreshSettingsView({
  draft,
  usage,
  pauseReason,
  loading = false,
  saving = false,
  error = '',
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  onDraftChange,
  onSubmit,
}: DnaRefreshSettingsViewProps) {
  const pauseBanner = dnaRefreshPauseBanner(pauseReason);
  const badgeState =
    pauseBanner !== null
      ? { value: 'blocked', label: 'Paused' }
      : draft.dna_refresh_enabled
        ? { value: 'ready', label: 'On' }
        : { value: 'draft', label: 'Off' };

  const disabled = readOnly || saving;

  return (
    <section className="panel dna-refresh-settings" aria-labelledby="dna-refresh-settings-heading">
      <div className="section-title">
        <h2 id="dna-refresh-settings-heading">
          <RefreshCw size={19} aria-hidden="true" />
          Company refresh
        </h2>
        <Badge value={badgeState.value}>{badgeState.label}</Badge>
      </div>

      <p className="muted">
        Re-reads saved company websites during off-peak hours to flag what changed. Material
        changes only suggest requalification to the owner — a person must click to run a new check.
      </p>

      {pauseBanner && (
        <div className="dna-refresh-pause-banner" role="alert">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{pauseBanner}</span>
        </div>
      )}

      {error && <Alert>{error}</Alert>}

      {loading ? (
        <Spinner text="Loading company refresh settings…" />
      ) : (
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
          <div className="dna-refresh-usage" aria-label="Refresh usage">
            <div className="dna-refresh-usage-cell">
              <span className="dna-refresh-usage-label">Monthly token usage</span>
              <strong className="dna-refresh-usage-value">
                {usage.month_tokens.toLocaleString('en-US')} used this month
              </strong>
              <small>
                of {usage.monthly_token_cap.toLocaleString('en-US')} tokens ({usage.utc_month} UTC)
              </small>
            </div>
            <div className="dna-refresh-usage-cell">
              <span className="dna-refresh-usage-label">Today&apos;s refreshes</span>
              <strong className="dna-refresh-usage-value">
                {usage.today_refreshes.toLocaleString('en-US')} of{' '}
                {usage.daily_max.toLocaleString('en-US')}
              </strong>
              <small>{usage.utc_day} UTC</small>
            </div>
          </div>

          <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
            <input
              type="checkbox"
              name="dna_refresh_enabled"
              checked={draft.dna_refresh_enabled}
              disabled={disabled}
              onChange={(e) => onDraftChange?.({ dna_refresh_enabled: e.target.checked })}
            />
            <span>
              <strong>Enable scheduled company refresh</strong>{' '}
              <small>
                Starts off by default. When off, scheduled runs stay paused while manual refreshes
                remain available within the limits below.
              </small>
            </span>
          </label>

          <div className="dna-refresh-grid">
            <label>
              Weekly refresh minimum score
              <input
                type="number"
                name="dna_weekly_min_score"
                min={DNA_REFRESH_BOUNDS.dna_weekly_min_score.min}
                max={DNA_REFRESH_BOUNDS.dna_weekly_min_score.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_weekly_min_score}
                onChange={(e) => onDraftChange?.({ dna_weekly_min_score: e.target.value })}
              />
              <small>Companies scoring this or more refresh on the weekly schedule.</small>
            </label>
            <label>
              Weekly interval (days)
              <input
                type="number"
                name="dna_weekly_days"
                min={DNA_REFRESH_BOUNDS.dna_weekly_days.min}
                max={DNA_REFRESH_BOUNDS.dna_weekly_days.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_weekly_days}
                onChange={(e) => onDraftChange?.({ dna_weekly_days: e.target.value })}
              />
            </label>
          </div>

          <div className="dna-refresh-grid">
            <label>
              Monthly refresh minimum score
              <input
                type="number"
                name="dna_monthly_min_score"
                min={DNA_REFRESH_BOUNDS.dna_monthly_min_score.min}
                max={DNA_REFRESH_BOUNDS.dna_monthly_min_score.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_monthly_min_score}
                onChange={(e) => onDraftChange?.({ dna_monthly_min_score: e.target.value })}
              />
              <small>Companies scoring below this are not refreshed automatically.</small>
            </label>
            <label>
              Monthly interval (days)
              <input
                type="number"
                name="dna_monthly_days"
                min={DNA_REFRESH_BOUNDS.dna_monthly_days.min}
                max={DNA_REFRESH_BOUNDS.dna_monthly_days.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_monthly_days}
                onChange={(e) => onDraftChange?.({ dna_monthly_days: e.target.value })}
              />
            </label>
          </div>

          <div className="dna-refresh-grid">
            <label>
              Daily refresh limit
              <input
                type="number"
                name="dna_daily_max"
                min={DNA_REFRESH_BOUNDS.dna_daily_max.min}
                max={DNA_REFRESH_BOUNDS.dna_daily_max.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_daily_max}
                onChange={(e) => onDraftChange?.({ dna_daily_max: e.target.value })}
              />
              <small>Refreshes started per UTC day across the workspace.</small>
            </label>
            <label>
              Spend limit for refreshes (tokens a month)
              <input
                type="number"
                name="dna_monthly_token_cap"
                min={DNA_REFRESH_BOUNDS.dna_monthly_token_cap.min}
                max={DNA_REFRESH_BOUNDS.dna_monthly_token_cap.max}
                step={1000}
                required
                disabled={disabled}
                value={draft.dna_monthly_token_cap}
                onChange={(e) => onDraftChange?.({ dna_monthly_token_cap: e.target.value })}
              />
              <small>
                {usage.month_tokens.toLocaleString('en-US')} used this month. Set to 0 to pause all
                refreshes.
              </small>
            </label>
          </div>

          <div className="dna-refresh-grid">
            <label>
              Off-peak start hour ({DNA_REFRESH_ASSUMPTIONS.timezone})
              <input
                type="number"
                name="dna_window_start"
                min={DNA_REFRESH_BOUNDS.dna_window_start.min}
                max={DNA_REFRESH_BOUNDS.dna_window_start.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_window_start}
                onChange={(e) => onDraftChange?.({ dna_window_start: e.target.value })}
              />
            </label>
            <label>
              Off-peak end hour ({DNA_REFRESH_ASSUMPTIONS.timezone})
              <input
                type="number"
                name="dna_window_end"
                min={DNA_REFRESH_BOUNDS.dna_window_end.min}
                max={DNA_REFRESH_BOUNDS.dna_window_end.max}
                step={1}
                required
                disabled={disabled}
                value={draft.dna_window_end}
                onChange={(e) => onDraftChange?.({ dna_window_end: e.target.value })}
              />
            </label>
          </div>
          <small className="muted dna-refresh-window-note">
            Off-peak window: {formatHour(draft.dna_window_start)} to{' '}
            {formatHour(draft.dna_window_end)} Dubai time. Set both hours equal to allow any time.
          </small>

          <div className="form-actions">
            <ActionWithTip id="settings.dna_refresh_save">
              <button
                type="submit"
                className="button primary"
                disabled={disabled}
                title={readOnly ? readOnlyTip : undefined}
              >
                {saving ? <Spinner text="Saving…" /> : 'Save refresh settings'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}

const emptyUsage: DnaRefreshUsage = {
  today_refreshes: 0,
  daily_max: DNA_REFRESH_DEFAULTS.dna_daily_max,
  month_tokens: 0,
  monthly_token_cap: DNA_REFRESH_DEFAULTS.dna_monthly_token_cap,
  utc_day: '',
  utc_month: '',
};

export function DnaRefreshSettings({
  notify,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
}: {
  notify: (message: string) => void;
  readOnly?: boolean;
  readOnlyTip?: string;
}) {
  const [draft, setDraft] = useState<DnaRefreshDraft>(() =>
    settingsToDraft({ ...DNA_REFRESH_DEFAULTS }),
  );
  const [usage, setUsage] = useState<DnaRefreshUsage>(emptyUsage);
  const [pauseReason, setPauseReason] = useState<DnaRefreshPauseReason>('disabled');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<DnaRefreshSettingsResponse>('/settings/dna-refresh')
      .then((res) => {
        if (cancelled) return;
        setDraft(settingsToDraft(res.settings));
        setUsage(res.usage);
        setPauseReason(res.pause_reason);
        setError('');
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (readOnly || saving) return;
    const validated = validateDnaRefreshDraft(draft);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const saved = await api<DnaRefreshSettingsResponse>('/settings/dna-refresh', {
        method: 'PUT',
        body: json(validated.patch),
      });
      setDraft(settingsToDraft(saved.settings));
      setUsage(saved.usage);
      setPauseReason(saved.pause_reason);
      notify('Company refresh settings saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DnaRefreshSettingsView
      draft={draft}
      usage={usage}
      pauseReason={pauseReason}
      loading={loading}
      saving={saving}
      error={error}
      readOnly={readOnly}
      readOnlyTip={readOnlyTip}
      onDraftChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
      onSubmit={(e) => void save(e)}
    />
  );
}
