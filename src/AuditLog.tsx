import { useEffect, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Download, Filter, History, RotateCcw } from 'lucide-react';
import type { Project } from '../shared/types';
import { api, date } from './api';
import { Alert, Spinner } from './ui';
import './AuditLog.css';

interface AuditRow {
  id: number;
  created_at: string;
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

interface AuditPage {
  items: AuditRow[];
  total: number;
  page: number;
  page_size: number;
  has_more: boolean;
  actions: AuditActionOption[];
  people: string[];
}

interface AuditFilters {
  person: string;
  project: string;
  action: string;
  from: string;
  to: string;
}

const emptyFilters: AuditFilters = {
  person: '',
  project: '',
  action: '',
  from: '',
  to: '',
};

function buildQuery(filters: AuditFilters, page: number, format?: 'csv') {
  const params = new URLSearchParams();
  if (filters.person.trim()) params.set('person', filters.person.trim());
  if (filters.project) params.set('project', filters.project);
  if (filters.action) params.set('action', filters.action);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (format === 'csv') {
    params.set('format', 'csv');
  } else {
    params.set('page', String(page));
    params.set('page_size', '50');
  }
  return params.toString();
}

/**
 * Manager-only Settings -> Audit history (unavailable in View as).
 * Shows workspace and project audit events plus sign-in history with filters, paging, and CSV export.
 */
export function AuditLog({ projects }: { projects: Project[] }) {
  const [draft, setDraft] = useState<AuditFilters>(emptyFilters);
  const [applied, setApplied] = useState<AuditFilters>(emptyFilters);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api<AuditPage>('/admin/audit?' + buildQuery(applied, page))
      .then((res) => {
        if (!cancelled) setData(res);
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
  }, [applied, page]);

  function applyFilters(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setApplied({ ...draft });
  }

  function resetFilters() {
    setDraft(emptyFilters);
    setApplied(emptyFilters);
    setPage(1);
  }

  const csvHref = '/api/admin/audit?' + buildQuery(applied, 1, 'csv');
  const startRow = data && data.total > 0 ? (data.page - 1) * data.page_size + 1 : 0;
  const endRow = data ? Math.min(data.total, (data.page - 1) * data.page_size + data.items.length) : 0;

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
        <a className="button secondary small" href={csvHref} download="audit-history.csv">
          <Download size={14} aria-hidden="true" />
          Download CSV
        </a>
      </div>
      <p className="muted">
        Sign-in attempts and workspace actions across every project. Only Managers can open or
        download this record.
      </p>

      <form className="audit-log-filters" onSubmit={applyFilters}>
        <label>
          Person
          <input
            type="text"
            value={draft.person}
            list="audit-log-people"
            onChange={(e) => setDraft((prev) => ({ ...prev, person: e.target.value }))}
            placeholder="Any person or username"
            maxLength={120}
          />
          {data && data.people.length > 0 && (
            <datalist id="audit-log-people">
              {data.people.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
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
            {(data?.actions ?? []).map((opt) => (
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
          <button type="submit" className="button primary small" disabled={loading}>
            <Filter size={14} aria-hidden="true" />
            Filter
          </button>
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={resetFilters}
          >
            <RotateCcw size={14} aria-hidden="true" />
            Reset
          </button>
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
          <div className="table-scroll">
            <table className="audit-log-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Person</th>
                  <th>Project</th>
                  <th>Action</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td className="audit-log-time" data-label="Time">
                      {date(row.created_at)}
                    </td>
                    <td className="audit-log-person" data-label="Person">
                      {row.actor || 'System'}
                    </td>
                    <td className="audit-log-project" data-label="Project">
                      {row.project_name || 'Workspace'}
                    </td>
                    <td className="audit-log-action" data-label="Action">
                      {row.action_label}
                    </td>
                    <td className="audit-log-detail" data-label="Details">
                      {row.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="audit-log-pager">
            <span className="muted">
              Showing {startRow}–{endRow} of {data.total.toLocaleString()}
            </span>
            <div className="audit-log-pager-buttons">
              <button
                type="button"
                className="button secondary small"
                disabled={loading || page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={14} aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                className="button secondary small"
                disabled={loading || !data.has_more}
                onClick={() => setPage((p) => p + 1)}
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
