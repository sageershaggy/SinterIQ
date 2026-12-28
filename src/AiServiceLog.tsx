import { useEffect, useRef, useState } from 'react';
import {
  outcomes,
  serviceTasks,
  type ServicePage,
  type ServiceRow,
} from '../shared/ai-service-log';
import { api, endRequest, startRequest } from './api';
import { ActionWithTip, Badge, InfoTip, ListLoadError, PageHelp, Spinner } from './ui';
import './AiServiceLog.css';

const engines = ['agy', 'codex'] as const;
const name = (value: string) => (value === 'codex' ? 'Codex' : value.replaceAll('_', ' '));
const duration = (ms: number | null) =>
  ms === null ? '—' : ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(2) + ' s';

function Summary({ rows, engine }: { rows: ServiceRow[]; engine: string }) {
  const sorted = rows.map((r) => r.duration_ms).sort((a, b) => a - b);
  const n = sorted.length;
  const median = n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null;
  return (
    <div className="service-summary">
      <strong>{name(engine)}</strong>
      <span>
        Requests <b>{n}</b>
      </span>
      <span>
        Failures <b>{rows.filter((r) => r.outcome !== 'ok').length}</b>
      </span>
      <span>
        Timeouts <b>{rows.filter((r) => r.outcome === 'timeout').length}</b>
      </span>
      <span>
        Median <b>{duration(median)}</b>
      </span>
      <span>
        p90 <b>{duration(sorted[Math.ceil(n * 0.9) - 1] ?? null)}</b>
      </span>
    </div>
  );
}

function Attempt({ row }: { row: ServiceRow }) {
  const b = row.bridge;
  return (
    <tr>
      <td>
        <time dateTime={row.started_at}>{new Date(row.started_at).toLocaleString()}</time>
      </td>
      <td>
        {name(row.engine)}
        {row.handover && <small>{name(row.handover)}</small>}
      </td>
      <td>
        {row.op}
        <small>{name(row.phase)}</small>
      </td>
      <td>{row.model ?? '—'}</td>
      <td>
        <details>
          <summary>{duration(row.duration_ms)}</summary>
          {row.imt && <small>IMT {duration(row.duration_ms)}</small>}
          {row.check && (
            <small>
              Tokens in / out {row.check.input_tokens ?? '—'} / {row.check.output_tokens ?? '—'}
            </small>
          )}
          {b && (
            <>
              <small>
                Service {duration(b.duration_ms)} · {name(b.outcome)}
              </small>
              <small>Queue {duration(b.queue_ms)}</small>
              <small>First output {duration(b.first_output_ms)}</small>
              <small>
                Characters in / out {b.input_chars ?? '—'} / {b.output_chars ?? '—'}
              </small>
              <small>Exit code {b.exit_code ?? '—'}</small>
            </>
          )}
          {row.trace_id && <small>Trace {row.trace_id}</small>}
        </details>
      </td>
      <td>
        <Badge tone={row.outcome === 'ok' ? 'positive' : 'negative'}>{name(row.outcome)}</Badge>
        <small>{row.imt ? (b ? 'IMT + service' : 'IMT only') : 'Service only'}</small>
        {b && b.outcome !== row.outcome && <small>Service reported {name(b.outcome)}</small>}
      </td>
      <td>
        {outcomes[row.outcome] || (row.check ? '' : '—')}
        {row.check && <small>Script review · {row.check.verdict}</small>}
        {row.check?.problems.map(({ where, why }, i) => (
          <small key={i}>
            {where} · {why}
          </small>
        ))}
      </td>
      <td>{row.project ?? '—'}</td>
      <td>
        {row.job && row.trace_id ? (
          <ActionWithTip id="settings.service_job">
            <a href={'#settings?section=request-history&trace_id=' + row.trace_id}>{row.job}</a>
          </ActionWithTip>
        ) : (
          '—'
        )}
      </td>
    </tr>
  );
}

export function AiServiceLog() {
  const [range, setRange] = useState('24h');
  const [filters, setFilters] = useState({ engine: '', op: '', outcome: '' });
  const [auto, setAuto] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [rawPage, setPage] = useState<ServicePage>();
  const [loadedRange, setLoadedRange] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(100);
  const page = loadedRange === range ? rawPage : undefined;
  const activeReq = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = startRequest(activeReq);
    setBusy(true);
    api<ServicePage>('/admin/ai-service-logs?range=' + range, { signal: controller.signal })
      .then((result) => {
        if (activeReq.current === controller) {
          setPage(result);
          setLoadedRange(range);
          setError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && activeReq.current === controller) {
          setError((e as Error).message || 'Try refreshing.');
        }
      })
      .finally(() => {
        if (endRequest(activeReq, controller)) setBusy(false);
      });
    return () => {
      controller.abort();
      endRequest(activeReq, controller);
    };
  }, [range, refresh]);
  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => {
      if (!activeReq.current) setRefresh((n) => n + 1);
    }, 30000);
    return () => clearInterval(id);
  }, [auto]);
  const rows =
    page?.entries.filter(
      (r) =>
        (!filters.engine || filters.engine === r.engine) &&
        (!filters.op || filters.op === r.op) &&
        (!filters.outcome || filters.outcome === r.outcome),
    ) ?? [];
  function filter(key: keyof typeof filters, label: string, values: readonly string[]) {
    return (
      <ActionWithTip id="settings.service_filter">
        <label>
          {label}
          <select
            value={filters[key]}
            onChange={(e) => {
              setFilters({ ...filters, [key]: e.target.value });
              setLimit(100);
            }}
          >
            <option value="">All</option>
            {values.map((v) => (
              <option key={v} value={v}>
                {name(v)}
              </option>
            ))}
          </select>
        </label>
      </ActionWithTip>
    );
  }
  return (
    <section
      className="panel service-log"
      id="settings-ai-service-log"
      aria-labelledby="service-log-title"
    >
      <div className="section-title">
        <h2 id="service-log-title">AI service log</h2>
        <ActionWithTip id="settings.service_refresh">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setRefresh((n) => n + 1)}
          >
            Refresh
          </button>
        </ActionWithTip>
      </div>
      <PageHelp id="settings:ai-service-log" role="admin" compact />
      <div className="service-filters">
        <ActionWithTip id="settings.service_filter">
          <label>
            Time range
            <select
              value={range}
              onChange={(e) => {
                setRange(e.target.value);
                setPage(undefined);
                setLimit(100);
              }}
            >
              <option value="1h">Last hour</option>
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
            </select>
          </label>
        </ActionWithTip>
        {filter('engine', 'Engine', engines)}
        {filter('op', 'Task', serviceTasks)}
        {filter('outcome', 'Outcome', Object.keys(outcomes))}
        <ActionWithTip id="settings.service_auto">
          <label className="service-auto">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />{' '}
            Auto-refresh every 30 seconds
          </label>
        </ActionWithTip>
      </div>
      {busy && !page && <Spinner text="Loading AI service log…" />}
      {error && (
        <ListLoadError
          what="AI service log"
          error={error}
          onRetry={() => {
            setError('');
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {page && (
        <>
          <p role="status">{engines.map((e) => name(e) + ' · ' + page.bridges[e]).join('  |  ')}</p>
          {engines
            .filter((e) => !filters.engine || filters.engine === e)
            .map((e) => (
              <Summary key={e} engine={e} rows={rows.filter((r) => r.engine === e)} />
            ))}
          {!rows.length ? (
            error ? null : <p>No matching requests in the available logs.</p>
          ) : (
            <div className="service-table" role="region" aria-label="AI requests" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {[
                      'Local time',
                      'Engine',
                      'Task',
                      'Model',
                      'Duration',
                      'Outcome',
                      'Error',
                      'Project',
                      'Job or route',
                    ].map((label) => (
                      <th key={label} scope="col">
                        {label}
                        {label === 'Duration' && <InfoTip id="settings.service_duration" />}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, limit).map((row, i) => (
                    <Attempt
                      key={[
                        row.engine,
                        row.call_id,
                        row.phase,
                        row.started_at,
                        row.call_id ? '' : i,
                      ].join('/')}
                      row={row}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > limit && (
            <ActionWithTip id="settings.service_more">
              <button type="button" className="btn" onClick={() => setLimit((n) => n + 100)}>
                Show more ({limit} of {rows.length})
              </button>
            </ActionWithTip>
          )}
        </>
      )}
    </section>
  );
}
