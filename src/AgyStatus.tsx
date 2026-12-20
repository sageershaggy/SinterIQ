import './AgyStatus.css';
import { useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import { api } from './api';
import { pollDelay, quotaView, type AgyStatusData } from '../shared/agy-quota-view';
import { DEFAULT_AGY_RESERVE_WEEKLY, DEFAULT_AGY_RESERVE_5H } from '../shared/project-ai';
import { Badge } from './ui';

export function useAgyQuota() {
  const [data, setData] = useState<AgyStatusData | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const next = await api<AgyStatusData>('/agy/quota', { signal }).catch(() => null);
      if (signal.aborted) return;
      setData(next);
      timer = window.setTimeout(load, pollDelay(next?.quota ?? null));
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  return data;
}

export function localTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function AgyStatus() {
  const data = useAgyQuota();
  if (!data?.configured) return null;
  const { quota, projects, healthy, auth } = data;
  const { state } = quotaView(quota, {
    weekly: DEFAULT_AGY_RESERVE_WEEKLY,
    fiveHour: DEFAULT_AGY_RESERVE_5H,
  });
  const paused = projects.filter((p) =>
    ['exhausted', 'reserved'].includes(quotaView(quota, p.reserve).state),
  ).length;
  const issue =
    healthy === false
      ? 'Service unavailable'
      : auth === 'signed_out'
        ? 'Signed out'
        : state === 'unknown' || (healthy === true && auth === 'unknown')
          ? 'Usage unknown'
          : state === 'exhausted'
            ? 'Quota exhausted'
            : null;
  return (
    <section className="panel" aria-labelledby="agy-quota-heading">
      <div className="section-title">
        <h2 id="agy-quota-heading">
          <Gauge size={20} aria-hidden="true" />
          agy quota
        </h2>
        <Badge value={issue ? 'blocked' : paused ? 'draft' : 'ready'}>
          {issue ?? (paused ? 'Reserve reached' : 'Available')}
        </Badge>
      </div>
      {issue && (
        <p role="status">
          {auth === 'signed_out'
            ? 'The owner needs to sign in again on the server.'
            : 'IMT will check agy again automatically.'}
        </p>
      )}
      {quota && (
        <>
          <div className="table-scroll agy-windows">
            <table>
              <thead>
                <tr>
                  <th>Window</th>
                  <th>Remaining</th>
                  <th>Resets</th>
                </tr>
              </thead>
              <tbody>
                {(['weekly', 'fiveHour'] as const).map((key) => (
                  <tr key={key}>
                    <th scope="row">{key === 'weekly' ? 'Weekly' : '5 hours'}</th>
                    <td>{Math.round(quota[key].remaining * 100)}%</td>
                    <td>
                      <time dateTime={quota[key].resetsAt}>{localTime(quota[key].resetsAt)}</time>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Last checked {localTime(quota.observedAt)} · Times shown in your time zone.
          </p>
          {!issue && paused > 0 && (
            <p>
              {paused} of {projects.length} {projects.length === 1 ? 'project is' : 'projects are'}{' '}
              paused to preserve quota.
            </p>
          )}
        </>
      )}
    </section>
  );
}
