import { needsAssignment } from '../shared/flow';
import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { GuidedDecision } from './GuidedDecision';
import { Lock } from 'lucide-react';
import { defaultQualifyThreshold } from '../shared/qualify';
import { defaultStage, type Stage } from '../shared/stages';
import { type Lead, type Run, type User } from '../shared/types';
import { api, json } from './api';
import { AssignDialog } from './AssignDialog';
import { CheckProgressBar, stoppedAt, useCheckProgress } from './CheckProgress';
import type { CheckProgress } from '../shared/check-progress';
import { NotFitDialog } from './NotFitDialog';
import { ActionWithTip, Alert, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './CheckCompany.css';

export function CheckCompany({
  projectId,
  base,
  lead,
  user,
  ready,
  onTraining,
  onChanged,
  onQualified,
  onInspect,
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
  onInspect?: (section: 'evidence' | 'history') => void;
  onQualified: (updated: Lead) => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [asked, setAsked] = useState(false);
  // A check goes on when its page is left or reloaded, so one that is already running is followed.
  const [found, setFound] = useState(false);
  const checking = asked || found;
  const check = useCheckProgress(base, checking);
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const look = (following: boolean) => {
      controller = new AbortController();
      return api<{ progress: CheckProgress | null }>(base + '/dna/progress', {
        signal: controller.signal,
      })
        .then(({ progress }) => {
          if (cancelled) return;
          const going = Boolean(progress?.qualify);
          setFound(going);
          if (going) timer = window.setTimeout(() => void look(true), 5000);
          else if (following) onChanged();
        })
        // The server may be restarting. The next look will tell.
        .catch(() => {
          if (!cancelled && following) timer = window.setTimeout(() => void look(true), 5000);
        });
    };
    void look(false);
    return () => {
      cancelled = true;
      controller?.abort();
      window.clearTimeout(timer);
    };
  }, [base]);
  const [taking, setTaking] = useState(false);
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
      ? (lead.runs?.find((r) => r.id === lead.latest_run_id) ?? lead.runs?.[0])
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
    setAsked(true);
    setError('');
    try {
      const { result } = await api<{ result: Run['result'] }>(base + '/check', {
        method: 'POST',
        body: json({}),
      });
      notify(lead.name + ' scored ' + result.score);
      onChanged();
    } catch (e) {
      setError(stoppedAt(check.last.current, (e as Error).message));
    } finally {
      setAsked(false);
    }
  }

  const hasOwner = !needsAssignment(stage, lead.assigned_to);
  if (hasOwner && hasCurrentCheck && latestRun && (stage === 'ASSIGNED' || isAdmin)) {
    return (
      <GuidedDecision
        onInspect={onInspect}
        key={latestRun.id + ':' + (lead.reviews?.[0]?.id ?? 0)}
        {...{ lead, base, threshold, stage, canDecide, readOnly, notify, onChanged, onQualified }}
        showTrainingVersion={!isSales}
        run={latestRun}
      />
    );
  }
  // Check gate: either unowned ("Nobody has this company yet") or owned without a current check.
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
      {check.progress && <CheckProgressBar progress={check.progress} />}
      {!isSales && (
        <div className="check-actions">
          {!hasOwner ? (
            isAdmin ? (
              <ActionWithTip id="company.assign">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || checking || taking}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setAssignOpen(true)}
                >
                  Assign
                </button>
              </ActionWithTip>
            ) : (
              <ActionWithTip id="companies.take_ownership">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || checking || taking}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void takeCompany()}
                >
                  {taking ? <Spinner text="Taking…" /> : 'Take it'}
                </button>
              </ActionWithTip>
            )
          ) : canDecide ? (
            <ActionWithTip id="company.qualify">
              <button
                type="button"
                className="button primary"
                disabled={readOnly || checking}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => void runCheck()}
              >
                {checking ? (
                  <Spinner text="Checking…" />
                ) : (
                  'Check the company'
                )}
              </button>
            </ActionWithTip>
          ) : (
            <p className="check-card-sub">
              Only {lead.assigned_to_name || 'the person who has this company'}, or a Manager, can
              check it.
            </p>
          )}
          {canDecide && (
            <ActionWithTip id="company.decision_not_fit">
              <button
                type="button"
                className="button secondary"
                disabled={readOnly || checking || taking}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setNotFitOpen(true)}
              >
                Not a fit
              </button>
            </ActionWithTip>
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
export function ContactLockedCard({ lead, onOpenCheck }: { lead: Lead; onOpenCheck?: () => void }) {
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
        <TipButton tip="See the company check and its evidence." type="button" className="button primary small" onClick={onOpenCheck}>
          Open the check
        </TipButton>
      )}
    </section>
  );
}
