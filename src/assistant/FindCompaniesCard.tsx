import { closedCompanyRun } from '../../shared/assistant';
import { useEffect, useRef, useState } from 'react';
import { publicUrl } from '../../shared/public-url';
import { formatUsd } from '../../shared/ai-cost';
import { api, json } from '../api';
import { isActionExpiry } from './actionExpiry';
import { CardValue, Confirmed, Expiry } from './CardParts';
import { wantsTo } from './cardCopy';
import { ActionWithTip, Alert } from '../ui';
import type { Action } from './ActionCard';

export function companyStageRank(action: Action): number {
  if (action.status === 'processing') return 1;
  if (action.status !== 'waiting') return 3;
  const c = action.company;
  const review = c ? (c.kind === 'find_companies' ? !!c.results : !!c.review) : false;
  return review ? 2 : 0;
}

export function pickCompanyAction(action: Action, saved?: Action): Action {
  if (!saved || saved.id !== action.id) return action;
  return companyStageRank(saved) > companyStageRank(action) ? saved : action;
}

export async function refreshCompanyAction(
  base: string,
  id: string,
  signal?: AbortSignal,
): Promise<Action> {
  const result = await api<{ action: Action }>(base + '/actions/' + encodeURIComponent(id), {
    signal,
  });
  return result.action;
}

export async function waitForCompanyAction(
  base: string,
  id: string,
  signal: AbortSignal,
  onUpdate: (action: Action) => void,
  onError: (message: string) => void,
  onDone: () => void,
  delayMs = 1500,
): Promise<void> {
  const pause = () =>
    delayMs <= 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delayMs);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
  while (!signal.aborted) {
    await pause();
    if (signal.aborted) return;
    try {
      const next = await refreshCompanyAction(base, id, signal);
      if (signal.aborted) return;
      onUpdate(next);
      if (next.status === 'done') onDone();
      if (next.status !== 'processing') return;
    } catch (e) {
      if (signal.aborted) return;
      onError(e instanceof Error ? e.message : 'Could not check this run.');
      return;
    }
  }
}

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
  onUpdate,
}: import('./ActionCard').ActionProps) {
  const [saved, setLocal] = useState<Action>();
  function setSaved(next: Action) {
    setLocal(next);
    onUpdate?.(next);
  }
  const [error, setError] = useState<{ rank: number; message: string } | null>(null);
  const [pollError, setPollError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [changes, setChanges] = useState<string[]>([]);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const current = pickCompanyAction(action, saved);
  const rank = companyStageRank(current);
  const c = current.company!;
  const waiting = current.status === 'waiting';
  const processing = current.status === 'processing';
  const visibleError = error && error.rank === rank ? error.message : '';
  const search = c.kind === 'find_companies';
  const review = search ? !!c.results : c.review;
  const title = search
    ? review
      ? 'Choose companies to import'
      : 'Find companies'
    : 'Fill in missing details';
  const chosen = search ? [] : (c.selected ?? changes);
  const count = search ? selected.length : new Set(chosen.map((key) => key.split('/')[0])).size;
  useEffect(() => {
    if (!processing || busy || pollError) return;
    const controller = new AbortController();
    void waitForCompanyAction(
      base,
      action.id,
      controller.signal,
      (next) => {
        setSaved(next);
        if (next.status !== 'processing') setError(null);
      },
      (message) => {
        setPollError(true);
        setError({ rank: 1, message });
      },
      () => onChangedRef.current(),
    );
    return () => controller.abort();
  }, [processing, busy, pollError, base, action.id]);
  function toggle(keys: string[], checked: boolean) {
    setChanges((prev) =>
      checked ? [...new Set([...prev, ...keys])] : prev.filter((key) => !keys.includes(key)),
    );
  }
  async function checkStatus() {
    if (busy) return;
    setError(null);
    setPollError(false);
    setBusy(true);
    try {
      const next = await refreshCompanyAction(base, action.id);
      setSaved(next);
      if (next.status === 'done') onChangedRef.current();
    } catch (e) {
      setPollError(true);
      setError({ rank, message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function settle(verb: 'confirm' | 'cancel') {
    if (busy) return;
    setError(null);
    setPollError(false);
    setBusy(true);
    try {
      const body =
        verb === 'cancel' || !review ? {} : search ? { selected } : { selected: changes };
      const result = await api<{ action: Action }>(base + '/actions/' + action.id + '/' + verb, {
        method: 'POST',
        body: json(body),
      });
      setSaved(result.action);
      if (result.action.status === 'done') onChangedRef.current();
    } catch (e) {
      const message = (e as Error).message;
      if (isActionExpiry(e)) {
        setSaved({ ...current, status: 'expired' });
      } else if (message.endsWith(closedCompanyRun)) {
        setSaved({
          ...current,
          status: 'failed',
          failure_code: /expired/i.test(message)
            ? 'expired'
            : /limit|budget/i.test(message)
              ? 'limit'
              : /changed/i.test(message)
                ? 'stale'
                : 'provider_error',
          company: current.company ? { ...current.company, failure: message } : current.company,
        });
      } else {
        setError({ rank, message });
        if (processing || verb === 'confirm') {
          try {
            const latest = await refreshCompanyAction(base, action.id);
            if (latest.status !== 'processing') {
              setSaved(latest);
              if (latest.status === 'done') onChangedRef.current();
            }
          } catch {
            // Keep the error above so the person can check status or cancel.
          }
        }
      }
    } finally {
      setBusy(false);
    }
  }
  if (current.status === 'done') {
    const what =
      search && c.imported
        ? `Imported ${c.imported.created_ids.length} · Skipped ${c.imported.skipped_count}`
        : search
          ? 'No companies found'
          : chosen.length
            ? `Updated ${chosen.length} company details`
            : 'No new verified details';
    return (
      <section className="assistant-action" data-state="done" aria-label={title}>
        <Confirmed what={what} />
        {!search && c.actual_micros !== undefined && (
          <p className="assistant-note">Recorded AI cost · {usd(c.actual_micros)}</p>
        )}
      </section>
    );
  }
  return (
    <section
      className="assistant-action assistant-companies"
      data-state={current.status}
      aria-label={title}
    >
      <strong className="assistant-card-title">
        {waiting ? wantsTo(search && review ? 'Import selected companies' : title) : title}
      </strong>
      {search ? (
        <>
          <dl className="assistant-values">
            <CardValue label="Search">{c.query}</CardValue>
            <CardValue label="Results">
              {c.results ? c.results.length + ' results' : 'Up to ' + c.max_results + ' results'} ·{' '}
              {c.provider === 'tavily' ? 'Tavily' : 'Google Places'}
            </CardValue>
            <CardValue label="Search cost">
              {c.units} {c.provider === 'tavily' ? 'credit' : 'request'} ·{' '}
              {c.api_usd === null ? 'API price unavailable' : formatUsd(c.api_usd) + ' estimated'} ·{' '}
              {c.remaining === null ? 'No monthly cap' : c.remaining + ' left this month'}
            </CardValue>
          </dl>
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
                    <div key={change.field}>
                      <label>
                        <input
                          type="checkbox"
                          disabled={busy || !waiting}
                          checked={chosen.includes(item.id + '/' + change.field)}
                          onChange={(e) => toggle([item.id + '/' + change.field], e.target.checked)}
                        />
                        {labels[change.field]} · {change.before || 'Empty'} → {change.value}
                      </label>{' '}
                      <p className="assistant-note">
                        IMT’s evidence · {change.evidence} · <Source url={change.source_url} />
                      </p>
                    </div>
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
      <dl className="assistant-values">
        <CardValue label="Maximum estimated AI cost">
          {usd(c.ai_micros)} · {c.tokens.toLocaleString()} tokens
        </CardValue>
      </dl>
      {!search && c.actual_micros !== undefined && <p>Recorded AI cost · {usd(c.actual_micros)}</p>}
      <p>{c.tokens_left.toLocaleString()} assistant tokens left this month</p>
      {(visibleError || c.failure) && <Alert>{visibleError || c.failure}</Alert>}
      {processing && !visibleError && !c.failure && (
        <Alert>
          This run is already in progress. Waiting for results — or cancel it to stop any further
          steps.
        </Alert>
      )}
      {waiting && <Expiry action={current} />}
      {(waiting || processing) && (
        <div className="assistant-row">
          {waiting && (
            <ActionWithTip id="assistant.confirm">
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
            </ActionWithTip>
          )}
          {processing && (
            <ActionWithTip id="assistant.check_status">
              <button
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={() => void checkStatus()}
              >
                Check status
              </button>
            </ActionWithTip>
          )}
          <ActionWithTip id="assistant.cancel_card">
            <button
              type="button"
              className="button small assistant-decline"
              disabled={busy}
              onClick={() => void settle('cancel')}
            >
              {processing ? 'Stop' : 'Decline'}
            </button>
          </ActionWithTip>
        </div>
      )}
      {(busy || !waiting) && (
        <p role="status">
          {busy ? 'Working…' : processing ? 'Processing… Checking for results.' : 'Cancelled'}
        </p>
      )}
    </section>
  );
}
