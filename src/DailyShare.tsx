import { useEffect, useState } from 'react';
import type { DailyShareSettings, DailyShareStatus } from '../shared/assign-rules';
import { api, json } from './api';
import { ActionWithTip, Alert, Spinner } from './ui';

const schedule = {
  archived: 'Paused while archived',
  off: 'Off',
  today: 'Next run today at 08:00',
  tomorrow: 'Next run tomorrow at 08:00',
  top_up: 'Checking every minute until midnight',
};

export function DailyShare({ projectId, readOnly }: { projectId: number; readOnly: boolean }) {
  const path = `/projects/${projectId}/assignment-rules/daily-share`;
  const [data, setData] = useState<DailyShareStatus>();
  const [draft, setDraft] = useState<DailyShareSettings>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loaded = Boolean(data);

  useEffect(() => {
    if (busy) return;
    let current = true;
    async function refresh() {
      try {
        const latest = await api<DailyShareStatus>(path);
        if (current) setData(latest);
      } catch (e) {
        if (current) setError((e as Error).message);
      }
    }
    if (!loaded) void refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [path, busy, loaded]);

  if (!data) return error ? <Alert>{error}</Alert> : <Spinner text="Loading daily share…" />;

  const { settings, people, ready, today, total } = data;
  const form = draft ?? settings;
  const selected = people.filter(p => form.account_ids.includes(p.id)).map(p => p.id);
  const counts = [...today];
  for (const person of people) {
    if (settings.account_ids.includes(person.id) && !today.some(p => p.id === person.id))
      counts.push({ ...person, count: 0 });
  }
  const remaining = Math.max(0, settings.daily_limit - total);
  const locked = readOnly || busy;

  function change(values: Partial<DailyShareSettings>) {
    setDraft({ ...form, ...values });
    setNotice('');
  }

  async function submit(run: boolean) {
    if (locked) return;
    if (run && !window.confirm(
      `Give out the rest of today’s share now? Up to ${remaining} companies can be assigned.`,
    )) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await api<DailyShareStatus & { assigned?: number }>(
        run ? path + '/run' : path,
        run
          ? { method: 'POST', body: json({ confirm: true, up_to: remaining }) }
          : { method: 'PUT', body: json({ ...form, account_ids: selected }) },
      );
      setData(result);
      setDraft(undefined);
      setNotice(!run ? 'Daily share saved.' : result.assigned
        ? `Assigned ${result.assigned} now.` : 'No companies were assigned.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="c3-panel" onSubmit={e => { e.preventDefault(); void submit(false); }}>
      <div className="c3-preview-head">
        <div>
          <h3>Daily share</h3>
          <p className="c3-subtitle">Split checked companies evenly from 08:00 each day. Qualified first, then Needs review.</p>
        </div>
        <label className="c3-switch">
          <input type="checkbox" checked={form.enabled} disabled={locked}
            onChange={e => change({ enabled: e.target.checked })} />
          Enable daily share
        </label>
      </div>
      <div className="c3-form-grid">
        <label className="c3-field">
          Companies per day in total
          <input type="number" min={1} max={1000} required disabled={locked}
            value={form.daily_limit || ''} onChange={e => change({ daily_limit: Number(e.target.value) })} />
        </label>
        <label className="c3-field">
          Country (optional)
          <input type="text" maxLength={120} placeholder="All countries" disabled={locked}
            value={form.country} onChange={e => change({ country: e.target.value })} />
        </label>
        <fieldset className="c3-field c3-field-wide" disabled={locked}>
          <legend>Share between BDAs</legend>
          <div className="c3-check-list">
            {!people.length && 'Add a BDA to this project first.'}
            {people.map(p => (
              <label key={p.id} className="c3-check-item">
                <input type="checkbox" checked={selected.includes(p.id)}
                  onChange={e => change({ account_ids: e.target.checked
                    ? [...selected, p.id] : selected.filter(id => id !== p.id) })} />
                {p.name}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {form.enabled && !selected.length && <Alert>Choose an active BDA to start sharing.</Alert>}
      <div className="c3-test-result">
        <strong>Today · {total} of {settings.daily_limit} assigned</strong>
        {counts.length > 0 && <div>{counts.map(p => `${p.name} (${p.count})`).join(' · ')}</div>}
        <div>Ready · {ready.qualified} Qualified · {ready.review} Needs review</div>
        <div>{schedule[data.next]} · {data.time_zone}</div>
      </div>
      {error && <Alert>{error}</Alert>}
      <div className="c3-form-actions">
        <ActionWithTip id="assign_rules.save_daily">
          <button type="submit" className="c3-btn c3-btn-primary"
            disabled={locked || !draft || (form.enabled && !selected.length)}>Save daily share</button>
        </ActionWithTip>
        <ActionWithTip id="assign_rules.run_daily">
          <button type="button" className="c3-btn" onClick={() => void submit(true)}
            disabled={locked || !!draft || !settings.enabled || !selected.length || !remaining}>
            Give out today's share now
          </button>
        </ActionWithTip>
        {draft && <span className="c3-muted">Counts and schedule use the saved settings.</span>}
        {notice && <span role="status">{notice}</span>}
      </div>
    </form>
  );
}
