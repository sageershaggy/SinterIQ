import { useState } from 'react';
import { Check, Lock, X } from 'lucide-react';
import { defaultQualifyThreshold, meetsThreshold } from '../shared/qualify';
import { defaultStage, type Stage } from '../shared/stages';
import { qualifiedFloor, type Lead, type Run, type User } from '../shared/types';
import { api, json } from './api';
import { AssignDialog } from './AssignDialog';
import { NotFitDialog } from './NotFitDialog';
import { Alert, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './CheckCompany.css';

interface DecisionPoint {
  label: string;
  met: boolean;
  reason: string;
}

/**
 * Step 3 check gate and decision card on the company page:
 * - Unowned company -> "Nobody has this company yet" with "Take it" (BDA) / "Assign" (Manager).
 * - Owned company without a current check -> "Check this company before contacting it" with
 *   "Check the company" (running POST .../qualify).
 * - Company with a current check -> "Do we contact <company>?" with real run criteria +
 *   "Score of <threshold> or more", and "Mark as qualified" / "Qualify anyway" / "Not a fit".
 * Sales sees the explanation text without action buttons.
 */
export function CheckCompany({
  projectId,
  base,
  lead,
  user,
  ready,
  onTraining,
  onChanged,
  onQualified,
  notify,
}: {
  projectId: number;
  base: string;
  lead: Lead;
  user: User;
  ready: boolean;
  onTraining: () => void;
  onChanged: () => void;
  /** Called after the company is marked qualified, so the page can open the Outreach tab. */
  onQualified: (updated: Lead) => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [checking, setChecking] = useState(false);
  const [taking, setTaking] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [notFitOpen, setNotFitOpen] = useState(false);
  const [error, setError] = useState('');

  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;
  if (lead.archived_at) return null;
  if (stage !== 'NEW' && stage !== 'ASSIGNED') return null;

  const isSales = user.role === 'sales';
  const isAdmin = user.role === 'admin';
  const canDecide = isAdmin || (user.role === 'researcher' && lead.assigned_to === user.id);
  const threshold = lead.qualify_threshold ?? defaultQualifyThreshold;
  const latestRun: Run | undefined =
    lead.latest_run_id !== null
      ? lead.runs?.find((r) => r.id === lead.latest_run_id) ?? lead.runs?.[0]
      : undefined;
  const hasCurrentCheck = Boolean(lead.latest_run_id && !lead.stale && latestRun);

  async function takeCompany() {
    setTaking(true);
    setError('');
    try {
      await api('/projects/' + projectId + '/leads/' + lead.id + '/assignment', {
        method: 'PUT',
        body: json({ account_id: user.id }),
      });
      notify('You have ' + lead.name + ' now. Next: check it.');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTaking(false);
    }
  }

  async function runCheck() {
    if (!ready) {
      onTraining();
      return;
    }
    setChecking(true);
    setError('');
    try {
      const { result } = await api<{ result: Run['result'] }>(base + '/check', {
        method: 'POST',
        body: json({}),
      });
      notify(lead.name + ' scored ' + result.score);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  }

  async function markQualifiedNow() {
    setDeciding(true);
    setError('');
    try {
      const updated = await api<Lead>(base + '/check-decision', {
        method: 'POST',
        body: json({ decision: 'QUALIFIED', from_stage: stage }),
      });
      notify(lead.name + ' is qualified. Emails and calls are open.');
      onQualified(updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeciding(false);
    }
  }

  // Decision card: current check exists and company is ready for a decision (Assigned, or New for Manager).
  const showDecisionCard = hasCurrentCheck && (stage === 'ASSIGNED' || isAdmin);

  if (showDecisionCard && latestRun) {
    const score = lead.score;
    const scoreGood = meetsThreshold(score, threshold);
    const inReviewBand = score !== null && score >= qualifiedFloor && score < threshold;
    const points: DecisionPoint[] = [
      ...latestRun.result.criteria.map((item) => ({
        label: item.criterion,
        met: item.outcome === 'MATCH',
        reason:
          item.outcome === 'UNKNOWN'
            ? 'Unable to verify' + (item.evidence ? ' — ' + item.evidence : '')
            : item.evidence,
      })),
      {
        label: 'Score of ' + threshold + ' or more',
        met: scoreGood,
        reason:
          score === null
            ? 'Not scored'
            : inReviewBand
              ? 'Score ' + score + ' · Score to review'
              : 'Score ' + score,
      },
    ];
    const metCount = points.filter((p) => p.met).length;

    const qualifyBtn = (
      <button
        type="button"
        className={'button ' + (scoreGood ? 'primary' : 'secondary')}
        disabled={readOnly || deciding}
        title={readOnly ? readOnlyTip : undefined}
        onClick={() => void markQualifiedNow()}
      >
        {deciding ? <Spinner text="Saving…" /> : scoreGood ? 'Mark as qualified' : 'Qualify anyway'}
      </button>
    );
    const notFitBtn = (
      <button
        type="button"
        className={'button ' + (scoreGood ? 'secondary' : 'primary')}
        disabled={readOnly || deciding}
        title={readOnly ? readOnlyTip : undefined}
        onClick={() => setNotFitOpen(true)}
      >
        Not a fit
      </button>
    );

    return (
      <section className="check-card" aria-label={'Do we contact ' + lead.name + '?'}>
        <div className="check-card-head">
          <h3>Do we contact {lead.name}?</h3>
          <p className="check-card-sub">
            {metCount} of {points.length} points met
          </p>
        </div>
        {error && <Alert>{error}</Alert>}
        <ul className="check-criteria">
          {points.map((point, index) => (
            <li key={index} className="check-criterion">
              <span className={'check-chip ' + (point.met ? 'is-met' : 'is-not-met')}>
                {point.met ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
                {point.met ? 'Met' : 'Not met'}
              </span>
              <div className="check-criterion-body">
                <strong>{point.label}</strong>
                {point.reason && <span>{point.reason}</span>}
              </div>
            </li>
          ))}
        </ul>
        {canDecide ? (
          <div className="check-actions">
            {scoreGood ? (
              <>
                {qualifyBtn}
                {notFitBtn}
              </>
            ) : (
              <>
                {notFitBtn}
                {qualifyBtn}
              </>
            )}
          </div>
        ) : !isSales ? (
          <p className="check-card-sub">
            Only {lead.assigned_to_name || 'the person who has this company'}, or a Manager, can
            decide.
          </p>
        ) : null}
        {notFitOpen && (
          <NotFitDialog
            base={base}
            lead={lead}
            notify={notify}
            onClose={() => setNotFitOpen(false)}
            onSaved={() => {
              setNotFitOpen(false);
              onChanged();
            }}
          />
        )}
      </section>
    );
  }

  // Check gate: either unowned ("Nobody has this company yet") or owned without a current check.
  const hasOwner = lead.assigned_to !== null;
  const title = hasOwner
    ? 'Check this company before contacting it'
    : 'Nobody has this company yet';

  return (
    <section className="check-card" aria-label={title}>
      <div className="check-card-head">
        <h3>{title}</h3>
      </div>
      <p className="check-card-copy">
        The check reads their website, job posts and news. It tells you who they are, what is weak
        and what to offer, and gives a score out of 100.
      </p>
      {error && <Alert>{error}</Alert>}
      {!isSales && (
        <div className="check-actions">
          {!hasOwner ? (
            isAdmin ? (
              <button
                type="button"
                className="button primary"
                disabled={readOnly || checking || taking}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setAssignOpen(true)}
              >
                Assign
              </button>
            ) : (
              <button
                type="button"
                className="button primary"
                disabled={readOnly || checking || taking}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => void takeCompany()}
              >
                {taking ? <Spinner text="Taking…" /> : 'Take it'}
              </button>
            )
          ) : canDecide ? (
            <button
              type="button"
              className="button primary"
              disabled={readOnly || checking}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => void runCheck()}
            >
              {checking ? (
                <Spinner text="Checking the website, job posts and news…" />
              ) : (
                'Check the company'
              )}
            </button>
          ) : (
            <p className="check-card-sub">
              Only {lead.assigned_to_name || 'the person who has this company'}, or a Manager, can
              check it.
            </p>
          )}
          {canDecide && (
            <button
              type="button"
              className="button secondary"
              disabled={readOnly || checking || taking}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => setNotFitOpen(true)}
            >
              Not a fit
            </button>
          )}
        </div>
      )}
      {assignOpen && (
        <AssignDialog
          projectId={projectId}
          leadIds={[lead.id]}
          leadName={lead.name}
          currentAssigneeId={lead.assigned_to}
          onClose={() => setAssignOpen(false)}
          onAssigned={(toast) => {
            setAssignOpen(false);
            notify(toast);
            onChanged();
          }}
        />
      )}
      {notFitOpen && (
        <NotFitDialog
          base={base}
          lead={lead}
          notify={notify}
          onClose={() => setNotFitOpen(false)}
          onSaved={() => {
            setNotFitOpen(false);
            onChanged();
          }}
        />
      )}
    </section>
  );
}

/**
 * Locked card shown on the Outreach tab before a company is Qualified.
 */
export function ContactLockedCard({
  lead,
  onOpenCheck,
}: {
  lead: Lead;
  onOpenCheck?: () => void;
}) {
  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;
  const checked = Boolean(lead.latest_run_id && !lead.stale);
  const message =
    stage === 'NOT_A_FIT'
      ? 'This company was marked not a fit.'
      : checked
        ? 'The check is finished. Mark the company as qualified to open email and phone.'
        : 'Run the check and qualify the company to open email and phone.';

  return (
    <section className="contact-locked-card" role="status" aria-label="Contact is locked">
      <div className="contact-locked-card-main">
        <Lock size={18} aria-hidden="true" />
        <div>
          <h3>Contact is locked</h3>
          <p>{message}</p>
        </div>
      </div>
      {stage !== 'NOT_A_FIT' && onOpenCheck && (
        <button type="button" className="button primary small" onClick={onOpenCheck}>
          Open the check
        </button>
      )}
    </section>
  );
}
