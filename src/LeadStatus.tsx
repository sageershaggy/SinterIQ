import { useState, type ReactNode, type FormEvent } from 'react';
import { ArrowRight, History } from 'lucide-react';
import type { LeadCrm } from '../shared/crm';
import type { Role } from '../shared/roles';
import {
  allowedStageMoves,
  defaultStage,
  isBackwardMove,
  stageActorLabel,
  stageLabel,
  stageLabels,
  type Stage,
  type StageChange,
} from '../shared/stages';
import type { Lead } from '../shared/types';
import { api, json } from './api';
import { useViewAs } from './ViewAs';
import { ActionWithTip, Modal, Path } from './ui';
import { stageProgressItems } from './theme';
import './LeadStatus.css';

/** The Path offers only moves allowed for this role. */
export function LeadStatus({
  base,
  lead,
  onSaved,
  guidance,
  tools,
  readOnly: disabled,
  disabledReason,
  userRole = 'researcher',
}: {
  /** The lead's API path, /projects/:id/leads/:id. */
  base: string;
  lead: Lead;
  onSaved: (crm: LeadCrm) => void;
  guidance?: ReactNode;
  tools?: ReactNode;
  readOnly?: boolean;
  disabledReason?: string;
  /** Stored role of the signed-in account, used to list only permitted moves. */
  userRole?: Role;
}) {
  const { viewAs, readOnly: contextReadOnly, readOnlyTip } = useViewAs();
  const viewing = Boolean(viewAs);
  const notAFitLocked = lead.stage === 'NOT_A_FIT' && userRole !== 'admin';
  const readOnly = disabled || contextReadOnly || notAFitLocked;
  const disabledTip = viewing
    ? readOnlyTip
    : disabledReason
      ? disabledReason
      : lead.archived_at
        ? 'This company is archived. Unarchive it first.'
        : notAFitLocked
          ? 'Only a Manager can reopen a Not a fit company.'
          : contextReadOnly || disabled
            ? readOnlyTip
            : undefined;
  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;
  const changes: StageChange[] = lead.stage_changes || lead.pipeline_changes || [];
  const allowed = allowedStageMoves(lead, stage, userRole);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [open, setOpen] = useState(false),
    [pendingBack, setPendingBack] = useState<Stage | null>(null),
    [backReason, setBackReason] = useState('');
  const [selected, setSelected] = useState<Stage | null>(null);
  const target = selected && allowed.includes(selected) ? selected : null;
  const steps = stageProgressItems(stage).map((item) => ({
    ...item,
    selected: target === item.stage,
    onSelect:
      readOnly || busy || item.stage === stage || !allowed.includes(item.stage)
        ? undefined
        : () => {
            setError('');
            setSelected(target === item.stage ? null : item.stage);
          },
  }));

  async function commitMove(next: Stage, reason = '') {
    if (readOnly || busy || next === stage || !allowed.includes(next)) return;
    setBusy(true);
    setError('');
    try {
      onSaved(
        await api<LeadCrm>(base + '/pipeline-status', {
          method: 'PUT',
          body: json({
            from: stage,
            status: next,
            ...(reason.trim() ? { reason: reason.trim() } : {}),
          }),
        }),
      );
      setPendingBack(null);
      setBackReason('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onSelect(value: string) {
    if (readOnly || busy) return;
    const next = value as Stage;
    if (next === stage || !allowed.includes(next)) return;
    if (isBackwardMove(stage, next)) {
      setOpen(false);
      setError('');
      setBackReason('');
      setPendingBack(next);
      return;
    }
    setSelected(null);
    void commitMove(next);
  }

  function confirmMoveBack(event: FormEvent) {
    event.preventDefault();
    if (!pendingBack) return;
    void commitMove(pendingBack, backReason);
  }

  return (
    <Path
      steps={steps}
      guidance={guidance}
      action={
        <div className="lead-status">
          <ActionWithTip id="company.stage_history">
            <button
              type="button"
              className="button secondary small"
              data-readonly-allow="1"
              aria-expanded={open}
              aria-label="Stage history"
              title="Stage history"
              onClick={() => {
                setPendingBack(null);
                setOpen((value) => !value);
              }}
            >
              <History size={15} /> Stage history
            </button>
          </ActionWithTip>
          {steps.some((item) => item.stage !== stage && allowed.includes(item.stage)) && (
            <ActionWithTip id="company.stage_advance">
              <button
                type="button"
                className="button secondary small"
                disabled={!target || readOnly || busy}
                title={
                  readOnly
                    ? disabledTip
                    : target
                      ? stageLabels[target]
                      : 'Select a stage on the path first.'
                }
                onClick={() => target && onSelect(target)}
              >
                Mark as current stage{target && ' · ' + stageLabels[target]}
              </button>
            </ActionWithTip>
          )}
          {tools}
          {error && !pendingBack && (
            <p className="lead-status-error" role="alert">
              {error}
            </p>
          )}
          {pendingBack && (
            <Modal
              title="Move stage back"
              onClose={() => {
                if (!busy) {
                  setPendingBack(null);
                  setError('');
                }
              }}
            >
              <form className="lead-status-confirm" onSubmit={confirmMoveBack}>
                <strong>
                  Move {lead.name} back to {stageLabels[pendingBack]}?
                </strong>
                <label className="lead-status-reason-field">
                  <span>Reason (optional)</span>
                  <input
                    type="text"
                    value={backReason}
                    maxLength={200}
                    placeholder="Why is this company moving back?"
                    onChange={(e) => setBackReason(e.target.value)}
                  />
                </label>
                {error && (
                  <p role="alert" className="lead-status-error">
                    {error}
                  </p>
                )}
                <div className="lead-status-confirm-actions">
                  <button
                    type="button"
                    className="button secondary small"
                    disabled={busy}
                    onClick={() => {
                      setPendingBack(null);
                      setBackReason('');
                      setError('');
                    }}
                  >
                    Cancel
                  </button>
                  <ActionWithTip id="company.stage_back">
                    <button
                      type="submit"
                      className="button primary small"
                      disabled={busy || readOnly || !allowed.includes(pendingBack)}
                    >
                      Move back
                    </button>
                  </ActionWithTip>
                </div>
              </form>
            </Modal>
          )}
          {open && (
            <Modal title="Stage history" onClose={() => setOpen(false)}>
              <StatusHistory changes={changes} />
            </Modal>
          )}
        </div>
      }
    />
  );
}

/** Every stage move, newest first: actor, timestamp, and reason when present. */
export function StatusHistory({ changes }: { changes: StageChange[] }) {
  if (!changes.length)
    return (
      <p className="lead-status-empty">
        Not changed yet. Every company starts as {stageLabels[defaultStage]}.
      </p>
    );
  return (
    <ol className="lead-status-history">
      {changes.map((item) => (
        <li key={item.id}>
          <span className="lead-status-move">
            {stageLabel(item.from_status)}
            <ArrowRight size={12} aria-label="to" />
            <strong>{stageLabel(item.to_status)}</strong>
          </span>
          {item.reason && <p className="lead-status-reason">{item.reason}</p>}
          <small>
            {stageActorLabel(item)} ·{' '}
            {new Date(item.created_at).toLocaleString(undefined, {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </small>
        </li>
      ))}
    </ol>
  );
}
