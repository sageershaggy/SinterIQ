import { useId, useMemo, useState } from 'react';
import type { Brand } from '../shared/brands';
import {
  LOST_REASON_OPTIONS,
  WON_REASON_OPTIONS,
  formatMoney,
  formatShortDay,
  formatSlotInZone,
  nextWorkingSlots,
  salesCallResultLabels,
  salesCallResults,
  scheduleAllowedStages,
  zonedWallClockToUtcMs,
  zoneShortLabel,
  type Deal,
  type DealOutcome,
  type LeadSales,
  type SalesCallChannel,
  type SalesCallResult,
  type WorkingHours,
} from '../shared/sales';
import type { User } from '../shared/types';
import { api, json } from './api';
import { ActionWithTip, Alert, Modal, Spinner } from './ui';
import './SalesDialogs.css';

function ReasonFields({
  outcome,
  reason,
  competitor,
  onReason,
  onCompetitor,
  busy,
}: {
  outcome: DealOutcome;
  reason: string;
  competitor: string;
  onReason: (v: string) => void;
  onCompetitor: (v: string) => void;
  busy: boolean;
}) {
  return (
    <>
      <label className="sales-field">
        Reason
        <select disabled={busy} value={reason} onChange={(e) => onReason(e.target.value)}>
          <option value="">Choose a reason</option>
          {(outcome === 'WON' ? WON_REASON_OPTIONS : LOST_REASON_OPTIONS).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      {reason === 'Chose a competitor' && (
        <label className="sales-field">
          Competitor
          <input
            disabled={busy}
            maxLength={80}
            value={competitor}
            onChange={(e) => onCompetitor(e.target.value)}
          />
        </label>
      )}
    </>
  );
}
export interface SalesDialogTarget {
  leadId: number;
  companyName: string;
  contactName: string;
  contactRole?: string;
  contactPhone: string;
  ownerId: number | null;
  openCallId?: number | null;
  opportunity_updated_at?: string | null;
  deal?: Deal | null;
  lostReason?: string;
}

function addDaysToCalendarDay(yyyyMmDd: string, days: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function addMonthsToCalendarDay(yyyyMmDd: string, months: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return dt.toISOString().slice(0, 10);
}

function laterPresets(today: string): Array<{ label: string; day: string }> {
  return [
    { label: '2 weeks', day: addDaysToCalendarDay(today, 14) },
    { label: '1 month', day: addMonthsToCalendarDay(today, 1) },
    { label: '2 months', day: addMonthsToCalendarDay(today, 2) },
    { label: '3 months', day: addMonthsToCalendarDay(today, 3) },
  ];
}

function customSlotToIso(dateStr: string, timeStr: string, zone: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const tm = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dm || !tm) return null;
  const ms = zonedWallClockToUtcMs(
    Number(dm[1]),
    Number(dm[2]),
    Number(dm[3]),
    Number(tm[1]),
    Number(tm[2]),
    zone,
  );
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function uniqueBrandServices(brands: readonly Brand[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const brand of brands) {
    if (brand.archived_at) continue;
    for (const service of brand.services) {
      const clean = service.trim();
      const key = clean.toLowerCase();
      if (clean && !seen.has(key)) {
        seen.add(key);
        list.push(clean);
      }
    }
  }
  return list;
}

export function scheduleCallTip(
  archived: boolean,
  laterOn: string | null,
  today: string,
  stage: LeadSales['stage'],
) {
  if (archived) return 'Scheduling is unavailable while archived.';
  if (!scheduleAllowedStages.has(stage)) return 'A call cannot be booked at this stage.';
  if (laterOn && laterOn > today) return 'Schedule a call on or after ' + formatShortDay(laterOn) + '.';
}

// The dialog owns one attempt. Only an unchanged resubmission can replay it.
export function createBookingIntent() {
  let last: { key: string; id: string } | undefined;
  return (key: string) => {
    if (last?.key !== key) last = { key, id: crypto.randomUUID() };
    return last.id;
  };
}

/**
 * Dialog 1: "Schedule a call with <company>".
 */
export function ScheduleCallDialog({
  projectId,
  target,
  user,
  workingHours,
  salesPeople,
  busyIsos = [],
  onClose,
  onSaved,
}: {
  projectId: number;
  target: SalesDialogTarget;
  user: User;
  workingHours: WorkingHours;
  salesPeople: ReadonlyArray<{ id: number; name: string }>;
  busyIsos?: readonly string[];
  onClose: () => void;
  onSaved: (sales: LeadSales, toast: string) => void;
}) {
  const whoId = useId();
  const [requestId] = useState(createBookingIntent);
  const slots = useMemo(
    () => nextWorkingSlots(Date.now(), workingHours, 5, busyIsos),
    [workingHours, busyIsos],
  );
  const [selectedSlot, setSelectedSlot] = useState<string>(() => slots[0]?.iso ?? 'other');
  const [customDate, setCustomDate] = useState('');
  const [customTime, setCustomTime] = useState(workingHours.start);
  const [channel, setChannel] = useState<SalesCallChannel>('PHONE');
  const [callerId, setCallerId] = useState<number>(() =>
    user.role === 'sales'
      ? user.id
      : (target.ownerId ?? salesPeople[0]?.id ?? 0),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    const iso =
      selectedSlot === 'other'
        ? customSlotToIso(customDate, customTime, workingHours.time_zone)
        : selectedSlot;
    if (!iso) {
      setError('Choose a date and time.');
      return;
    }
    if (user.role === 'admin' && !callerId) {
      setError('Choose who calls.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const booking = {
        scheduled_at: iso,
        replaces_call_id: target.openCallId ?? undefined,
        channel,
        caller_id: user.role === 'admin' ? callerId : user.id,
      };
      const updated = await api<LeadSales>(
        `/projects/${projectId}/leads/${target.leadId}/sales/calls`,
        {
          method: 'POST',
          body: json({
            ...booking,
            request_id: requestId(JSON.stringify([projectId, target.leadId, booking])),
          }),
        },
      );
      const slotLabel =
        slots.find((s) => s.iso === iso)?.label ??
        formatSlotInZone(iso, workingHours.time_zone, Date.now());
      onSaved(updated, 'Call booked: ' + slotLabel);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const contactIdentity = [target.contactName, target.contactRole].filter(Boolean).join(', ');
  return (
    <Modal title={'Schedule a call with ' + target.companyName} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}
        {(contactIdentity || target.contactPhone) && (
          <p className="sales-dialog-contact">
            {contactIdentity && (
              <>
                <strong>{contactIdentity}</strong>
                {target.contactPhone && <br />}
              </>
            )}
            {target.contactPhone}
          </p>
        )}

        <div className="sales-field">
          <span className="sales-field-label">
            When ({zoneShortLabel(workingHours.time_zone)})
          </span>
          <div className="sales-pill-group" role="group" aria-label="Call time">
            {slots.map((slot) => (
              <button
                key={slot.iso}
                type="button"
                className="sales-pill"
                aria-pressed={selectedSlot === slot.iso}
                disabled={busy}
                onClick={() => setSelectedSlot(slot.iso)}
              >
                {slot.label}
              </button>
            ))}
            <button
              type="button"
              className="sales-pill"
              aria-pressed={selectedSlot === 'other'}
              disabled={busy}
              onClick={() => setSelectedSlot('other')}
            >
              Other time
            </button>
          </div>
          {selectedSlot === 'other' && (
            <div className="sales-custom-slot">
              <label className="sales-field">
                <span className="sales-field-label">Date</span>
                <input
                  type="date"
                  value={customDate}
                  disabled={busy}
                  onChange={(e) => setCustomDate(e.target.value)}
                />
              </label>
              <label className="sales-field">
                <span className="sales-field-label">
                  Time ({zoneShortLabel(workingHours.time_zone)})
                </span>
                <input
                  type="time"
                  value={customTime}
                  disabled={busy}
                  onChange={(e) => setCustomTime(e.target.value)}
                />
              </label>
            </div>
          )}
        </div>

        <div className="sales-field">
          <span className="sales-field-label">How</span>
          <div className="sales-pill-group" role="group" aria-label="Call channel">
            <button
              type="button"
              className="sales-pill"
              aria-pressed={channel === 'PHONE'}
              disabled={busy}
              onClick={() => setChannel('PHONE')}
            >
              Phone
            </button>
            <button
              type="button"
              className="sales-pill"
              aria-pressed={channel === 'VIDEO'}
              disabled={busy}
              onClick={() => setChannel('VIDEO')}
            >
              Video meeting
            </button>
          </div>
        </div>

        <div className="sales-field">
          <label className="sales-field-label" htmlFor={whoId}>
            Who calls
          </label>
          {user.role === 'admin' ? (
            salesPeople.length > 0 ? (
              <select
                id={whoId}
                value={callerId ? String(callerId) : ''}
                disabled={busy}
                onChange={(e) => setCallerId(Number(e.target.value))}
              >
                {salesPeople.map((person) => (
                  <option key={person.id} value={String(person.id)}>
                    {person.name}
                  </option>
                ))}
              </select>
            ) : (
              <p className="muted">No active Sales member is assigned to this project yet.</p>
            )
          ) : (
            <p id={whoId} className="sales-static-value">
              You
            </p>
          )}
        </div>

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="sales.save_call">
            <button
              type="button"
              className="button primary"
              disabled={busy || (user.role === 'admin' && salesPeople.length === 0)}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Booking…" /> : 'Book the call'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Dialog 2: "Result of the call with <company>".
 * Sends one request carrying the result plus any required next try, Later date, or Deal fields.
 */
export function CallResultDialog({
  projectId,
  target,
  callId,
  today,
  workingHours,
  currencies,
  brands,
  busyIsos = [],
  onClose,
  onSaved,
}: {
  projectId: number;
  target: SalesDialogTarget;
  callId: number;
  today: string;
  workingHours: WorkingHours;
  currencies: readonly string[];
  brands: readonly Brand[];
  busyIsos?: readonly string[];
  onClose: () => void;
  onSaved: (sales: LeadSales, toast: string) => void;
}) {
  const noteId = useId();
  const services = useMemo(() => uniqueBrandServices(brands), [brands]);
  const slots = useMemo(
    () => nextWorkingSlots(Date.now(), workingHours, 5, busyIsos),
    [workingHours, busyIsos],
  );
  const presets = useMemo(() => laterPresets(today), [today]);

  const [result, setResult] = useState<SalesCallResult>('OFFER');
  const [notes, setNotes] = useState('');

  // No answer: next try
  const [nextSlot, setNextSlot] = useState<string>(() => slots[0]?.iso ?? 'other');
  const [nextDate, setNextDate] = useState('');
  const [nextTime, setNextTime] = useState(workingHours.start);
  const [nextChannel, setNextChannel] = useState<SalesCallChannel>('PHONE');

  // Later: date
  const [laterOn, setLaterOn] = useState<string>(() => presets[0]?.day ?? '');

  // Won / Lost: deal fields
  const [planChoice, setPlanChoice] = useState<string>(() => services[0] ?? '__other__');
  const [customPlan, setCustomPlan] = useState('');
  const [setupFee, setSetupFee] = useState('0');
  const [monthlyValue, setMonthlyValue] = useState('');
  const [minimumTerm, setMinimumTerm] = useState('3');
  const [currency, setCurrency] = useState<string>(currencies[0] ?? 'USD');
  const [reason, setReason] = useState(''),
    [competitor, setCompetitor] = useState('');
  const [lostReason, setLostReason] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    const payload: Record<string, unknown> = { result, notes: notes.trim() };
    if (result === 'WON' || result === 'LOST') payload.opportunity_updated_at = target.opportunity_updated_at;
    let toast = `Saved. Offer waiting for ${target.companyName}`;

    if (result === 'NO_ANSWER') {
      const iso =
        nextSlot === 'other'
          ? customSlotToIso(nextDate, nextTime, workingHours.time_zone)
          : nextSlot;
      if (!iso) {
        setError('Choose when to try again.');
        return;
      }
      payload.next_slot = { scheduled_at: iso, channel: nextChannel };
      const slotLabel =
        slots.find((s) => s.iso === iso)?.label ??
        formatSlotInZone(iso, workingHours.time_zone, Date.now());
      toast = 'Saved. Next try: ' + slotLabel;
    } else if (result === 'LATER') {
      if (!laterOn) {
        setError('Choose when to try again.');
        return;
      }
      payload.later_on = laterOn;
      toast = `${target.companyName}: call again ${formatShortDay(laterOn)}`;
    } else if (result === 'WON') {
      const plan = planChoice === '__other__' ? customPlan.trim() : planChoice;
      const monthly = monthlyValue.trim() === '' ? null : Number(monthlyValue);
      const setup = setupFee.trim() === '' ? null : Number(setupFee);
      const term = minimumTerm.trim() === '' ? null : Number(minimumTerm);
      payload.deal = {
        reason_code: reason || null,
        lost_reason: lostReason.trim(),
        plan,
        setup_fee: setup,
        monthly_value: monthly,
        minimum_term_months: term,
        currency,
      };
      toast =
        monthly !== null && Number.isFinite(monthly)
          ? `Deal saved · ${formatMoney(monthly, currency)}/mo`
          : 'Deal saved';
    } else if (result === 'LOST') {
      payload.deal = {
        reason_code: reason || null,
        competitor_name: reason === 'Chose a competitor' ? competitor : '',
        lost_reason: lostReason.trim(),
        currency,
      };
      toast = 'Deal marked lost';
    }

    setBusy(true);
    try {
      const updated = await api<LeadSales>(
        `/projects/${projectId}/leads/${target.leadId}/sales/calls/${callId}/result`,
        { method: 'POST', body: json(payload) },
      );
      onSaved(updated, toast);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const contactLine = [target.contactName, target.contactPhone].filter(Boolean).join(' · ');
  return (
    <Modal title={'Result of the call with ' + target.companyName} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}
        {contactLine && <p className="sales-dialog-contact">{contactLine}</p>}

        <div className="sales-field">
          <span className="sales-field-label">What happened</span>
          <div className="sales-pill-group" role="group" aria-label="What happened">
            {salesCallResults.map((item) => (
              <button
                key={item}
                type="button"
                className="sales-pill"
                aria-pressed={result === item}
                disabled={busy}
                onClick={() => {
                  setReason('');
                  setCompetitor('');
                  setResult(item);
                }}
              >
                {salesCallResultLabels[item]}
              </button>
            ))}
          </div>
        </div>

        <div className="sales-field">
          <label className="sales-field-label" htmlFor={noteId}>
            Note
          </label>
          <textarea
            id={noteId}
            rows={3}
            maxLength={4000}
            placeholder="Budget, date, who decides"
            value={notes}
            disabled={busy}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        {result === 'NO_ANSWER' && (
          <div className="sales-deal-section">
            <div className="sales-field">
              <span className="sales-field-label">
                Next try ({zoneShortLabel(workingHours.time_zone)})
              </span>
              <div className="sales-pill-group" role="group" aria-label="Next try">
                {slots.map((slot) => (
                  <button
                    key={slot.iso}
                    type="button"
                    className="sales-pill"
                    aria-pressed={nextSlot === slot.iso}
                    disabled={busy}
                    onClick={() => setNextSlot(slot.iso)}
                  >
                    {slot.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="sales-pill"
                  aria-pressed={nextSlot === 'other'}
                  disabled={busy}
                  onClick={() => setNextSlot('other')}
                >
                  Other time
                </button>
              </div>
              {nextSlot === 'other' && (
                <div className="sales-custom-slot">
                  <label className="sales-field">
                    <span className="sales-field-label">Date</span>
                    <input
                      type="date"
                      value={nextDate}
                      disabled={busy}
                      onChange={(e) => setNextDate(e.target.value)}
                    />
                  </label>
                  <label className="sales-field">
                    <span className="sales-field-label">
                      Time ({zoneShortLabel(workingHours.time_zone)})
                    </span>
                    <input
                      type="time"
                      value={nextTime}
                      disabled={busy}
                      onChange={(e) => setNextTime(e.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>
            <div className="sales-field">
              <span className="sales-field-label">How</span>
              <div className="sales-pill-group">
                <button
                  type="button"
                  className="sales-pill"
                  aria-pressed={nextChannel === 'PHONE'}
                  disabled={busy}
                  onClick={() => setNextChannel('PHONE')}
                >
                  Phone
                </button>
                <button
                  type="button"
                  className="sales-pill"
                  aria-pressed={nextChannel === 'VIDEO'}
                  disabled={busy}
                  onClick={() => setNextChannel('VIDEO')}
                >
                  Video meeting
                </button>
              </div>
            </div>
          </div>
        )}

        {result === 'LATER' && (
          <div className="sales-deal-section">
            <div className="sales-field">
              <span className="sales-field-label">When</span>
              <div className="sales-pill-group" role="group" aria-label="When to call again">
                {presets.map((preset) => (
                  <button
                    key={preset.day}
                    type="button"
                    className="sales-pill"
                    aria-pressed={laterOn === preset.day}
                    disabled={busy}
                    onClick={() => setLaterOn(preset.day)}
                  >
                    {preset.label} · {formatShortDay(preset.day)}
                  </button>
                ))}
              </div>
              <input
                type="date"
                aria-label="Call again date"
                value={laterOn}
                min={addDaysToCalendarDay(today, 1)}
                disabled={busy}
                onChange={(e) => setLaterOn(e.target.value)}
              />
            </div>
          </div>
        )}

        {result === 'WON' && (
          <div className="sales-deal-section">
            <label className="sales-field">
              <span className="sales-field-label">Plan</span>
              <select
                value={planChoice}
                disabled={busy}
                onChange={(e) => setPlanChoice(e.target.value)}
              >
                {services.map((service) => (
                  <option key={service} value={service}>
                    {service}
                  </option>
                ))}
                <option value="__other__">Other</option>
              </select>
            </label>
            {planChoice === '__other__' && (
              <label className="sales-field">
                <span className="sales-field-label">Plan name</span>
                <input
                  value={customPlan}
                  maxLength={120}
                  placeholder="Write the plan name"
                  disabled={busy}
                  onChange={(e) => setCustomPlan(e.target.value)}
                />
              </label>
            )}
            <div className="sales-field-row">
              <label className="sales-field">
                <span className="sales-field-label">Setup fee ({currency})</span>
                <input
                  type="number"
                  min={0}
                  max={10000000}
                  step={50}
                  value={setupFee}
                  disabled={busy}
                  onChange={(e) => setSetupFee(e.target.value)}
                />
              </label>
              <label className="sales-field">
                <span className="sales-field-label">Monthly value ({currency})</span>
                <input
                  type="number"
                  min={0}
                  max={10000000}
                  step={50}
                  value={monthlyValue}
                  disabled={busy}
                  onChange={(e) => setMonthlyValue(e.target.value)}
                />
              </label>
            </div>
            <div className="sales-field-row">
              <label className="sales-field">
                <span className="sales-field-label">Minimum term (months)</span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={minimumTerm}
                  disabled={busy}
                  onChange={(e) => setMinimumTerm(e.target.value)}
                />
              </label>
              <label className="sales-field">
                <span className="sales-field-label">Currency</span>
                <select
                  value={currency}
                  disabled={busy}
                  onChange={(e) => setCurrency(e.target.value)}
                >
                  {currencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}

        {(result === 'WON' || result === 'LOST') && (
          <div className="sales-deal-section">
            <ReasonFields
              outcome={result}
              reason={reason}
              competitor={competitor}
              onReason={setReason}
              onCompetitor={setCompetitor}
              busy={busy}
            />
            <label className="sales-field">
              <span className="sales-field-label">Deal note</span>
              <input
                value={lostReason}
                maxLength={300}
                placeholder="Add context for your team"
                disabled={busy}
                onChange={(e) => setLostReason(e.target.value)}
              />
            </label>
          </div>
        )}

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="sales.save_result">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Saving…" /> : 'Save result'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Dialog 3: "Deal — <company>".
 */
export function DealDialog({
  projectId,
  target,
  initialOutcome,
  currencies,
  brands,
  onClose,
  onSaved,
}: {
  projectId: number;
  target: SalesDialogTarget;
  initialOutcome?: DealOutcome;
  currencies: readonly string[];
  brands: readonly Brand[];
  onClose: () => void;
  onSaved: (sales: LeadSales, toast: string) => void;
}) {
  const existing = target.deal ?? null;
  const services = useMemo(() => uniqueBrandServices(brands), [brands]);

  const initialPlanInServices = existing?.plan
    ? services.find((s) => s.toLowerCase() === existing.plan.toLowerCase())
    : undefined;
  const [outcome, setOutcome] = useState<DealOutcome>(
    initialOutcome ?? existing?.outcome ?? 'WON',
  );
  const [planChoice, setPlanChoice] = useState<string>(() => {
    if (existing?.plan) return initialPlanInServices ?? '__other__';
    return services[0] ?? '__other__';
  });
  const [customPlan, setCustomPlan] = useState<string>(() =>
    existing?.plan && !initialPlanInServices ? existing.plan : '',
  );
  const [setupFee, setSetupFee] = useState<string>(() =>
    existing?.setup_fee !== null && existing?.setup_fee !== undefined
      ? String(existing.setup_fee)
      : '0',
  );
  const [monthlyValue, setMonthlyValue] = useState<string>(() =>
    existing?.monthly_value !== null && existing?.monthly_value !== undefined
      ? String(existing.monthly_value)
      : '',
  );
  const [minimumTerm, setMinimumTerm] = useState<string>(() =>
    existing?.minimum_term_months !== null && existing?.minimum_term_months !== undefined
      ? String(existing.minimum_term_months)
      : '3',
  );
  const [currency, setCurrency] = useState<string>(existing?.currency || currencies[0] || 'USD');
  const [reason, setReason] = useState<string>(
      existing?.outcome === outcome ? existing.reason_code || '' : '',
    ),
    [competitor, setCompetitor] = useState(existing?.competitor_name || '');
  const [lostReason, setLostReason] = useState<string>(
    existing?.lost_reason || target.lostReason || '',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const plan = planChoice === '__other__' ? customPlan.trim() : planChoice;
      const setup = setupFee.trim() === '' ? null : Number(setupFee);
      const monthly = monthlyValue.trim() === '' ? null : Number(monthlyValue);
      const term = minimumTerm.trim() === '' ? null : Number(minimumTerm);

      const updated = await api<LeadSales>(
        `/projects/${projectId}/leads/${target.leadId}/sales/deal`,
        {
          method: 'PUT',
          body: json({
            outcome,
            plan,
            setup_fee: setup,
            monthly_value: monthly,
            minimum_term_months: term,
            currency,
            lost_reason: lostReason.trim(),
            reason_code: reason || null,
            competitor_name: reason === 'Chose a competitor' ? competitor : '',
            updated_at: existing?.updated_at ?? null,
            opportunity_updated_at: target.opportunity_updated_at,
          }),
        },
      );
      const toast =
        outcome === 'WON' && monthly !== null && Number.isFinite(monthly)
          ? `Deal saved · ${formatMoney(monthly, currency)}/mo`
          : outcome === 'WON'
            ? 'Deal saved'
            : 'Deal marked lost';
      onSaved(updated, toast);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={'Deal — ' + target.companyName} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}

        <div className="sales-field">
          <span className="sales-field-label">Outcome</span>
          <div className="sales-pill-group" role="group" aria-label="Outcome">
            <button
              type="button"
              className="sales-pill"
              aria-pressed={outcome === 'WON'}
              disabled={busy}
              onClick={() => {
                setReason('');
                setCompetitor('');
                setOutcome('WON');
              }}
            >
              Won
            </button>
            <button
              type="button"
              className="sales-pill"
              aria-pressed={outcome === 'LOST'}
              disabled={busy}
              onClick={() => {
                setReason('');
                setCompetitor('');
                setOutcome('LOST');
              }}
            >
              Lost
            </button>
          </div>
        </div>

        <label className="sales-field">
          <span className="sales-field-label">Plan</span>
          <select
            value={planChoice}
            disabled={busy}
            onChange={(e) => setPlanChoice(e.target.value)}
          >
            {services.map((service) => (
              <option key={service} value={service}>
                {service}
              </option>
            ))}
            <option value="__other__">Other</option>
          </select>
        </label>
        {planChoice === '__other__' && (
          <label className="sales-field">
            <span className="sales-field-label">Plan name</span>
            <input
              value={customPlan}
              maxLength={120}
              placeholder="Write the plan name"
              disabled={busy}
              onChange={(e) => setCustomPlan(e.target.value)}
            />
          </label>
        )}

        <div className="sales-field-row">
          <label className="sales-field">
            <span className="sales-field-label">Setup fee ({currency})</span>
            <input
              type="number"
              min={0}
              max={10000000}
              step={50}
              value={setupFee}
              disabled={busy}
              onChange={(e) => setSetupFee(e.target.value)}
            />
          </label>
          <label className="sales-field">
            <span className="sales-field-label">Monthly value ({currency})</span>
            <input
              type="number"
              min={0}
              max={10000000}
              step={50}
              value={monthlyValue}
              disabled={busy}
              onChange={(e) => setMonthlyValue(e.target.value)}
            />
          </label>
        </div>

        <div className="sales-field-row">
          <label className="sales-field">
            <span className="sales-field-label">Minimum term (months)</span>
            <input
              type="number"
              min={1}
              max={60}
              value={minimumTerm}
              disabled={busy}
              onChange={(e) => setMinimumTerm(e.target.value)}
            />
          </label>
          <label className="sales-field">
            <span className="sales-field-label">Currency</span>
            <select
              value={currency}
              disabled={busy}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
        </div>

        <ReasonFields
          outcome={outcome}
          reason={reason}
          competitor={competitor}
          onReason={setReason}
          onCompetitor={setCompetitor}
          busy={busy}
        />
        <label className="sales-field">
          <span className="sales-field-label">Deal note</span>
          <input
            value={lostReason}
            maxLength={300}
            placeholder="Add context for your team"
            disabled={busy}
            onChange={(e) => setLostReason(e.target.value)}
          />
        </label>

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="sales.save_deal">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Saving…" /> : 'Save deal'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}

/**
 * Dialog 4: "Call <company> again later".
 */
export function LaterDialog({
  projectId,
  target,
  today,
  onClose,
  onSaved,
}: {
  projectId: number;
  target: SalesDialogTarget;
  today: string;
  onClose: () => void;
  onSaved: (sales: LeadSales, toast: string) => void;
}) {
  const presets = useMemo(() => laterPresets(today), [today]);
  const [laterOn, setLaterOn] = useState<string>(() => presets[0]?.day ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (!laterOn) {
      setError('Choose a date.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const updated = await api<LeadSales>(
        `/projects/${projectId}/leads/${target.leadId}/sales/later`,
        {
          method: 'POST',
          body: json({ later_on: laterOn }),
        },
      );
      onSaved(updated, `${target.companyName}: call again ${formatShortDay(laterOn)}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Call ${target.companyName} again later`} onClose={onClose}>
      <div className="form-stack">
        {error && <Alert>{error}</Alert>}

        <div className="sales-field">
          <span className="sales-field-label">When</span>
          <div className="sales-pill-group" role="group" aria-label="When to call again">
            {presets.map((preset) => (
              <button
                key={preset.day}
                type="button"
                className="sales-pill"
                aria-pressed={laterOn === preset.day}
                disabled={busy}
                onClick={() => setLaterOn(preset.day)}
              >
                {preset.label} · {formatShortDay(preset.day)}
              </button>
            ))}
          </div>
          <input
            type="date"
            aria-label="Call again date"
            value={laterOn}
            min={addDaysToCalendarDay(today, 1)}
            disabled={busy}
            onChange={(e) => setLaterOn(e.target.value)}
          />
        </div>

        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="sales.save_later">
            <button
              type="button"
              className="button primary"
              disabled={busy || !laterOn}
              onClick={() => void submit()}
            >
              {busy ? <Spinner text="Saving…" /> : 'Save'}
            </button>
          </ActionWithTip>
        </div>
      </div>
    </Modal>
  );
}
