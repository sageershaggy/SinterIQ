import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useState } from 'react';
import { ArrowRight, Mail, PhoneCall } from 'lucide-react';
import type { SalesHandoff, SalesPerson } from '../shared/handoff';
import type { Stage } from '../shared/stages';
import type { Lead, User } from '../shared/types';
import { api, date, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import './GiveToSales.css';

export type HandoffOrigin =
  | { kind: 'reply'; id: number; text?: string }
  | { kind: 'call'; id: number; text?: string }
  | null;

const handoffAllowedStages: ReadonlySet<Stage> = new Set([
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
]);

/**
 * True when the viewer may give this company to Sales:
 * - Never for Sales;
 * - Manager on any eligible company, or the BDA who owns it;
 * - Stage is Qualified, Contacted, Replied or Audit sent;
 * - No hand-off exists yet.
 */
export function canGiveToSales(lead: Lead, user: User): boolean {
  if (user.role === 'sales') return false;
  if (user.role !== 'admin' && lead.assigned_to !== user.id) return false;
  if (lead.handoff || lead.has_handoff) return false;
  return Boolean(lead.stage && handoffAllowedStages.has(lead.stage));
}

/**
 * Step 6 dialog: "Give <company> to Sales".
 * Lets the owning BDA or Manager pick Anyone in Sales or a specific Sales member and write the
 * required "What they want" note before handing the company over.
 */
export function GiveToSalesDialog({
  projectId,
  lead,
  origin,
  fromStage,
  onClose,
  onGiven,
}: {
  projectId: number;
  lead: Lead;
  origin: HandoffOrigin;
  /** Optional fresh stage override (e.g. immediately after saving an Interested call). */
  fromStage?: Stage;
  onClose: () => void;
  onGiven: (handoff: SalesHandoff, toast: string) => void;
}) {
  const noteId = useId();
  const [people, setPeople] = useState<SalesPerson[] | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [note, setNote] = useState(() => (origin?.text ?? '').trim());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    api<SalesPerson[]>('/projects/' + projectId + '/sales-people')
      .then((list) => {
        if (!cancelled) setPeople(list);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const contactIdentity = [lead.contact_name, lead.contact_role].filter(Boolean).join(', ');
  const contactChannels = !lead.contact_locked
    ? [lead.contact_phone, lead.contact_email].filter(Boolean).join(' · ')
    : '';
  const showContact = Boolean(!lead.contact_locked && (contactIdentity || contactChannels));

  async function submit() {
    const clean = note.trim();
    if (!clean) return;
    setBusy(true);
    setError('');
    try {
      const from =
        origin?.kind === 'reply'
          ? { reply: origin.id }
          : origin?.kind === 'call'
            ? { call: origin.id }
            : null;
      const handoff = await api<SalesHandoff>(
        '/projects/' + projectId + '/leads/' + lead.id + '/handoff',
        {
          method: 'POST',
          body: json({
            note: clean,
            from_stage: fromStage ?? lead.stage ?? 'NEW',
            from,
            to,
          }),
        },
      );
      const chosen = to !== null ? people?.find((p) => p.id === to) : null;
      const toast = lead.name + ' is with ' + (chosen ? chosen.name : 'Sales');
      onGiven(handoff, toast);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={'Give ' + lead.name + ' to Sales'} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}
        {showContact && (
          <p className="handoff-contact">
            {contactIdentity && (
              <>
                <strong>{contactIdentity}</strong>
                {contactChannels && <br />}
              </>
            )}
            {contactChannels}
          </p>
        )}
        {!people ? (
          !error && <Spinner text="Loading Sales team…" />
        ) : (
          <div className="handoff-pick-grid" role="group" aria-label="Choose who in Sales">
            <TipButton
              tip="Let an available Sales teammate take this hand-off."
              type="button"
              className="handoff-pick-card"
              aria-pressed={to === null}
              disabled={busy}
              onClick={() => setTo(null)}
            >
              <strong>Anyone in Sales</strong>
              <span>The first free person takes it</span>
            </TipButton>
            {people.map((person) => (
              <TipButton
                tip="Choose the Sales teammate for this hand-off."
                key={person.id}
                type="button"
                className="handoff-pick-card"
                aria-pressed={to === person.id}
                disabled={busy}
                onClick={() => setTo(person.id)}
              >
                <strong>{person.name}</strong>
                <span>
                  {person.open_count} {person.open_count === 1 ? 'open lead' : 'open leads'}
                </span>
              </TipButton>
            ))}
          </div>
        )}
        <div className="handoff-field">
          <label htmlFor={noteId}>What they want</label>
          <textarea
            id={noteId}
            rows={4}
            maxLength={4000}
            value={note}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
          />
          <span className="handoff-help">Sales reads this before the call.</span>
        </div>
        <p className="muted handoff-sla">Sales answers within 2 working hours.</p>
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Not now
          </button>
          <ActionWithTip id="company.give_to_sales">
            <button
              type="button"
              className="button primary"
              disabled={busy || !note.trim()}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Giving to Sales…" /> : 'Give to Sales'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Shown on the company page after a hand-off, visible to every project member including Sales.
 */
export function WithSalesPanel({
  handoff,
  onOpenReply,
  onOpenCall,
}: {
  handoff: SalesHandoff;
  onOpenReply?: (messageId: number) => void;
  onOpenCall?: (callLogId: number) => void;
}) {
  const assigneeLabel = handoff.owner
    ? handoff.owner.name
    : handoff.requested
      ? handoff.requested.name
      : 'Waiting for someone in Sales to take it';

  return (
    <section className="with-sales-panel" aria-label="With Sales">
      <div className="with-sales-head">
        <h3>
          <ArrowRight size={15} aria-hidden="true" />
          With Sales
        </h3>
        <span className="muted">
          Given by {handoff.given_by} · {date(handoff.given_at)}
        </span>
      </div>
      <div className="with-sales-meta">
        <span>
          To: <strong>{assigneeLabel}</strong>
        </span>
      </div>
      <p className="with-sales-note preserve-text">{handoff.note}</p>
      <div className="with-sales-source">
        {handoff.source === 'REPLY' && handoff.incoming_message_id !== null && onOpenReply ? (
          <TipButton
            tip="Inspect the reply behind this hand-off."
            type="button"
            className="text-button"
            onClick={() => onOpenReply(handoff.incoming_message_id!)}
          >
            <Mail size={14} />
            View reply it came from
          </TipButton>
        ) : handoff.source === 'CALL' && handoff.call_log_id !== null && onOpenCall ? (
          <TipButton
            tip="Inspect the call behind this hand-off."
            type="button"
            className="text-button"
            onClick={() => onOpenCall(handoff.call_log_id!)}
          >
            <PhoneCall size={14} />
            View call it came from
          </TipButton>
        ) : handoff.source === 'BEFORE_V2' ? (
          <span>Given before IMT v2</span>
        ) : handoff.source === 'NOTE' ? (
          <span>Given with a note</span>
        ) : null}
      </div>
    </section>
  );
}
