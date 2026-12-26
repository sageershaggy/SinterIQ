import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowUpRight, FileText, RefreshCw, X } from 'lucide-react';
import {
  DNA_NOT_FOUND,
  isDnaExampleWebsite,
  profileSiteInfo,
  type DnaEvidence,
  type DnaMissingProfile,
  type DnaSourceKind,
  type DnaSourceSummary,
  type LeadDnaResponse,
} from '../shared/dna';
import type { Lead, Project, User } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP } from '../shared/view-as';
import { api, discardSeenOnError, json, safeHref } from './api';
import { ActionWithTip, Alert, Drawer, ListLoadError, RefreshLine, Skeleton, Spinner } from './ui';
import { lastSeen, projectScope, rememberSeen } from './lastSeen';
import { useViewAs } from './viewAsContext';
import { CompanyBrand } from './CompanyBrand';
import { CheckProgressBar, stoppedAt, useCheckProgress } from './CheckProgress';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SOURCE_KIND_LABELS: Record<DnaSourceKind, string> = {
  website: 'Website',
  capture: 'Captured page',
  list: 'Lead list',
  search: 'Web search',
  signal: 'Signal',
  call_note: 'Call note',
  reply: 'Email reply',
  note: 'Note',
};

/** Mirrors server/dna.ts canRunDna: only Managers and the owning BDA may run Company DNA. */
export function canRunDna(
  user: Pick<User, 'id' | 'role'>,
  lead: Pick<Lead, 'assigned_to'>,
): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'researcher') return lead.assigned_to !== null && lead.assigned_to === user.id;
  return false;
}

export function sourceKindLabel(kind: DnaSourceKind): string {
  return SOURCE_KIND_LABELS[kind] ?? 'Source';
}

/** Deterministic UTC short date like "13 Dec". */
export function formatDnaDate(iso: string): string {
  const trimmed = iso.trim();
  if (!trimmed) return '';
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]}`;
}

/** Deterministic UTC date with year like "13 Dec 2026". */
export function formatDnaFullDate(iso: string): string {
  const trimmed = iso.trim();
  if (!trimmed) return '';
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

/** Formats the top strip summary: "Based on 9 pages and 4 notes · checked 13 Dec". */
export function formatSourcesStrip(
  counts: LeadDnaResponse['source_counts'],
  checkedAt: string,
): string {
  const pagesText = `${counts.pages} ${counts.pages === 1 ? 'page' : 'pages'}`;
  const notesText = `${counts.notes} ${counts.notes === 1 ? 'note' : 'notes'}`;
  const when = formatDnaDate(checkedAt);
  return when
    ? `Based on ${pagesText} and ${notesText} · checked ${when}`
    : `Based on ${pagesText} and ${notesText}`;
}

/** Formats an evidence chip label: "<page title or kind> · <date>". */
export function evidenceChipLabel(ev: DnaEvidence): string {
  const title = ev.title.trim() || sourceKindLabel(ev.kind);
  const when = formatDnaDate(ev.date);
  return when ? `${title} · ${when}` : title;
}

function formatLinkLabel(safeUrl: string): string {
  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.replace(/^www\./, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    const full = host + path;
    return full.length > 64 ? full.slice(0, 61) + '…' : full;
  } catch {
    return safeUrl;
  }
}

function MissingProfiles({ missing }: { missing: DnaMissingProfile[] }) {
  if (!missing.length) return null;
  return (
    <section className="dna-missing-list" aria-label="Missing company profiles">
      {missing.map((item, index) => {
        const href = safeHref(item.url);
        return (
          <div className="dna-missing-card" key={`${item.site}:${item.url}:${index}`}>
            <div className="dna-missing-body">
              <strong>{item.label} not added yet</strong>
              <p>
                Open it, then use Save to company DNA in the IMT extension. Then run the check
                again.
              </p>
            </div>
            {href && (
              <a
                className="button secondary small dna-missing-link"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open {item.label} page
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function DnaSourcesDrawer({
  sources,
  loading = false,
  error = '',
  onClose,
}: {
  sources: DnaSourceSummary[] | null;
  loading?: boolean;
  error?: string;
  onClose?: () => void;
}) {
  const titleId = useId();
  return (
    <Drawer ariaLabelledBy={titleId} onClose={onClose}>
      <aside className="dna-drawer">
        <header className="dna-drawer-head">
          <div className="dna-drawer-title">
            <FileText size={17} aria-hidden="true" />
            <h2 id={titleId}>Company DNA sources</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close sources"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <div className="dna-drawer-body">
          {error && <Alert>{error}</Alert>}
          {loading ? (
            <Spinner text="Loading sources…" />
          ) : !sources || sources.length === 0 ? (
            <p className="muted dna-drawer-empty">No sources saved yet.</p>
          ) : (
            <ul className="dna-drawer-list">
              {sources.map((source) => {
                const href = safeHref(source.url);
                const title = source.title.trim() || sourceKindLabel(source.kind);
                return (
                  <li className="dna-drawer-item" key={source.id}>
                    <div className="dna-drawer-item-top">
                      <span className="dna-source-kind">{sourceKindLabel(source.kind)}</span>
                      <time className="dna-source-date" dateTime={source.fetched_at}>
                        {formatDnaFullDate(source.fetched_at)}
                      </time>
                    </div>
                    <strong className="dna-source-title">{title}</strong>
                    {href && (
                      <a
                        className="dna-source-url"
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {formatLinkLabel(href)}
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </Drawer>
  );
}

const lostCheck =
  'The last DNA check stopped before it finished, so nothing was saved. Run it again.';

/** What became of the check that began at `since`: a newer saved run means it finished. */
export function dnaCheckState(since: string, fresh: LeadDnaResponse): 'running' | 'saved' | 'lost' {
  if (fresh.running_since) return 'running';
  return fresh.run && fresh.run.created_at >= since ? 'saved' : 'lost';
}

export interface CompanyDnaViewProps {
  data: LeadDnaResponse;
  website?: string;
  onEditWebsite?: () => void;
  onJumpCheck?: () => void;
  canRun: boolean;
  stale?: boolean;
  running?: boolean;
  /** The bar shown while a check runs. */
  progress?: ReactNode;
  readOnly?: boolean;
  readOnlyTip?: string;
  error?: string;
  onRun?: () => void;
  onOpenSources?: () => void;
  drawerOpen?: boolean;
  sources?: DnaSourceSummary[] | null;
  sourcesLoading?: boolean;
  sourcesError?: string;
  onCloseSources?: () => void;
  /** API path of this company, for its logo. */
  base?: string;
  onRemoveLogo?: () => void;
  removingLogo?: boolean;
}

/**
 * Pure presentation of the Company DNA tab.
 * All text is rendered as React text (never HTML) and every external URL is checked with safeHref.
 */
export function CompanyDnaView({
  data,
  website,
  onEditWebsite,
  onJumpCheck,
  canRun,
  stale = false,
  running = false,
  progress,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  error = '',
  onRun,
  onOpenSources,
  drawerOpen = false,
  sources = null,
  sourcesLoading = false,
  sourcesError = '',
  onCloseSources,
  base = '',
  onRemoveLogo,
  removingLogo = false,
}: CompanyDnaViewProps) {
  const { run, missing, source_counts } = data;

  const counts = run?.evidence_counts;
  const example = !!website && isDnaExampleWebsite(website);
  const profile = !!website && profileSiteInfo(website);
  const noWebsiteEvidence = run && (counts?.website ?? source_counts.pages) === 0;
  const guidance = example
    ? 'This test address uses a reserved example domain. To include website evidence, enter the company’s real website and run the DNA check.'
    : profile
      ? 'Profile sites are never crawled. Use the company’s own website or save a company page with the extension.'
      : website === ''
        ? 'No website is saved. The DNA check will try to find one. You can also enter the company’s website.'
        : noWebsiteEvidence
          ? run.website_issue || 'Check the website address and run again. If the site restricts access, save a public company page with the extension.'
          : '';
  const overview = (
    <header className="dna-overview">
      <div className="dna-overview-title">
        <h2>Company DNA</h2>
        {onJumpCheck && (
          <TipButton
            tip="Review the qualification for this company."
            type="button"
            className="text-button"
            onClick={onJumpCheck}
          >
            Go to qualification
          </TipButton>
        )}
      </div>
      {run && (
        <strong>
          {run.answers.filter((a) => a.found).length} of {run.answers.length} questions answered
        </strong>
      )}
      {guidance && (
        <div className="dna-website-notice">
          {noWebsiteEvidence && <strong>No website pages were used in this analysis. </strong>}
          {guidance}
          {onEditWebsite && !readOnly && (
            <TipButton
              tip="Set the website used for company research."
              type="button"
              className="text-button"
              disabled={stale || running}
              onClick={onEditWebsite}
            >
              {website ? 'Edit website' : 'Add website'}
            </TipButton>
          )}
        </div>
      )}
    </header>
  );

  if (!run) {
    return (
      <div className="company-dna">
        {overview}
        <section className="dna-gate" aria-label="Company DNA check">
          <div className="dna-gate-head">
            <h3>Check this company before contacting it.</h3>
          </div>
          <p className="dna-gate-copy">
            The DNA check reads their website and everything we have saved about them, and answers
            the DNA questions with quotes.
          </p>
          {error && <Alert>{error}</Alert>}
          {progress}
          {canRun && (
            <div className="dna-gate-actions">
              <ActionWithTip id="company.dna_run">
                <button
                  type="button"
                  className="button primary"
                  disabled={stale || readOnly || running}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={onRun}
                >
                  {running ? (
                    <Spinner text="Checking…" />
                  ) : (
                    'Run the DNA check'
                  )}
                </button>
              </ActionWithTip>
            </div>
          )}
        </section>
        {canRun && <MissingProfiles missing={missing} />}
      </div>
    );
  }

  return (
    <div className="company-dna">
      {overview}
      <div className="dna-sources-strip">
        <div className="dna-sources-summary">
          <span>
            {counts
              ? [
                  `${counts.website} website ${counts.website === 1 ? 'page' : 'pages'}`,
                  counts.captures
                    ? `${counts.captures} captured ${counts.captures === 1 ? 'page' : 'pages'}`
                    : '',
                  counts.other
                    ? `${counts.other} other ${counts.other === 1 ? 'source' : 'sources'}`
                    : '',
                  'Checked ' + formatDnaFullDate(run.created_at),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : formatSourcesStrip(source_counts, run.created_at)}
          </span>
          <ActionWithTip id="company.dna_sources">
            <button type="button" className="text-button dna-see-sources" onClick={onOpenSources}>
              See sources
            </button>
          </ActionWithTip>
        </div>
        {canRun && (
          <ActionWithTip id="company.dna_run">
            <button
              type="button"
              className="button secondary small dna-run-again"
              disabled={stale || readOnly || running}
              title={readOnly ? readOnlyTip : undefined}
              onClick={onRun}
            >
              {running ? (
                <Spinner text="Checking…" />
              ) : (
                <>
                  <RefreshCw size={14} aria-hidden="true" />
                  Run again
                </>
              )}
            </button>
          </ActionWithTip>
        )}
      </div>
      {progress}

      {error && <Alert>{error}</Alert>}

      {canRun && <MissingProfiles missing={missing} />}

      {data.brand && (
        <CompanyBrand
          base={base}
          brand={data.brand}
          onRemoveLogo={canRun ? onRemoveLogo : undefined}
          busy={stale || removingLogo || running}
          readOnlyTip={readOnly ? readOnlyTip : undefined}
        />
      )}

      <div className="dna-cards">
        {run.answers.map((item) => (
          <article
            className="dna-card"
            key={item.question_id}
            data-question-key={item.question_key}
          >
            <h3 className="dna-card-title">{item.question}</h3>
            {item.found ? (
              <p className="dna-card-answer">{item.answer}</p>
            ) : (
              <p className="dna-card-answer is-missing">{DNA_NOT_FOUND}</p>
            )}
            {item.found && item.evidence.length > 0 && (
              <div className="dna-evidence-list" aria-label="Sources">
                {item.evidence.map((ev, index) => {
                  const href = safeHref(ev.url);
                  return (
                    <details className="dna-evidence-item" key={`${ev.source_id}-${index}`}>
                      <summary className="dna-evidence-chip">
                        <span>{evidenceChipLabel(ev)}</span>
                      </summary>
                      <div className="dna-evidence-detail">
                        <blockquote className="dna-evidence-quote">{ev.quote}</blockquote>
                        {href && (
                          <a
                            className="dna-evidence-link"
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {formatLinkLabel(href)}
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
          </article>
        ))}
      </div>

      {drawerOpen && (
        <DnaSourcesDrawer
          sources={sources}
          loading={sourcesLoading}
          error={sourcesError}
          onClose={onCloseSources}
        />
      )}
    </div>
  );
}

interface CompanyDnaProps {
  project: Pick<Project, 'id' | 'created_at'>;
  base: string;
  lead: Pick<Lead, 'id' | 'name' | 'assigned_to' | 'website'>;
  onEditWebsite?: () => void;
  onJumpCheck?: () => void;
  user: User;
  readOnly?: boolean;
  readOnlyTip?: string;
  refreshKey?: number;
  onChanged?: () => void;
  notify?: (text: string) => void;
}

export function CompanyDna(props: CompanyDnaProps) {
  const { realUser, viewAs } = useViewAs();
  const scope = projectScope(props.project, 'dna') + [realUser.id, viewAs?.id, props.user.id, props.base + '/dna'].join(':');
  return <DnaPanel key={scope} {...props} scope={scope} />;
}

function DnaPanel({
  scope,
  base,
  lead,
  onEditWebsite,
  onJumpCheck,
  user,
  readOnly = false,
  readOnlyTip = VIEW_AS_READ_ONLY_TIP,
  refreshKey = 0,
  onChanged,
  notify,
}: CompanyDnaProps & { scope: string }) {
  const canRun = canRunDna(user, lead);
  const [data, setData] = useState(() => lastSeen<LeadDnaResponse>(scope));
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [removingLogo, setRemovingLogo] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sources, setSources] = useState<DnaSourceSummary[] | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState('');

  const stale = loading || !!loadError;

  function discardDna(error: unknown) {
    if (!discardSeenOnError(scope, error)) return false;
    setData(undefined);
    setSources(null);
    setDrawerOpen(false);
    setLoadError((error as Error).message);
    return true;
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    api<LeadDnaResponse>(base + '/dna', { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          rememberSeen(scope, res);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && !discardDna(e)) setLoadError((e as Error).message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [scope, base, refreshKey, retryKey]);

  // The check goes on when this page is left or reloaded, so follow it to its end.
  const since = stale ? null : data?.running_since ?? null;
  const check = useCheckProgress(base, running || Boolean(since));
  useEffect(() => {
    if (!since || running) return;
    let cancelled = false;
    let inFlight = false;
    let controller: AbortController | null = null;
    const timer = window.setInterval(() => {
      if (inFlight || cancelled) return;
      inFlight = true;
      controller = new AbortController();
      api<LeadDnaResponse>(base + '/dna', { signal: controller.signal })
        .then((fresh) => {
          if (cancelled) return;
          const state = dnaCheckState(since, fresh);
          if (state === 'running') return;
          rememberSeen(scope, fresh);
          setData(fresh);
          setSources(null);
          if (state === 'lost') setError(stoppedAt(check.last.current, lostCheck));
          else {
            notify?.('Company DNA updated for ' + lead.name + '.');
            onChanged?.();
          }
        })
        .catch((e) => {
          if (!cancelled) discardDna(e);
        })
        .finally(() => {
          inFlight = false;
        });
    }, 5000);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearInterval(timer);
    };
  }, [scope, base, since, running]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  async function loadSources() {
    setSourcesLoading(true);
    setSourcesError('');
    try {
      const res = await api<{ sources: DnaSourceSummary[] }>(base + '/dna/sources');
      setSources(res.sources);
    } catch (e) {
      setSourcesError((e as Error).message);
    } finally {
      setSourcesLoading(false);
    }
  }

  function handleOpenSources() {
    setDrawerOpen(true);
    void loadSources();
  }

  async function handleRun() {
    if (stale || readOnly || !canRun || running || since) return;
    check.last.current = null;
    setRunning(true);
    setError('');
    try {
      const res = await api<Partial<LeadDnaResponse>>(base + '/dna', {
        method: 'POST',
        body: json({}),
      });
      if (res.run !== undefined && res.missing && res.source_counts) {
        setData({
          run: res.run,
          missing: res.missing,
          source_counts: res.source_counts,
          brand: res.brand,
        });
      } else {
        const fresh = await api<LeadDnaResponse>(base + '/dna');
        setData(fresh);
      }
      setSources(null);
      if (drawerOpen) void loadSources();
      notify?.(
        res.run?.evidence_counts?.website === 0
          ? 'DNA updated without website pages. Review the sources before qualifying.'
          : 'Company DNA updated for ' + lead.name + '.',
      );
      onChanged?.();
    } catch (e) {
      // The connection can end before the check does. Ask what became of it before calling it failed.
      const fresh = await api<LeadDnaResponse>(base + '/dna').catch((error) => {
        discardDna(error);
        return null;
      });
      if (fresh) setData(fresh);
      if (!fresh || !(fresh.running_since || (fresh.run?.id ?? 0) > (data?.run?.id ?? 0)))
        setError(stoppedAt(check.last.current, (e as Error).message));
    } finally {
      setRunning(false);
    }
  }

  async function removeLogo() {
    if (stale || readOnly || !canRun || removingLogo) return;
    setRemovingLogo(true);
    setError('');
    try {
      const res = await api<Pick<LeadDnaResponse, 'brand'>>(
        base + '/dna/logo?v=' + (data?.brand?.logo?.version ?? ''),
        { method: 'DELETE' },
      );
      setData((prev) => prev && { ...prev, brand: res.brand });
      notify?.('Logo removed.');
      onChanged?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRemovingLogo(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="company-dna">
        <Skeleton shape="lines" text="Loading company DNA…" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="company-dna">
        <ListLoadError
          what="company DNA"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      </div>
    );
  }

  return (
    <>
      <RefreshLine active={loading} />
      {loadError && (
        <ListLoadError
          what="company DNA"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      <CompanyDnaView
        data={data}
        website={lead.website}
        onEditWebsite={onEditWebsite}
        onJumpCheck={onJumpCheck}
        canRun={canRun}
        stale={stale}
        running={running || Boolean(since)}
        progress={
          // A company check shows its own bar, so one is enough on the page.
          check.progress &&
          (check.progress.qualify ? (
            <p className="muted">
              This is part of the company check. The answers will be saved here.
            </p>
          ) : (
            <CheckProgressBar progress={check.progress} />
          ))
        }
        readOnly={readOnly}
        readOnlyTip={readOnlyTip}
        error={error}
        onRun={() => void handleRun()}
        onOpenSources={handleOpenSources}
        drawerOpen={drawerOpen}
        sources={sources}
        sourcesLoading={sourcesLoading}
        sourcesError={sourcesError}
        onCloseSources={() => setDrawerOpen(false)}
        base={base}
        onRemoveLogo={() => void removeLogo()}
        removingLogo={removingLogo}
      />
    </>
  );
}
