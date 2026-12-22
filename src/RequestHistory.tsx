import { ProjectChip } from './ProjectBadge';
import { TipButton } from './ui/InfoTip';
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Activity } from 'lucide-react';
import type { Project } from '../shared/types';
import { api } from './api';
import { ActionWithTip, Alert, Badge, EmptyState, Spinner } from './ui';
import './RequestHistory.css';
import './WorkspaceLists.css';

type Usage = {
  run_id?: number;
  feature: string;
  provider: string;
  model: string;
  funding: string;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros: number | null;
  cost_source: string;
};

interface HistoryRow {
  id: number;
  trace_id: string;
  span_id?: string | null;
  parent_trace_id: string | null;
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
}

interface Page {
  items: HistoryRow[];
  next_before: number | null;
  dropped: number;
}

type OperationPayload = {
  system?: string;
  input?: unknown;
  result?: unknown;
};

type OperationRow = {
  span_id: string;
  parent_span_id: string | null;
  started_at: string;
  attempt: number;
  operation: string;
  feature: string | null;
  provider: string | null;
  model: string | null;
  funding: string | null;
  destination: string | null;
  ok: number;
  duration_ms: number;
  status: number | null;
  error_code: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  reasoning_tokens: number | null;
  cost_micros: number | null;
  units: number | null;
  payload?: OperationPayload;
};

type OperationTotals = {
  calls: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_micros: number | null;
  units: number | null;
};

type OperationsData = {
  items: OperationRow[];
  truncated: boolean;
  totals?: OperationTotals;
};

const ESTIMATE_SOURCE = 'configured prices estimate';

function formatCount(value: number | null | undefined) {
  return value === null || value === undefined ? 'unknown' : value.toLocaleString();
}

function formatUsd(micros: number) {
  return '$' + (micros / 1e6).toFixed(6) + ' USD';
}

function formatCostSource(source: string) {
  if (source === 'price_table') return ESTIMATE_SOURCE;
  if (source === 'manual') return 'manual entry';
  if (source === 'none') return 'no price source';
  return source ? source.replace(/_/g, ' ') : 'unknown source';
}

function formatCost(micros: number | null, source: string) {
  if (micros === null) return 'unknown';
  return formatUsd(micros) + ' (' + formatCostSource(source) + ')';
}

function formatTimestamp(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleString() : value || 'unknown';
}

function formatPayload(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function renderSanitizedText(text: string): ReactNode {
  const parts = text.split(/(\[redacted\]|\[truncated\])/g);
  return parts.map((part, index) =>
    part === '[redacted]' || part === '[truncated]' ? (
      <mark key={index} className={part === '[redacted]' ? 'rh-redacted' : 'rh-truncated'}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function orderOperations(items: OperationRow[]) {
  const bySpan = new Map<string, OperationRow>();
  const children = new Map<string, OperationRow[]>();
  for (const item of items) bySpan.set(item.span_id, item);
  const roots: OperationRow[] = [];
  for (const item of items) {
    if (
      item.parent_span_id &&
      item.parent_span_id !== item.span_id &&
      bySpan.has(item.parent_span_id)
    ) {
      const list = children.get(item.parent_span_id) ?? [];
      list.push(item);
      children.set(item.parent_span_id, list);
    } else {
      roots.push(item);
    }
  }
  const ordered: Array<{ item: OperationRow; depth: number; parent: OperationRow | null }> = [];
  const seen = new Set<string>();
  function visit(item: OperationRow, depth: number, parent: OperationRow | null) {
    if (seen.has(item.span_id)) return;
    seen.add(item.span_id);
    ordered.push({ item, depth: Math.min(depth, 4), parent });
    for (const child of children.get(item.span_id) ?? []) visit(child, depth + 1, item);
  }
  for (const root of roots) visit(root, 0, null);
  for (const item of items) visit(item, 0, null);
  return ordered;
}

export function RequestHistory({
  projects,
  initialTrace,
}: {
  projects: Project[];
  initialTrace?: string | null;
}) {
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
      !window.confirm('Turn off capture and permanently remove all saved AI payloads?')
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
    trace_id: initialTrace && /^[a-f0-9]{32}$/.test(initialTrace) ? initialTrace : '',
    parent_trace_id: '',
    actor_id: '',
    lead_id: '',
    since: '',
    until: '',
  });
  useEffect(() => {
    if (filters.trace_id) void load();
  }, []);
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
      setCapture(await api<{ enabled: boolean; dropped: number }>(captureUrl));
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
          <Activity size={19} aria-hidden="true" />
          Request history
        </h2>
      </div>
      <p>
        Application requests, background jobs and linked AI usage. Metadata is kept for 30 days up
        to 50,000 requests, 50,000 project operations and 50,000 workspace operations. Missing usage
        is shown as unknown.
      </p>
      {capture && (
        <div className="request-usage">
          <strong>Sanitized project AI capture is {capture.enabled ? 'on' : 'off'}</strong>
          <p>
            When enabled, Managers can inspect encrypted payloads for all sanitized project AI
            interactions for 24 hours, up to 1,000 records and 24 KB each. Capture stores discovery
            prompts, safe AI templates and allowlisted response fields only, and unknown fields are
            dropped. No raw authentication, private names, documents or contact data are kept. Use
            only approved data. Viewing details is audited. Turning capture off clears saved
            payloads.
          </p>
          {capture.dropped > 0 && (
            <Alert>{capture.dropped} operations or payloads could not be recorded or read.</Alert>
          )}
          <ActionWithTip id="settings.request_history_capture">
            <button type="button" className="secondary" disabled={busy} onClick={toggleCapture}>
              {capture.enabled ? 'Turn off and clear capture' : 'Enable AI capture'}
            </button>
          </ActionWithTip>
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
                  {p.archived_at ? ' (Archived)' : ''}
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
              <option value="1">With AI operations or linked usage</option>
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
            Parent trace ID
            <input
              value={filters.parent_trace_id}
              pattern="[0-9a-f]{32}"
              onChange={(e) => update('parent_trace_id', e.target.value)}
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
          <ActionWithTip id="settings.request_history_load">
            <button type="submit" className="button secondary">
              {busy ? <Spinner text="Loading..." /> : 'Load requests'}
            </button>
          </ActionWithTip>
        </fieldset>
      </form>
      {error && <Alert>{error}</Alert>}
      {page && (
        <div aria-live="polite">
          {page.dropped > 0 && <Alert>{page.dropped} requests could not be recorded.</Alert>}
          {!page.items.length && <EmptyState title="No matching requests." />}
          {page.items.map((r) => {
            const isJob = r.method === 'JOB';
            const matchedProject =
              r.project_id === null ? null : projects.find((p) => p.id === r.project_id);
            const projectName =
              r.project_id === null
                ? 'Workspace'
                : matchedProject
                  ? matchedProject.name + (matchedProject.archived_at ? ' (Archived)' : '')
                  : 'Deleted project #' + r.project_id;
            return (
              <details key={r.id}>
                <summary>
                  <span className="rh-summary-main">
                    <span
                      className={
                        'rh-method' +
                        (isJob ? ' is-job' : '') +
                        (r.status >= 400 ? ' is-error' : ' is-ok')
                      }
                    >
                      {r.status} {r.method}
                    </span>
                    <span className="rh-route">{r.route}</span>
                  </span>
                  <small>
                    {formatTimestamp(r.started_at)} &middot; {r.duration_ms} ms &middot;{' '}
                    {r.usage.length}
                    {r.usage_truncated ? '+' : ''} linked usage records
                    {r.parent_trace_id ? ' · Child trace' : ''}
                  </small>
                </summary>
                <div className="rh-meta">
                  <span>
                    Trace <code>{r.trace_id}</code>
                  </span>
                  {r.span_id && (
                    <span>
                      Span <code>{r.span_id}</code>
                    </span>
                  )}
                  {r.parent_trace_id && (
                    <span>
                      Parent trace <code>{r.parent_trace_id}</code>
                    </span>
                  )}
                  <span>Account {r.actor_id ?? 'unknown'}</span>
                  <span>Project <ProjectChip id={r.project_id} name={projectName} /></span>
                  {r.lead_id && <span>Company {r.lead_id}</span>}
                </div>
                <Operations
                  project={r.project_id ?? 0}
                  trace={r.trace_id}
                  rootSpanId={r.span_id ?? null}
                />
                {(r.usage.length > 0 || r.usage_truncated) && (
                  <div className="rh-ledger">
                    <h3>Linked AI usage ledger</h3>
                    {r.usage_truncated && <p>Showing the first 100 usage entries.</p>}
                    {r.usage.map((u, i) => (
                      <div key={i} className="request-usage">
                        <strong>
                          {u.feature}
                          {u.run_id ? ' · Saved run ' + u.run_id : ''} &middot;{' '}
                          {u.provider || 'unknown provider'} / {u.model || 'unknown model'}
                        </strong>
                        <span>
                          Input tokens {formatCount(u.input_tokens)} &middot; Output tokens{' '}
                          {formatCount(u.output_tokens)} &middot; Cost{' '}
                          {u.funding === 'agy' ? formatUsd(0) : formatCost(u.cost_micros, u.cost_source)}
                          {' '}&middot; Funding {u.funding}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            );
          })}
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

function Operations({
  project,
  trace,
  rootSpanId,
}: {
  project: number;
  trace: string;
  rootSpanId: string | null;
}) {
  const panelId = useId();
  const [data, setData] = useState<OperationsData>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function inspect() {
    setLoading(true);
    setFailed(false);
    try {
      setData(
        await api<OperationsData>(
          '/admin/request-history/' + project + '/' + trace + '/operations',
        ),
      );
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const ordered = data ? orderOperations(data.items) : [];
  return (
    <div className="rh-operations">
      <TipButton
        tip="Show or hide details of this request."
        type="button"
        className="secondary"
        disabled={loading}
        aria-expanded={Boolean(data)}
        aria-controls={panelId}
        onClick={() => {
          if (data) setData(undefined);
          else void inspect();
        }}
      >
        {loading ? <Spinner text="Loading..." /> : data ? 'Hide operations' : 'Inspect operations'}
      </TipButton>
      {failed && <Alert>Request details unavailable.</Alert>}
      {data && (
        <div id={panelId} className="rh-operations-panel">
          {data.totals && (
            <div className="rh-totals-card" aria-label="Operation totals">
              <h3>Operation totals</h3>
              <p>
                Totals include incomplete and failed attempts and stay separate from the linked AI
                usage ledger below so costs are not double counted. Cost estimates use USD from
                configured prices and show unknown when usage or price data is incomplete.
              </p>
              <dl className="rh-totals">
                <div>
                  <dt>Calls</dt>
                  <dd>{formatCount(data.totals.calls)}</dd>
                </div>
                <div>
                  <dt>Input tokens</dt>
                  <dd>{formatCount(data.totals.input_tokens)}</dd>
                </div>
                <div>
                  <dt>Output tokens</dt>
                  <dd>{formatCount(data.totals.output_tokens)}</dd>
                </div>
                <div>
                  <dt>Estimated cost</dt>
                  <dd>
                    {data.totals.cost_micros === null
                      ? 'unknown'
                      : formatUsd(data.totals.cost_micros) + ' (' + ESTIMATE_SOURCE + ')'}
                  </dd>
                </div>
                <div>
                  <dt>Search units</dt>
                  <dd>{formatCount(data.totals.units)}</dd>
                </div>
              </dl>
            </div>
          )}
          <p className="rh-ops-note">
            Operations are grouped by parent span in start order. HTTP attempts can belong to an AI
            call. Operation estimates are not added to the linked AI usage ledger below.
          </p>
          {!data.items.length && <p>No recorded operations.</p>}
          {data.truncated && <p>Showing the first 200 operations.</p>}
          <div className="rh-op-list">
            {ordered.map(({ item, depth, parent }) => {
              const target = [item.provider, item.model].filter(Boolean).join(' / ');
              const hasUsage =
                item.input_tokens !== null ||
                item.output_tokens !== null ||
                item.cached_tokens !== null ||
                item.reasoning_tokens !== null ||
                item.cost_micros !== null;
              const systemText = item.payload?.system ?? '';
              const inputText =
                item.payload && item.payload.input !== undefined
                  ? formatPayload(item.payload.input)
                  : null;
              const resultText =
                item.payload && item.payload.result !== undefined
                  ? formatPayload(item.payload.result)
                  : null;
              const combinedPayload = [systemText, inputText ?? '', resultText ?? ''].join('\n');
              const hasRedaction = combinedPayload.includes('[redacted]');
              const hasTruncation = combinedPayload.includes('[truncated]');
              return (
                <article
                  key={item.span_id}
                  className={'request-usage rh-op-card ' + (item.ok ? 'is-ok' : 'is-failed')}
                  data-child={depth > 0 ? 'true' : undefined}
                  style={depth > 0 ? ({ '--rh-depth': String(depth) } as CSSProperties) : undefined}
                >
                  <div className="rh-op-header">
                    <strong>
                      {item.operation}
                      {target ? ' · ' + target : ''}
                    </strong>
                    <div className="rh-tags">
                      <Badge tone={item.ok ? 'positive' : 'negative'}>
                        {' '}
                        {item.ok ? 'Completed' : 'Failed'}
                      </Badge>
                      {item.status !== null && <span className="rh-tag">HTTP {item.status}</span>}
                      {item.error_code && (
                        <span className="rh-tag is-bad">Error {item.error_code}</span>
                      )}
                      {typeof item.attempt === 'number' && (
                        <span className="rh-tag">Attempt {item.attempt}</span>
                      )}
                      {item.feature && <span className="rh-tag">{item.feature}</span>}
                      <span className="rh-tag">{item.duration_ms} ms</span>
                    </div>
                  </div>
                  <div className="rh-op-meta">
                    <span title={item.started_at}>Started {formatTimestamp(item.started_at)}</span>
                    <span>
                      Span <code>{item.span_id}</code>
                    </span>
                    {item.parent_span_id && (
                      <span>
                        {parent
                          ? 'Child of ' + parent.operation + ' '
                          : rootSpanId && item.parent_span_id === rootSpanId
                            ? 'Parent request '
                            : 'Parent span '}
                        <code>{item.parent_span_id}</code>
                      </span>
                    )}
                    {item.destination && (
                      <span>
                        Destination <code>{item.destination}</code>
                      </span>
                    )}
                  </div>
                  {(hasUsage || item.units !== null || (!item.ok && item.model)) && (
                    <div className="rh-op-usage">
                      {hasUsage && (
                        <>
                          <span>Input tokens {formatCount(item.input_tokens)}</span>
                          <span>Output tokens {formatCount(item.output_tokens)}</span>
                          {item.cached_tokens !== null && (
                            <span>Cached tokens {formatCount(item.cached_tokens)}</span>
                          )}
                          {item.reasoning_tokens !== null && (
                            <span>Reasoning tokens {formatCount(item.reasoning_tokens)}</span>
                          )}
                          <span>
                            Estimated cost{' '}
                            {item.funding === 'agy'
                              ? formatUsd(0)
                              : item.cost_micros === null
                              ? 'unknown'
                              : formatUsd(item.cost_micros) + ' (' + ESTIMATE_SOURCE + ')'}
                          </span>
                        </>
                      )}
                      {item.funding && <span>Funding {item.funding}</span>}
                      {!hasUsage && !item.ok && item.model && <span>Usage unknown</span>}
                      {item.units !== null && (
                        <span>
                          {item.provider === 'google_places' ? 'Places pages' : 'Search credits'}{' '}
                          {formatCount(item.units)}
                        </span>
                      )}
                    </div>
                  )}
                  {item.payload && (
                    <div className="rh-payload">
                      <div className="rh-payload-note">
                        <small>
                          Sanitized payload showing discovery prompts, safe AI templates and
                          allowlisted response fields only. Unknown fields are dropped. No raw
                          authentication, private names, documents or contact data are included.
                        </small>
                        {(hasRedaction || hasTruncation) && (
                          <div className="rh-tags">
                            {hasRedaction && (
                              <span className="rh-tag is-warn">Redacted fields present</span>
                            )}
                            {hasTruncation && <span className="rh-tag">Long text truncated</span>}
                          </div>
                        )}
                      </div>
                      {systemText && (
                        <div className="rh-payload-panel">
                          <h4>System prompt</h4>
                          <pre tabIndex={0}>{renderSanitizedText(systemText)}</pre>
                        </div>
                      )}
                      <div className="rh-payload-grid">
                        <div className="rh-payload-panel">
                          <h4>Request</h4>
                          {inputText === null ? (
                            <p className="rh-empty-panel">No request payload recorded.</p>
                          ) : (
                            <pre tabIndex={0}>{renderSanitizedText(inputText)}</pre>
                          )}
                        </div>
                        <div className="rh-payload-panel">
                          <h4>Response</h4>
                          {resultText === null ? (
                            <p className="rh-empty-panel">No response payload recorded.</p>
                          ) : (
                            <pre tabIndex={0}>{renderSanitizedText(resultText)}</pre>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
