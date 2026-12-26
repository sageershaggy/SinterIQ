import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Library,
  RotateCcw,
  Search,
  XCircle,
} from 'lucide-react';
import {
  LIBRARY_DEFAULT_PRIORITY,
  LIBRARY_DEFAULT_QUALITY,
  LIBRARY_DEFAULT_TARGET,
  LIBRARY_MAX_TARGET,
  LIBRARY_PRIORITY_OPTIONS,
  LIBRARY_QUALITY_OPTIONS,
  type LibraryAddRequest,
  type LibraryAssignChoice,
  type LibraryCatalog,
  type LibraryCatalogCountry,
  type LibraryCatalogService,
  type LibraryContactOption,
  type LibraryFindRequest,
  type LibraryJob,
  type LibraryPriority,
  type LibraryQualityLevel,
} from '../shared/lead-library';
import type { ImtLists } from '../shared/campaigns';
import { stageLabel, type Stage } from '../shared/stages';
import type { Assignee, Project, User } from '../shared/types';
import { api, ApiError, discardSeenOnError, json } from './api';
import { ActionWithTip, Alert, Badge, Empty, ListLoadError, PageHeader, RefreshLine, Skeleton, Spinner } from './ui';
import { forgetSeenScope, lastSeen, projectScope, rememberSeen } from './lastSeen';
import { useViewAs } from './ViewAs';
import { TipButton } from './ui/InfoTip';
import './AssignDialog.css';
import './LeadLibrary.css';

export const LIBRARY_POLL_MS = 2000;

type ActiveJob = { project_id: number; job: LibraryJob };
export function watchLibraryJob(
  target: { project: number; id: number } | null,
  receive: (current: ActiveJob | null) => void,
  report: (message: string, error?: unknown) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  async function tick() {
    let current: ActiveJob | null;
    try {
      current = target
        ? {
            project_id: target.project,
            job: await api<LibraryJob>(
              `/projects/${target.project}/lead-library/jobs/${target.id}`,
              { signal, retry: false },
            ),
          }
        : await api<ActiveJob | null>('/lead-library/jobs/active', { signal, retry: false });
    } catch (err) {
      if (signal.aborted) return;
      const transient =
        !(err instanceof ApiError) ||
        err.status >= 500 ||
        err.status < 400 ||
        [408, 429].includes(err.status);
      if (transient) {
        // Only restoration can show a kept preview. A running job needs its ID for the retry.
        report('Could not check Lead Library progress. Retrying…', target ? undefined : err);
        timer = setTimeout(tick, Math.min(30000, LIBRARY_POLL_MS * 2 ** ++failures));
      } else {
        report(err.message, err);
      }
      return;
    }
    if (signal.aborted) return;
    failures = 0;
    report('');
    receive(current);
    // Restoring sets the project and job ID, which starts a new polling effect.
    if (target && current && ['FINDING', 'ADDING'].includes(current.job.status))
      timer = setTimeout(tick, LIBRARY_POLL_MS);
  }
  if (target) timer = setTimeout(tick, LIBRARY_POLL_MS);
  else void tick();
  return () => {
    controller.abort();
    if (timer !== undefined) clearTimeout(timer);
  };
}

export interface LeadLibraryFormState {
  service: string;
  countries: string[];
  contact: LibraryContactOption;
  quality: LibraryQualityLevel[];
  priority: LibraryPriority[];
  city: string;
  industry: string;
  target: number;
  lane: string;
  channel: string;
  assign: LibraryAssignChoice;
  include_overlaps: boolean;
}

export interface LeadLibraryProps {
  project: Project;
  projects?: Project[];
  user: User;
  readOnly?: boolean;
  onChange?: () => void;
  notify?: (text: string) => void;
  initialCatalog?: LibraryCatalog;
  initialJob?: LibraryJob | null;
  initialImtLists?: ImtLists;
  initialAssignees?: Assignee[];
}

const UPPER_COUNTRIES = new Set(['uae', 'uk', 'usa', 'us', 'eu', 'ksa', 'nz']);

export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

export function pluralCompanies(count: number): string {
  return count === 1 ? 'company' : 'companies';
}

export function formatCountryName(raw: string): string {
  const clean = raw.trim();
  if (!clean) return 'Unknown';
  const lower = clean.toLowerCase();
  if (UPPER_COUNTRIES.has(lower)) return lower.toUpperCase();
  return lower
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) =>
      UPPER_COUNTRIES.has(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1),
    )
    .join(' ');
}

export function countryRowCount(
  country: LibraryCatalogCountry,
  contact: LibraryContactOption,
): number {
  if (contact === 'with') return country.with;
  if (contact === 'website_only') return country.website_only;
  return country.rows;
}

export function clampTarget(value: number, remaining: number | null): number {
  const max =
    remaining !== null ? Math.max(0, Math.min(LIBRARY_MAX_TARGET, remaining)) : LIBRARY_MAX_TARGET;
  if (max === 0) return 0;
  if (!Number.isFinite(value)) return Math.min(LIBRARY_DEFAULT_TARGET, max);
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(1, rounded));
}

export function defaultLibraryForm(catalog?: LibraryCatalog): LeadLibraryFormState {
  const firstService = catalog?.services[0]?.service ?? '';
  const remaining = catalog?.remaining ?? null;
  return {
    service: firstService,
    countries: [],
    contact: 'with',
    quality: [...LIBRARY_DEFAULT_QUALITY],
    priority: [...LIBRARY_DEFAULT_PRIORITY],
    city: '',
    industry: '',
    target: clampTarget(LIBRARY_DEFAULT_TARGET, remaining),
    lane: '',
    channel: '',
    assign: null,
    include_overlaps: false,
  };
}

export function estimateCatalogMatches(
  service: LibraryCatalogService | undefined,
  selectedCountries: readonly string[],
  contact: LibraryContactOption,
  quality: readonly LibraryQualityLevel[],
  priority: readonly LibraryPriority[],
): number {
  if (!service || !selectedCountries.length || !quality.length || !priority.length) return 0;
  const picked = new Set(selectedCountries);
  let total = 0;
  for (const country of service.countries) {
    if (!picked.has(country.country)) continue;
    const contactRows = countryRowCount(country, contact);
    if (contactRows <= 0) continue;
    let qpSum = 0;
    for (const q of quality) {
      for (const p of priority) {
        qpSum += country.counts[`${q}|${p}`] ?? 0;
      }
    }
    if (contact === 'both' || country.rows <= 0 || contactRows === country.rows) {
      total += qpSum;
    } else {
      total += Math.round(qpSum * (contactRows / country.rows));
    }
  }
  return total;
}

export function buildFindBody(
  form: LeadLibraryFormState,
  remaining: number | null,
  isManager = false,
): LibraryFindRequest {
  const lane = form.lane.trim();
  const channel = form.channel.trim();
  const body: LibraryFindRequest = {
    service: form.service.trim(),
    countries: [...form.countries],
    contact: form.contact,
    quality: [...form.quality].sort((a, b) => a - b),
    priority: [...form.priority],
    text: {
      city: form.city.trim(),
      industry: form.industry.trim(),
    },
    target: clampTarget(form.target, remaining),
    include_overlaps: form.include_overlaps,
  };
  if (isManager) {
    if (lane) body.lane = lane;
    if (channel) body.channel = channel;
    if (form.assign === 'even') {
      body.assign_mode = 'even';
    } else if (typeof form.assign === 'number' && Number.isInteger(form.assign) && form.assign > 0) {
      body.assign_to = form.assign;
    }
  }
  return body;
}

export function buildAddBody(
  includeOverlaps: boolean,
  isManager: boolean,
  overlapExceptions: readonly string[],
): LibraryAddRequest {
  const uniqueExceptions = [...new Set(overlapExceptions.map((id) => id.trim()).filter(Boolean))];
  return {
    include_overlaps: includeOverlaps,
    ...(isManager && includeOverlaps && uniqueExceptions.length > 0
      ? { overlap_exceptions: uniqueExceptions }
      : {}),
  };
}

export function leadsJobHref(projectId: number, jobId: number): string {
  return `#projects/${projectId}/leads?library_job=${jobId}`;
}

export function formatUsd(amount: number): string {
  if (amount < 0.01 && amount > 0) return '<$0.01';
  return '$' + amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function buildOverlapBreakdown(job: LibraryJob): string {
  const parts: string[] = [];
  for (const proj of job.overlap?.projects ?? []) {
    parts.push(`${proj.name} (${formatCount(proj.count)})`);
  }
  const hidden = job.overlap?.hidden ?? 0;
  if (hidden > 0) {
    parts.push(`${formatCount(hidden)} in projects you are not part of`);
  }
  return parts.join(', ');
}

function safeStageLabel(stage: string): string {
  try {
    return stageLabel(stage as Stage);
  } catch {
    return stage;
  }
}

export function LeadLibrary(props: LeadLibraryProps) {
  const { viewAs } = useViewAs();
  const viewer = `${props.user.id}:${props.user.role}:${viewAs?.id ?? 'self'}:`;
  return <LibrarySearch key={projectScope(props.project, 'library') + viewer} viewer={viewer} {...props} />;
}

function LibrarySearch({
  viewer,
  project,
  projects,
  user,
  readOnly: pageReadOnly = false,
  onChange,
  notify,
  initialCatalog,
  initialJob = null,
  initialImtLists,
  initialAssignees,
}: LeadLibraryProps & { viewer: string }) {
  const isSales = user.role === 'sales';
  const isManager = user.role === 'admin';
  const catalogKey = projectScope(project, 'library-catalog') + viewer;
  const previewKey = (owner: Project) => projectScope(owner, 'library-preview') + viewer;
  const activeKey = previewKey(project);
  const activeProjects = useMemo(
    () => (projects ?? [project]).filter((p) => !p.archived_at),
    [projects, project],
  );
  const initialProjectId = !project.archived_at
    ? project.id
    : (activeProjects[0]?.id ?? project.id);
  const [targetProjectId, setTargetProjectId] = useState<number>(initialProjectId);
  const [catalog, setCatalog] = useState(() => initialCatalog ?? lastSeen<LibraryCatalog>(catalogKey));
  const [catalogError, setCatalogError] = useState('');
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [imtLists, setImtLists] = useState<ImtLists | null>(initialImtLists ?? null);
  const [members, setMembers] = useState<Assignee[]>(initialAssignees ?? []);
  const [loading, setLoading] = useState(!initialCatalog && !isSales);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState<LeadLibraryFormState>(() => defaultLibraryForm(catalog));
  const [countrySearch, setCountrySearch] = useState('');
  const [currentJob, setCurrentJob] = useState<LibraryJob | null>(initialJob);
  const [jobProjectId, setJobProjectId] = useState<number>(initialProjectId);
  const [restoring, setRestoring] = useState(!isSales && !initialJob);
  const [progressError, setProgressError] = useState('');
  const [progressRetry, setProgressRetry] = useState(0);
  const job = restoring ? lastSeen<LibraryJob>(activeKey) : currentJob;

  // The active-job endpoint can restore another project's import here.
  function forgetPreview(ownerProjectId: number) {
    forgetSeenScope(activeKey);
    if (ownerProjectId === project.id) return;
    const owner = activeProjects.find((p) => p.id === ownerProjectId);
    if (owner) forgetSeenScope(previewKey(owner));
  }

  function setJob(next: LibraryJob | null, ownerProjectId = jobProjectId) {
    if (next?.status !== 'READY') forgetPreview(ownerProjectId);
    else if (ownerProjectId === project.id) rememberSeen(activeKey, next);
    else forgetSeenScope(activeKey);
    setJobProjectId(ownerProjectId);
    setCurrentJob(next);
  }

  function discardJob(error: unknown) {
    if (discardSeenOnError(activeKey, error)) {
      if (jobProjectId !== project.id) forgetPreview(jobProjectId);
      setCurrentJob(null);
    }
  }

  const readOnly = pageReadOnly || (job ? restoring : loading || !!catalogError);
  const resultIncludeOverlaps = job?.include_overlaps ?? false;
  const [overlapExceptions, setOverlapExceptions] = useState<string[]>([]);

  const serviceId = useId();
  const projectSelectId = useId();
  const cityId = useId();
  const industryId = useId();
  const targetId = useId();
  const countrySearchId = useId();
  const laneSelectId = useId();
  const channelSelectId = useId();

  const onChangeRef = useRef(onChange);
  const notifyRef = useRef(notify);
  onChangeRef.current = onChange;
  notifyRef.current = notify;

  useEffect(() => {
    if (!project.archived_at) {
      setTargetProjectId(project.id);
    } else if (activeProjects.length > 0) {
      setTargetProjectId(activeProjects[0].id);
    }
  }, [project.id, project.archived_at, activeProjects]);

  useEffect(() => {
    if (isSales || initialCatalog) return;
    let cancelled = false;
    setLoading(true);
    setCatalogError('');
    api<LibraryCatalog>('/lead-library/catalog')
      .then((data) => {
        if (cancelled) return;
        rememberSeen(catalogKey, data);
        setCatalog(data);
        setForm((prev) => {
          const validService = data.services.some((s) => s.service === prev.service)
            ? prev.service
            : (data.services[0]?.service ?? '');
          return {
            ...prev,
            service: validService,
            target: clampTarget(prev.target, data.remaining),
          };
        });
      })
      .catch((err) => {
        if (!cancelled) {
          if (discardSeenOnError(catalogKey, err)) setCatalog(undefined);
          setCatalogError(err instanceof Error ? err.message : 'Could not load the Lead Library catalog.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isSales, initialCatalog, catalogKey, catalogRetry]);

  useEffect(() => {
    if (!isManager || initialImtLists) return;
    let cancelled = false;
    api<ImtLists>('/settings/imt-lists')
      .then((res) => {
        if (!cancelled) setImtLists(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isManager, initialImtLists]);

  useEffect(() => {
    if (!isManager || !targetProjectId) return;
    if (initialAssignees && targetProjectId === initialProjectId) return;
    let cancelled = false;
    setMembers([]);
    api<Assignee[]>('/projects/' + targetProjectId + '/assignees')
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch(() => {
        if (!cancelled) setMembers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isManager, targetProjectId, initialAssignees, initialProjectId]);

  // Always restore through the active-job endpoint, even when a preview is already visible.
  const pollStatus = currentJob?.status;
  const pollJobId = currentJob?.id;

  useEffect(() => {
    if (isSales) return;
    if (!restoring && pollStatus !== 'FINDING' && pollStatus !== 'ADDING') return;
    return watchLibraryJob(
      pollJobId ? { project: jobProjectId, id: pollJobId } : null,
      (current) => {
        setJob(current?.job ?? null, current?.project_id);
        setRestoring(false);
        if (!current) return;
        const next = current.job;
        if (next.status === 'READY') setOverlapExceptions([]);
        if (next.status === 'DONE') {
          onChangeRef.current?.();
          notifyRef.current?.(
            `Added ${formatCount(next.added)} ${pluralCompanies(next.added)} from Lead Library.`,
          );
          setCatalogRetry((n) => n + 1);
        }
      },
      (message, error) => {
        if (error) discardJob(error);
        setProgressError(message);
      },
    );
  }, [isSales, restoring, jobProjectId, pollJobId, pollStatus, activeKey, project.id, progressRetry]);

  if (isSales) {
    return (
      <section className="lead-library-page">
        <PageHeader
          icon={<Library size={20} />}
          object="Companies"
          title="Lead Library"
          helpId="lead-library"
          helpRole={user.role}
        />
        <Alert>Sales accounts cannot import from the Lead Library.</Alert>
      </section>
    );
  }

  const bdas = members.filter((member) => member.role === 'researcher');
  const canShareEvenly = isManager && form.target > 1 && bdas.length > 0;
  const effectiveAssign: LibraryAssignChoice = !isManager
    ? null
    : form.assign === 'even'
      ? canShareEvenly
        ? 'even'
        : null
      : typeof form.assign === 'number' && bdas.some((member) => member.id === form.assign)
        ? form.assign
        : null;

  const remaining = catalog?.remaining ?? null;
  const dailyCap = catalog?.daily_cap ?? null;
  const isBdaCapped = dailyCap !== null && remaining !== null;
  const maxTarget =
    remaining !== null ? Math.max(0, Math.min(LIBRARY_MAX_TARGET, remaining)) : LIBRARY_MAX_TARGET;
  const noAllowanceLeft = remaining === 0;

  const currentService = catalog?.services.find((s) => s.service === form.service);
  const serviceCountries = currentService?.countries ?? [];
  const filteredCountries = countrySearch.trim()
    ? serviceCountries.filter((c) => {
        const needle = countrySearch.trim().toLowerCase();
        return (
          c.country.toLowerCase().includes(needle) ||
          formatCountryName(c.country).toLowerCase().includes(needle)
        );
      })
    : serviceCountries;

  const selectedCountrySet = new Set(form.countries);
  const allFilteredSelected =
    filteredCountries.length > 0 && filteredCountries.every((c) => selectedCountrySet.has(c.country));
  const approxMatches = estimateCatalogMatches(
    currentService,
    form.countries,
    form.contact,
    form.quality,
    form.priority,
  );
  const hasTextFilter = Boolean(form.city.trim() || form.industry.trim());
  const canStart =
    !restoring &&
    !readOnly &&
    !busy &&
    !noAllowanceLeft &&
    activeProjects.length > 0 &&
    Boolean(form.service) &&
    form.countries.length > 0 &&
    form.quality.length > 0 &&
    form.priority.length > 0 &&
    form.target >= 1;

  function toggleCountry(country: string) {
    setForm((prev) => ({
      ...prev,
      countries: prev.countries.includes(country)
        ? prev.countries.filter((c) => c !== country)
        : [...prev.countries, country],
    }));
  }

  function toggleAllFilteredCountries() {
    setForm((prev) => {
      const next = new Set(prev.countries);
      if (allFilteredSelected) {
        for (const c of filteredCountries) next.delete(c.country);
      } else {
        for (const c of filteredCountries) next.add(c.country);
      }
      return { ...prev, countries: [...next] };
    });
  }

  function toggleQuality(level: LibraryQualityLevel) {
    setForm((prev) => ({
      ...prev,
      quality: prev.quality.includes(level)
        ? prev.quality.filter((q) => q !== level)
        : [...prev.quality, level].sort((a, b) => a - b),
    }));
  }

  function togglePriority(value: LibraryPriority) {
    setForm((prev) => ({
      ...prev,
      priority: prev.priority.includes(value)
        ? prev.priority.filter((p) => p !== value)
        : [...prev.priority, value],
    }));
  }

  async function previewSelection(include: boolean, exceptions: string[]) {
    if (!job || job.status !== 'READY' || readOnly || busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api<LibraryJob>(
        `/projects/${jobProjectId}/lead-library/jobs/${job.id}/preview`,
        { method: 'POST', body: json(buildAddBody(include, isManager, exceptions)) },
      );
      setJob(updated);
      setOverlapExceptions(exceptions);
    } catch (err) {
      discardJob(err);
      setError(err instanceof Error ? err.message : 'Could not update the selection.');
    } finally {
      setBusy(false);
    }
  }

  function toggleOverlapException(key: string) {
    void previewSelection(
      true,
      overlapExceptions.includes(key)
        ? overlapExceptions.filter((item) => item !== key)
        : [...overlapExceptions, key],
    );
  }

  async function startFind(event: FormEvent) {
    event.preventDefault();
    if (!canStart) return;
    setBusy(true);
    setError('');
    try {
      const body = buildFindBody({ ...form, assign: effectiveAssign }, remaining, isManager);
      const started = await api<LibraryJob>(
        `/projects/${targetProjectId}/lead-library/jobs`,
        {
          method: 'POST',
          body: json(body),
        },
      );
      setJob(started, targetProjectId);
      setOverlapExceptions([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the Lead Library search.');
    } finally {
      setBusy(false);
    }
  }

  async function cancelJob() {
    if (!job || readOnly || busy) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api<LibraryJob>(
        `/projects/${jobProjectId}/lead-library/jobs/${job.id}/cancel`,
        { method: 'POST', body: json({}) },
      );
      setJob(updated);
    } catch (err) {
      discardJob(err);
      setError(err instanceof Error ? err.message : 'Could not cancel this search.');
    } finally {
      setBusy(false);
    }
  }

  async function addMatches() {
    if (!job || job.status !== 'READY' || !readyAddableCount || readOnly || busy) return;
    setBusy(true);
    setError('');
    try {
      const payload = buildAddBody(resultIncludeOverlaps, isManager, overlapExceptions);
      const updated = await api<Partial<LibraryJob> | undefined>(
        `/projects/${jobProjectId}/lead-library/jobs/${job.id}/add`,
        { method: 'POST', body: json(payload) },
      );
      setJob({
        ...job,
        ...updated,
        status: updated?.status ?? 'ADDING',
        include_overlaps: resultIncludeOverlaps,
      });
    } catch (err) {
      discardJob(err);
      setError(err instanceof Error ? err.message : 'Could not add these companies.');
    } finally {
      setBusy(false);
    }
  }

  function resetSearch() {
    setJob(null);
    setError('');
    setOverlapExceptions([]);
  }

  const jobProjectName =
    activeProjects.find((p) => p.id === jobProjectId)?.name ?? project.name;

  const canCancelJob =
    !readOnly && !busy && Boolean(job && (isManager || job.started_by === user.id));

  const readyAddableCount = job?.eligible ?? 0;

  return (
    <section className="lead-library-page">
      <PageHeader
        icon={<Library size={20} />}
        object="Companies"
        title="Lead Library"
        helpId="lead-library"
        helpRole={user.role}
        actions={!job && catalog && catalog.services.length > 0 && (
            <ActionWithTip id="library.find">
              <button className="button primary" type="submit" form="library-search" disabled={!canStart}>
                <Search size={16} aria-hidden="true" />
                Find companies
              </button>
            </ActionWithTip>
        )}
        meta="Pick companies from the shared library by service, country and quality. No AI is used during import."
      />

      {error && <Alert>{error}</Alert>}
      {catalogError && (
        <ListLoadError what="the Lead Library catalog" error={catalogError} onRetry={() => setCatalogRetry((n) => n + 1)} />
      )}
      {progressError && (
        <ListLoadError what="Lead Library progress" error={progressError} onRetry={() => {
          setProgressError('');
          if (!currentJob) setRestoring(true);
          setProgressRetry((n) => n + 1);
        }} />
      )}
      <RefreshLine active={!!(job || catalog) && (loading || (restoring && !progressError))} />
      {restoring && !loading && <span className="visually-hidden" role="status">Checking for an active import…</span>}
      {loading && !catalog && !job && <Skeleton text="Loading Lead Library catalog…" />}

      {!job && catalog && catalog.services.length === 0 && (
        <section className="panel">
          <Empty icon={<Library />} title="Lead Library catalog is empty">
            {isManager
              ? 'Connect and refresh the shared Google Drive folder in Settings → Lead Library first.'
              : 'Ask a Manager to connect and refresh the Lead Library in Settings.'}
          </Empty>
        </section>
      )}

      {!job && catalog && catalog.services.length > 0 && (
        <form id="library-search" className="panel lead-library-form" onSubmit={(e) => void startFind(e)}>
          <div className="lead-library-grid">
            <div className="lead-library-field">
              <label htmlFor={projectSelectId}>Project</label>
              <select
                id={projectSelectId}
                value={targetProjectId}
                disabled={busy || readOnly || activeProjects.length === 0}
                onChange={(e) => {
                  setTargetProjectId(Number(e.target.value));
                  setForm((prev) => ({ ...prev, assign: null }));
                }}
              >
                {activeProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {activeProjects.length === 0 && (
                <small className="lead-library-hint">No active projects available to import into.</small>
              )}
            </div>

            <div className="lead-library-field">
              <label htmlFor={serviceId}>Service</label>
              <select
                id={serviceId}
                value={form.service}
                disabled={busy || readOnly}
                onChange={(e) => {
                  setForm((prev) => ({
                    ...prev,
                    service: e.target.value,
                    countries: [],
                  }));
                  setCountrySearch('');
                }}
              >
                {catalog.services.map((s) => (
                  <option key={s.service} value={s.service}>
                    {s.service}
                  </option>
                ))}
              </select>
              <small className="lead-library-hint">
                This import continues from where the last one for this service stopped.
              </small>
            </div>
          </div>

          <fieldset className="lead-library-fieldset">
            <legend>Contact</legend>
            <div className="lead-library-radio-list">
              <label className="lead-library-choice">
                <input
                  type="radio"
                  name="library-contact"
                  value="with"
                  checked={form.contact === 'with'}
                  disabled={busy || readOnly}
                  onChange={() => setForm((prev) => ({ ...prev, contact: 'with' }))}
                />
                <span>With a contact</span>
              </label>
              <label className="lead-library-choice">
                <input
                  type="radio"
                  name="library-contact"
                  value="website_only"
                  checked={form.contact === 'website_only'}
                  disabled={busy || readOnly}
                  onChange={() => setForm((prev) => ({ ...prev, contact: 'website_only' }))}
                />
                <span>No contact, but has a website (goes to Find contact)</span>
              </label>
              <label className="lead-library-choice">
                <input
                  type="radio"
                  name="library-contact"
                  value="both"
                  checked={form.contact === 'both'}
                  disabled={busy || readOnly}
                  onChange={() => setForm((prev) => ({ ...prev, contact: 'both' }))}
                />
                <span>Both</span>
              </label>
            </div>
          </fieldset>

          <fieldset className="lead-library-fieldset">
            <div className="lead-library-fieldset-head">
              <legend>
                Countries ({formatCount(form.countries.length)} selected)
              </legend>
              <ActionWithTip id="library.select_all_countries">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={busy || readOnly || filteredCountries.length === 0}
                  onClick={toggleAllFilteredCountries}
                >
                  {allFilteredSelected ? 'Clear listed' : 'Select all listed'}
                </button>
              </ActionWithTip>
            </div>
            {serviceCountries.length > 8 && (
              <div className="lead-library-country-search">
                <label className="sr-only" htmlFor={countrySearchId}>
                  Filter countries
                </label>
                <input
                  id={countrySearchId}
                  type="search"
                  value={countrySearch}
                  placeholder="Filter countries…"
                  onChange={(e) => setCountrySearch(e.target.value)}
                />
              </div>
            )}
            <div className="lead-library-countries" role="group" aria-label="Countries">
              {filteredCountries.map((c) => {
                const count = countryRowCount(c, form.contact);
                const checked = selectedCountrySet.has(c.country);
                return (
                  <label
                    key={c.country}
                    className={'lead-library-country-item' + (checked ? ' is-selected' : '')}
                  >
                    <input
                      type="checkbox"
                      value={c.country}
                      checked={checked}
                      disabled={busy || readOnly}
                      onChange={() => toggleCountry(c.country)}
                    />
                    <span className="lead-library-country-name">{formatCountryName(c.country)}</span>
                    <span className="lead-library-country-count">{formatCount(count)}</span>
                  </label>
                );
              })}
              {filteredCountries.length === 0 && (
                <p className="muted">No countries match your filter.</p>
              )}
            </div>
          </fieldset>

          <div className="lead-library-grid">
            <fieldset className="lead-library-fieldset">
              <legend>Lead quality</legend>
              <div className="lead-library-check-list">
                {LIBRARY_QUALITY_OPTIONS.map((opt) => (
                  <label key={opt.level} className="lead-library-choice">
                    <input
                      type="checkbox"
                      name="library-quality"
                      value={opt.level}
                      checked={form.quality.includes(opt.level)}
                      disabled={busy || readOnly}
                      onChange={() => toggleQuality(opt.level)}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="lead-library-fieldset">
              <legend>Priority</legend>
              <div className="lead-library-check-list">
                {LIBRARY_PRIORITY_OPTIONS.map((opt) => (
                  <label key={opt.value} className="lead-library-choice">
                    <input
                      type="checkbox"
                      name="library-priority"
                      value={opt.value}
                      checked={form.priority.includes(opt.value)}
                      disabled={busy || readOnly}
                      onChange={() => togglePriority(opt.value)}
                    />
                    <span>{opt.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="lead-library-grid">
            <div className="lead-library-field">
              <label htmlFor={cityId}>City contains (optional)</label>
              <input
                id={cityId}
                type="text"
                maxLength={255}
                value={form.city}
                disabled={busy || readOnly}
                placeholder="e.g. Dubai, London"
                onChange={(e) => setForm((prev) => ({ ...prev, city: e.target.value }))}
              />
            </div>

            <div className="lead-library-field">
              <label htmlFor={industryId}>Industry or category contains (optional)</label>
              <input
                id={industryId}
                type="text"
                maxLength={255}
                value={form.industry}
                disabled={busy || readOnly}
                placeholder="e.g. manufacturing, software"
                onChange={(e) => setForm((prev) => ({ ...prev, industry: e.target.value }))}
              />
            </div>
          </div>

          <div className="lead-library-grid">
            <div className="lead-library-field">
              <label htmlFor={targetId}>How many</label>
              <input
                id={targetId}
                type="number"
                min={noAllowanceLeft ? 0 : 1}
                max={maxTarget}
                value={form.target}
                disabled={busy || readOnly || noAllowanceLeft}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  setForm((prev) => ({
                    ...prev,
                    target: clampTarget(raw, remaining),
                  }));
                }}
              />
              <small className="lead-library-hint">
                {isBdaCapped
                  ? `${formatCount(remaining)} of ${formatCount(dailyCap)} left today`
                  : `Up to ${formatCount(LIBRARY_MAX_TARGET)} companies per import`}
              </small>
            </div>

            <fieldset className="lead-library-fieldset">
              <legend>Companies already in another project</legend>
              <div className="lead-library-radio-list">
                <label className="lead-library-choice">
                  <input
                    type="radio"
                    name="library-overlaps"
                    value="exclude"
                    checked={!form.include_overlaps}
                    disabled={busy || readOnly}
                    onChange={() => setForm((prev) => ({ ...prev, include_overlaps: false }))}
                  />
                  <span>Leave them out</span>
                </label>
                <label className="lead-library-choice">
                  <input
                    type="radio"
                    name="library-overlaps"
                    value="include"
                    checked={form.include_overlaps}
                    disabled={busy || readOnly}
                    onChange={() => setForm((prev) => ({ ...prev, include_overlaps: true }))}
                  />
                  <span>Include them</span>
                </label>
              </div>
            </fieldset>
          </div>

          {isManager && (
            <>
              <div className="lead-library-grid">
                <div className="lead-library-field">
                  <label htmlFor={laneSelectId}>Lane</label>
                  <select
                    id={laneSelectId}
                    name="library-lane"
                    value={form.lane}
                    disabled={busy || readOnly}
                    onChange={(e) => setForm((prev) => ({ ...prev, lane: e.target.value }))}
                  >
                    <option value="">No lane</option>
                    {(imtLists?.lanes ?? []).map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lead-library-field">
                  <label htmlFor={channelSelectId}>Channel</label>
                  <select
                    id={channelSelectId}
                    name="library-channel"
                    value={form.channel}
                    disabled={busy || readOnly}
                    onChange={(e) => setForm((prev) => ({ ...prev, channel: e.target.value }))}
                  >
                    <option value="">Database (default)</option>
                    {(imtLists?.channels ?? []).map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <fieldset className="lead-library-fieldset">
                <legend>Assign to</legend>
                <div className="assign-pick-grid" role="group" aria-label="Assign to">
                  {canShareEvenly && (
                    <TipButton
                      tip="Share imported companies among active BDAs by the number waiting for a check."
                      type="button"
                      className="assign-pick-card"
                      aria-pressed={effectiveAssign === 'even'}
                      disabled={busy || readOnly}
                      onClick={() => setForm((prev) => ({ ...prev, assign: 'even' }))}
                    >
                      <strong>Share evenly</strong>
                      <span>Everyone in business development gets the same number</span>
                    </TipButton>
                  )}
                  {bdas.map((member) => (
                    <TipButton
                      tip="Assign imported companies to this person."
                      key={member.id}
                      type="button"
                      className="assign-pick-card"
                      aria-pressed={effectiveAssign === member.id}
                      disabled={busy || readOnly}
                      onClick={() => setForm((prev) => ({ ...prev, assign: member.id }))}
                    >
                      <strong>{member.name}</strong>
                      <span>{member.open_count} waiting for a check now</span>
                    </TipButton>
                  ))}
                  <TipButton
                    tip="Skip manual assignment. Project rules may still assign new companies."
                    type="button"
                    className="assign-pick-card"
                    aria-pressed={effectiveAssign === null}
                    disabled={busy || readOnly}
                    onClick={() => setForm((prev) => ({ ...prev, assign: null }))}
                  >
                    <strong>Decide later</strong>
                    <span>Goes to the &ldquo;No person yet&rdquo; list</span>
                  </TipButton>
                </div>
              </fieldset>
            </>
          )}

          <div className="lead-library-form-footer">
            <div className="lead-library-estimate">
              {form.countries.length > 0 ? (
                <>
                  <strong>About {formatCount(approxMatches)} companies match</strong>
                  {hasTextFilter && (
                    <span className="muted">
                      {' '}
                      · Text filters are checked while reading the files.
                    </span>
                  )}
                </>
              ) : (
                <span className="muted">Select at least one country to search.</span>
              )}
            </div>

          </div>
        </form>
      )}

      {job && job.status === 'FINDING' && (
        <section className="panel lead-library-status" aria-live="polite">
          <Spinner text="Searching the Lead Library…" />
          <dl className="lead-library-counters">
            <div>
              <dt>Files read</dt>
              <dd>{formatCount(job.files_read)}</dd>
            </div>
            <div>
              <dt>Rows scanned</dt>
              <dd>{formatCount(job.scanned)}</dd>
            </div>
            <div>
              <dt>Matches</dt>
              <dd>{formatCount(job.matched)}</dd>
            </div>
          </dl>
          <div className="lead-library-actions">
            <ActionWithTip id="library.cancel">
              <button
                type="button"
                className="button secondary"
                disabled={!canCancelJob}
                onClick={() => void cancelJob()}
              >
                Cancel
              </button>
            </ActionWithTip>
          </div>
        </section>
      )}

      {job && job.status === 'READY' && (
        <section className="panel lead-library-result">
          <div className="lead-library-result-head">
            <h2>Search result for {jobProjectName}</h2>
            <p className="lead-library-summary">
              Found <strong>{formatCount(job.fresh)}</strong> new {pluralCompanies(job.fresh)}.{' '}
              {formatCount(job.already_in_project)} already in this project
              {job.deleted_before > 0
                ? ` (${formatCount(job.deleted_before)} deleted before)`
                : ''}
              . {formatCount(job.ambiguous)} matched more than one company and were left out.{' '}
              {formatCount(job.in_other_projects)} in other projects
              {buildOverlapBreakdown(job) ? `: ${buildOverlapBreakdown(job)}` : ''}.{' '}
              {formatCount(job.blocked_contacts)}{' '}
              {job.blocked_contacts === 1 ? 'contact is' : 'contacts are'} on the do-not-email list.
            </p>
            <p className="lead-library-expiry muted">
              This result expires 24 hours after it was found.
            </p>
          </div>

          {job.quality && (
            <div className="lead-library-section">
              <h3>Quality breakdown</h3>
              <ul className="lead-library-quality-list">
                {LIBRARY_QUALITY_OPTIONS.map((opt) => (
                  <li key={opt.level}>
                    <span>Quality {opt.level}</span>
                    <strong>{formatCount(job.quality?.[String(opt.level)] ?? 0)}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {job.overlap && job.overlap.details.length > 0 && (
            <div className="lead-library-section">
              <h3>Companies in other projects</h3>
              <p className="muted">
                Companies that are Won, in active sales, or opted out stay excluded even when
                &ldquo;Include them&rdquo; is on
                {isManager ? ', unless you tick them individually below.' : '.'}
              </p>
              <div className="table-scroll">
                <table className="lead-library-table">
                  <thead>
                    <tr>
                      {isManager && resultIncludeOverlaps && (
                        <th className="lead-library-check-col">Include</th>
                      )}
                      <th>Company</th>
                      <th>Other projects</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.overlap.details.map((detail) => {
                      const exceptionId = detail.company_id?.trim() ?? '';
                      const anyWon = detail.projects.some((m) => m.won);
                      const anySales = detail.projects.some((m) => m.active_sales);
                      const anyOptOut = detail.projects.some((m) => m.opted_out);
                      return (
                        <tr key={detail.seq}>
                          {isManager && resultIncludeOverlaps && (
                            <td className="lead-library-check-col">
                              {detail.restricted && exceptionId ? (
                                <input
                                  type="checkbox"
                                  name="library-overlap-exception"
                                  value={exceptionId}
                                  aria-label={`Include ${detail.name}`}
                                  checked={overlapExceptions.includes(exceptionId)}
                                  disabled={busy || readOnly}
                                  onChange={() => toggleOverlapException(exceptionId)}
                                />
                              ) : detail.restricted ? (
                                <span className="muted">Protected</span>
                              ) : (
                                <span className="muted">Included</span>
                              )}
                            </td>
                          )}
                          <td>{detail.name}</td>
                          <td>
                            {detail.projects
                              .map(
                                (m) =>
                                  `${m.project}${
                                    m.stages.length
                                      ? ` (${m.stages.map(safeStageLabel).join(', ')})`
                                      : ''
                                  }`,
                              )
                              .join('; ')}
                          </td>
                          <td>
                            <span className="lead-library-badges">
                              {anyWon && <Badge value="warn">Won</Badge>}
                              {anySales && <Badge value="warn">Active sales</Badge>}
                              {anyOptOut && <Badge value="bad">Opted out</Badge>}
                              {!detail.restricted && <Badge value="neutral">Eligible</Badge>}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="lead-library-section">
            <h3>Preview (first {formatCount(job.preview?.length ?? 0)})</h3>
            {job.preview && job.preview.length > 0 ? (
              <div className="table-scroll">
                <table className="lead-library-table">
                  <thead>
                    <tr>
                      <th>Company</th>
                      <th>Country</th>
                      <th>City</th>
                      <th>Industry</th>
                      <th>Quality</th>
                      <th>Priority</th>
                      <th>Contact title</th>
                    </tr>
                  </thead>
                  <tbody>
                    {job.preview.map((row, index) => (
                      <tr key={`${row.name}-${index}`}>
                        <td>{row.name}</td>
                        <td>{row.country}</td>
                        <td>{row.city || '—'}</td>
                        <td>{row.industry || '—'}</td>
                        <td>Q{row.quality}</td>
                        <td>{row.priority || '—'}</td>
                        <td>{row.contact_title || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No matching companies to preview.</p>
            )}
          </div>

          <div className="lead-library-cost-box">
            {job.qualification_estimate ? (
              job.qualification_estimate.cost_usd !== null ? (
                <p>
                  Estimated qualification cost for{' '}
                  <strong>
                    {formatCount(job.qualification_estimate.count)}{' '}
                    {pluralCompanies(job.qualification_estimate.count)}
                  </strong>{' '}
                  ({job.qualification_estimate.model}):{' '}
                  <strong>{formatUsd(job.qualification_estimate.cost_usd)}</strong>. Importing
                  itself uses no AI.
                </p>
              ) : (
                <p>
                  Qualification model: <strong>{job.qualification_estimate.model}</strong> (price
                  not set in Settings → AI cost). Importing itself uses no AI.
                </p>
              )
            ) : (
              <p>No qualification model is configured yet. Importing itself uses no AI.</p>
            )}
          </div>

          <label className="lead-library-choice lead-library-overlap-toggle">
            <input
              type="checkbox"
              checked={resultIncludeOverlaps}
              disabled={busy || readOnly}
              onChange={(e) => void previewSelection(e.target.checked, [])}
            />
            <span>
              Include companies already in another project ({formatCount(job.overlaps)} available)
            </span>
          </label>

          <div className="lead-library-actions">
            <ActionWithTip id="library.add">
              <button
                type="button"
                className="button primary"
                disabled={!canCancelJob || readyAddableCount === 0}
                onClick={() => void addMatches()}
              >
                Add {formatCount(readyAddableCount)} {pluralCompanies(readyAddableCount)}
              </button>
            </ActionWithTip>
            <ActionWithTip id="library.cancel">
              <button
                type="button"
                className="button secondary"
                disabled={!canCancelJob}
                onClick={() => void cancelJob()}
              >
                Cancel
              </button>
            </ActionWithTip>
          </div>
        </section>
      )}

      {job && job.status === 'ADDING' && (
        <section className="panel lead-library-status" aria-live="polite">
          <Spinner text="Adding companies to the project…" />
          <dl className="lead-library-counters">
            <div>
              <dt>Added so far</dt>
              <dd>{formatCount(job.added)}</dd>
            </div>
            {job.skipped > 0 && (
              <div>
                <dt>Skipped</dt>
                <dd>{formatCount(job.skipped)}</dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {job && job.status === 'DONE' && (
        <section className="panel lead-library-done" aria-live="polite">
          <div className="lead-library-done-head">
            <CheckCircle2 size={22} aria-hidden="true" />
            <h2>
              Added {formatCount(job.added)} {pluralCompanies(job.added)}
            </h2>
          </div>
          {job.skipped > 0 && (
            <p className="muted">
              {formatCount(job.skipped)} {pluralCompanies(job.skipped)} skipped (already present or
              ineligible).
            </p>
          )}
          <div className="lead-library-actions">
            <ActionWithTip id="library.view_imported">
              <a className="button primary" href={leadsJobHref(jobProjectId, job.id)}>
                View imported companies
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            </ActionWithTip>
            <ActionWithTip id="library.new_search">
              <button type="button" className="button secondary" onClick={resetSearch}>
                <RotateCcw size={15} aria-hidden="true" />
                Start another search
              </button>
            </ActionWithTip>
          </div>
        </section>
      )}

      {job &&
        (job.status === 'FAILED' || job.status === 'EXPIRED' || job.status === 'CANCELLED') && (
          <section className="panel lead-library-ended" aria-live="polite">
            <div className="lead-library-ended-head">
              {job.status === 'FAILED' ? (
                <XCircle size={20} aria-hidden="true" />
              ) : (
                <AlertTriangle size={20} aria-hidden="true" />
              )}
              <h2>
                {job.status === 'FAILED'
                  ? 'Import stopped'
                  : job.status === 'EXPIRED'
                    ? 'Search result expired'
                    : 'Search cancelled'}
              </h2>
            </div>
            <p>
              {job.last_error ||
                (job.status === 'EXPIRED'
                  ? 'This result expired 24 hours after it was found.'
                  : job.status === 'CANCELLED'
                    ? 'This search was cancelled.'
                    : 'The Lead Library search failed. Try again.')}
            </p>
            {job.added > 0 && (
              <p>
                Added {formatCount(job.added)} {pluralCompanies(job.added)} before stopping.{' '}
                <a className="text-button" href={leadsJobHref(jobProjectId, job.id)}>
                  View imported companies
                </a>
              </p>
            )}
            <div className="lead-library-actions">
              <ActionWithTip id="library.new_search">
                <button type="button" className="button primary" onClick={resetSearch}>
                  <RotateCcw size={15} aria-hidden="true" />
                  Start another search
                </button>
              </ActionWithTip>
            </div>
          </section>
        )}
    </section>
  );
}

export default LeadLibrary;
