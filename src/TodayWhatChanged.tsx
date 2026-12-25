import { useEffect, useState } from 'react';
import type { ProjectChangeItem } from '../shared/dna-refresh';
import type { TodayData } from '../shared/today';
import { api } from './api';
import { formatDnaDate } from './CompanyDna';
import { changeSourceLabel } from './CompanyWhatChanged';
import { leadLink } from './navigation';
import { Alert, Badge, DataTable, ListLoadError, Spinner } from './ui';

export const TODAY_CHANGES_DAYS = 7;

/**
 * Builds the project changes endpoint path for Today:
 * - Manager sees all companies in the project (`mine=0`).
 * - BDA and Sales see their own companies (`mine=1`).
 */
export function todayChangesPath(projectId: number, kind: TodayData['kind']): string {
  const mine = kind === 'manager' ? '0' : '1';
  return `/projects/${projectId}/changes?days=${TODAY_CHANGES_DAYS}&mine=${mine}`;
}

export interface TodayWhatChangedViewProps {
  projectId: number;
  kind: TodayData['kind'];
  changes: ProjectChangeItem[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
}

/**
 * Pure presentation of the Today "What changed" panel:
 * last 7 days, one row per note with company, sentence, source, date, and link to Profile.
 */
export function TodayWhatChangedView({
  projectId,
  kind,
  changes,
  loading = false,
  error = '',
  onRetry,
}: TodayWhatChangedViewProps) {
  const scopeHint =
    kind === 'manager' ? 'Last 7 days · all companies' : 'Last 7 days · your companies';

  return (
    <section className="panel today-changes-panel" aria-labelledby="today-what-changed-heading">
      <div className="today-panel-head">
        <div className="today-changes-head-left">
          <h2 id="today-what-changed-heading">What changed</h2>
          <span className="today-changes-scope">{scopeHint}</span>
        </div>
        {changes.length > 0 && <Badge>{changes.length}</Badge>}
      </div>

      {error && (
        onRetry ? (
          <ListLoadError what="changes" error={error} onRetry={onRetry} />
        ) : (
          <Alert>{error}</Alert>
        )
      )}

      {loading && changes.length === 0 ? (
        <Spinner text="Loading recent changes…" />
      ) : error && changes.length === 0 ? null : changes.length === 0 ? (
        <p className="today-empty-line">No website changes in the last 7 days.</p>
      ) : (
        <DataTable
          className="workspace-list"
          label="What changed"
          head={
            <>
              <th>Company</th>
              <th>Source and date</th>
              <th>Change</th>
              <th>Actions</th>
            </>
          }
        >
          {changes.map((item) => {
            const profileHref = leadLink(projectId, item.lead_id, 'profile');
            const source = changeSourceLabel(item);
            const when = formatDnaDate(item.detected_at);
            const meta = when ? `${source} · ${when}` : source;
            return (
              <tr key={item.id}>
                <td data-label="Company">
                  <a className="today-company-link" href={profileHref}>
                    {item.company_name}
                  </a>
                </td>
                <td data-label="Source and date">
                  <span
                    className="today-change-meta"
                    tabIndex={item.quote ? 0 : undefined}
                    title={item.quote || undefined}
                  >
                    {meta}
                  </span>
                </td>
                <td data-label="Change">{item.text}</td>
                <td data-label="Actions">
                  <a className="button secondary small" href={profileHref}>
                    Profile
                  </a>
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </section>
  );
}

export function TodayWhatChanged({
  projectId,
  kind,
  refreshKey = 0,
}: {
  projectId: number;
  kind: TodayData['kind'];
  refreshKey?: number;
}) {
  const [rawChanges, setChanges] = useState<ProjectChangeItem[]>([]);
  const [loadedScope, setLoadedScope] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);
  const scope = `${projectId}:${kind}`;
  const changes = loadedScope === scope ? rawChanges : [];

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api<{ changes: ProjectChangeItem[] }>(todayChangesPath(projectId, kind))
      .then((res) => {
        if (!cancelled) {
          setChanges(res.changes ?? []);
          setLoadedScope(scope);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) {
          setError((e as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, kind, refreshKey, retryKey, scope]);

  return (
    <TodayWhatChangedView
      projectId={projectId}
      kind={kind}
      changes={changes}
      loading={loading}
      error={error}
      onRetry={() => {
        setError('');
        setRetryKey((n) => n + 1);
      }}
    />
  );
}
