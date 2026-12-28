import { useEffect, useRef, useState } from 'react';
import type { AuditProgress } from '../shared/data-audit';
import { api, json } from './api';
import { BulkCounts, BulkProgress } from './BulkProgress';
import { formatCount } from './LeadLibrary';
import { ActionWithTip, Alert, Spinner } from './ui';
import { useViewAs } from './viewAsContext';

const path = '/settings/data-audit';
export function DataAudit() {
  const { viewAs } = useViewAs();
  return viewAs ? null : <AuditCard />;
}

function AuditCard() {
  const [data, setData] = useState<AuditProgress>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const current = useRef(0);
  useEffect(() => {
    if (saving) return;
    const controller = new AbortController();
    async function poll() {
      const id = ++current.current;
      try {
        const next = await api<AuditProgress>(path, { signal: controller.signal });
        if (id === current.current) {
          setData(next);
          setError('');
        }
      } catch {
        if (!controller.signal.aborted && id === current.current)
          setError('Could not refresh audit progress.');
      }
    }
    void poll();
    const timer = setInterval(poll, 5000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [saving]);
  async function change(running: boolean, at_once: number, project_id = data?.project_id) {
    current.current++;
    setSaving(true);
    try {
      setData(
        await api<AuditProgress>(path, {
          method: 'PUT',
          body: json({ running, at_once, project_id }),
        }),
      );
      setError('');
    } catch {
      setError('Could not save the audit settings. Try again.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="data-audit bulk-import bulk-entry" aria-labelledby="data-audit-heading">
      <div className="bulk-row bulk-between">
        <h3 id="data-audit-heading">Data audit</h3>
        {data && (
          <div className="worker-row">
            <label>
              Project{' '}
              <select
                value={data.project_id}
                disabled={saving || data.running}
                onChange={(e) => void change(false, data.at_once, Number(e.target.value))}
              >
                {!data.projects.some((p) => p.id === data.project_id) && (
                  <option value={data.project_id} disabled>
                    Select an active project
                  </option>
                )}
                {data.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <ActionWithTip id="settings.audit_limit">
              <label>
                Companies at a time{' '}
                <select
                  value={data.at_once}
                  disabled={saving}
                  onChange={(e) => void change(data.running, Number(e.target.value))}
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </ActionWithTip>
            <ActionWithTip id={data.running ? 'settings.audit_pause' : 'settings.audit_start'}>
              <button
                type="button"
                className={data.running ? 'button secondary' : 'button primary'}
                disabled={
                  saving || (!data.running && !data.projects.some((p) => p.id === data.project_id))
                }
                onClick={() => void change(!data.running, data.at_once)}
              >
                {data.running ? 'Pause' : 'Start'}
              </button>
            </ActionWithTip>
          </div>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {!data && !error && <Spinner text="Loading data audit…" />}
      {data && (
        <>
          <p aria-live="polite">
            <strong>
              {data.running
                ? data.waiting && (!data.working || data.waiting.startsWith('Second reader'))
                  ? 'Waiting for a free worker'
                  : 'Running'
                : data.position === 'Complete'
                  ? 'Finished'
                  : 'Paused'}
            </strong>{' '}
            · {data.position} · {formatCount(data.done)} of {formatCount(data.total)} done
          </p>
          <BulkProgress label="Companies audited" total={data.total} done={data.done} />
          <BulkCounts
            counts={[
              ['Total', data.total],
              ['Done', data.done],
              ['Pending', data.queued],
              ['Checked', data.checked],
              ['Held for BDA', data.held],
              ['Failed', data.failed],
              ['In progress now', data.working],
              ['Done today', data.today],
            ]}
          />
          {data.waiting && <p>{data.waiting}</p>}
          {data.running && (
            <p>
              {data.companies_per_hour === null
                ? 'Measuring speed'
                : data.companies_per_hour.toLocaleString('en-US', { maximumFractionDigits: 1 }) +
                  ' companies per hour'}{' '}
              ·{' '}
              {data.finish
                ? 'Estimated finish ' + new Date(data.finish).toLocaleString()
                : 'Finish time unknown'}
            </p>
          )}
          <h4>Progress by stage</h4>
          <ul className="bulk-pairs">
            {data.stages.map((stage) => (
              <li key={stage.name}>
                <span>{stage.name}</span>
                <strong>
                  {formatCount(stage.done)} / {formatCount(stage.total)}
                </strong>
              </li>
            ))}
          </ul>
          {data.failed > 0 && <p>Failed companies are included in Held for BDA.</p>}
          {data.last_error && <p role="status">Last error · {data.last_error}</p>}
        </>
      )}
    </section>
  );
}
