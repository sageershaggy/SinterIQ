import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
  XCircle,
} from 'lucide-react';
import { formatUsd } from '../shared/ai-cost';
import { roleLabels, type Role } from '../shared/roles';
import { api, date, json } from './api';
import { ActionWithTip, Alert, Badge, DataTable, EmptyState, PageHeader, Spinner } from './ui';

export const FEEDBACK_REASONS = [
  'Wrong facts',
  'Not useful',
  'Too long',
  'Unsafe or private',
  'Other',
] as const;

export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
export type FeedbackRating = 'up' | 'down';
export type QualityPeriodDays = 7 | 30 | 90;

export const QUALITY_PERIODS: readonly QualityPeriodDays[] = [7, 30, 90];

export interface FeedbackSaved {
  message_id: number;
  skill: string;
  rating: FeedbackRating;
  reason: FeedbackReason | null;
  created_at: string;
  updated_at: string;
}

export interface AssistantQualitySkillRow {
  skill: string;
  label: string;
  uses: number;
  up: number;
  down: number;
  thumbs_up_rate: number | null;
  top_down_reason: FeedbackReason | null;
  top_down_reason_count: number;
  avg_answer_ms: number | null;
  failures: {
    total: number;
    timeouts: number;
    provider_errors: number;
  };
}

export interface AssistantQualityPersonRow {
  account_id: number;
  name: string;
  role: Role;
  questions: number;
  last_used_at: string;
}

export interface AssistantEvalRunSummary {
  id: number;
  test_version: number;
  ran_at: string;
  passed: number;
  total: number;
  pass_threshold: number;
  ok: boolean;
  provider: string;
  model: string;
}

export interface AssistantQualityResponse {
  period_days: QualityPeriodDays;
  since: string;
  month: string;
  current_test_version: number;
  summary: {
    questions_asked: number;
    people_using: number;
    thumbs_up: number;
    thumbs_down: number;
    feedback_total: number;
    thumbs_up_rate: number | null;
    avg_answer_ms: number | null;
    failures: {
      total: number;
      timeouts: number;
      provider_errors: number;
    };
  };
  cost: {
    month: string;
    assistant_cost_usd: number | null;
    workspace_cost_usd: number | null;
    assistant_input_tokens: number;
    assistant_output_tokens: number;
    assistant_calls: number;
    unpriced_calls: number;
    tokens_used: number;
    tokens_budget: number;
    budget_percent: number;
  };
  by_skill: AssistantQualitySkillRow[];
  by_person: AssistantQualityPersonRow[];
  latest_eval: AssistantEvalRunSummary | null;
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
}

export function formatPercent(value: number): string {
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

export function formatFailures(failures: {
  total: number;
  timeouts: number;
  provider_errors: number;
}): string {
  if (failures.total === 0) return '0';
  const parts: string[] = [];
  if (failures.timeouts > 0) {
    parts.push(`${failures.timeouts} ${failures.timeouts === 1 ? 'timeout' : 'timeouts'}`);
  }
  if (failures.provider_errors > 0) {
    parts.push(
      `${failures.provider_errors} ${failures.provider_errors === 1 ? 'provider error' : 'provider errors'}`,
    );
  }
  return parts.length ? `${failures.total} (${parts.join(', ')})` : String(failures.total);
}

export interface FeedbackButtonsProps {
  projectId: number;
  messageId: number;
  initialRating?: FeedbackRating | null;
  initialReason?: FeedbackReason | null;
  disabled?: boolean;
  onSaved?: (saved: FeedbackSaved) => void;
}

/**
 * Compact thumbs-up / thumbs-down control for an assistant answer card.
 * Authors may rate an answer once and change their rating later.
 */
export function FeedbackButtons({
  projectId,
  messageId,
  initialRating = null,
  initialReason = null,
  disabled = false,
  onSaved,
}: FeedbackButtonsProps) {
  const [rating, setRating] = useState<FeedbackRating | null>(initialRating);
  const [reason, setReason] = useState<FeedbackReason | null>(initialReason);
  const [pickingReason, setPickingReason] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setRating(initialRating);
    setReason(initialReason);
    setPickingReason(false);
    setError('');
  }, [messageId, initialRating, initialReason]);

  async function submit(nextRating: FeedbackRating, nextReason?: FeedbackReason) {
    if (disabled || saving) return;
    setSaving(true);
    setError('');
    try {
      const payload =
        nextRating === 'down'
          ? { rating: 'down' as const, reason: nextReason! }
          : { rating: 'up' as const };
      const saved = await api<FeedbackSaved>(
        `/projects/${projectId}/assistant/messages/${messageId}/feedback`,
        { method: 'POST', body: json(payload) },
      );
      setRating(saved.rating);
      setReason(saved.reason);
      setPickingReason(false);
      onSaved?.(saved);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="assistant-feedback" role="group" aria-label="Rate this answer">
      <div className="assistant-feedback-row">
        <button
          type="button"
          className={`assistant-feedback-btn${rating === 'up' ? ' is-active is-up' : ''}`}
          aria-label="Helpful answer"
          aria-pressed={rating === 'up'}
          disabled={disabled || saving}
          onClick={() => void submit('up')}
        >
          <ThumbsUp size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`assistant-feedback-btn${rating === 'down' || pickingReason ? ' is-active is-down' : ''}`}
          aria-label="Not helpful"
          aria-pressed={rating === 'down' || pickingReason}
          disabled={disabled || saving}
          onClick={() => {
            setError('');
            setPickingReason((open) => !open);
          }}
        >
          <ThumbsDown size={13} aria-hidden="true" />
        </button>
        {rating === 'up' && !pickingReason && (
          <span className="assistant-feedback-status">Marked helpful</span>
        )}
        {rating === 'down' && reason && !pickingReason && (
          <span className="assistant-feedback-status">Marked not helpful: {reason}</span>
        )}
      </div>
      {pickingReason && (
        <div
          className="assistant-feedback-reasons"
          role="group"
          aria-label="Why was this answer not helpful?"
        >
          <span className="assistant-feedback-prompt">What went wrong?</span>
          <div className="assistant-feedback-chips">
            {FEEDBACK_REASONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`assistant-feedback-chip${rating === 'down' && reason === option ? ' is-selected' : ''}`}
                disabled={disabled || saving}
                onClick={() => void submit('down', option)}
              >
                {option}
              </button>
            ))}
            <button
              type="button"
              className="assistant-feedback-cancel"
              disabled={saving}
              onClick={() => setPickingReason(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="assistant-feedback-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export interface AssistantQualityViewProps {
  data: AssistantQualityResponse | null;
  period: QualityPeriodDays;
  loading?: boolean;
  error?: string;
  onPeriodChange?: (days: QualityPeriodDays) => void;
  onRefresh?: () => void;
}

/**
 * Pure presentation of Settings -> "Assistant quality" (Manager only).
 * Displays aggregate usage, ratings, monthly cost vs budget, per-skill table,
 * usage-only person counts, and latest evaluation run without exposing message text.
 */
export function AssistantQualityView({
  data,
  period,
  loading = false,
  error = '',
  onPeriodChange,
  onRefresh,
}: AssistantQualityViewProps) {
  const budgetPct = data ? Math.min(100, Math.max(0, data.cost.budget_percent)) : 0;
  const budgetTone =
    data && data.cost.budget_percent >= 100
      ? 'is-bad'
      : data && data.cost.budget_percent >= 80
        ? 'is-warn'
        : 'is-ok';

  const costHeadline = (() => {
    if (!data) return '—';
    if (data.cost.assistant_cost_usd !== null) return formatUsd(data.cost.assistant_cost_usd);
    if (data.cost.assistant_calls > 0) return 'Not priced';
    return 'No priced calls';
  })();

  const evalBadge = !data?.latest_eval
    ? { value: 'draft', label: 'Not run' }
    : data.latest_eval.ok
      ? { value: 'ready', label: 'Passed' }
      : { value: 'blocked', label: 'Failed' };

  return (
    <section
      id="settings-assistant-quality"
      className="panel assistant-quality"
      aria-label="Assistant quality"
    >
      <PageHeader
        icon={<BarChart3 size={18} aria-hidden="true" />}
        object="Settings · Assistant"
        title="Assistant quality"
        helpId="settings:assistant-quality"
        helpRole="admin"
        meta={
          <span>
            Last {period} days · Aggregate usage and ratings only. Conversations stay private.
          </span>
        }
        actions={
          <>
            <div className="aq-period-group" role="group" aria-label="Time period">
              {QUALITY_PERIODS.map((days) => (
                <button
                  key={days}
                  type="button"
                  data-readonly-allow="1"
                  className={`button small ${period === days ? 'primary' : 'secondary'}`}
                  aria-pressed={period === days}
                  disabled={loading}
                  onClick={() => onPeriodChange?.(days)}
                >
                  {days} days
                </button>
              ))}
            </div>
            {onRefresh && (
              <ActionWithTip id="settings.assistant_quality_refresh">
                <button
                  type="button"
                  data-readonly-allow="1"
                  className="button secondary small"
                  disabled={loading}
                  onClick={onRefresh}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Refresh
                </button>
              </ActionWithTip>
            )}
          </>
        }
      />

      {error && (
        <div className="aq-error">
          <Alert>{error}</Alert>
        </div>
      )}

      {loading && !data ? (
        <Spinner text="Loading assistant quality…" />
      ) : (
        data && (
          <div className="aq-body">
            <div className="aq-kpis" aria-label="Assistant summary">
              <div className="aq-kpi">
                <span className="aq-kpi-label">Questions asked</span>
                <strong className="aq-kpi-value">
                  {data.summary.questions_asked.toLocaleString('en-US')}
                </strong>
                <small className="aq-kpi-meta">
                  {data.summary.avg_answer_ms !== null
                    ? `Avg answer ${formatDurationMs(data.summary.avg_answer_ms)}`
                    : `In the last ${data.period_days} days`}
                </small>
              </div>

              <div className="aq-kpi">
                <span className="aq-kpi-label">People using it</span>
                <strong className="aq-kpi-value">
                  {data.summary.people_using.toLocaleString('en-US')}
                </strong>
                <small className="aq-kpi-meta">
                  Active team members in the last {data.period_days} days
                </small>
              </div>

              <div className="aq-kpi">
                <span className="aq-kpi-label">Thumbs up rate</span>
                <strong className="aq-kpi-value">
                  {data.summary.thumbs_up_rate !== null
                    ? formatPercent(data.summary.thumbs_up_rate)
                    : 'No ratings yet'}
                </strong>
                <small className="aq-kpi-meta">
                  {data.summary.feedback_total > 0
                    ? `${data.summary.thumbs_up} up · ${data.summary.thumbs_down} down`
                    : 'Ratings appear once team members rate answers'}
                </small>
              </div>

              <div className="aq-kpi">
                <span className="aq-kpi-label">AI cost this month ({data.cost.month})</span>
                <strong className="aq-kpi-value">{costHeadline}</strong>
                <div className="aq-budget-bar" aria-hidden="true">
                  <span
                    className={`aq-budget-fill ${budgetTone}`}
                    style={{ width: `${budgetPct}%` }}
                  />
                </div>
                <small className="aq-kpi-meta">
                  {data.cost.tokens_used.toLocaleString('en-US')} /{' '}
                  {data.cost.tokens_budget.toLocaleString('en-US')} tokens (
                  {formatPercent(data.cost.budget_percent)})
                </small>
                {data.cost.workspace_cost_usd !== null && (
                  <small className="aq-kpi-meta">
                    All workspace AI: {formatUsd(data.cost.workspace_cost_usd)}
                  </small>
                )}
                {data.cost.unpriced_calls > 0 && (
                  <small className="aq-kpi-meta">
                    {data.cost.unpriced_calls}{' '}
                    {data.cost.unpriced_calls === 1 ? 'call lacks' : 'calls lack'} a model price
                  </small>
                )}
              </div>
            </div>

            <div className="aq-section">
              <div className="aq-section-head">
                <h2>By skill</h2>
                {data.summary.failures.total > 0 && (
                  <span className="aq-section-note">
                    Recorded failures: {formatFailures(data.summary.failures)}
                  </span>
                )}
              </div>

              {data.by_skill.length === 0 ? (
                <EmptyState title="No assistant questions yet">
                  Once team members ask questions in the last {data.period_days} days, results by
                  skill will appear here.
                </EmptyState>
              ) : (
                <DataTable
                  label="Assistant quality by skill"
                  head={
                    <>
                      <th>Skill</th>
                      <th className="aq-num">Uses</th>
                      <th className="aq-num">Up</th>
                      <th className="aq-num">Down</th>
                      <th>Top down reason</th>
                      <th className="aq-num">Avg answer time</th>
                      <th>Failures</th>
                    </>
                  }
                >
                  {data.by_skill.map((row) => (
                    <tr key={row.skill}>
                      <td data-label="Skill">
                        <strong>{row.label}</strong>
                      </td>
                      <td data-label="Uses" className="aq-num">
                        {row.uses.toLocaleString('en-US')}
                      </td>
                      <td data-label="Up" className="aq-num">
                        {row.up.toLocaleString('en-US')}
                      </td>
                      <td data-label="Down" className="aq-num">
                        {row.down.toLocaleString('en-US')}
                      </td>
                      <td data-label="Top down reason">
                        {row.top_down_reason ? (
                          <span>
                            {row.top_down_reason}
                            <small className="aq-cell-sub"> ({row.top_down_reason_count})</small>
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td data-label="Avg answer time" className="aq-num">
                        {formatDurationMs(row.avg_answer_ms)}
                      </td>
                      <td data-label="Failures">
                        {row.failures.total > 0 ? (
                          <span className="aq-fail-text">{formatFailures(row.failures)}</span>
                        ) : (
                          <span className="muted">0</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </DataTable>
              )}
            </div>

            <div className="aq-lower-grid">
              <div className="aq-section">
                <div className="aq-section-head">
                  <h2>Usage by person</h2>
                  <span className="aq-section-note">
                    Question counts only. Ratings and conversations stay private.
                  </span>
                </div>

                {data.by_person.length === 0 ? (
                  <EmptyState title="No usage recorded yet">
                    No one has asked the assistant a question in the last {data.period_days} days.
                  </EmptyState>
                ) : (
                  <DataTable
                    label="Assistant usage by person"
                    head={
                      <>
                        <th>Person</th>
                        <th>Role</th>
                        <th className="aq-num">Questions</th>
                        <th>Last used</th>
                      </>
                    }
                  >
                    {data.by_person.map((person) => (
                      <tr key={person.account_id}>
                        <td data-label="Person">
                          <strong>{person.name}</strong>
                        </td>
                        <td data-label="Role">{roleLabels[person.role]}</td>
                        <td data-label="Questions" className="aq-num">
                          {person.questions.toLocaleString('en-US')}
                        </td>
                        <td data-label="Last used">{date(person.last_used_at)}</td>
                      </tr>
                    ))}
                  </DataTable>
                )}
              </div>

              <div className="aq-section aq-eval-card">
                <div className="aq-section-head">
                  <h2>Latest evaluation</h2>
                  <Badge value={evalBadge.value}>{evalBadge.label}</Badge>
                </div>

                {!data.latest_eval ? (
                  <EmptyState title="No evaluation run yet">
                    Run the assistant evaluation script to record test results before switching chat
                    on for a new model.
                  </EmptyState>
                ) : (
                  <div className="aq-eval-details">
                    <div className="aq-eval-status">
                      {data.latest_eval.ok ? (
                        <CheckCircle2 size={16} aria-hidden="true" className="aq-icon-ok" />
                      ) : (
                        <XCircle size={16} aria-hidden="true" className="aq-icon-bad" />
                      )}
                      <span>
                        {data.latest_eval.ok
                          ? 'Passed all required checks.'
                          : 'Did not pass the required checks.'}
                      </span>
                    </div>
                    <dl className="aq-eval-grid">
                      <div>
                        <dt>Test version</dt>
                        <dd>v{data.latest_eval.test_version}</dd>
                      </div>
                      <div>
                        <dt>Date</dt>
                        <dd>{date(data.latest_eval.ran_at)}</dd>
                      </div>
                      <div>
                        <dt>Passed / total</dt>
                        <dd>
                          {data.latest_eval.passed} / {data.latest_eval.total}
                        </dd>
                      </div>
                      <div>
                        <dt>Pass threshold</dt>
                        <dd>
                          {data.latest_eval.pass_threshold} / {data.latest_eval.total}
                        </dd>
                      </div>
                      <div>
                        <dt>Model</dt>
                        <dd>{data.latest_eval.model || 'Not recorded'}</dd>
                      </div>
                    </dl>
                    {data.latest_eval.test_version < data.current_test_version && (
                      <p className="aq-eval-outdated">
                        Current test version is v{data.current_test_version}. Run the evaluation
                        script again before unlocking chat for this version.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )
      )}
    </section>
  );
}

export function AssistantQuality() {
  const [period, setPeriod] = useState<QualityPeriodDays>(30);
  const [rawData, setData] = useState<AssistantQualityResponse | null>(null);
  const [loadedPeriod, setLoadedPeriod] = useState<QualityPeriodDays | null>(null);
  const data = loadedPeriod === period ? rawData : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const seq = useRef(0);

  const load = useCallback(async (days: QualityPeriodDays) => {
    const id = ++seq.current;
    setLoading(true);
    setError('');
    try {
      const res = await api<AssistantQualityResponse>(`/settings/assistant/quality?days=${days}`);
      if (mounted.current && id === seq.current) {
        setData(res);
        setLoadedPeriod(days);
      }
    } catch (e) {
      if (mounted.current && id === seq.current) setError((e as Error).message);
    } finally {
      if (mounted.current && id === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load(period);
    return () => {
      mounted.current = false;
    };
  }, [period, load]);

  return (
    <AssistantQualityView
      data={data}
      period={period}
      loading={loading}
      error={error}
      onPeriodChange={setPeriod}
      onRefresh={() => void load(period)}
    />
  );
}
