import { useEffect, useState } from 'react';
import { ArrowUpRight, RefreshCw, Sparkles } from 'lucide-react';
import type { DnaFact } from '../shared/dna';
import {
  DNA_REFRESH_ASSUMPTIONS,
  DNA_REFRESH_DEFAULTS,
  type CompanyChangeItem,
  type LeadDnaChangesResponse,
} from '../shared/dna-refresh';
import type { Lead, User } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { api, json, safeHref } from './api';
import { formatDnaDate } from './CompanyDna';
import { ActionWithTip, Alert, ListLoadError, Spinner } from './ui';

const HOUR_MS = 3_600_000;
export const MAX_PROFILE_CHANGE_NOTES = 4;
export const REFRESH_STARTED_TOAST = 'Refresh started. We will tell you if something changed.';

const CATEGORY_LABELS: Record<string, string> = {
  home: 'Website',
  about: 'About',
  services: 'Services',
  products: 'Products',
  news: 'News',
  careers: 'Careers',
  cases: 'Case studies',
  industries: 'Industries',
  contact: 'Contact',
};

const KNOWN_BLOCK_MESSAGES = new Set([
  'Daily refresh limit reached.',
  'Monthly refresh token limit reached.',
  'Refreshed less than 6 hours ago.',
  'A refresh is already running for this company.',
  'Configure an AI provider in Settings first.',
  'This company has no website to refresh.',
]);

/** Only Managers and BDAs may trigger a manual website refresh. Sales never can. */
export function canManualRefresh(user: Pick<User, 'role'>): boolean {
  return user.role === 'admin' || user.role === 'researcher';
}

/**
 * Owner decision (13 Dec 2026): a material change only suggests requalification to the
 * company's owner (owning BDA) or a Manager. Sales and non-owning BDAs cannot run checks.
 */
export function canRequalifyForMaterialChange(
  user: Pick<User, 'id' | 'role'>,
  lead: Pick<Lead, 'assigned_to' | 'archived_at'>,
): boolean {
  if (lead.archived_at) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'researcher') {
    return lead.assigned_to !== null && lead.assigned_to === user.id;
  }
  return false;
}

function formatLinkLabel(safeUrl: string): string {
  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    const full = host + path;
    return full.length > 60 ? full.slice(0, 57) + '…' : full;
  } catch {
    return safeUrl;
  }
}

/** Human-readable source label for a company_changes row. */
export function changeSourceLabel(
  item: Pick<CompanyChangeItem, 'source_url' | 'category' | 'kind'>,
): string {
  if (item.kind === 'SCORE') return 'Qualification';
  if (item.kind === 'REDESIGN') return 'Website';
  const cat = item.category.trim().toLowerCase();
  if (cat && CATEGORY_LABELS[cat]) return CATEGORY_LABELS[cat];
  const safe = item.source_url ? safeHref(item.source_url) : undefined;
  if (safe) return formatLinkLabel(safe);
  return 'Website';
}

/**
 * Formats the schedule footnote under the Profile "What changed" card:
 * - "Refreshes weekly while the score is 80 or more. Next on 16 Dec"
 * - "Refreshes monthly while the score is 50 to 79. Next on 16 Dec"
 * - "Not refreshed: score below 50"
 */
export function formatRefreshFootnote(params: {
  band: LeadDnaChangesResponse['band'];
  nextDueAt: string | null;
  score: number | null;
  hasWebsite: boolean;
  archived?: boolean;
  weeklyMinScore?: number;
  monthlyMinScore?: number;
}): string {
  const weeklyMin = params.weeklyMinScore ?? DNA_REFRESH_DEFAULTS.dna_weekly_min_score;
  const monthlyMin = params.monthlyMinScore ?? DNA_REFRESH_DEFAULTS.dna_monthly_min_score;

  if (params.archived) {
    return 'Not refreshed: archived company.';
  }
  if (params.band === 'WEEKLY') {
    const base = `Refreshes weekly while the score is ${weeklyMin} or more.`;
    if (params.nextDueAt) {
      const next = formatDnaDate(params.nextDueAt);
      return next ? `${base} Next on ${next}` : base;
    }
    return params.hasWebsite ? base : `${base} Add a website to enable refresh.`;
  }
  if (params.band === 'MONTHLY') {
    const upper = Math.max(monthlyMin, weeklyMin - 1);
    const base = `Refreshes monthly while the score is ${monthlyMin} to ${upper}.`;
    if (params.nextDueAt) {
      const next = formatDnaDate(params.nextDueAt);
      return next ? `${base} Next on ${next}` : base;
    }
    return params.hasWebsite ? base : `${base} Add a website to enable refresh.`;
  }
  if (params.score !== null && params.score < monthlyMin) {
    return `Not refreshed: score below ${monthlyMin}`;
  }
  return `Not refreshed until scored ${monthlyMin} or more.`;
}

/**
 * Returns the reason "Refresh now" is disabled, or null when the button can be clicked.
 */
export function manualRefreshDisabledReason(params: {
  readOnly: boolean;
  readOnlyTip?: string;
  hasWebsite: boolean;
  archived: boolean;
  lastRefreshedAt: string | null;
  nowMs?: number;
  capOrServerReason?: string;
  started?: boolean;
}): string | null {
  if (params.readOnly) {
    return params.readOnlyTip || VIEW_AS_READ_ONLY_TIP;
  }
  if (params.archived) {
    return 'Archived companies cannot be refreshed.';
  }
  if (!params.hasWebsite) {
    return 'This company has no website to refresh.';
  }
  if (params.started) {
    return 'A refresh is already running for this company.';
  }
  if (params.capOrServerReason) {
    return params.capOrServerReason;
  }
  if (params.lastRefreshedAt) {
    const lastMs = Date.parse(params.lastRefreshedAt);
    const nowMs = params.nowMs ?? Date.now();
    const cooldownMs = DNA_REFRESH_ASSUMPTIONS.manualCooldownHours * HOUR_MS;
    if (!Number.isNaN(lastMs) && nowMs >= lastMs && nowMs - lastMs < cooldownMs) {
      return `Refreshed less than ${DNA_REFRESH_ASSUMPTIONS.manualCooldownHours} hours ago.`;
    }
  }
  return null;
}

function isValidFallbackFact(fact: DnaFact): boolean {
  return Boolean(
    fact.text?.trim() &&
      fact.source_label?.trim() &&
      fact.date?.trim() &&
      !Number.isNaN(Date.parse(fact.date)),
  );
}

export interface CompanyWhatChangedViewProps {
  data: LeadDnaChangesResponse;
  lead: Pick<Lead, 'id' | 'name' | 'website' | 'score' | 'assigned_to' | 'archived_at'>;
  user: Pick<User, 'id' | 'role'>;
  ready: boolean;
  readOnly?: boolean;
  readOnlyTip?: string;
  refreshing?: boolean;
  started?: boolean;
  qualifying?: boolean;
  error?: string;
  loadError?: string;
  onRetryLoad?: () => void;
  capOrServerReason?: string;
  fallbackFacts?: DnaFact[];
  nowMs?: number;
  weeklyMinScore?: number;
  monthlyMinScore?: number;
  onRefresh?: () => void;
  onRequalify?: () => void;
}

/**
 * Pure presentation of the Profile "What changed" card:
 * - Shows up to 4 newest website change notes with "source · date" and quote on hover/focus/click.
 * - Shows the refresh cadence footnote ("Refreshes weekly…" / "monthly…" / "Not refreshed…").
 * - Shows "Refresh now" for BDA and Manager (hidden for Sales, disabled with reason on cap/cooldown/View as).
 * - When a material change happened after the latest qualification, suggests "Requalify" ONLY to
 *   the company owner or Manager; never runs automatically and preserves existing qualification.
 */
export function CompanyWhatChangedView({
  data,
  lead,
  user,
  ready,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  refreshing = false,
  started = false,
  qualifying = false,
  error = '',
  loadError = '',
  onRetryLoad,
  capOrServerReason = '',
  fallbackFacts = [],
  nowMs,
  weeklyMinScore,
  monthlyMinScore,
  onRefresh,
  onRequalify,
}: CompanyWhatChangedViewProps) {
  const showRefresh = canManualRefresh(user);
  const showRequalify = data.requalify_suggested && canRequalifyForMaterialChange(user, lead);
  const hasWebsite = Boolean(lead.website?.trim());
  const archived = Boolean(lead.archived_at);

  const refreshReason = manualRefreshDisabledReason({
    readOnly,
    readOnlyTip,
    hasWebsite,
    archived,
    lastRefreshedAt: data.last_refreshed_at,
    nowMs,
    capOrServerReason,
    started,
  });

  const requalifyDisabledReason = readOnly
    ? readOnlyTip
    : !ready
      ? 'Publish the current project training before qualifying leads.'
      : undefined;

  const visibleChanges = data.changes.slice(0, MAX_PROFILE_CHANGE_NOTES);
  const validFallbacks =
    visibleChanges.length === 0
      ? fallbackFacts.filter(isValidFallbackFact).slice(0, MAX_PROFILE_CHANGE_NOTES)
      : [];

  const footnote = formatRefreshFootnote({
    band: data.band,
    nextDueAt: data.next_due_at,
    score: lead.score,
    hasWebsite,
    archived,
    weeklyMinScore,
    monthlyMinScore,
  });

  return (
    <article
      className="company-profile-dna-card what-changed-card"
      data-dna-section="what_changed"
      aria-label="What changed"
    >
      <header className="company-profile-dna-head what-changed-head">
        <h3>What changed</h3>
        {showRefresh && (
          <ActionWithTip id="company.refresh_now">
            <button
              type="button"
              className="button secondary small what-changed-refresh-btn"
              disabled={Boolean(refreshReason) || refreshing}
              title={refreshReason ?? undefined}
              onClick={() => {
                if (readOnly || refreshReason || refreshing) return;
                onRefresh?.();
              }}
            >
              {refreshing ? (
                <Spinner text="Starting…" />
              ) : (
                <>
                  <RefreshCw size={13} aria-hidden="true" />
                  Refresh now
                </>
              )}
            </button>
          </ActionWithTip>
        )}
      </header>

      {loadError && (
        <ListLoadError what="changes" error={loadError} onRetry={onRetryLoad} />
      )}
      {error && <Alert>{error}</Alert>}

      {showRequalify && (
        <div className="what-changed-requalify" role="status">
          <div className="what-changed-requalify-copy">
            <strong>
              <Sparkles size={14} aria-hidden="true" />
              Material change detected
            </strong>
            <span>
              {lead.score !== null
                ? `Their website changed meaningfully. Current score (${lead.score}) stays as-is until you choose to requalify.`
                : 'Their website changed meaningfully. Your current qualification stays as-is until you choose to requalify.'}
            </span>
          </div>
          <ActionWithTip id="company.requalify_change">
            <button
              type="button"
              className="button primary small"
              disabled={readOnly || qualifying || !ready || !onRequalify}
              title={requalifyDisabledReason}
              onClick={() => {
                if (readOnly || qualifying || !ready) return;
                onRequalify?.();
              }}
            >
              {qualifying ? <Spinner text="Requalifying…" /> : 'Requalify'}
            </button>
          </ActionWithTip>
        </div>
      )}

      {visibleChanges.length > 0 ? (
        <ul className="company-profile-fact-list">
          {visibleChanges.map((item) => {
            const source = changeSourceLabel(item);
            const when = formatDnaDate(item.detected_at);
            const chipLabel = when ? `${source} · ${when}` : source;
            const href = item.source_url ? safeHref(item.source_url) : undefined;
            const hasQuote = Boolean(item.quote?.trim());
            return (
              <li key={item.id} className="company-profile-fact what-changed-item">
                <p className="company-profile-fact-text">{item.text}</p>
                {hasQuote || href ? (
                  <div className="what-changed-source-wrap">
                    <details className="company-profile-evidence what-changed-evidence">
                      <summary
                        className="evidence-btn"
                        data-readonly-allow="1"
                        title={hasQuote ? item.quote : undefined}
                      >
                        <span>{chipLabel}</span>
                      </summary>
                      <div className="company-profile-evidence-body">
                        {hasQuote && (
                          <blockquote className="company-profile-evidence-quote">
                            {item.quote}
                          </blockquote>
                        )}
                        <span className="company-profile-evidence-meta">{chipLabel}</span>
                        {href && (
                          <a
                            className="company-profile-evidence-link"
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {formatLinkLabel(href)}
                            <ArrowUpRight size={12} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </details>
                    {hasQuote && (
                      <div className="what-changed-quote-popover" role="tooltip">
                        <blockquote className="what-changed-quote-text">{item.quote}</blockquote>
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="company-profile-evidence-meta">{chipLabel}</span>
                )}
              </li>
            );
          })}
        </ul>
      ) : validFallbacks.length > 0 ? (
        <ul className="company-profile-fact-list">
          {validFallbacks.map((fact, idx) => {
            const when = formatDnaDate(fact.date);
            const chipLabel = when ? `${fact.source_label} · ${when}` : fact.source_label;
            const href = fact.source_url ? safeHref(fact.source_url) : undefined;
            return (
              <li key={idx} className="company-profile-fact">
                <p className="company-profile-fact-text">{fact.text}</p>
                <details className="company-profile-evidence">
                  <summary
                    className="evidence-btn"
                    data-readonly-allow="1"
                    title={fact.quote || undefined}
                  >
                    <span>{chipLabel}</span>
                  </summary>
                  <div className="company-profile-evidence-body">
                    {fact.quote && (
                      <blockquote className="company-profile-evidence-quote">
                        {fact.quote}
                      </blockquote>
                    )}
                    <span className="company-profile-evidence-meta">{chipLabel}</span>
                    {href && (
                      <a
                        className="company-profile-evidence-link"
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {formatLinkLabel(href)}
                        <ArrowUpRight size={12} aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      ) : loadError ? null : (
        <p className="muted company-profile-empty">No recent changes recorded.</p>
      )}

      <footer className="what-changed-footnote">
        <span>{footnote}</span>
        {showRefresh && refreshReason && !readOnly && (
          <span className="what-changed-disabled-reason">{refreshReason}</span>
        )}
      </footer>
    </article>
  );
}

export function CompanyWhatChanged({
  base,
  lead,
  user,
  ready,
  readOnly,
  readOnlyTip,
  refreshKey,
  qualifying,
  fallbackFacts,
  onRequalify,
  notify,
}: {
  base: string;
  lead: Lead;
  user: User;
  ready: boolean;
  readOnly: boolean;
  readOnlyTip: string;
  refreshKey: number;
  qualifying: boolean;
  fallbackFacts?: DnaFact[];
  onRequalify?: () => void;
  notify: (text: string) => void;
}) {
  const [rawData, setData] = useState<LeadDnaChangesResponse | null>(null);
  const [loadedBase, setLoadedBase] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [started, setStarted] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [error, setError] = useState('');
  const [serverBlockReason, setServerBlockReason] = useState('');
  const data = loadedBase === base ? rawData : null;

  useEffect(() => {
    setStarted(false);
    setServerBlockReason('');
    setError('');
  }, [base, lead.revision, lead.website, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api<LeadDnaChangesResponse>(base + '/dna/changes')
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoadedBase(base);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setLoadError((e as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [base, lead.revision, lead.updated_at, lead.latest_run_id, refreshKey, retryKey]);

  async function handleRefresh() {
    if (readOnly || !canManualRefresh(user) || refreshing) return;
    setRefreshing(true);
    setError('');
    try {
      await api<{ run_id: number }>(base + '/dna/refresh', {
        method: 'POST',
        body: json({}),
      });
      setStarted(true);
      setServerBlockReason('');
      notify(REFRESH_STARTED_TOAST);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      if (KNOWN_BLOCK_MESSAGES.has(msg)) {
        setServerBlockReason(msg);
      }
    } finally {
      setRefreshing(false);
    }
  }

  if (loading && !data) {
    return (
      <article
        className="company-profile-dna-card what-changed-card"
        data-dna-section="what_changed"
        aria-label="What changed"
      >
        <header className="company-profile-dna-head">
          <h3>What changed</h3>
        </header>
        <Spinner text="Loading changes…" />
      </article>
    );
  }

  if (!data && loadError) {
    return (
      <article
        className="company-profile-dna-card what-changed-card"
        data-dna-section="what_changed"
        aria-label="What changed"
      >
        <header className="company-profile-dna-head">
          <h3>What changed</h3>
        </header>
        <ListLoadError
          what="changes"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      </article>
    );
  }

  const effectiveData: LeadDnaChangesResponse = data ?? {
    changes: [],
    last_refreshed_at: null,
    next_due_at: null,
    band: null,
    requalify_suggested: false,
  };

  return (
    <CompanyWhatChangedView
      data={effectiveData}
      lead={lead}
      user={user}
      ready={ready}
      readOnly={readOnly}
      readOnlyTip={readOnlyTip}
      refreshing={refreshing}
      started={started}
      qualifying={qualifying}
      error={error}
      loadError={loadError}
      onRetryLoad={() => {
        setLoadError('');
        setRetryKey((n) => n + 1);
      }}
      capOrServerReason={serverBlockReason}
      fallbackFacts={fallbackFacts}
      onRefresh={() => void handleRefresh()}
      onRequalify={
        canRequalifyForMaterialChange(user, lead) && !readOnly ? onRequalify : undefined
      }
    />
  );
}
