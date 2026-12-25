import { useViewAs } from './ViewAs';
import { useEffect, useState } from 'react';
import type { NotAFitItem } from '../shared/qualify';
import { api, date, json } from './api';
import { leadLink } from './navigation';
import { ActionWithTip, Alert, ListLoadError, Spinner } from './ui';
import './CheckCompany.css';

/**
 * Manager panel on the project Overview listing companies marked "Not a fit" in the last 7 days,
 * with a "Reopen" action on each row (until Today takes it over in task 1.10).
 */
export function NotFitWeek({
  projectId,
  refresh,
  onReopened,
  notify,
}: {
  projectId: number;
  refresh: number;
  onReopened: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [rawRows, setRows] = useState<NotAFitItem[] | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const rows = loadedProject === projectId ? rawRows : null;
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [localRefresh, setLocalRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    api<NotAFitItem[]>('/projects/' + projectId + '/not-a-fit?days=7')
      .then((data) => {
        if (!cancelled) {
          setRows(data);
          setLoadedProject(projectId);
        }
      })
      .catch((e) => {
        if (!cancelled) setLoadError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh, localRefresh]);

  async function reopen(item: NotAFitItem) {
    setBusyId(item.lead_id);
    setError('');
    try {
      await api('/projects/' + projectId + '/leads/' + item.lead_id + '/reopen', {
        method: 'POST',
        body: json({ from_stage: 'NOT_A_FIT' }),
      });
      setLocalRefresh((n) => n + 1);
      onReopened();
      notify(item.name + ' reopened.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="panel not-fit-week-panel" aria-labelledby="not-fit-week-heading">
      <div className="not-fit-week-head">
        <h2 id="not-fit-week-heading">Not a fit this week</h2>
      </div>
      {error && <Alert>{error}</Alert>}
      {loadError && (
        <ListLoadError
          what="companies"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLocalRefresh((n) => n + 1);
          }}
        />
      )}
      {!rows && !loadError && <Spinner text="Loading…" />}
      {rows && rows.length === 0 && (
        <p className="muted not-fit-week-empty">Nothing was marked not a fit this week.</p>
      )}
      {rows && rows.length > 0 && (
        <ul className="not-fit-week-list">
          {rows.map((item) => (
            <li key={item.lead_id} className="not-fit-week-row">
              <div className="not-fit-week-info">
                <a
                  className="not-fit-week-link"
                  href={leadLink(projectId, item.lead_id, 'profile')}
                >
                  {item.name}
                </a>
                <span className="not-fit-week-meta">
                  {[
                    item.reason || 'Not a fit',
                    item.decided_by,
                    date(item.decided_at),
                    item.score !== null ? 'Score ' + item.score : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
              <ActionWithTip id="today.reopen">
                <button
                  type="button"
                  className="button small secondary"
                  disabled={readOnly || busyId !== null} title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void reopen(item)}
                >
                  {busyId === item.lead_id ? <Spinner text="" /> : 'Reopen'}
                </button>
              </ActionWithTip>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
