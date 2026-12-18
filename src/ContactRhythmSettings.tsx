import { TipButton } from './ui/InfoTip';
import { useEffect, useState, type FormEvent } from 'react';
import { CalendarDays, Plus, Trash2 } from 'lucide-react';
import {
  DEFAULT_CONTACT_RHYTHM,
  stepDayNumber,
  type ContactRhythm,
  type ContactRhythmChannel,
} from '../shared/contact-rhythm';
import { api, json } from './api';
import { ActionWithTip, Alert, Spinner } from './ui';
import './ContactRhythmSettings.css';

export function ContactRhythmSettings({ notify }: { notify: (message: string) => void }) {
  const [rhythm, setRhythm] = useState<ContactRhythm>(DEFAULT_CONTACT_RHYTHM);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<ContactRhythm>('/settings/contact-rhythm')
      .then((data) => {
        if (!cancelled) {
          setRhythm(data);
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

  function updateStep(index: number, patch: Partial<{ channel: ContactRhythmChannel; delay_days: number }>) {
    setRhythm((current) => ({
      ...current,
      steps: current.steps.map((step, i) => (i === index ? { ...step, ...patch } : step)),
    }));
  }

  function addStep() {
    setRhythm((current) => {
      if (current.steps.length >= 4) return current;
      const nextStep =
        current.steps.length === 1
          ? { channel: 'call' as const, delay_days: 1 }
          : { channel: 'email' as const, delay_days: 2 };
      return {
        ...current,
        steps: [...current.steps, nextStep],
      };
    });
  }

  function removeStep(index: number) {
    setRhythm((current) => {
      if (current.steps.length <= 1 || index === 0) return current;
      return {
        ...current,
        steps: current.steps.filter((_, i) => i !== index),
      };
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await api<ContactRhythm>('/settings/contact-rhythm', {
        method: 'PUT',
        body: json({ revision: rhythm.revision, steps: rhythm.steps }),
      });
      setRhythm(saved);
      notify('Contact rhythm saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-label="Contact rhythm">
      <div className="section-title">
        <h2>
          <CalendarDays size={20} />
          Contact rhythm
        </h2>
      </div>
      <p className="muted">
        The default follow-up pattern for new sequences. Step 1 is always an email; later steps can
        be emails or call tasks (up to 4 steps).
      </p>
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading contact rhythm…" />
      ) : (
        <form className="form-stack" onSubmit={(e) => void save(e)}>
          <ol className="rhythm-steps">
            {rhythm.steps.map((step, index) => {
              const day = stepDayNumber(rhythm.steps, index);
              return (
                <li key={index} className="rhythm-step-row">
                  <span className="rhythm-day-badge">Day {day}</span>
                  <label className="rhythm-field">
                    Step {index + 1}
                    <select
                      value={step.channel}
                      disabled={busy || index === 0}
                      onChange={(e) =>
                        updateStep(index, { channel: e.target.value as ContactRhythmChannel })
                      }
                    >
                      <option value="email">Email</option>
                      {index > 0 && <option value="call">Call task</option>}
                    </select>
                  </label>
                  <label className="rhythm-field rhythm-delay-field">
                    {index === 0 ? 'Days after start' : 'Days after previous'}
                    <input
                      type="number"
                      min={index === 0 ? 0 : 1}
                      max={30}
                      required
                      disabled={busy}
                      value={step.delay_days}
                      onChange={(e) =>
                        updateStep(index, { delay_days: Number(e.target.value) })
                      }
                    />
                  </label>
                  {index > 0 ? (
                    <button
                      type="button"
                      className="icon-button danger rhythm-remove"
                      disabled={busy}
                      aria-label={'Remove step ' + (index + 1)}
                      onClick={() => removeStep(index)}
                    >
                      <Trash2 size={15} />
                    </button>
                  ) : (
                    <span className="rhythm-remove-spacer" aria-hidden="true" />
                  )}
                </li>
              );
            })}
          </ol>
          <div className="rhythm-actions">
            {rhythm.steps.length < 4 && (
              <TipButton
                tip="Add another step to the contact plan."
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={addStep}
              >
                <Plus size={14} />
                Add step
              </TipButton>
            )}
            <ActionWithTip id="settings.rhythm_save">
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <Spinner text="Saving…" /> : 'Save contact rhythm'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}
