import { useEffect, useState } from 'react';
import type { WorkingHours } from '../shared/sales';
import type { Lead } from '../shared/types';
import { shouldShowCameToUsChip } from '../shared/intake';
import { api } from './api';
import { leadLink } from './navigation';
import { CameToUsRowMeta, ListLoadError, Spinner } from './ui';
import './AssignDialog.css';

interface CheckQueueResponse {
  leads: Lead[];
  total: number;
  came_to_us: number;
}

/**
 * BDA's "Check these companies" list: Assigned companies owned by the signed-in BDA, sorted by
 * `sort=queue` so inquiries ("They came to us") always come first, waiting longest first.
 */
export function CheckTheseCompanies({
  projectId,
  refresh,
}: {
  projectId: number;
  refresh: number;
}) {
  const [rawData, setData] = useState<CheckQueueResponse | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const data = loadedProject === projectId ? rawData : null;
  const [workingHours, setWorkingHours] = useState<WorkingHours | undefined>(undefined);
  const [error, setError] = useState('');
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError('');
    Promise.all([
      api<CheckQueueResponse>(
        '/projects/' + projectId + '/leads?lead_status=ASSIGNED&assignee=me&sort=queue&page_size=50&contact_email=check_queue',
      ),
      api<WorkingHours>('/settings/working-hours').catch(() => undefined),
    ])
      .then(([res, hours]) => {
        if (!cancelled) {
          setData(res);
          setLoadedProject(projectId);
          setWorkingHours(hours);
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh, retryKey]);

  const leads = data?.leads ?? [];

  return (
    <section
      className="panel no-person-panel"
      aria-labelledby="check-these-companies-heading"
    >
      <div className="no-person-head">
        <div className="no-person-title">
          <h2 id="check-these-companies-heading">Check these companies</h2>
          {data && data.came_to_us > 0 && (
            <span className="came-to-us-chip">
              {data.came_to_us} came to us
            </span>
          )}
        </div>
        {data && data.total > 0 && (
          <a
            className="text-button"
            href={
              '#projects/' +
              projectId +
              '/leads?lead_status=ASSIGNED&assignee=me&sort=queue&contact_email=check_queue'
            }
          >
            View all {data.total}
          </a>
        )}
      </div>
      {error && (
        <ListLoadError
          what="companies"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {!data && !error && <Spinner text="Loading…" />}
      {data && leads.length === 0 && (
        <p className="muted no-person-empty">Nothing to check.</p>
      )}
      {data && leads.length > 0 && (
        <ul className="no-person-list">
          {leads.map((lead) => {
            const warm = shouldShowCameToUsChip(lead);
            const fallback = [lead.industry, [lead.city, lead.country].filter(Boolean).join(', ')]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={lead.id} className="no-person-row">
                <div className="no-person-info">
                  <a
                    className="no-person-link"
                    href={leadLink(projectId, lead.id, 'profile')}
                  >
                    {lead.name}
                  </a>
                  {warm ? (
                    <CameToUsRowMeta lead={lead} workingHours={workingHours} />
                  ) : (
                    <span className="no-person-source">{fallback || 'Waiting for a check'}</span>
                  )}
                </div>
                <a
                  className="button small secondary"
                  href={leadLink(projectId, lead.id, 'profile')}
                >
                  Check
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
