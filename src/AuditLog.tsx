import { ProjectChip } from './ProjectBadge';
import { useEffect, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, Filter, History, RotateCcw } from 'lucide-react';
import type { Project } from '../shared/types';
import { api, date } from './api';
import { ActionWithTip, Alert, DataTable, PageHelp, Spinner } from './ui';
import './AuditLog.css';
import './WorkspaceLists.css';

interface AuditRow {
  uid: string;
  source: 'audit' | 'auth';
  id: number;
  created_at: string;
  account_id: number | null;
  actor: string;
  project_id: number | null;
  project_name: string | null;
  action: string;
  action_label: string;
  detail: string;
}

interface AuditActionOption {
  action: string;
  label: string;
}

interface AuditAccountOption {
  id: number;
  name: string;
  username: string;
  removed: boolean;
}

interface AuditPage {
  items: AuditRow[];
  total: number;
  page: number;
  page_size: number;
  has_more: boolean;
  next_cursor: string | null;
  actions: AuditActionOption[];
  accounts: AuditAccountOption[];
  people: string[];
}

interface AuditFilters {
  account_id: string;
  project: string;
  action: string;
  from: string;
  to: string;
}

const emptyFilters: AuditFilters = {
  account_id: '',
  project: '',
  action: '',
  from: '',
  to: '',
};

function buildQuery(filters: AuditFilters, cursor: string | null, format?: 'csv') {
  const params = new URLSearchParams();
  if (filters.account_id) params.set('account_id', filters.account_id);
  if (filters.project) params.set('project', filters.project);
  if (filters.action) params.set('action', filters.action);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (format === 'csv') {
    params.set('format', 'csv');
  } else {
    params.set('page_size', '50');
    if (cursor) params.set('cursor', cursor);
  }
  return params.toString();
}

/**
 * Manager-only Settings -> Audit history (unavailable in View as).
 * Shows workspace and project audit events plus sign-in history with stable account filtering,
 * keyset cursor paging, and CSV export.
 */
export function AuditLog({ projects }: { projects: Project[] }) {
  const [draft, setDraft] = useState<AuditFilters>(emptyFilters);
  const [applied, setApplied] = useState<AuditFilters>(emptyFilters);
  const [cursorStack, setCursorStack] = useState<Array<string | null>>([null]);
  const [rawData, setData] = useState<AuditPage | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const pageIndex = cursorStack.length - 1;
  const activeCursor = cursorStack[pageIndex] ?? null;
  const scope = buildQuery(applied, activeCursor);
  const data = loadedScope === scope ? rawData : null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    const query = buildQuery(applied, activeCursor);
    api<AuditPage>('/admin/audit?' + query)
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoadedScope(query);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applied, activeCursor]);

  function applyFilters(e: FormEvent) {
    e.preventDefault();
    setCursorStack([null]);
    setApplied({ ...draft });
  }

  function resetFilters() {
    setDraft(emptyFilters);
    setApplied(emptyFilters);
    setCursorStack([null]);
  }

  function goNext() {
    if (!data?.next_cursor) return;
    setCursorStack((prev) => [...prev, data.next_cursor]);
  }

  function goPrevious() {
    if (cursorStack.length <= 1) return;
    setCursorStack((prev) => prev.slice(0, -1));
  }

  const csvHref = '/api/admin/audit?' + buildQuery(applied, null, 'csv');
  const startRow = data && data.items.length > 0 ? pageIndex * data.page_size + 1 : 0;
  const endRow = data ? pageIndex * data.page_size + data.items.length : 0;

  // Disambiguate accounts that share the same display name by showing their username.
  const nameCounts = new Map<string, number>();
  for (const acc of rawData?.accounts ?? []) {
    const key = acc.name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return (
    <section
      id="settings-audit"
      className="panel audit-log"
      aria-labelledby="audit-history-heading"
    >
      <div className="section-title">
        <h2 id="audit-history-heading">
          <History size={19} aria-hidden="true" />
          Audit history
        </h2>
        <ActionWithTip id="settings.audit_csv">
          <a className="button secondary small" href={csvHref} download="audit-history.csv">
            <Download size={14} aria-hidden="true" />
            Download CSV
          </a>
        </ActionWithTip>
      </div>
      <p className="muted">
        Sign-in attempts and workspace actions across every project. Only Managers can open or
        download this record.
      </p>
      <PageHelp id="settings:audit" role="admin" compact />

      <form className="audit-log-filters" onSubmit={applyFilters}>
        <label>
          Person
          <select
            value={draft.account_id}
            onChange={(e) => setDraft((prev) => ({ ...prev, account_id: e.target.value }))}
          >
            <option value="">All people</option>
            {(rawData?.accounts ?? []).map((acc) => {
              const duplicate = (nameCounts.get(acc.name.trim().toLowerCase()) ?? 0) > 1;
              const label =
                acc.name +
                (duplicate ? ` (${acc.username})` : '') +
                (acc.removed ? ' — removed' : '');
              return (
                <option key={acc.id} value={String(acc.id)}>
                  {label}
                </option>
              );
            })}
          </select>
        </label>

        <label>
          Project
          <select
            value={draft.project}
            onChange={(e) => setDraft((prev) => ({ ...prev, project: e.target.value }))}
          >
            <option value="">All projects</option>
            <option value="workspace">Workspace only</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
                {p.archived_at ? ' (Archived)' : ''}
              </option>
            ))}
          </select>
        </label>

        <label>
          Action
          <select
            value={draft.action}
            onChange={(e) => setDraft((prev) => ({ ...prev, action: e.target.value }))}
          >
            <option value="">All actions</option>
            {(rawData?.actions ?? []).map((opt) => (
              <option key={opt.action} value={opt.action}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label>
          From
          <input
            type="date"
            value={draft.from}
            onChange={(e) => setDraft((prev) => ({ ...prev, from: e.target.value }))}
          />
        </label>

        <label>
          To
          <input
            type="date"
            value={draft.to}
            onChange={(e) => setDraft((prev) => ({ ...prev, to: e.target.value }))}
          />
        </label>

        <div className="audit-log-filter-actions">
          <ActionWithTip id="settings.audit_filter">
            <button type="submit" className="button primary small" disabled={loading}>
              <Filter size={14} aria-hidden="true" />
              Filter
            </button>
          </ActionWithTip>
          <ActionWithTip id="settings.audit_reset">
            <button
              type="button"
              className="button secondary small"
              disabled={loading}
              onClick={resetFilters}
            >
              <RotateCcw size={14} aria-hidden="true" />
              Reset
            </button>
          </ActionWithTip>
        </div>
      </form>

      {error && <Alert>{error}</Alert>}

      {loading && !data ? (
        <div className="audit-log-loading">
          <Spinner text="Loading audit history…" />
        </div>
      ) : data && data.items.length === 0 ? (
        <p className="muted audit-log-empty">No events match these filters.</p>
      ) : data ? (
        <>
          <DataTable
            label="Audit history"
            className="workspace-list audit-log-table"
            head={
              <>
                <th>Time</th>
                <th>Person</th>
                <th>Project</th>
                <th>Action</th>
                <th>Details</th>
              </>
            }
          >
            {data.items.map((row) => (
              <tr key={row.uid}>
                <td className="audit-log-time" data-label="Time">
                  {date(row.created_at)}
                </td>
                <td className="audit-log-person" data-label="Person">
                  {row.actor || 'System'}
                </td>
                <td className="audit-log-project" data-label="Project">
                  {row.project_name ? <ProjectChip id={row.project_id} name={row.project_name} /> : 'Workspace'}
                </td>
                <td className="audit-log-action" data-label="Action">
                  {row.action_label}
                </td>
                <td className="audit-log-detail" data-label="Details">
                  {row.detail}
                </td>
              </tr>
            ))}
          </DataTable>

          <div className="audit-log-pager">
            <span className="muted">
              Showing {startRow}–{endRow} of {data.total.toLocaleString()}
            </span>
            <div className="audit-log-pager-buttons">
              <button
                type="button"
                className="button secondary small"
                disabled={loading || pageIndex <= 0}
                onClick={goPrevious}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                className="button secondary small"
                disabled={loading || !data.has_more || !data.next_cursor}
                onClick={goNext}
              >
                Next
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
