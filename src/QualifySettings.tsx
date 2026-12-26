import { useEffect, useState, type FormEvent } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { defaultQualifyThreshold, type QualificationSettings } from '../shared/qualify';
import { maxJobLeadIds, type QualificationLimits } from '../shared/qualification-jobs';
import { useViewAs } from './viewAsContext';
import { api, json } from './api';
import { ActionWithTip, Alert, InfoTip, PageHelp, Spinner } from './ui';
import './CheckCompany.css';

/**
 * Managers can change the suggested qualifying score and the workspace limits independently.
 */
export function QualifySettings({ notify }: { notify: (message: string) => void }) {
  const { readOnly } = useViewAs();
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
    if (readOnly || busy) return;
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
              disabled={busy || readOnly}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <small>
              Outreach requires this score unless a Manager makes a company exception.
              You can still qualify a company below it. AI recommends Qualified from 70
              when required criteria are met and there are no blockers.
            </small>
          </label>
          <div className="form-actions">
            <ActionWithTip id="settings.qualify_save">
              <button type="submit" className="button primary" disabled={busy || readOnly}>
                {busy ? <Spinner text="Saving…" /> : 'Save'}
              </button>
            </ActionWithTip>
          </div>
        </form>
      )}
      <LimitsForm notify={notify} readOnly={readOnly} />
    </section>
  );
}

function LimitsForm({
  notify,
  readOnly,
}: {
  notify: (message: string) => void;
  readOnly: boolean;
}) {
  const path = '/settings/qualification-limits';
  const [limits, setLimits] = useState<QualificationLimits>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<QualificationLimits>(path)
      .then((data) => {
        if (active) setLimits(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || busy) return;
    const form = new FormData(event.currentTarget);
    const budget = form.get('budget');
    setBusy(true);
    setError('');
    try {
      setLimits(
        await api<QualificationLimits>(path, {
          method: 'PUT',
          body: json({
            email_code_required: form.has('code'),
            bda_batch_size: Number(form.get('batch')),
            bda_hourly_cap: Number(form.get('hour')),
            monthly_limit_usd: budget === '' ? null : Number(budget),
          }),
        }),
      );
      notify('Qualification limits saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form-stack qualification-limits" onSubmit={save}>
      <h3>AI qualification limits</h3>
      {error && <Alert>{error}</Alert>}
      {limits && (
        <>
          <div>
            <label htmlFor="qualification-email-code">
              <input
                id="qualification-email-code"
                name="code"
                type="checkbox"
                disabled={busy || readOnly}
                defaultChecked={limits.email_code_required}
              />
              Email a code before bulk AI runs
            </label>
            <InfoTip id="settings.qualification_code" label="About bulk AI verification" />
          </div>
          <div>
            <label htmlFor="qualification-batch">Companies per BDA batch</label>
            <InfoTip id="settings.qualification_batch" label="About the BDA batch size" />
            <input
              id="qualification-batch"
              name="batch"
              type="number"
              required
              min={1}
              max={maxJobLeadIds}
              disabled={busy || readOnly}
              defaultValue={limits.bda_batch_size}
            />
          </div>
          <div>
            <label htmlFor="qualification-hour">Company checks per BDA per rolling hour</label>
            <InfoTip id="settings.qualification_hour" label="About the hourly limit" />
            <input
              id="qualification-hour"
              name="hour"
              type="number"
              required
              min={1}
              disabled={busy || readOnly}
              defaultValue={limits.bda_hourly_cap}
            />
          </div>
          <div>
            <label htmlFor="qualification-budget">Monthly qualification limit (USD)</label>
            <InfoTip id="settings.qualification_budget" label="About the monthly limit" />
            <input
              id="qualification-budget"
              name="budget"
              type="number"
              min="0.01"
              step="0.01"
              disabled={busy || readOnly}
              defaultValue={limits.monthly_limit_usd ?? ''}
              placeholder="No limit"
            />
            <small>
              Leave blank for no limit. Spending resets on the first of each month (UTC) across all
              projects. Checks in progress can finish and take spending over the limit. Usage
              without a price counts tokens only and does not block checks.{' '}
              <ActionWithTip id="companies.qualification_prices">
                <a href="#settings?section=ai-cost">Set model prices</a>
              </ActionWithTip>
            </small>
          </div>
          <div className="form-actions">
            <ActionWithTip id="settings.qualification_limits_save">
              <button type="submit" className="button primary" disabled={busy || readOnly}>
                {busy ? <Spinner text="Saving…" /> : 'Save limits'}
              </button>
            </ActionWithTip>
          </div>
        </>
      )}
    </form>
  );
}
