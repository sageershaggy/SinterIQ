import { providerBusyMessage } from '../shared/provider-busy';
import { TipButton } from './ui/InfoTip';
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleStop, History, LoaderCircle, RotateCw, X } from 'lucide-react';
import type { Project } from '../shared/types';
import {
  currentChecks,
  type QualificationJob as Job,
  type QualificationJobScope,
  type QualificationJobState,
} from '../shared/qualification-jobs';
import { api, json } from './api';
import { analysisChanged, analysisChangedEvent } from './analysisActivity';
import { QualificationConfirm } from './QualificationConfirm';
import { ActionWithTip, Alert } from './ui';
import { useViewAs } from './ViewAs';
import './QualificationJob.css';

/** How often a running job is read. The page around it is not reloaded. */
const POLL_MS = 3000;
const leads = (n: number) => n + (n === 1 ? ' lead' : ' leads');
const processed = (job: Job) => job.done + job.failed + job.skipped;
/** The decisions a job reached, in the words the lead list uses. */
const outcomeLine = (job: Job) =>
  [
    job.outcomes.QUALIFIED + ' qualified',
    job.outcomes.NOT_A_TARGET + ' not a target',
    job.outcomes.NEEDS_REVIEW + ' need review',
    ...(job.failed ? [job.failed + ' failed'] : []),
    ...(job.skipped ? [job.skipped + ' skipped'] : []),
  ].join(' · ');

/** A finished job's summary stays until this browser dismisses it. */
const seenKey = (projectId: number) => 'innovista:qualification-job-seen:' + projectId;
function seenJob(projectId: number) {
  try {
    return Number(localStorage.getItem(seenKey(projectId))) || 0;
  } catch {
    return 0;
  }
}

/**
 * The project's qualification job (server/qualification-jobs.ts): its progress while it runs,
 * for everyone on the project, with Stop for whoever started it and administrators; its outcome
 * once it ends; and, while results are mixed across training versions, the way to start one.
 * The lead list shows it above the table; the Training page beside the live version.
 */
export function QualificationJob({
  project,
  refresh = 0,
  notify,
  onShowResults,
  variant = 'list',
  openScope = null,
  onOpenScopeHandled,
}: {
  project: Project;
  /** Changes when the page around it reloaded its leads, so the counts follow. */
  refresh?: number;
  notify: (text: string) => void;
  /** Loads the page's list again. Only ever called when the person asks for the new results. */
  onShowResults?: () => void;
  variant?: 'list' | 'training';
  /** Opens the existing start dialog for this scope once counts for the active version are ready. */
  openScope?: QualificationJobScope | null;
  onOpenScopeHandled?: () => void;
}) {
  const { readOnly, readOnlyTip, effectiveUser } = useViewAs();
  const base = '/projects/' + project.id + '/qualification-jobs';
  const [state, setState] = useState<QualificationJobState | null>(null),
    [starting, setStarting] = useState<QualificationJobScope | null>(null),
    [stopping, setStopping] = useState(false),
    [error, setError] = useState(''),
    [seen, setSeen] = useState(() => seenJob(project.id));
  const canStart = effectiveUser.role === 'admin' && state?.can_start_project_wide && !readOnly;
  const job = state?.job || null;
  const running = job?.status === 'RUNNING';
  // Started or stopped elsewhere (the header's indicator): read it again at once.
  const [changed, setChanged] = useState(0);
  useEffect(() => {
    const bump = () => setChanged((n) => n + 1);
    window.addEventListener(analysisChangedEvent, bump);
    return () => window.removeEventListener(analysisChangedEvent, bump);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api<QualificationJobState>(base + '/current', { signal: controller.signal })
      .then((data) => !controller.signal.aborted && setState(data))
      .catch(() => undefined);
    return () => {
      controller.abort();
    };
  }, [base, refresh, changed, project.active_version, project.revision]);
  useEffect(() => {
    if (!canStart || !openScope || !state) return;
    if (state.training_version !== project.active_version) return;
    setError('');
    setStarting(openScope);
    onOpenScopeHandled?.();
  }, [canStart, openScope, state, project.active_version]);

  useEffect(() => {
    if (!running) return;
    let cancelled = false;
    let inFlight = false;
    let controller: AbortController | null = null;
    const timer = setInterval(() => {
      if (inFlight || cancelled) return;
      inFlight = true;
      controller = new AbortController();
      api<QualificationJobState>(base + '/current', { signal: controller.signal })
        .then((data) => !cancelled && setState(data))
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    }, POLL_MS);
    return () => {
      cancelled = true;
      controller?.abort();
      clearInterval(timer);
    };
  }, [base, running]);
  // The list never reloads by itself, because people work in it while a job runs. This counts what
  // it does not show yet, and the person loads it when ready.
  const [shown, setShown] = useState<{ id: number; done: number } | null>(null);
  const latest = useRef(job);
  latest.current = job;
  useEffect(() => {
    if (latest.current) setShown({ id: latest.current.id, done: latest.current.done });
  }, [refresh]);
  useEffect(() => {
    // Results from before the page opened are in the list already.
    if (state && !shown) setShown({ id: job?.id ?? 0, done: job?.done ?? 0 });
  }, [state, shown]);
  const fresh = job && shown ? job.done - (shown.id === job.id ? shown.done : 0) : 0;
  const showResults = onShowResults && fresh > 0 && (
    <TipButton
      tip="Load the list again with the new results. It never reloads by itself while companies are checked."
      type="button"
      className="button secondary"
      onClick={onShowResults}
    >
      <RotateCw size={15} />
      Show {fresh} new {fresh === 1 ? 'result' : 'results'}
    </TipButton>
  );
  const reported = useRef<{ id: number; running: boolean } | null>(null);
  useEffect(() => {
    if (!job) return;
    const last = reported.current;
    reported.current = { id: job.id, running };
    if (last?.id === job.id && last.running && !running) {
      notify(
        (job.status === 'DONE' ? 'Qualification finished: ' : 'Qualification stopped: ') +
          outcomeLine(job) +
          '.',
      );
    }
  }, [state]);

  async function stop() {
    if (!job) return;
    setStopping(true);
    setError('');
    try {
      const next = await api<QualificationJobState>(base + '/' + job.id + '/stop', {
        method: 'POST',
        body: json({}),
      });
      setState(next);
      analysisChanged();
      notify(
        next.job?.status === 'RUNNING'
          ? 'Stopping after current checks finish.'
          : 'Qualification stopped.',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStopping(false);
    }
  }
  function dismiss(id: number) {
    try {
      localStorage.setItem(seenKey(project.id), String(id));
    } catch {
      // A browser that keeps nothing simply shows the summary again next time.
    }
    setSeen(id);
  }

  if (!state) return null;
  const { counts } = state;
  const requalify = !running && state.ready && counts.requalify > 0;
  const startButton = (scope: QualificationJobScope, text: string) => (
    <ActionWithTip id={variant === 'training' ? 'training.requalify' : 'companies.qualify_all'}>
      <button
        type="button"
        className="button secondary"
        disabled={readOnly}
        title={readOnly ? readOnlyTip : undefined}
        onClick={() => {
          setError('');
          setStarting(scope);
        }}
      >
        <RotateCw size={15} />
        {text}
      </button>
    </ActionWithTip>
  );
  return (
    <>
      {error && <Alert>{error}</Alert>}
      {job && running && (
        <section className="job-panel is-running" aria-label={job.task === 'dna' ? 'DNA checks in progress' : 'Qualification in progress'}>
          <div className="job-panel-head">
            <LoaderCircle size={19} className="spin" aria-hidden="true" />
            <div>
              <strong>
                {job.task === 'dna'
                  ? `DNA checks: ${processed(job)} of ${job.total}`
                  : `Processed ${processed(job)} of ${job.total} on training v${job.training_version}`}
              </strong>
              <small>
                Started by {job.created_by}. Checks continue if you close this page.
                {job.task !== 'dna' && variant === 'training' && ' Saving a rule change stops it.'}
              </small>
            </div>
            {showResults}
            {job.can_stop && (
              <TipButton
                tip="Stop after current checks finish."
                type="button"
                className="button danger"
                disabled={readOnly || stopping || job.stopping}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => void stop()}
              >
                <CircleStop size={15} />
                {job.stopping ? 'Stopping…' : job.task === 'dna' ? 'Stop this import' : 'Stop analysis'}
              </TipButton>
            )}
          </div>
          <div
            className="job-progress"
            role="progressbar"
            aria-label="Leads processed"
            aria-valuemin={0}
            aria-valuemax={job.total}
            aria-valuenow={processed(job)}
          >
            <i style={{ width: (job.total ? (processed(job) / job.total) * 100 : 0) + '%' }} />
          </div>
          <small className="job-panel-detail">
            {[
              job.provider_reset_at ? providerBusyMessage(job.provider_reset_at) : '',
              currentChecks(job),
              job.done + ' done',
              job.failed ? job.failed + ' failed' : '',
              job.skipped ? job.skipped + ' already current' : '',
              job.stopping ? 'finishing current checks' : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </section>
      )}
      {job && !running && job.id !== seen && (
        <section
          className={'job-panel ' + (job.status === 'DONE' ? 'is-done' : 'is-stopped')}
          role="status"
        >
          <div className="job-panel-head">
            {job.status === 'DONE' ? (
              <CheckCircle2 size={19} aria-hidden="true" />
            ) : (
              <CircleStop size={19} aria-hidden="true" />
            )}
            <div>
              <strong>
                {job.status === 'DONE'
                  ? 'Qualification finished on training v' + job.training_version
                  : 'Qualification stopped after ' +
                    processed(job) +
                    ' of ' +
                    leads(job.total) +
                    ' on training v' +
                    job.training_version}
              </strong>
              <small>
                {outcomeLine(job)}
                {job.status === 'STOPPED' && job.stop_reason ? '. ' + job.stop_reason : ''}
              </small>
            </div>
            {showResults}
            <button
              type="button"
              className="icon-button"
              aria-label="Dismiss this summary"
              title="Dismiss"
              onClick={() => dismiss(job.id)}
            >
              <X size={17} />
            </button>
          </div>
          {job.failures.length > 0 && (
            <ul className="job-failures">
              {job.failures.map((failure) => (
                <li key={failure.lead_id}>
                  <strong>{failure.lead_name}</strong> — {failure.error}
                </li>
              ))}
              {job.failed > job.failures.length && (
                <li>…and {job.failed - job.failures.length} more.</li>
              )}
            </ul>
          )}
        </section>
      )}
      {requalify && variant === 'list' && (
        <div className="inline-notice job-banner">
          <History size={20} />
          <span>
            <strong>
              {leads(counts.requalify)} {counts.requalify === 1 ? 'was' : 'were'} qualified on
              earlier training or changed since.
            </strong>{' '}
            Results stay mixed until {counts.requalify === 1 ? 'it is' : 'they are'} requalified on
            training v{state.training_version}.
          </span>
          {canStart ? (
            startButton('stale', 'Requalify ' + leads(counts.requalify))
          ) : (
            <small>Ask an administrator to requalify them.</small>
          )}
        </div>
      )}
      {variant === 'training' && !running && state.ready && counts.total > 0 && (
        <div className="job-training-line">
          {requalify ? (
            <span>
              {leads(counts.requalify)} {counts.requalify === 1 ? 'was' : 'were'} qualified on an
              earlier version.
            </span>
          ) : (
            <span>Every analysed lead is on this version.</span>
          )}
          {!canStart ? (
            requalify && <small>Ask an administrator to requalify them.</small>
          ) : requalify ? (
            startButton('stale', 'Requalify ' + leads(counts.requalify))
          ) : (
            // Rules can change outside a new version (a release changes how they are applied),
            // so an administrator can still redo every lead once.
            <ActionWithTip id="training.requalify">
              <button
                type="button"
                className="text-button"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setStarting('all')}
              >
                Requalify every lead…
              </button>
            </ActionWithTip>
          )}
        </div>
      )}
      {canStart && starting && (
        <ProjectQualification
          projectId={project.id}
          state={state}
          initial={starting}
          onClose={() => setStarting(null)}
          onStarted={(next) => {
            setStarting(null);
            setState(next);
            analysisChanged();
            if (next.job) {
              reported.current = { id: next.job.id, running: true };
              setShown({ id: next.job.id, done: 0 });
              notify(
                'Qualifying ' +
                  leads(next.job.total) +
                  ' on the server. You can leave this page.',
              );
            }
          }}
        />
      )}
    </>
  );
}

/**
 * Which leads to requalify, with live counts. It says plainly what the job costs and that it can
 * be stopped, because it spends an AI analysis on every lead it covers.
 */
export function ProjectQualification({
  projectId,
  state,
  initial,
  onClose,
  onStarted,
}: {
  projectId: number;
  state: QualificationJobState;
  initial: QualificationJobScope;
  onClose: () => void;
  onStarted: (state: QualificationJobState) => void;
}) {
  const { requalify, raw, total } = state.counts;
  // Leads already Qualified on this training keep their result unless chosen explicitly.
  const qualified = state.counts.qualified ?? 0;
  const [includeQualified, setIncludeQualified] = useState(false);
  const options: Array<{
    scope: QualificationJobScope;
    label: string;
    hint: string;
    count: number;
  }> = [
    {
      scope: 'stale',
      label: 'Leads needing requalification (' + requalify + ')',
      hint: 'Qualified on earlier training, or edited since their last analysis.',
      count: requalify,
    },
    {
      scope: 'stale_and_raw',
      label: 'Also leads never analysed (+' + raw + ')',
      hint: leads(requalify + raw) + ' in all.',
      count: raw ? requalify + raw : 0,
    },
    {
      scope: 'all',
      label:
        'Every lead in the project (' +
        (includeQualified ? total : total - qualified) +
        ') — after changing the rules',
      hint: includeQualified
        ? 'Current results are redone too, including leads already Qualified on this training.'
        : 'Current results are redone too, except ' +
          leads(qualified) +
          ' already Qualified on this training. Research already done is reused.',
      count: includeQualified ? total : total - qualified,
    },
  ];
  const [scope, setScope] = useState<QualificationJobScope>(
    options.find((option) => option.scope === initial && option.count)?.scope ||
      options.find((option) => option.count)?.scope ||
      'all',
  );
  const count = options.find((option) => option.scope === scope)?.count || 0;
  return (
    <QualificationConfirm
      title="Requalify leads"
      projectId={projectId}
      projectWide
      count={count}
      label={'Requalify ' + leads(count)}
      onClose={onClose}
      selection={{ scope, include_qualified: scope === 'all' && includeQualified }}
      onConfirm={async (confirmation) => {
        onStarted(
          await api<QualificationJobState>('/projects/' + projectId + '/qualification-jobs', {
            method: 'POST',
            body: json({
              scope,
              ...confirmation,
              include_qualified: scope === 'all' && includeQualified,
            }),
          }),
        );
      }}
    >
      <p className="muted">
        The leads you choose are analysed against training v{state.training_version} on the server,
        so you can leave this page. Each lead is a full AI analysis and uses AI
        credits. It can be stopped at any time; leads already done keep their new result. Archived
        leads are left out.
      </p>
      <div className="job-scopes" role="radiogroup" aria-label="Which leads">
        {options.map((option) => (
          <label key={option.scope} className={'job-scope' + (option.count ? '' : ' is-empty')}>
            <input
              type="radio"
              name="job-scope"
              checked={scope === option.scope}
              disabled={!option.count}
              onChange={() => setScope(option.scope)}
            />
            <span>
              <strong>{option.label}</strong>
              <small>{option.hint}</small>
            </span>
          </label>
        ))}
      </div>
      {scope === 'all' && qualified > 0 && (
        <label className="job-include">
          <input
            type="checkbox"
            checked={includeQualified}
            onChange={(event) => setIncludeQualified(event.target.checked)}
          />
          <span>Also redo the {leads(qualified)} already Qualified on this training</span>
        </label>
      )}
    </QualificationConfirm>
  );
}
