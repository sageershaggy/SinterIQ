import { useEffect, useId, useState, type FormEvent } from 'react';
import { Clock } from 'lucide-react';
import {
  DEFAULT_WORKING_HOURS,
  shortDayNames,
  type WorkingHours,
} from '../shared/sales';
import { api, json } from './api';
import { ActionWithTip, Alert, Spinner } from './ui';
import './WorkingHoursSettings.css';

const commonTimeZones = [
  'Asia/Dubai',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Riyadh',
  'UTC',
];

const weekdayOrder = [1, 2, 3, 4, 5, 6, 7] as const;

export function WorkingHoursSettings({ notify }: { notify: (message: string) => void }) {
  const tzListId = useId();
  const [hours, setHours] = useState<WorkingHours>(DEFAULT_WORKING_HOURS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<WorkingHours>('/settings/working-hours')
      .then((data) => {
        if (!cancelled) {
          setHours(data);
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
  }, []);

  function toggleDay(day: number) {
    setHours((current) => {
      const has = current.days.includes(day);
      const next = has
        ? current.days.filter((d) => d !== day)
        : [...current.days, day].sort((a, b) => a - b);
      return { ...current, days: next };
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await api<WorkingHours>('/settings/working-hours', {
        method: 'PUT',
        body: json(hours),
      });
      setHours(saved);
      notify('Working hours saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label="Working hours">
      <div className="section-title">
        <h2>
          <Clock size={20} />
          Working hours
        </h2>
      </div>
      <p className="muted">
        Calls can be booked only inside these hours. The waiting time on Sales leads counts only
        these hours.
      </p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading working hours…" />
      ) : (
        <form className="form-stack" onSubmit={(e) => void save(e)}>
          <div>
            <span className="sales-field-label">Days</span>
            <div className="working-hours-days" role="group" aria-label="Working days">
              {weekdayOrder.map((day) => (
                <button
                  key={day}
                  type="button"
                  className="working-hours-day"
                  aria-pressed={hours.days.includes(day)}
                  disabled={busy}
                  onClick={() => toggleDay(day)}
                >
                  {shortDayNames[day]}
                </button>
              ))}
            </div>
          </div>

          <div className="working-hours-grid">
            <label>
              Start
              <input
                type="time"
                value={hours.start}
                disabled={busy}
                onChange={(e) => setHours((cur) => ({ ...cur, start: e.target.value }))}
              />
            </label>
            <label>
              End
              <input
                type="time"
                value={hours.end}
                disabled={busy}
                onChange={(e) => setHours((cur) => ({ ...cur, end: e.target.value }))}
              />
            </label>
          </div>

          <div className="working-hours-grid">
            <label>
              Time zone
              <input
                value={hours.time_zone}
                list={tzListId}
                maxLength={100}
                disabled={busy}
                onChange={(e) => setHours((cur) => ({ ...cur, time_zone: e.target.value }))}
              />
              <datalist id={tzListId}>
                {commonTimeZones.map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </label>
            <label>
              Sales answers within (minutes)
              <input
                type="number"
                min={15}
                max={2880}
                step={15}
                value={hours.answer_within_minutes}
                disabled={busy}
                onChange={(e) =>
                  setHours((cur) => ({
                    ...cur,
                    answer_within_minutes: Number(e.target.value) || 0,
                  }))
                }
              />
            </label>
          </div>

          <div className="form-actions">
            <ActionWithTip id="settings.working_hours_save">
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <Spinner text="Saving…" /> : 'Save working hours'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}
