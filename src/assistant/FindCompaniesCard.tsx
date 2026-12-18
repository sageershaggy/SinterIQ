import { useState } from 'react';
import { formatUsd } from '../../shared/ai-cost';
import { api, json } from '../api';
import { Alert } from '../ui';
import type { Action } from './ActionCard';

const labels = {
  website: 'Website',
  industry: 'Industry',
  employee_count: 'Employees',
  country: 'Country',
  services: 'Services',
};
const usd = (micros: number | null) =>
  micros === null ? 'Price unavailable' : formatUsd(micros / 1e6);
function Source({ url }: { url: string }) {
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {new URL(url).hostname}
    </a>
  ) : (
    <>Google Places</>
  );
}

export function FindCompaniesCard({
  action,
  base,
  onChanged,
}: {
  action: Action;
  base: string;
  onChanged: () => void;
}) {
  const [saved, setSaved] = useState<Action>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [qualify, setQualify] = useState(false);
  const current = action.status === 'waiting' ? (saved ?? action) : action;
  const c = current.company!;
  const waiting = current.status === 'waiting';
  const search = c.kind === 'find_companies';
  const review = search ? !!c.results : c.review;
  const title = search
    ? review
      ? 'Choose companies to import'
      : 'Find companies'
    : 'Fill in missing details';
  const count = search ? selected.length : c.details.filter((d) => d.changes.length).length;
  async function settle(verb: 'confirm' | 'cancel') {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const body =
        verb === 'cancel' || !review ? {} : search ? { selected, qualify } : { apply: true };
      const result = await api<{ action: Action }>(base + '/actions/' + action.id + '/' + verb, {
        method: 'POST',
        body: json(body),
      });
      setSaved(result.action);
      if (result.action.status === 'done') onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="assistant-action assistant-companies" aria-label={title}>
      <strong>{title}</strong>
      {search ? (
        <>
          <p>{c.query}</p>
          <p>
            {c.results ? c.results.length + ' results' : 'Up to ' + c.max_results + ' results'} ·{' '}
            {c.provider === 'tavily' ? 'Tavily' : 'Google Places'}
          </p>
          <p>
            {c.units} {c.provider === 'tavily' ? 'credit' : 'request'} ·{' '}
            {c.api_usd === null ? 'API price unavailable' : formatUsd(c.api_usd) + ' estimated'} ·{' '}
            {c.remaining === null ? 'No monthly cap' : c.remaining + ' left this month'}
          </p>
          {c.results && (
            <fieldset disabled={busy || !waiting}>
              {c.results.map((row, i) => (
                <div className="assistant-candidate" key={i}>
                  <label>
                    <input
                      type="checkbox"
                      checked={(c.selected ?? selected).includes(i)}
                      disabled={row.duplicate}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked ? [...selected, i] : selected.filter((n) => n !== i),
                        )
                      }
                    />
                    {row.name}
                  </label>
                  <div>{[row.industry, row.city, row.country].filter(Boolean).join(' · ')}</div>
                  <Source url={row.source_url} />
                  {row.duplicate && <p>Already in this project</p>}
                  {row.elsewhere && <p>Also in another project you can access</p>}
                </div>
              ))}
              {waiting && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={qualify}
                      onChange={(e) => setQualify(e.target.checked)}
                    />
                    Start first checks after import
                  </label>
                  {qualify && (
                    <p>
                      Estimated AI cost for {count} companies ·{' '}
                      {usd(c.check_micros === null ? null : c.check_micros * count)}
                    </p>
                  )}
                </>
              )}
            </fieldset>
          )}
          {c.imported && (
            <>
              <p>
                Imported {c.imported.created_ids.length} · Skipped {c.imported.skipped_count}
              </p>
              {c.imported.job_id && <p>First checks queued.</p>}
              {c.imported.qualify_warning && <Alert>{c.imported.qualify_warning}</Alert>}
            </>
          )}
        </>
      ) : (
        <>
          <p>
            {c.details.length} selected ·{' '}
            {review ? count + ' with verified details' : 'Check public company websites'}
          </p>
          <ul>
            {c.details.map((item) => (
              <li key={item.id}>
                <strong>{item.name}</strong>
                {!review ? (
                  <p>{item.wanted.map((f) => labels[f]).join(', ') || 'Nothing missing'}</p>
                ) : item.changes.length ? (
                  item.changes.map((change) => (
                    <p key={change.field}>
                      {labels[change.field]} · {change.before || 'Empty'} → {change.value} →{' '}
                      <Source url={change.source_url} />
                    </p>
                  ))
                ) : (
                  <p>No new verified details</p>
                )}
              </li>
            ))}
          </ul>
          <p>Services are saved as research evidence. Personal details stay unchanged.</p>
        </>
      )}
      <p>
        Estimated AI cost · {usd(c.ai_micros)} · {c.tokens.toLocaleString()} tokens
      </p>
      {!search && c.actual_micros !== undefined && <p>Recorded AI cost ? {usd(c.actual_micros)}</p>}
      <p>{c.tokens_left.toLocaleString()} assistant tokens left this month</p>
      {error && <Alert>{error}</Alert>}
      {waiting && (
        <div className="assistant-row">
          <button
            className="button primary small"
            type="button"
            disabled={busy || (!!review && !count)}
            onClick={() => void settle('confirm')}
          >
            {review
              ? (search ? 'Confirm import' : 'Confirm updates') + ' (' + count + ')'
              : search
                ? 'Confirm search'
                : 'Confirm research'}
          </button>
          <button
            type="button"
            className="button secondary small"
            disabled={busy}
            onClick={() => void settle('cancel')}
          >
            Cancel
          </button>
        </div>
      )}
      <p role="status">
        {busy
          ? 'Working…'
          : waiting
            ? 'Open · Expires 15 minutes after creation'
            : current.status === 'done'
              ? 'Done'
              : current.status === 'expired'
                ? 'Expired'
                : 'Cancelled'}
      </p>
    </section>
  );
}
