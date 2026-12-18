import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { Briefcase, Mail, PhoneCall } from 'lucide-react';
import type { Brand } from '../shared/brands';
import type { SalesPerson } from '../shared/handoff';
import {
  formatMoney,
  formatShortDay,
  formatSlotInZone,
  overdueLabel,
  salesStepLabels,
  waitLabel,
  type DealOutcome,
  type LeadSales as LeadSalesData,
} from '../shared/sales';
import type { Lead, User } from '../shared/types';
import { api, date, json } from './api';
import {
  CallResultDialog,
  DealDialog,
  LaterDialog,
  ScheduleCallDialog,
  scheduleCallTip,
  type SalesDialogTarget,
} from './SalesDialogs';
import { CallInviteButton } from './CallInviteButton';
import { ActionWithTip, Alert, InfoTip, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './SalesLeads.css';
import './LeadSales.css';

type DialogState =
  | { kind: 'schedule' }
  | { kind: 'result'; callId: number }
  | { kind: 'deal'; outcome?: DealOutcome }
  | { kind: 'later' }
  | null;

/**
 * Step 7 "Sales" panel on the company page Overview tab.
 * Shown when a hand-off exists. Sales and Manager see the action buttons; BDA sees read-only.
 */
export function LeadSales({
  projectId,
  lead,
  user,
  brands,
  onChanged,
  notify,
  onOpenReply,
  onOpenCall,
  refreshKey,
  archived = false,
  initialSales,
}: {
  projectId: number;
  lead: Lead;
  user: User;
  brands: readonly Brand[];
  onChanged: () => void;
  notify: (message: string) => void;
  onOpenReply?: (messageId: number) => void;
  onOpenCall?: (callLogId: number) => void;
  refreshKey: number;
  archived?: boolean;
  initialSales?: LeadSalesData | null;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [sales, setSales] = useState<LeadSalesData | null>(initialSales ?? null);
  const [salesPeople, setSalesPeople] = useState<SalesPerson[]>([]);
  const [loading, setLoading] = useState(initialSales === undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<DialogState>(null);

  const canAct = user.role === 'sales' || user.role === 'admin';

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<LeadSalesData | null>(`/projects/${projectId}/leads/${lead.id}/sales`)
      .then((res) => {
        if (!cancelled) {
          setSales(res);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, lead.id, lead.stage, lead.updated_at, refreshKey]);

  useEffect(() => {
    if (user.role !== 'admin') return;
    let cancelled = false;
    api<SalesPerson[]>(`/projects/${projectId}/sales-people`)
      .then((list) => {
        if (!cancelled) setSalesPeople(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, user.role]);

  if (loading && !sales) {
    return (
      <section className="lead-sales-panel" aria-label="Sales">
        <Spinner text="Loading Sales details…" />
      </section>
    );
  }
  if (!sales) return null;

  const target: SalesDialogTarget = {
    leadId: lead.id,
    companyName: lead.name,
    contactName: lead.contact_name,
    contactRole: lead.contact_role,
    contactPhone: lead.contact_phone,
    ownerId: sales.owner?.id ?? null,
    openCallId: sales.open_call?.id ?? null,
    opportunity_updated_at: sales.opportunity_updated_at,
    deal: sales.deal,
    lostReason: sales.lost_reason,
  };

  const ownedByOther =
    user.role === 'sales' && sales.owner !== null && sales.owner.id !== user.id;
  const disabledReason = readOnly
    ? readOnlyTip
    : ownedByOther
      ? `${sales.owner!.name} has this company.`
      : undefined;

  const scheduleTip = scheduleCallTip(
    archived || Boolean(lead.archived_at),
    sales.later_on,
    sales.today,
    sales.stage,
  );

  async function takeLead() {
    setBusy(true);
    setError('');
    try {
      const updated = await api<LeadSalesData>(
        `/projects/${projectId}/leads/${lead.id}/sales/take`,
        { method: 'POST', body: json({}) },
      );
      setSales(updated);
      notify(`You have ${lead.name}. Next: schedule the call.`);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function changeOwner(nextOwnerId: number | null) {
    setBusy(true);
    setError('');
    try {
      const updated = await api<LeadSalesData>(
        `/projects/${projectId}/leads/${lead.id}/sales/owner`,
        {
          method: 'PUT',
          body: json({
            account_id: nextOwnerId,
            updated_at: sales!.updated_at,
          }),
        },
      );
      setSales(updated);
      notify(
        `${lead.name}: owner set to ${updated.owner ? updated.owner.name : 'No one'}.`,
      );
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function renderActions() {
    if (!canAct) return null;
    const disabled = readOnly || busy || ownedByOther;
    switch (sales!.step) {
      case 'new':
        return (
          <>
            <ActionWithTip id="sales.schedule_call">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled || Boolean(scheduleTip)}
                title={disabledReason ?? scheduleTip}
                onClick={() => setDialog({ kind: 'schedule' })}
              >
                Schedule call
              </button>
            </ActionWithTip>
            {user.role === 'sales' && (
              <ActionWithTip id="sales.take">
                <button
                  type="button"
                  className="button primary small"
                  disabled={disabled}
                  title={disabledReason}
                  onClick={() => void takeLead()}
                >
                  {busy ? <Spinner text="Taking…" /> : 'Take'}
                </button>
              </ActionWithTip>
            )}
          </>
        );
      case 'schedule':
        return (
          <>
            <ActionWithTip id="sales.set_later">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'later' })}
              >
                Later
              </button>
            </ActionWithTip>
            <ActionWithTip id="sales.schedule_call">
              <button
                type="button"
                className="button primary small"
                disabled={disabled || Boolean(scheduleTip)}
                title={disabledReason ?? scheduleTip}
                onClick={() => setDialog({ kind: 'schedule' })}
              >
                Schedule call
              </button>
            </ActionWithTip>
          </>
        );
      case 'call':
        return (
          <>
            <ActionWithTip id="sales.move_call">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled || Boolean(scheduleTip)}
                title={disabledReason ?? scheduleTip}
                onClick={() => setDialog({ kind: 'schedule' })}
              >
                Move call
              </button>
            </ActionWithTip>
            {sales!.open_call && (
              <ActionWithTip id="sales.call_result">
                <button
                  type="button"
                  className="button primary small"
                  disabled={disabled}
                  title={disabledReason}
                  onClick={() => setDialog({ kind: 'result', callId: sales!.open_call!.id })}
                >
                  Call result
                </button>
              </ActionWithTip>
            )}
          </>
        );
      case 'offer':
        return (
          <>
            <ActionWithTip id="sales.set_later">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'later' })}
              >
                Later
              </button>
            </ActionWithTip>
            <ActionWithTip id="sales.record_deal">
              <button
                type="button"
                className="button secondary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'deal', outcome: 'LOST' })}
              >
                Lost
              </button>
            </ActionWithTip>
            <ActionWithTip id="sales.record_deal">
              <button
                type="button"
                className="button primary small"
                disabled={disabled}
                title={disabledReason}
                onClick={() => setDialog({ kind: 'deal', outcome: 'WON' })}
              >
                Won
              </button>
            </ActionWithTip>
          </>
        );
      case 'later':
        return (
          <ActionWithTip id="sales.schedule_call">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled || Boolean(scheduleTip)}
              title={disabledReason ?? scheduleTip}
              onClick={() => setDialog({ kind: 'schedule' })}
            >
              Schedule call
            </button>
          </ActionWithTip>
        );
      default:
        return (
          <ActionWithTip id="sales.record_deal">
            <button
              type="button"
              className="button secondary small"
              disabled={disabled}
              title={disabledReason}
              onClick={() => setDialog({ kind: 'deal' })}
            >
              Open deal
            </button>
          </ActionWithTip>
        );
    }
  }

  return (
    <section className="lead-sales-panel" aria-label="Sales">
      <div className="lead-sales-head">
        <h3>
          <Briefcase size={15} aria-hidden="true" />
          Sales
        </h3>
        <div className="lead-sales-chips">
          <span
            className={
              'sales-chip' +
              (sales.stage === 'WON' ? ' is-ok' : sales.stage === 'LOST' ? ' is-bad' : '')
            }
          >
            {salesStepLabels[sales.step]}
          </span>
          {sales.step === 'new' && (
            <span
              className={
                'sales-chip' +
                (sales.wait_state === 'overdue'
                  ? ' is-overdue'
                  : sales.wait_state === 'nearly'
                    ? ' is-warn'
                    : '')
              }
            >
              {sales.wait_state === 'overdue'
                ? overdueLabel(sales.working_hours.answer_within_minutes)
                : 'Waiting ' + waitLabel(sales.waiting_minutes)}
            </span>
          )}
          {sales.step === 'later' && sales.later_on && (
            <span className="sales-chip">Call again {formatShortDay(sales.later_on)}</span>
          )}
        </div>
      </div>

      {error && <Alert>{error}</Alert>}

      <div className="lead-sales-owner-row">
        <strong>{sales.owner ? sales.owner.name : 'No one yet'}</strong>
        {user.role === 'admin' && salesPeople.length > 0 && (
          <>
            <select
              className="sales-owner-select"
              aria-label="Sales owner"
              value={sales.owner ? String(sales.owner.id) : ''}
              disabled={readOnly || busy}
              title={readOnly ? readOnlyTip : undefined}
              onChange={(e) => {
                const val = e.target.value ? Number(e.target.value) : null;
                void changeOwner(val);
              }}
            >
              <option value="">No one yet</option>
              {salesPeople.map((person) => (
                <option key={person.id} value={String(person.id)}>
                  {person.name}
                </option>
              ))}
            </select>
            <InfoTip id="sales.assign" />
          </>
        )}
      </div>

      <p className="lead-sales-note preserve-text">{sales.note}</p>

      {sales.open_call && (
        <div className="lead-sales-summary">
          <span>
            Booked call:{' '}
            <strong>
              {formatSlotInZone(
                sales.open_call.scheduled_at,
                sales.working_hours.time_zone,
                Date.now(),
              )}
            </strong>{' '}
            ({sales.open_call.channel === 'VIDEO' ? 'Video meeting' : 'Phone'}
            {sales.open_call.caller_name ? ' · ' + sales.open_call.caller_name : ''})
          </span>
          <CallInviteButton
            projectId={projectId}
            callId={sales.open_call.id}
            user={user}
            callerId={sales.open_call.caller_id}
            leadOwnerId={lead.assigned_to}
            salesOwnerId={sales.owner?.id ?? null}
            readOnly={readOnly}
            archived={archived}
          />
        </div>
      )}

      {!sales.deal && sales.expected_value !== null && sales.expected_value !== undefined && (
        <div className="lead-sales-summary">
          <span>
            Expected:{' '}
            <strong>
              {formatMoney(sales.expected_value, sales.expected_currency || 'USD')}/mo
            </strong>
          </span>
          {sales.expected_close_date && (
            <span>
              Close: <strong>{formatShortDay(sales.expected_close_date)}</strong>
            </span>
          )}
        </div>
      )}

      {(sales.deal || sales.lost_reason) && (
        <div className="lead-sales-summary">
          {sales.deal?.outcome === 'WON' ? (
            <>
              <span>
                Deal: <strong>Won</strong>
              </span>
              {sales.deal.plan && <span>Plan: <strong>{sales.deal.plan}</strong></span>}
              {sales.deal.monthly_value !== null && (
                <span>
                  Monthly:{' '}
                  <strong>{formatMoney(sales.deal.monthly_value, sales.deal.currency)}/mo</strong>
                </span>
              )}
              {sales.deal.setup_fee !== null && sales.deal.setup_fee > 0 && (
                <span>
                  Setup:{' '}
                  <strong>{formatMoney(sales.deal.setup_fee, sales.deal.currency)}</strong>
                </span>
              )}
              {sales.deal.minimum_term_months !== null && (
                <span>
                  Term: <strong>{sales.deal.minimum_term_months} months</strong>
                </span>
              )}
              {sales.deal.reason_code && (
                <span>
                  Reason: <strong>{sales.deal.reason_code}</strong>
                </span>
              )}
            </>
          ) : (
            <span>
              <strong>Lost</strong>
              {sales.deal?.reason_code ? ' · ' + sales.deal.reason_code : ''}
              {sales.deal?.competitor_name ? ' (' + sales.deal.competitor_name + ')' : ''}
              {sales.lost_reason ? ' · ' + sales.lost_reason : ''}
            </span>
          )}
        </div>
      )}

      <div className="lead-sales-footer">
        <span>
          Given by {sales.given_by}, {date(sales.given_at)}
        </span>
        <div>
          {sales.source === 'REPLY' && sales.incoming_message_id !== null && onOpenReply ? (
            <TipButton
              tip="Inspect the reply behind this hand-off."
              type="button"
              className="text-button"
              onClick={() => onOpenReply(sales.incoming_message_id!)}
            >
              <Mail size={14} />
              View reply it came from
            </TipButton>
          ) : sales.source === 'CALL' && sales.call_log_id !== null && onOpenCall ? (
            <TipButton
              tip="Inspect the call behind this hand-off."
              type="button"
              className="text-button"
              onClick={() => onOpenCall(sales.call_log_id!)}
            >
              <PhoneCall size={14} />
              View call it came from
            </TipButton>
          ) : sales.source === 'BEFORE_V2' ? (
            <span>Given before IMT v2</span>
          ) : sales.source === 'NOTE' ? (
            <span>Given with a note</span>
          ) : null}
        </div>
      </div>

      {canAct && <div className="lead-sales-actions">{renderActions()}</div>}

      {dialog?.kind === 'schedule' && !readOnly && !ownedByOther && !scheduleTip && (
        <ScheduleCallDialog
          projectId={projectId}
          target={target}
          user={user}
          workingHours={sales.working_hours}
          salesPeople={salesPeople}
          onClose={() => setDialog(null)}
          onSaved={(updated, toast) => {
            setSales(updated);
            setDialog(null);
            notify(toast);
            onChanged();
          }}
        />
      )}

      {dialog?.kind === 'result' && (
        <CallResultDialog
          projectId={projectId}
          target={target}
          callId={dialog.callId}
          today={sales.today}
          workingHours={sales.working_hours}
          currencies={sales.currencies}
          brands={brands}
          onClose={() => setDialog(null)}
          onSaved={(updated, toast) => {
            setSales(updated);
            setDialog(null);
            notify(toast);
            onChanged();
          }}
        />
      )}

      {dialog?.kind === 'deal' && (
        <DealDialog
          projectId={projectId}
          target={target}
          initialOutcome={dialog.outcome}
          currencies={sales.currencies}
          brands={brands}
          onClose={() => setDialog(null)}
          onSaved={(updated, toast) => {
            setSales(updated);
            setDialog(null);
            notify(toast);
            onChanged();
          }}
        />
      )}

      {dialog?.kind === 'later' && (
        <LaterDialog
          projectId={projectId}
          target={target}
          today={sales.today}
          onClose={() => setDialog(null)}
          onSaved={(updated, toast) => {
            setSales(updated);
            setDialog(null);
            notify(toast);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
