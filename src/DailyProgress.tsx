import { useEffect, useState } from 'react';
import type { AdminDailyProgress, MyDailyProgress } from '../shared/daily-progress';
import { useViewAs } from './ViewAs';
import { api } from './api';
import { Alert, DataTable, Spinner } from './ui';
import './DailyProgress.css';
import './WorkspaceLists.css';

function barPercent(sent: number, target: number): number {
  if (target <= 0) return 0;
  return Math.min(100, Math.max(0, (sent / target) * 100));
}

function pausedLabel(count: number): string {
  return count === 1 ? '1 of your mailboxes is paused.' : `${count} of your mailboxes are paused.`;
}

/**
 * Day cell showing a BDA's (or Manager's) own daily outreach email progress against the workspace
 * target, plus mailbox capacity shortfall and paused-mailbox notices. Mounted on the project
 * Overview until Today (task 1.10) takes it over.
 */
export function DailyEmailProgressCell({ refresh = 0 }: { refresh?: number }) {
  const { effectiveUser } = useViewAs();
  const [data, setData] = useState<MyDailyProgress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    api<MyDailyProgress>('/me/daily-progress')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return (
    <section className="panel daily-progress-card" aria-label="Emails today">
      <div className="daily-progress-head">
        <span className="daily-progress-label">Emails today</span>
        {data && (
          <span className="daily-progress-caption">
            {data.working_day && data.range
              ? `Target ${data.range.min} to ${data.range.max} a day`
              : 'No target today'}
          </span>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner text="Loading…" />}
      {data && (
        <>
          <div className="daily-progress-value">
            {data.working_day && data.target !== null
              ? `${data.emails_sent} of ${data.target}`
              : String(data.emails_sent)}
          </div>
          {data.working_day && data.target !== null && (
            <div className="daily-progress-bar-track" aria-hidden="true">
              <div
                className={'daily-progress-bar-fill' + (data.state === 'done' ? ' is-done' : '')}
                style={{ width: `${barPercent(data.emails_sent, data.target)}%` }}
              />
            </div>
          )}
          {(data.shortfall > 0 || data.mailboxes_paused > 0) && (
            <div className="daily-progress-notes">
              {data.shortfall > 0 && (
                <p className="daily-progress-note">
                  Your mailboxes allow {data.capacity} today. The target needs one more mailbox.
                </p>
              )}
              {data.mailboxes_paused > 0 && (
                <p className="daily-progress-note">
                  {effectiveUser.role === 'admin' ? (
                    <a href="#settings?section=mailboxes">{pausedLabel(data.mailboxes_paused)}</a>
                  ) : pausedLabel(data.mailboxes_paused)}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Manager table "Business development today": one row per active BDA with sent emails vs target,
 * progress bar, and own-mailbox capacity. Mounted on the project Overview until Today (task 1.10)
 * takes it over.
 */
export function BusinessDevelopmentToday({ refresh = 0 }: { refresh?: number }) {
  const [data, setData] = useState<AdminDailyProgress | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    api<AdminDailyProgress>('/admin/daily-progress')
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  return (
    <section className="panel bda-today-panel" aria-labelledby="bda-today-heading">
      <div className="bda-today-head">
        <h2 id="bda-today-heading">Business development today</h2>
        {data && (
          <span className="muted">
            {data.working_day && data.range
              ? `Emails: ${data.range.min} to ${data.range.max} a day each`
              : 'No target today'}
          </span>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner text="Loading…" />}
      {data && data.rows.length === 0 && (
        <p className="muted">No business development accounts yet.</p>
      )}
      {data && data.rows.length > 0 && (
        <DataTable
          label="Business development today"
          className="workspace-list bda-today-table"
          head={
            <>
              <th>Person</th>
              <th>Emails</th>
              <th>Mailboxes</th>
            </>
          }
        >
          {data.rows.map((row) => {
            const done =
              data.working_day && data.range !== null && row.emails_sent >= data.range.min;
            return (
              <tr key={row.account_id}>
                <td data-label="Person">
                  <strong>{row.name}</strong>
                </td>
                <td data-label="Emails">
                  <div className="bda-today-emails">
                    <span className="bda-today-count">
                      {data.working_day && data.target !== null
                        ? `${row.emails_sent} of ${data.target}`
                        : String(row.emails_sent)}
                    </span>
                    {data.working_day && data.target !== null && (
                      <div className="daily-progress-bar-track" aria-hidden="true">
                        <div
                          className={'daily-progress-bar-fill' + (done ? ' is-done' : '')}
                          style={{ width: `${barPercent(row.emails_sent, data.target)}%` }}
                        />
                      </div>
                    )}
                  </div>
                </td>
                <td data-label="Mailboxes">
                  <div className="bda-today-mailboxes">
                    <span className="muted">{row.capacity} / day</span>
                    {row.shortfall > 0 && (
                      <span className="bda-today-warn">Short by {row.shortfall}</span>
                    )}
                    {row.mailboxes_paused > 0 && (
                      <span className="bda-today-warn">
                        <a href="#settings?section=mailboxes">{row.mailboxes_paused} paused</a>
                      </span>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </section>
  );
}
