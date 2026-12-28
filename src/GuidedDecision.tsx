import { isLeadLocked } from './GateLock';
import { TipButton } from './ui/InfoTip';
import { useRef, useEffect, useState, type FormEvent } from 'react';
import { Sparkles, WandSparkles } from 'lucide-react';
import { fitVerdict, type Decision, type Lead, type Run, type User } from '../shared/types';
import { notFitReasons, type NotFitReason } from '../shared/qualify';
import type { Stage } from '../shared/stages';
import { api, json, label } from './api';
import { ActionWithTip, Alert, ListLoadError, Spinner } from './ui';
import './GuidedDecision.css';

function saveDecision(
  base: string,
  stage: Stage,
  runId: number,
  choice: Decision,
  notes = '',
  reason?: NotFitReason | null,
) {
  const reject = choice === 'NOT_A_TARGET';
  return api<Lead>(base + '/check-decision', {
    method: 'POST',
    body: json({
      decision: reject ? 'NOT_A_FIT' : choice,
      from_stage: stage,
      run_id: runId,
      ...(reject ? { reason } : {}),
      reason_text: notes.trim(),
    }),
  });
}

export function ContactUnlock({
  lead,
  base,
  user,
  readOnly,
  onQualified,
  notify,
}: {
  lead: Lead;
  base: string;
  user: User;
  readOnly: boolean;
  onQualified: (updated: Lead) => void;
  notify: (message: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const stage = lead.stage || lead.pipeline_status;
  const run = lead.runs?.find((item) => item.id === lead.latest_run_id);
  if (
    !isLeadLocked(lead) ||
    lead.archived_at ||
    lead.stale ||
    (stage !== 'NEW' && stage !== 'ASSIGNED') ||
    !run ||
    fitVerdict(run.result.decision, run.result.score) !== 'QUALIFIED'
  ) return null;

  const canDecide =
    !readOnly &&
    (user.role === 'admin' ||
      (stage === 'ASSIGNED' && user.role === 'researcher' && lead.assigned_to === user.id));
  return (
    <div className="check-actions">
      <span>
        Check says Qualified.{' '}
        {canDecide
          ? 'Mark qualified to unlock contacts.'
          : 'Ask a Manager to mark it qualified to unlock contacts.'}
      </span>
      {canDecide && (
        <ActionWithTip id="company.decision_qualify">
          <button
            type="button"
            className="button primary small"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              setError('');
              try {
                const updated = await saveDecision(base, stage, run.id, 'QUALIFIED');
                notify(lead.name + ' · Qualified');
                onQualified(updated);
              } catch (e) {
                setError((e as Error).message);
                setPending(false);
              }
            }}
          >
            {pending ? 'Saving…' : 'Mark qualified'}
          </button>
        </ActionWithTip>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

const choices = [
  ['QUALIFIED', 'Qualify', 'Move to Qualified. Check the company before sending.'],
  ['NOT_A_TARGET', 'Not a fit', 'Remove from active lists and block outreach.'],
  ['NEEDS_REVIEW', 'Needs research', 'Keep the current stage and leave outreach locked.'],
] as const;

export function GuidedDecision({
  run,
  lead,
  threshold,
  canDecide,
  readOnly,
  base,
  stage,
  onChanged,
  onQualified,
  notify,
  onInspect,
  showTrainingVersion = true,
}: {
  run: Run;
  lead: Lead;
  threshold: number;
  canDecide: boolean;
  readOnly: boolean;
  base: string;
  stage: Stage;
  onChanged: () => void;
  onQualified: (updated: Lead) => void;
  onInspect?: (section: 'evidence' | 'history') => void;
  notify: (s: string) => void;
  showTrainingVersion?: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const [choice, pick] = useState<Decision | null>(null);
  const [reason, setReason] = useState<NotFitReason | null>(null);
  const [notes, write] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const r = run.result,
    ai = fitVerdict(r.decision, r.score);
  const exclusion = r.exclusions.find((x) => x.outcome === 'MATCH');
  const positive = r.criteria.find((x) => x.outcome === 'MATCH');
  const negative = exclusion || r.criteria.find((x) => x.outcome === 'NO_MATCH');
  const missing =
    r.blockers?.[0] || r.gaps[0] || r.criteria.find((x) => x.outcome === 'UNKNOWN')?.criterion;
  const draft = (
    ai === 'NEEDS_REVIEW'
      ? missing || r.summary
      : ai === 'NOT_A_TARGET'
        ? negative?.evidence || r.summary
        : positive?.evidence || r.summary
  ).slice(0, 300);
  const override = !!choice && ai !== choice,
    reject = choice === 'NOT_A_TARGET';
  const required = override || choice === 'NEEDS_REVIEW' || (reject && reason === 'Other');
  const disabled = pending || readOnly || !canDecide;
  const hint = !choice
    ? 'Select a decision to continue.'
    : reject && !reason
      ? 'Choose a reason.'
      : required && !notes.trim()
        ? 'Add a comment to continue.'
        : '';
  const last = lead.reviews?.[0];
  function choose(next: Decision) {
    if (next !== choice && notes === draft) write('');
    pick(next);
    setError('');
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!choice || disabled || hint) return;
    setPending(true);
    setError('');
    try {
      const updated = await saveDecision(base, stage, run.id, choice, notes, reason);
      notify(lead.name + ' · ' + label(choice));
      if (choice === 'QUALIFIED') onQualified(updated);
      else onChanged();
    } catch (e) {
      setError((e as Error).message);
      setPending(false);
    }
  }
  return (
    <div className="guide-layout">
      <section aria-label="AI recommendation">
        <div className="guide-title">
          <Sparkles size={17} /> AI recommendation
        </div>
        <div className="guide-summary">
          <strong
            className="guide-gauge"
            style={{
              background: `radial-gradient(closest-side, var(--card-surface) 84%, transparent 86%), conic-gradient(${ai === 'QUALIFIED' ? 'var(--guide-pass)' : 'var(--guide-below)'} ${r.score}%, var(--guide-track) 0)`,
            }}
          >
            {r.score}
            <small>out of 100</small>
          </strong>
          <div>
            <h3>{label(ai)}</h3>
            <small>
              Qualified from 70 · Team target {threshold}
              {showTrainingVersion ? ` · Training v${run.training_version}` : ''}
            </small>
          </div>
        </div>
        <p>{r.summary}</p>
        {canDecide && (
          <div className="guide-action">
            <strong>
              <WandSparkles size={16} /> Suggested next step
            </strong>
            <p>
              {ai === 'NOT_A_TARGET'
                ? 'Check the mismatch and record why this company is outside the campaign.'
                : ai === 'NEEDS_REVIEW'
                  ? 'Verify missing evidence before deciding.'
                  : 'Confirm the evidence, then choose a brand after qualification.'}
            </p>
            <TipButton
              tip="Prepare a suggested decision for you to review."
              className="button secondary small"
              type="button"
              disabled={disabled}
              onClick={() => {
                choose(ai);
                if (ai === 'NOT_A_TARGET' && !reason) setReason('Other');
                if (!notes.trim()) write(draft);
                requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'nearest' }));
              }}
            >
              {ai === 'NOT_A_TARGET'
                ? 'Draft reason'
                : ai === 'NEEDS_REVIEW'
                  ? 'Draft research note'
                  : 'Prepare qualification'}
            </TipButton>
          </div>
        )}
        <dl>
          {(
            [
              ['Supports', positive?.evidence],
              ['Against', negative?.evidence],
              ['Unknown', missing],
            ] as const
          ).map(([name, detail]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{detail || 'None recorded'}</dd>
            </div>
          ))}
        </dl>
        {onInspect && (
          <div className="guide-links">
            <TipButton
              tip="Inspect the evidence behind the recommendation."
              type="button"
              className="text-button"
              data-readonly-allow="1"
              onClick={() => onInspect('evidence')}
            >
              Review supporting evidence
            </TipButton>
            <TipButton
              tip="Review earlier decisions for this company."
              type="button"
              className="text-button"
              data-readonly-allow="1"
              onClick={() => onInspect('history')}
            >
              Decision history
            </TipButton>
          </div>
        )}
      </section>
      <section ref={panel}>
        <div className="guide-heading">
          <h3>Your decision</h3>
          <span>{last?.decision === 'NEEDS_REVIEW' ? 'Research requested' : 'Pending'}</span>
        </div>
        {last?.decision === 'NEEDS_REVIEW' && (
          <div className="guide-action">
            <strong>Research requested by {last.created_by}</strong>
            <p>{last.notes}</p>
          </div>
        )}
        {!canDecide ? (
          <p>Only the assigned BDA or a Manager can decide.</p>
        ) : (
          <form onSubmit={save}>
            <fieldset disabled={disabled}>
              <legend>Choose what happens to this company.</legend>
              {choices.map(([id, title, help]) => (
                <label className="guide-option" key={id}>
                  <input
                    name="choice"
                    type="radio"
                    checked={choice === id}
                    onChange={() => choose(id)}
                  />
                  <span>
                    <strong>{title}</strong>
                    <small>{help}</small>
                  </span>
                </label>
              ))}
              {reject && (
                <fieldset>
                  <legend>Reason · Required</legend>
                  <div className="guide-chips">
                    {notFitReasons.map((item) => (
                      <button
                        key={item}
                        type="button"
                        aria-pressed={item === reason}
                        onClick={() => setReason(item)}
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                </fieldset>
              )}
              <label>
                {override
                  ? 'Why do you disagree with the AI?'
                  : choice === 'NEEDS_REVIEW'
                    ? 'What needs checking?'
                    : 'Comment'}{' '}
                · {required ? 'Required' : 'Optional'}
                <textarea
                  rows={3}
                  maxLength={300}
                  required={required}
                  value={notes}
                  onChange={(e) => write(e.target.value)}
                  placeholder="Leave a note for your team…"
                />
              </label>
              <small aria-live="polite">
                {hint} <span className="guide-count">{notes.length}/300</span>
              </small>
              {error && <Alert>{error}</Alert>}
              <ActionWithTip
                id={
                  reject
                    ? 'company.decision_not_fit'
                    : choice === 'NEEDS_REVIEW'
                      ? 'company.decision_review'
                      : 'company.decision_qualify'
                }
              >
                <button className="button primary" disabled={!!hint || disabled}>
                  {pending
                    ? 'Saving…'
                    : reject
                      ? 'Mark as not a fit'
                      : choice === 'NEEDS_REVIEW'
                        ? 'Save research note'
                        : choice === 'QUALIFIED'
                          ? override || r.score < threshold
                            ? 'Qualify anyway'
                            : 'Mark as qualified'
                          : 'Save decision'}
                </button>
              </ActionWithTip>
            </fieldset>
          </form>
        )}
      </section>
    </div>
  );
}

type Comparison = { recommendation: Decision; choice: Decision; total: number };
export function DecisionInsights({ projectId, refresh }: { projectId: number; refresh: number }) {
  const [rawRows, setRows] = useState<Comparison[]>([]);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const loaded = loadedProject === projectId;
  const rows = loaded ? rawRows : [];
  useEffect(() => {
    let active = true;
    setError('');
    api<Comparison[]>('/projects/' + projectId + '/decision-insights')
      .then((data) => {
        if (active) {
          setRows(data);
          setLoadedProject(projectId);
          setError('');
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [projectId, refresh, retryKey]);
  const total = rows.reduce((n, x) => n + x.total, 0);
  const overrides = rows.reduce((n, x) => n + (x.recommendation === x.choice ? 0 : x.total), 0);
  return (
    <details>
      <summary>
        {loaded
          ? `AI agreement · ${total - overrides} of ${total} reviewed checks`
          : 'AI agreement'}
      </summary>
      {error && (
        <ListLoadError
          what="AI agreement"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {!loaded && !error ? (
        <Spinner text="Loading AI agreement…" />
      ) : loaded ? (
        <>
          <p>
            Latest recorded review per check. Agreement measures team decisions, not conversion
            accuracy.
          </p>
          {rows.map((x) => (
            <p key={x.recommendation + x.choice}>
              AI suggested {label(x.recommendation)} → Team chose {label(x.choice)} · {x.total}
            </p>
          ))}
        </>
      ) : null}
    </details>
  );
}
