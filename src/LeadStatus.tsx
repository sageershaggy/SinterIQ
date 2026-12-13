import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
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
import './LeadStatus.css';

/**
 * The two qualification decisions a person can make by hand, prefixed so their select values
 * never collide with the stage key `QUALIFIED`.
 */
const handDecisions = [
  { value: 'decide:QUALIFIED', decision: 'QUALIFIED' as const, label: 'Qualified' },
  { value: 'decide:DISQUALIFIED', decision: 'DISQUALIFIED' as const, label: 'Disqualified' },
] as const;
type HandDecision = (typeof handDecisions)[number]['decision'];
const handDecisionFor = (value: string): HandDecision | null =>
  handDecisions.find((item) => item.value === value)?.decision ?? null;

/**
 * The company stage control, for the top right of the lead header. Lists only the moves rules
 * 3-7 allow for this viewer (the server remains authoritative). Moving back asks for confirmation
 * with an optional reason.
 */
export function LeadStatus({
  base,
  projectBase,
  lead,
  onSaved,
  onDecided,
  canDecide = true,
  userRole = 'researcher',
}: {
  /** The lead's API path, /projects/:id/leads/:id. */
  base: string;
  /** The project's API path, /projects/:id, where the decision endpoint lives. */
  projectBase: string;
  lead: Lead;
  onSaved: (crm: LeadCrm) => void;
  /** The qualification was set by hand; the lead needs re-reading. */
  onDecided?: (decision: HandDecision) => void;
  /** Sales cannot change qualification status (POST /leads/decision). */
  canDecide?: boolean;
  /** Stored role of the signed-in account, used to list only permitted moves. */
  userRole?: Role;
}) {
  const id = useId();
  const { readOnly, readOnlyTip } = useViewAs();
  const stage: Stage = lead.stage || lead.pipeline_status || defaultStage;
  const changes: StageChange[] = lead.stage_changes || lead.pipeline_changes || [];
  const allowed = allowedStageMoves(lead, stage, userRole);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [open, setOpen] = useState(false),
    [pendingBack, setPendingBack] = useState<Stage | null>(null),
    [backReason, setBackReason] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open && !pendingBack) return;
    const close = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !box.current?.contains(event.target as Node)
      ) {
        setOpen(false);
        setPendingBack(null);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open, pendingBack]);

  async function decide(decision: HandDecision) {
    setBusy(true);
    setError('');
    try {
      await api<{ moved: number }>(projectBase + '/leads/decision', {
        method: 'POST',
        body: json({ ids: [lead.id], decision }),
      });
      onDecided?.(decision);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function commitMove(next: Stage, reason = '') {
    if (next === stage) return;
    setBusy(true);
    setError('');
    try {
      onSaved(
        await api<LeadCrm>(base + '/pipeline-status', {
          method: 'PUT',
          body: json({ from: stage, status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) }),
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
    const decision = handDecisionFor(value);
    if (decision) {
      void decide(decision);
      return;
    }
    const next = value as Stage;
    if (next === stage) return;
    if (isBackwardMove(stage, next)) {
      setOpen(false);
      setError('');
      setBackReason('');
      setPendingBack(next);
      return;
    }
    void commitMove(next);
  }

  function confirmMoveBack(event: FormEvent) {
    event.preventDefault();
    if (!pendingBack) return;
    void commitMove(pendingBack, backReason);
  }

  return (
    <div className="lead-status" ref={box}>
      <div className={'lead-status-control lead-status-' + stage.toLowerCase()}>
        <label htmlFor={id}>Stage</label>
        <span className="lead-status-dot" aria-hidden="true" />
        <select
          id={id}
          value={stage}
          disabled={readOnly || busy || (allowed.length <= 1 && !canDecide)}
          title={readOnly ? readOnlyTip : undefined}
          onChange={(e) => onSelect(e.target.value)}
        >
          <optgroup label="Stage">
            {allowed.map((value) => (
              <option key={value} value={value}>
                {stageLabels[value]}
              </option>
            ))}
          </optgroup>
          {canDecide && (
            <optgroup label="Set the qualification">
              {handDecisions.map((item) => (
                <option
                  key={item.value}
                  value={item.value}
                  disabled={lead.status === item.decision && lead.reviewed}
                >
                  {item.label}
                  {lead.status === item.decision && lead.reviewed ? ' (already)' : ''}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <button
          type="button"
          className="lead-status-history-button"
          aria-expanded={open}
          aria-label="Stage history"
          title="Stage history"
          onClick={() => {
            setPendingBack(null);
            setOpen((value) => !value);
          }}
        >
          <History size={15} />
        </button>
      </div>
      {error && (
        <p className="lead-status-error" role="alert">
          {error}
        </p>
      )}
      {pendingBack && (
        <form
          className="lead-status-popover lead-status-confirm"
          role="dialog"
          aria-label="Move stage back"
          onSubmit={confirmMoveBack}
        >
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
              autoFocus
              onChange={(e) => setBackReason(e.target.value)}
            />
          </label>
          <div className="lead-status-confirm-actions">
            <button
              type="button"
              className="button secondary small"
              disabled={busy}
              onClick={() => {
                setPendingBack(null);
                setBackReason('');
              }}
            >
              Cancel
            </button>
            <button type="submit" className="button primary small" disabled={busy}>
              Move back
            </button>
          </div>
        </form>
      )}
      {open && (
        <div className="lead-status-popover" role="dialog" aria-label="Stage history">
          <strong>Stage history</strong>
          <StatusHistory changes={changes} />
        </div>
      )}
    </div>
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
