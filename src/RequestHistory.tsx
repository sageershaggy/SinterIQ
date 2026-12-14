import { useState } from 'react';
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
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({
    project_id: '',
    outcome: '',
    ai_only: '',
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
      <p>
        Application requests and linked AI usage. Prompt and response capture is off. Missing usage
        is shown as unknown.
      </p>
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
