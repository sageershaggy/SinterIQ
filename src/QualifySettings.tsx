import { useEffect, useState, type FormEvent } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { defaultQualifyThreshold, type QualificationSettings } from '../shared/qualify';
import { api, json } from './api';
import { ActionWithTip, Alert, PageHelp, Spinner } from './ui';
import './CheckCompany.css';

/**
 * Settings -> Qualification (Manager only): configures the workspace qualifying score threshold
 * (settings.qualify_threshold, 1..100, default 60).
 */
export function QualifySettings({ notify }: { notify: (message: string) => void }) {
  const [value, setValue] = useState<string>(String(defaultQualifyThreshold));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<QualificationSettings>('/settings/qualification')
      .then((data) => {
        if (!cancelled) {
          setValue(String(data.qualify_threshold));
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

  async function save(event: FormEvent) {
    event.preventDefault();
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      setError('Enter a whole number between 1 and 100.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await api<QualificationSettings>('/settings/qualification', {
        method: 'PUT',
        body: json({ qualify_threshold: parsed }),
      });
      setValue(String(saved.qualify_threshold));
      notify('Qualifying score set to ' + saved.qualify_threshold + '.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="qualify-settings-heading">
      <div className="section-title">
        <h2 id="qualify-settings-heading">
          <SlidersHorizontal size={19} />
          Qualification
        </h2>
      </div>
      <PageHelp id="settings:outreach" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {loading ? (
        <Spinner text="Loading…" />
      ) : (
        <form className="form-stack" onSubmit={save}>
          <label>
            Qualifying score
            <input
              type="number"
              className="qualify-settings-input"
              min={1}
              max={100}
              step={1}
              required
              disabled={busy}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <small>
              A company scoring this or more is suggested as qualified. People can still qualify
              below it or say not a fit.
            </small>
          </label>
          <div className="form-actions">
            <ActionWithTip id="settings.qualify_save">
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <Spinner text="Saving…" /> : 'Save'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
    </section>
  );
}
