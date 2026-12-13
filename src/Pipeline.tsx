import { useAuditWeek } from './Audits';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Columns3 } from 'lucide-react';
import {
  emptyFacets,
  facetParams,
  UNASSIGNED,
  type LeadFacetOptions,
} from '../shared/lead-filters';
import { stageLabels, stages, type Stage } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import { api } from './api';
import { leadLink, leadsFilterLink } from './navigation';
import { ProjectScorecard } from './Scorecard';
import { Alert, Empty, Spinner } from './ui';
import { laneToneClass } from './theme';
import './Pipeline.css';

const PIPELINE_STAGES: readonly Stage[] = [
  'NEW',
  'ASSIGNED',
  'QUALIFIED',
  'CONTACTED',
  'REPLIED',
  'AUDIT_SENT',
  'CALL_BOOKED',
  'PROPOSAL',
  'WON',
  'LOST',
  'LATER',
  'NOT_A_FIT',
];

interface LeadsListResponse {
  leads: Lead[];
  total: number;
  page: number;
  pages: number;
}

export default function Pipeline({
  project,
  user,
  query = '',
  refresh,
}: {
  project: Project;
  user: User;
  query?: string;
  refresh: number;
}) {
  const week=useAuditWeek()
  const [facets, setFacets] = useState<LeadFacetOptions | null>(null);
  const [selectedStage, setSelectedStage] = useState<Stage | null>(null);
  const [assignee, setAssignee] = useState<string>('');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingFacets, setLoadingFacets] = useState(true);
  const [loadingLeads, setLoadingLeads] = useState(true);
  const [error, setError] = useState('');

  const scorecardInitialOpen = useMemo(
    () => new URLSearchParams(query.replace(/^\?/, '')).get('scorecard') === 'open',
    [query],
  );

  useEffect(() => {
    let cancelled = false;
    setLoadingFacets(true);
    api<LeadFacetOptions>(`/projects/${project.id}/lead-facets`)
      .then((res) => {
        if (!cancelled) {
          setFacets(res);
          setError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingFacets(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh]);

  useEffect(() => {
    let cancelled = false;
    setLoadingLeads(true);
    const params = new URLSearchParams([
      ['page', '1'],
      ['page_size', '50'],
      ...facetParams({
        ...emptyFacets,
        lead_status: selectedStage ? [selectedStage] : [],
        assignee: assignee ? [assignee] : [],
      }),
    ]);
    api<LeadsListResponse>(`/projects/${project.id}/leads?${params.toString()}`)
      .then((res) => {
        if (!cancelled) {
          setLeads(res.leads);
          setTotal(res.total);
          setError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingLeads(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, selectedStage, assignee, refresh]);

  const stageCounts = useMemo(() => {
    const map = Object.fromEntries(stages.map((s) => [s, 0])) as Record<Stage, number>;
    for (const entry of facets?.stage ?? []) {
      map[entry.value] = entry.count;
    }
    return map;
  }, [facets]);

  const activeTotal = useMemo(
    () =>
      PIPELINE_STAGES.reduce(
        (sum, st) => (st === 'LOST' || st === 'NOT_A_FIT' ? sum : sum + stageCounts[st]),
        0,
      ),
    [stageCounts],
  );

  const drilldownHref = leadsFilterLink(project.id, {
    ...emptyFacets,
    lead_status: selectedStage ? [selectedStage] : [],
    assignee: assignee ? [assignee] : [],
  });

  const assigneeOptions = (facets?.assignee ?? []).filter(
    (opt) => opt.value !== UNASSIGNED && opt.value !== '',
  );

  return (
    <div className="pipeline-page">
      <div className="page-heading pipeline-heading">
        <div>
          <span className="eyebrow">PIPELINE</span>
          <h1>
            Pipeline
            <span className="pipeline-count">{activeTotal}</span>
          </h1>
          <p>
            Companies across every stage in {project.name}. Pick a stage to inspect its companies or
            drill down in Companies.
          </p>
        </div>
        <div className="pipeline-controls">
          <label className="pipeline-owner-filter">
            <span className="visually-hidden">Filter by owner</span>
            <select
              aria-label="Filter by owner"
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
            >
              <option value="">All owners</option>
              <option value={UNASSIGNED}>No person</option>
              {assigneeOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} ({opt.count})
                </option>
              ))}
            </select>
          </label>
          <a className="button secondary" href={drilldownHref}>
            Open in Companies
            <ArrowRight size={15} aria-hidden="true" />
          </a>
        </div>
      </div>

      <ProjectScorecard
        projectId={project.id}
        userRole={user.role}
        initialOpen={scorecardInitialOpen}
        refresh={refresh}
        onEditTargets={() => {
          window.location.hash = '#settings';
        }}
      />

      {error && <Alert>{error}</Alert>}

      <section className="panel pipeline-stages-panel" aria-label="Pipeline stages">
        <div className="pipeline-stages-head">
          <h2>Stages</h2>
          {selectedStage && (
            <button
              type="button"
              className="text-button"
              data-readonly-allow="1"
              onClick={() => setSelectedStage(null)}
            >
              Show all stages
            </button>
          )}
        </div>
        {loadingFacets && !facets ? (
          <Spinner text="Loading stages…" />
        ) : (
          <div className="pipeline-stage-grid" role="group" aria-label="Filter by stage">
            {PIPELINE_STAGES.filter(st=>st!=="AUDIT_SENT"||week?.stage_enabled!==false).map((stage) => {
              const count = stageCounts[stage] ?? 0;
              const active = selectedStage === stage;
              return (
                <button
                  key={stage}
                  type="button"
                  className={
                    'pipeline-stage-card' +
                    (active ? ' is-active' : '') +
                    (count === 0 ? ' is-empty' : '')
                  }
                  aria-pressed={active}
                  data-readonly-allow="1"
                  onClick={() => setSelectedStage((cur) => (cur === stage ? null : stage))}
                >
                  <strong className="pipeline-stage-count">{count}</strong>
                  <span className="pipeline-stage-label">{stageLabels[stage]}</span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel pipeline-list-panel" aria-label="Pipeline companies">
        <div className="pipeline-list-head">
          <div>
            <h2>
              {selectedStage ? `${stageLabels[selectedStage]} companies` : 'All pipeline companies'}
            </h2>
            <p className="muted">
              Showing {leads.length} of {total} {total === 1 ? 'company' : 'companies'}
            </p>
          </div>
          <a className="text-button" href={drilldownHref}>
            Filter in Companies
            <ArrowRight size={14} aria-hidden="true" />
          </a>
        </div>

        {loadingLeads ? (
          <div className="pipeline-list-state">
            <Spinner text="Loading companies…" />
          </div>
        ) : leads.length === 0 ? (
          <Empty icon={<Columns3 />} title="No companies in this view">
            {selectedStage || assignee
              ? 'Try another stage or owner filter.'
              : 'Companies appear here once they are added to this project.'}
          </Empty>
        ) : (
          <ul className="pipeline-company-list">
            {leads.map((lead) => {
              const stage = lead.stage ?? 'NEW';
              const meta = [lead.industry, lead.city || lead.country].filter(Boolean).join(' · ');
              return (
                <li key={lead.id} className="pipeline-company-row">
                  <div className="pipeline-company-main">
                    <div className="pipeline-company-top">
                      <a className="pipeline-company-name" href={leadLink(project.id, lead.id)}>
                        {lead.name}
                      </a>
                      <span className="pipeline-stage-pill">{stageLabels[stage]}</span>
                      {lead.lane && (
                        <span className={'lane-tag ' + laneToneClass(lead.lane)}>{lead.lane}</span>
                      )}
                      {lead.score !== null && (
                        <span className="pipeline-score-pill">Fit {lead.score}</span>
                      )}
                    </div>
                    <span className="pipeline-company-meta">
                      {meta || 'No industry or location yet'}
                      {lead.assigned_to_name ? ` · ${lead.assigned_to_name}` : ''}
                    </span>
                  </div>
                  <a
                    className="button secondary small"
                    href={leadLink(project.id, lead.id)}
                  >
                    Open
                    <ArrowRight size={13} aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
