import { cardFailureReason } from '../../shared/assistant';
import { useEffect, useRef, useState } from 'react';
import { History, RefreshCw, TriangleAlert } from 'lucide-react';
import type { AssistantMember } from '../../shared/project-ai';
import { api, label } from '../api';
import { Alert, Badge, DataTable, EmptyState, Spinner } from '../ui';
import { AuditTip } from './AuditHelp';

const outcomes = { ok: 'OK', refused: 'Refused', error: 'Error' };

interface AuditEvent {
  id: number;
  created_at: string;
  account_id: number;
  tool: string;
  action: string | null;
  event: 'call' | 'confirm' | 'cancel' | 'undo';
  outcome: keyof typeof outcomes;
  code: string | null;
  rows: number | null;
}

export interface ActivityPage {
  events: AuditEvent[];
  next_before: number | null;
  alerts: { accountId: number; refusals: number; limitHits: number }[];
}

interface Filters {
  account: string;
  outcome: string;
}

export function auditPath(projectId: number, filters: Filters, before: number | null) {
  const query = new URLSearchParams();
  if (filters.account) query.set('account', filters.account);
  if (filters.outcome) query.set('outcome', filters.outcome);
  if (before !== null) query.set('before', String(before));
  return `/projects/${projectId}/assistant/audit` + (query.size ? '?' + query : '');
}

export function AuditActivity({
  projectId,
  members,
  initial,
}: {
  projectId: number;
  members: AssistantMember[];
  initial: ActivityPage;
}) {
  const [page, setPage] = useState<ActivityPage>(initial);
  const [filters, setFilters] = useState<Filters>({ account: '', outcome: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const names = new Map(members.map((m) => [m.id, m.name]));
  const person = (id: number) => names.get(id) ?? `Account #${id}`;

  async function load(next: Filters, before: number | null = null) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setFilters(next);
    setLoading(true);
    setError('');
    if (before === null) setPage((current) => ({ ...current, events: [], next_before: null }));
    try {
      const result = await api<ActivityPage>(auditPath(projectId, next, before), { signal });
      if (signal.aborted) return;
      setPage((current) => ({
        events: before === null ? result.events : [...current.events, ...result.events],
        next_before: result.next_before,
        alerts: result.alerts,
      }));
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  return (
    <section className="assistant-activity" aria-labelledby="assistant-activity-heading">
      <div className="section-title">
        <h2 id="assistant-activity-heading">
          <History size={19} aria-hidden="true" />
          Assistant activity
        </h2>
        <span className="ui-action-tip">
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={() => void load(filters)}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
          <AuditTip text="Show the latest activity with these filters." />
        </span>
      </div>
      {page.alerts.length > 0 && (
        <div role="alert" className="assistant-settings-status is-locked">
          <TriangleAlert size={16} aria-hidden="true" />
          <div>
            <strong>Project alerts in the past hour</strong>
            {page.alerts.map((a) => (
              <div key={a.accountId}>
                {person(a.accountId)} · {a.refusals} refusals · {a.limitHits} daily limit{' '}
                {a.limitHits === 1 ? 'hit' : 'hits'}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="assistant-audit-row assistant-audit-filters">
        <div>
          <div className="ui-action-tip">
            <label htmlFor="assistant-audit-person">Person</label>
            <AuditTip text="Show activity for one person or everyone." />
          </div>
          <select
            id="assistant-audit-person"
            value={filters.account}
            onChange={(e) => void load({ ...filters, account: e.target.value })}
          >
            <option value="">Everyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="ui-action-tip">
            <label htmlFor="assistant-audit-outcome">Outcome</label>
            <AuditTip text="Show successful runs, refusals or errors." />
          </div>
          <select
            id="assistant-audit-outcome"
            value={filters.outcome}
            onChange={(e) => void load({ ...filters, outcome: e.target.value })}
          >
            <option value="">All outcomes</option>
            {Object.entries(outcomes).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </div>
      </div>
      {page.events.length > 0 ? (
        <DataTable
          label="Assistant activity"
          className="workspace-list"
          head={
            <>
              <th>Time</th>
              <th>Person</th>
              <th>Tool / action</th>
              <th>Outcome</th>
              <th>Refusal code</th>
              <th>Rows</th>
            </>
          }
        >
          {page.events.map((row) => (
            <tr key={row.id}>
              <td data-label="Time">
                <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time>
              </td>
              <td data-label="Person">{person(row.account_id)}</td>
              <td data-label="Tool / action">
                <span>
                  {row.event !== 'call' && <Badge>{label(row.event)}</Badge>} {row.tool}
                  {row.action && ' / ' + row.action}
                </span>
              </td>
              <td data-label="Outcome">
                <Badge
                  tone={
                    row.outcome === 'ok'
                      ? 'positive'
                      : row.outcome === 'refused'
                        ? 'warning'
                        : 'negative'
                  }
                >
                  {outcomes[row.outcome]}
                </Badge>
              </td>
              <td data-label="Refusal code">
                {row.code &&
                ['permission', 'provider_error', 'expired', 'limit', 'stale'].includes(row.code)
                  ? cardFailureReason(row.code)
                  : (row.code ?? '—')}
              </td>
              <td data-label="Rows">{row.rows ?? '—'}</td>
            </tr>
          ))}
        </DataTable>
      ) : (
        !loading &&
        !error && (
          <EmptyState
            title={
              filters.account || filters.outcome
                ? 'No activity matches these filters.'
                : 'No Assistant activity yet.'
            }
          />
        )
      )}
      {error && <Alert>{error}</Alert>}
      {loading && <Spinner text="Loading activity…" />}
      {page.next_before !== null && (
        <span className="ui-action-tip">
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={() => void load(filters, page.next_before)}
          >
            Load older
          </button>
          <AuditTip text="Add older entries that match these filters." />
        </span>
      )}
    </section>
  );
}
