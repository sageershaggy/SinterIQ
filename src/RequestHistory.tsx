import { useState, useEffect } from 'react';
import { Activity } from 'lucide-react';
import type { Project } from '../shared/types';
import { api } from './api';
import { Alert } from './ui';
import './RequestHistory.css';

type Usage = {
  feature: string;
  provider: string;
  model: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros: number | null;
  cost_source: string;
};
interface Page {
  items: Array<{
    id: number;
    trace_id: string;
    started_at: string;
    duration_ms: number;
    method: string;
    route: string;
    status: number;
    actor_id: number | null;
    project_id: number | null;
    lead_id: number | null;
    usage: Usage[];
    usage_truncated: boolean;
  }>;
  next_before: number | null;
  dropped: number;
}

export function RequestHistory({ projects }: { projects: Project[] }) {
  const [capture, setCapture] = useState<{ enabled: boolean; dropped: number }>();
  const captureUrl = '/admin/request-history/capture';
  useEffect(() => {
    api<{ enabled: boolean; dropped: number }>(captureUrl)
      .then(setCapture)
      .catch(() => setError('Capture state unavailable.'));
  }, []);
  async function toggleCapture() {
    if (!capture || busy) return;
    if (
      capture.enabled &&
      !window.confirm('Turn off capture and permanently remove all saved discovery payloads?')
    )
      return;
    setBusy(true);
    try {
      const next = await api<{ enabled: boolean; dropped: number }>(captureUrl, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !capture.enabled }),
      });
      setCapture(next);
      setPage(undefined);
      setError('');
    } catch {
      setError('Could not update capture settings.');
    } finally {
      setBusy(false);
    }
  }
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({
    project_id: '',
    outcome: '',
    ai_only: '',
    feature: '',
    provider: '',
    model: '',
    trace_id: '',
    actor_id: '',
    lead_id: '',
    since: '',
    until: '',
  });
  function update(key: keyof typeof filters, value: string) {
    setPage(undefined);
    setError('');
    setFilters({ ...filters, [key]: value, ...(key === 'project_id' ? { lead_id: '' } : {}) });
  }
  async function load(before?: number) {
    setBusy(true);
    setError('');
    try {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(filters)) {
        if (v.trim())
          params.set(k, k === 'since' || k === 'until' ? new Date(v).toISOString() : v.trim());
      }
      if (before) params.set('before', String(before));
      const data = await api<Page>('/admin/request-history?' + params);
      setPage(data);
    } catch {
      setError('Could not load request history. Check the filters and try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel request-history" aria-labelledby="request-history-heading">
      <div className="section-title">
        <h2 id="request-history-heading">
          <Activity size={19} />
          Request history
        </h2>
      </div>
      <p>Application requests and linked AI usage. Missing usage is shown as unknown.</p>
      {capture && (
        <div className="request-usage">
          <strong>Discovery prompt and response capture is {capture.enabled ? 'on' : 'off'}</strong>
          <p>
            When enabled, Managers can inspect encrypted, filtered searches and discovery AI
            exchanges across projects for 24 hours. Up to 1,000 records, 24 KB each. Viewing details
            is audited. Turning capture off clears the saved content.
          </p>
          {capture.dropped > 0 && (
            <Alert>{capture.dropped} operations or payloads could not be recorded or read.</Alert>
          )}
          <button type="button" className="secondary" disabled={busy} onClick={toggleCapture}>
            {capture.enabled ? 'Turn off and clear capture' : 'Enable discovery capture'}
          </button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Project
            <select
              value={filters.project_id}
              onChange={(e) => update('project_id', e.target.value)}
            >
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Outcome
            <select value={filters.outcome} onChange={(e) => update('outcome', e.target.value)}>
              <option value="">All outcomes</option>
              <option value="success">Success</option>
              <option value="error">Error</option>
            </select>
          </label>
          <label>
            AI usage
            <select value={filters.ai_only} onChange={(e) => update('ai_only', e.target.value)}>
              <option value="">All requests</option>
              <option value="1">With linked AI usage</option>
            </select>
          </label>
          {(['feature', 'provider', 'model'] as const).map((key) => (
            <label key={key}>
              {{ feature: 'Usage feature', provider: 'Usage provider', model: 'Usage model' }[key]}
              <input
                value={filters[key]}
                maxLength={96}
                placeholder="Exact usage ID"
                onChange={(e) => update(key, e.target.value)}
              />
            </label>
          ))}
          <label>
            Trace ID
            <input
              value={filters.trace_id}
              pattern="[0-9a-f]{32}"
              onChange={(e) => update('trace_id', e.target.value)}
            />
          </label>
          <label>
            Account ID
            <input
              type="number"
              min="1"
              value={filters.actor_id}
              onChange={(e) => update('actor_id', e.target.value)}
            />
          </label>
          <label>
            Company ID
            <input
              type="number"
              min="1"
              disabled={!filters.project_id}
              placeholder={filters.project_id ? 'All' : 'Choose project first'}
              value={filters.lead_id}
              onChange={(e) => update('lead_id', e.target.value)}
            />
          </label>
          <label>
            From
            <input
              type="datetime-local"
              value={filters.since}
              onChange={(e) => update('since', e.target.value)}
            />
          </label>
          <label>
            Until
            <input
              type="datetime-local"
              value={filters.until}
              onChange={(e) => update('until', e.target.value)}
            />
          </label>
          <button type="submit" className="secondary">
            {busy ? 'Loading...' : 'Load requests'}
          </button>
        </fieldset>
      </form>
      {error && <Alert>{error}</Alert>}
      {page && (
        <div aria-live="polite">
          {page.dropped > 0 && <Alert>{page.dropped} requests could not be recorded.</Alert>}
          {!page.items.length && <p>No matching requests.</p>}
          {page.items.map((r) => (
            <details key={r.id}>
              <summary>
                <b>
                  {r.status} {r.method}
                </b>{' '}
                {r.route}{' '}
                <small>
                  {new Date(r.started_at).toLocaleString()} &middot; {r.duration_ms} ms &middot;{' '}
                  {r.usage.length}
                  {r.usage_truncated ? '+' : ''} linked AI calls
                </small>
              </summary>
              <p>
                Trace <code>{r.trace_id}</code> &middot; Account {r.actor_id ?? 'unknown'} &middot;
                Project{' '}
                {projects.find((p) => p.id === r.project_id)?.name ?? r.project_id ?? 'unknown'}{' '}
                {r.lead_id && ' / Company ' + r.lead_id}
              </p>
              {r.project_id && <Operations project={r.project_id} trace={r.trace_id} />}
              {r.usage_truncated && <p>Showing the first 100 usage entries.</p>}
              {r.usage.map((u, i) => (
                <div key={i} className="request-usage">
                  <strong>
                    {u.feature} &middot; {u.provider} / {u.model}
                  </strong>
                  <span>
                    Input tokens {u.input_tokens ?? 'unknown'} &middot; Output tokens{' '}
                    {u.output_tokens ?? 'unknown'} &middot; Cost{' '}
                    {u.cost_micros === null
                      ? 'unknown'
                      : '$' + (u.cost_micros / 1e6).toFixed(6) + ' (' + u.cost_source + ')'}
                  </span>
                </div>
              ))}
            </details>
          ))}
          {page.next_before && (
            <button
              type="button"
              disabled={busy}
              className="secondary"
              onClick={() => void load(page.next_before!)}
            >
              Older requests
            </button>
          )}
        </div>
      )}
    </section>
  );
}

type OperationRow = {
  span_id: string;
  operation: string;
  model: string;
  provider: string;
  ok: number;
  duration_ms: number;
  status: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  units: number | null;
  payload?: { system?: string; input?: unknown; result?: unknown };
};
function Operations({ project, trace }: { project: number; trace: string }) {
  const [data, setData] = useState<{ items: OperationRow[]; truncated: boolean }>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function inspect() {
    setLoading(true);
    setFailed(false);
    try {
      setData(
        await api<{ items: OperationRow[]; truncated: boolean }>(
          '/admin/request-history/' + project + '/' + trace + '/operations',
        ),
      );
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        className="secondary"
        disabled={loading}
        onClick={() => {
          if (data) setData(undefined);
          else void inspect();
        }}
      >
        {loading ? 'Loading...' : data ? 'Hide operations' : 'Inspect operations'}
      </button>
      {failed && <Alert>Request details unavailable.</Alert>}
      {data && (
        <>
          <p>
            Operations are shown in start order. HTTP attempts can belong to an AI call. Only the
            linked usage entries below contribute to recorded costs.
          </p>
          {!data.items.length && <p>No recorded operations.</p>}
          {data.truncated && <p>Showing the first 200 operations.</p>}
          {data.items.map((item) => (
            <div className="request-usage" key={item.span_id}>
              <strong>
                {item.operation} {item.provider} {item.model} &middot;{' '}
                {item.ok ? 'Completed' : 'Failed'} {item.status} &middot; {item.duration_ms} ms
              </strong>
              {item.input_tokens !== null && (
                <p>
                  Input tokens {item.input_tokens} &middot; Output tokens{' '}
                  {item.output_tokens ?? 'unknown'}
                </p>
              )}
              {item.units !== null && <p>Search credits {item.units}</p>}
              {item.payload && (
                <>
                  <small>
                    Filtered content. Private fields, page text and training rules are omitted. The
                    discovery preview shows the decisions after validation.
                  </small>
                  {item.payload.system && (
                    <>
                      <h4>System prompt</h4>
                      <pre>{item.payload.system}</pre>
                    </>
                  )}
                  <h4>Request</h4>
                  <pre>{JSON.stringify(item.payload.input, null, 2)}</pre>
                  <h4>Response</h4>
                  <pre>{JSON.stringify(item.payload.result, null, 2)}</pre>
                </>
              )}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
