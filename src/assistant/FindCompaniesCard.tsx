import { closedCompanyRun } from '../../shared/assistant';
import { useState } from 'react';
import { publicUrl } from '../../shared/public-url';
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
  const link = publicUrl(url);
  return link ? (
    <a href={url} target="_blank" rel="noreferrer">
      {link.hostname}
    </a>
  ) : (
    <>Source unavailable</>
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
  const [changes, setChanges] = useState<string[]>([]);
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
  const chosen = search ? [] : (c.selected ?? changes);
  const count = search ? selected.length : new Set(chosen.map((key) => key.split('/')[0])).size;
  function toggle(keys: string[], checked: boolean) {
    setChanges((prev) =>
      checked ? [...new Set([...prev, ...keys])] : prev.filter((key) => !keys.includes(key)),
    );
  }
  async function settle(verb: 'confirm' | 'cancel') {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const body =
        verb === 'cancel' || !review ? {} : search ? { selected } : { selected: changes };
      const result = await api<{ action: Action }>(base + '/actions/' + action.id + '/' + verb, {
        method: 'POST',
        body: json(body),
      });
      setSaved(result.action);
      if (result.action.status === 'done') onChanged();
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      if (message.endsWith(closedCompanyRun)) setSaved({ ...current, status: 'failed' });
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
            </fieldset>
          )}
          {c.imported && (
            <>
              <p>
                Imported {c.imported.created_ids.length} · Skipped {c.imported.skipped_count}
              </p>
            </>
          )}
        </>
      ) : (
        <>
          <p>
            {c.details.length} selected ·{' '}
            {review ? count + ' companies with selected changes' : 'Check public company websites'}
          </p>
          <ul>
            {c.details.map((item) => (
              <li key={item.id}>
                {review && item.changes.length ? (
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy || !waiting}
                      checked={item.changes.every((change) =>
                        chosen.includes(item.id + '/' + change.field),
                      )}
                      onChange={(e) =>
                        toggle(
                          item.changes.map((change) => item.id + '/' + change.field),
                          e.target.checked,
                        )
                      }
                    />
                    <strong>{item.name}</strong>
                  </label>
                ) : (
                  <strong>{item.name}</strong>
                )}
                {!review ? (
                  <p>{item.wanted.map((f) => labels[f]).join(', ') || 'Nothing missing'}</p>
                ) : item.changes.length ? (
                  item.changes.map((change) => (
                    <p key={change.field}>
                      <label>
                        <input
                          type="checkbox"
                          disabled={busy || !waiting}
                          checked={chosen.includes(item.id + '/' + change.field)}
                          onChange={(e) => toggle([item.id + '/' + change.field], e.target.checked)}
                        />
                        {labels[change.field]} · {change.before || 'Empty'} → {change.value}
                      </label>{' '}
                      → <Source url={change.source_url} />
                    </p>
                  ))
                ) : (
                  <p>
                    {c.remaining_ids?.includes(item.id)
                      ? 'Research incomplete'
                      : 'No new verified details'}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {c.remaining_ids?.length ? (
            <Alert>
              Research stopped. You can save the selected results below. Remaining company IDs are{' '}
              {c.remaining_ids.join(', ')}.
              {c.remaining_estimate && (
                <>
                  {' '}
                  Estimated maximum for a new run is {usd(c.remaining_estimate.ai_micros)} (
                  {c.remaining_estimate.tokens.toLocaleString()} tokens).
                </>
              )}{' '}
              Ask for a new proposal and confirm separately.
            </Alert>
          ) : null}
          <p>Services are saved as research evidence. Personal details stay unchanged.</p>
        </>
      )}
      <p>
        Maximum estimated AI cost · {usd(c.ai_micros)} · {c.tokens.toLocaleString()} tokens
      </p>
      {!search && c.actual_micros !== undefined && <p>Recorded AI cost · {usd(c.actual_micros)}</p>}
      <p>{c.tokens_left.toLocaleString()} assistant tokens left this month</p>
      {(error || c.failure) && <Alert>{error || c.failure}</Alert>}
      {waiting && (
        <div className="assistant-row">
          <button
            className="button primary small"
            type="button"
            disabled={busy || (!!review && !count)}
            onClick={() => void settle('confirm')}
          >
            {review
              ? search
                ? 'Confirm import (' + count + ')'
                : 'Confirm updates (' + count + ' companies, ' + chosen.length + ' changes)'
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
          : current.status === 'processing'
            ? 'Processing'
            : current.status === 'failed'
              ? 'Failed'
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
