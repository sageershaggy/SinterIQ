import { ActionWithTip, Badge, EmptyState } from './ui';
import { useEffect } from 'react';
import { ArrowRight, CalendarClock, Mail, Phone } from 'lucide-react';
import type { CallLog, Lead } from '../shared/types';
import { callOutcomes, type CallQueueRow } from '../shared/calls';
import type { Stage } from '../shared/stages';
import { date } from './api';
import { CallStatusBadge, CallStatusForm, formatDay } from './CallStatus';
import { ContactLockedInfo, GateLock, isLeadLocked, lockMessageFor } from './GateLock';
import { useViewAs } from './ViewAs';
import './LeadCalls.css';
import './WorkspaceLists.css';

/**
 * A lead's Calls tab: who to call, a call-status form and the call history. Saving adds an entry
 * to the append-only call log; it never changes the qualification, the fit score or the decision.
 */
export function LeadCalls({
  projectId,
  lead,
  calls,
  onSaved,
  onOpenCheck,
  onGiveToSales,
  highlightCallId,
}: {
  projectId: number;
  lead: Lead;
  calls: CallLog[];
  onSaved: (row?: CallQueueRow) => void;
  onOpenCheck?: () => void;
  onGiveToSales?: (info: { callId: number | null; notes: string; stage?: Stage }) => void;
  highlightCallId?: number | null;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const locked = isLeadLocked(lead);
  useEffect(() => {
    if (!highlightCallId) return;
    const el = document.getElementById('call-log-' + highlightCallId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightCallId, calls.length]);
  return (
    <div className="lead-calls">
      <div className="call-contact">
        <div>
          <span className="eyebrow">WHO TO CALL</span>
          <strong>{lead.contact_name || 'No contact person recorded'}</strong>
          {lead.contact_role && <small>{lead.contact_role}</small>}
        </div>
        <div className="call-contact-channels">
          {locked ? (
            <ContactLockedInfo
              phone={lead.contact_phone}
              email={lead.contact_email}
              hasEmail={lead.has_contact_email}
              hasPhone={lead.has_contact_phone}
            />
          ) : (
            <>
              {lead.contact_phone ? (
                <a href={'tel:' + lead.contact_phone.replace(/[^+\d]/g, '')}>
                  <Phone size={14} />
                  {lead.contact_phone}
                </a>
              ) : (
                <span className="muted">No phone number</span>
              )}
              {lead.contact_email ? (
                <a href={'mailto:' + lead.contact_email}>
                  <Mail size={14} />
                  {lead.contact_email}
                </a>
              ) : (
                <span className="muted">No email address</span>
              )}
            </>
          )}
        </div>
      </div>
      <p className="lead-calls-note">
        {lead.assigned_to_name
          ? 'Assigned to ' + lead.assigned_to_name + '.'
          : 'This lead is not assigned to anyone yet.'}{' '}
        A call status is added to the history below; it never changes the qualification or the
        decision.
      </p>
      {locked ? (
        <GateLock message={lockMessageFor(lead)} onOpenCheck={onOpenCheck} />
      ) : (
        <CallStatusForm
          projectId={projectId}
          leadId={lead.id}
          options={callOutcomes}
          onSaved={(row) => {
            onSaved(row);
            if (row.call_status === 'INTERESTED' && onGiveToSales) {
              onGiveToSales({
                callId: row.last_call_id ?? null,
                notes: row.last_call_notes,
                stage: row.stage,
              });
            }
          }}
          onOpenCheck={onOpenCheck}
        />
      )}
      <h3 className="lead-calls-title">
        Call history <Badge>{calls.length}</Badge>
      </h3>
      {calls.length ? (
        <ol className="lead-call-history">
          {calls.map((call) => (
            <li
              key={call.id}
              id={'call-log-' + call.id}
              className={highlightCallId === call.id ? 'is-highlighted' : undefined}
            >
              <div>
                <CallStatusBadge outcome={call.outcome} />
                {call.next_action_at && (
                  <span className="lead-call-next">
                    <CalendarClock size={13} />
                    {formatDay(call.next_action_at)}
                  </span>
                )}
                <small>
                  {call.created_by} · {date(call.created_at)}
                </small>
                {call.outcome === 'INTERESTED' && onGiveToSales && (
                  <ActionWithTip id="company.give_to_sales">
                    <button
                      type="button"
                      className="button secondary small"
                      disabled={readOnly}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => onGiveToSales({ callId: call.id, notes: call.notes })}
                    >
                      <ArrowRight size={13} />
                      Give to Sales
                    </button>
                  </ActionWithTip>
                )}
              </div>
              {call.notes && <p>{call.notes}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState title="No calls logged yet." />
      )}
    </div>
  );
}
