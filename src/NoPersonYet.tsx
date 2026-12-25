import { useViewAs } from './ViewAs';
import { useEffect, useState } from 'react';
import { shouldShowCameToUsChip } from '../shared/intake';
import type { WorkingHours } from '../shared/sales';
import type { Lead } from '../shared/types';
import { api } from './api';
import { leadLink } from './navigation';
import { AssignDialog } from './AssignDialog';
import { ActionWithTip, CameToUsRowMeta, ListLoadError, Spinner } from './ui';
import './AssignDialog.css';

interface NoPersonResponse {
  leads: Lead[];
  count: number;
  total?: number;
  came_to_us?: number;
}

const viaLabels: Record<NonNullable<Lead['created_via']>, string> = {
  import: 'Uploaded list',
  extension: 'Chrome capture',
  discovery: 'Discovery',
  manual: 'Added by hand',
  inquiry: 'Inquiry',
  campaign: 'Campaign form',
};

function sourceLine(lead: Lead): string {
  const parts: string[] = [];
  if (lead.created_via && lead.created_via in viaLabels) {
    parts.push(viaLabels[lead.created_via]);
  }
  if (lead.industry) parts.push(lead.industry);
  else if (lead.city || lead.country) {
    parts.push([lead.city, lead.country].filter(Boolean).join(', '));
  }
  return parts.join(' · ') || 'New company';
}

/**
 * Manager panel listing every unowned company in the project at New or Assigned, sorted with
 * came-to-us inquiries first (waiting longest first), with "Assign all" and per-row "Assign".
 * Shown on the project Overview until Today takes it over.
 */
export function NoPersonYet({
  projectId,
  refresh,
  onAssigned,
  notify,
}: {
  projectId: number;
  refresh: number;
  onAssigned: () => void;
  notify: (text: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [rawData, setData] = useState<NoPersonResponse | null>(null);
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const data = loadedProject === projectId ? rawData : null;
  const [workingHours, setWorkingHours] = useState<WorkingHours | undefined>(undefined);
  const [error, setError] = useState('');
  const [localRefresh, setLocalRefresh] = useState(0);
  const [assigning, setAssigning] = useState<{ ids: number[]; leadName?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError('');
    Promise.all([
      api<NoPersonResponse>('/projects/' + projectId + '/no-person-yet'),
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
  }, [projectId, refresh, localRefresh]);

  const leads = data?.leads ?? [];
  const cameToUsCount = data?.came_to_us ?? 0;

  return (
    <section className="panel no-person-panel" aria-labelledby="no-person-yet-heading">
      <div className="no-person-head">
        <div className="no-person-title">
          <h2 id="no-person-yet-heading">No person yet</h2>
          {cameToUsCount > 0 && (
            <span className="came-to-us-chip">{cameToUsCount} came to us</span>
          )}
        </div>
        {leads.length > 0 && (
          <ActionWithTip id="today.assign_all">
            <button
              type="button"
              className="button small primary"
              disabled={readOnly} title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setAssigning({ ids: leads.map((lead) => lead.id) })}
            >
              Assign all {leads.length}
            </button>
          </ActionWithTip>
        )}
      </div>
      {error && (
        <ListLoadError
          what="companies"
          error={error}
          onRetry={() => {
            setError('');
            setLocalRefresh((n) => n + 1);
          }}
        />
      )}
      {!data && !error && <Spinner text="Loading…" />}
      {data && leads.length === 0 && (
        <p className="muted no-person-empty">Every company has a person.</p>
      )}
      {data && leads.length > 0 && (
        <ul className="no-person-list">
          {leads.map((lead) => (
            <li key={lead.id} className="no-person-row">
              <div className="no-person-info">
                <a
                  className="no-person-link"
                  href={leadLink(projectId, lead.id, 'profile')}
                >
                  {lead.name}
                </a>
                {shouldShowCameToUsChip(lead) ? (
                  <CameToUsRowMeta lead={lead} workingHours={workingHours} />
                ) : (
                  <span className="no-person-source">{sourceLine(lead)}</span>
                )}
              </div>
              <ActionWithTip id="today.assign_one">
                <button
                  type="button"
                  className="button small secondary"
                  disabled={readOnly} title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setAssigning({ ids: [lead.id], leadName: lead.name })}
                >
                  Assign
                </button>
              </ActionWithTip>
            </li>
          ))}
        </ul>
      )}
      {assigning && (
        <AssignDialog
          projectId={projectId}
          leadIds={assigning.ids}
          leadName={assigning.leadName}
          onClose={() => setAssigning(null)}
          onAssigned={(toast) => {
            setAssigning(null);
            setLocalRefresh((n) => n + 1);
            onAssigned();
            notify(toast);
          }}
        />
      )}
    </section>
  );
}
