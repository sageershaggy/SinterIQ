import { useAuditWeek } from './Audits';
import { useEffect, useMemo, useState, useRef } from 'react';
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
import { Alert } from './ui';
import {
  Avatar,
  Badge,
  DataTable,
  EmptyState,
  Kanban,
  Menu,
  PageHeader,
  Spinner,
  Tabs,
} from './ui/index';
import { daysInStage } from './ui/Kanban';
import type { LeadCrm } from '../shared/crm';
import { Pager } from './LeadFilters';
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
  const week = useAuditWeek();
  const visibleStages = useMemo(
    () => PIPELINE_STAGES.filter((st) => st !== 'AUDIT_SENT' || week?.stage_enabled !== false),
    [week?.stage_enabled],
  );
  const [mode, setMode] = useState('kanban');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [facets, setFacets] = useState<LeadFacetOptions | null>(null);
  const [selectedStage, setSelectedStage] = useState<Stage | null>(null);
  const [assignee, setAssignee] = useState<string>('');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingFacets, setLoadingFacets] = useState(true);
  const [loadingLeads, setLoadingLeads] = useState(true);
  const [error, setError] = useState('');
  const [facetError, setFacetError] = useState('');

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
          setFacetError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setFacetError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingFacets(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh]);

  useEffect(() => {
    if (mode !== 'table') return;
    let cancelled = false;
    setLoadingLeads(true);
    setLeads([]);
    setError('');
    const params = new URLSearchParams([
      ['page', String(page)],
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
          setPages(res.pages);
          setPage(res.page);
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
  }, [project.id, selectedStage, assignee, refresh, mode, page]);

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
    lead_status: mode === 'table' && selectedStage ? [selectedStage] : [],
    assignee: assignee ? [assignee] : [],
  });

  const assigneeOptions = (facets?.assignee ?? []).filter(
    (opt) => opt.value !== UNASSIGNED && opt.value !== '',
  );

  return (
    <div className="pipeline-page">
      <PageHeader
        icon={<Columns3 size={20} />}
        object={project.name}
        title={
          <>
            Pipeline <Badge>{activeTotal}</Badge>
          </>
        }
        meta={
          <>
            Companies across every stage in {project.name}. Pick a stage to inspect its companies or
            drill down in Companies.
          </>
        }
        actions={
          <div className="pipeline-controls">
            <label className="pipeline-owner-filter">
              <span className="visually-hidden">Filter by owner</span>
              <select
                aria-label="Filter by owner"
                value={assignee}
                onChange={(e) => {
                  setPage(1);
                  setAssignee(e.target.value);
                }}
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
        }
      />
      <ProjectScorecard
        projectId={project.id}
        userRole={user.role}
        initialOpen={scorecardInitialOpen}
        refresh={refresh}
        onEditTargets={() => {
          window.location.hash = '#settings';
        }}
      />

      {facetError && <Alert>{facetError}</Alert>}
      {mode === 'table' && error && <Alert>{error}</Alert>}

      <Tabs
        label="Pipeline view"
        value={mode}
        onChange={setMode}
        tabs={[
          {
            id: 'kanban',
            label: 'Kanban',
            content:
              !facets && facetError ? null : loadingFacets && !facets ? (
                <Spinner text="Loading stages…" />
              ) : (
                <Board
                  key={project.id + ':' + assignee + ':' + refresh}
                  projectId={project.id}
                  stages={visibleStages}
                  assignee={assignee}
                  counts={facets ? stageCounts : null}
                  onStage={(stage) => {
                    setPage(1);
                    setSelectedStage(stage);
                    setMode('table');
                  }}
                />
              ),
          },
          {
            id: 'table',
            label: 'Table',
            content: (
              <>
                <section className="panel pipeline-stages-panel" aria-label="Pipeline stages">
                  <div className="pipeline-stages-head">
                    <h2>Stages</h2>
                    {selectedStage && (
                      <button
                        type="button"
                        className="text-button"
                        data-readonly-allow="1"
                        onClick={() => {
                          setPage(1);
                          setSelectedStage(null);
                        }}
                      >
                        Show all stages
                      </button>
                    )}
                  </div>
                  {loadingFacets && !facets ? (
                    <Spinner text="Loading stages…" />
                  ) : (
                    <div className="pipeline-stage-grid" role="group" aria-label="Filter by stage">
                      {visibleStages.map((stage) => {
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
                            onClick={() => {
                              setPage(1);
                              setSelectedStage((cur) => (cur === stage ? null : stage));
                            }}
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
                        {selectedStage
                          ? `${stageLabels[selectedStage]} companies`
                          : 'All pipeline companies'}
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
                    <EmptyState icon={<Columns3 />} title="No companies in this view">
                      {selectedStage || assignee
                        ? 'Try another stage or owner filter.'
                        : 'Companies appear here once they are added to this project.'}
                    </EmptyState>
                  ) : (
                    <>
                      <DataTable
                        label="Pipeline companies"
                        head={
                          <>
                            <th>Company</th>
                            <th>Stage</th>
                            <th>Lane</th>
                            <th>Fit score</th>
                            <th>Owner</th>
                            <th>Actions</th>
                          </>
                        }
                      >
                        {leads.map((lead) => (
                          <tr key={lead.id}>
                            <td>
                              <a
                                className="pipeline-company-name"
                                href={leadLink(project.id, lead.id)}
                              >
                                {lead.name}
                              </a>
                              <small>
                                {[lead.industry, lead.city || lead.country]
                                  .filter(Boolean)
                                  .join(' · ') || 'No industry or location yet'}
                              </small>
                            </td>
                            <td data-label="Stage">
                              <div>
                                <Badge>{stageLabels[lead.stage ?? 'NEW']}</Badge>
                              </div>
                            </td>
                            <td data-label="Lane">
                              <div>
                                {lead.lane ? (
                                  <span className={'lane-tag ' + laneToneClass(lead.lane)}>
                                    {lead.lane}
                                  </span>
                                ) : (
                                  '—'
                                )}
                              </div>
                            </td>
                            <td data-label="Fit score">{lead.score ?? '—'}</td>
                            <td data-label="Owner">{lead.assigned_to_name || 'Unassigned'}</td>
                            <td>
                              <a className="text-button" href={leadLink(project.id, lead.id)}>
                                Open <ArrowRight size={13} />
                              </a>
                            </td>
                          </tr>
                        ))}
                      </DataTable>
                      <Pager page={page} pages={pages} disabled={loadingLeads} onPage={setPage} />
                    </>
                  )}
                </section>
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

// Page each stage independently so a busy stage cannot hide another stage's cards.
function Board({
  projectId,
  assignee,
  stages,
  counts,
  onStage,
}: {
  projectId: number;
  assignee: string;
  stages: readonly Stage[];
  counts: Record<Stage, number> | null;
  onStage: (stage: Stage) => void;
}) {
  const [columns, setColumns] = useState<Partial<Record<Stage, LeadsListResponse | null>>>({});
  useEffect(() => {
    if (!counts) return;
    const controller = new AbortController();
    for (const stage of stages) {
      if (!counts[stage]) continue;
      const params = new URLSearchParams([
        ['page_size', '20'],
        ...facetParams({
          ...emptyFacets,
          lead_status: [stage],
          assignee: assignee ? [assignee] : [],
        }),
      ]);
      api<LeadsListResponse>('/projects/' + projectId + '/leads?' + params, {
        signal: controller.signal,
      })
        .then((result) => {
          if (!controller.signal.aborted) setColumns((old) => ({ ...old, [stage]: result }));
        })
        .catch(() => {
          if (!controller.signal.aborted) setColumns((old) => ({ ...old, [stage]: null }));
        });
    }
    return () => controller.abort();
  }, [projectId, assignee, counts, stages]);
  return (
    <Kanban
      columns={stages.map((stage) => {
        const column = columns[stage];
        const count =
          column?.total ?? (assignee && counts?.[stage] ? null : (counts?.[stage] ?? null));
        return {
          id: stage,
          label: stageLabels[stage],
          count,
          children: (
            <>
              <button
                className="text-button pipeline-select-stage"
                type="button"
                onClick={() => onStage(stage)}
              >
                View {stageLabels[stage]} in table <ArrowRight size={14} />
              </button>
              {column === null ? (
                <Alert>Could not load companies.</Alert>
              ) : count === 0 ? (
                <p className="muted">No companies</p>
              ) : !column ? (
                <Spinner />
              ) : (
                column.leads.map((lead) => (
                  <CompanyCard key={lead.id} projectId={projectId} lead={lead} />
                ))
              )}
              {column && column.total > column.leads.length && (
                <button type="button" className="text-button" onClick={() => onStage(stage)}>
                  View all {column.total} in table
                </button>
              )}
            </>
          ),
        };
      })}
    />
  );
}

function CompanyCard({ projectId, lead }: { projectId: number; lead: Lead }) {
  const href = leadLink(projectId, lead.id);
  const ref = useRef<HTMLElement>(null);
  const [age, setAge] = useState<number | null | undefined>();
  // The list has no history. Only request it for cards that scroll into view.
  useEffect(() => {
    const controller = new AbortController();
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      api<LeadCrm>('/projects/' + projectId + '/leads/' + lead.id + '/crm', {
        signal: controller.signal,
      })
        .then((crm) => setAge(daysInStage(lead.stage ?? 'NEW', lead.created_at, crm.stage_changes)))
        .catch(() => {
          if (!controller.signal.aborted) setAge(null);
        });
    });
    observer.observe(ref.current!);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [projectId, lead.id, lead.stage, lead.created_at]);
  return (
    <article className="pipeline-card" ref={ref}>
      <a className="pipeline-company-name" href={href}>
        {lead.name}
      </a>
      <Menu label={'Actions for ' + lead.name}>
        <a href={href}>Open</a>
      </Menu>
      <footer>
        <Avatar name={lead.assigned_to_name} />
        <span>
          {age === undefined
            ? '…'
            : age === null
              ? 'Time in stage unavailable'
              : age + ' ' + (age === 1 ? 'day' : 'days') + ' in stage'}
        </span>
        {lead.score !== null && <Badge>Fit {lead.score}</Badge>}
      </footer>
    </article>
  );
}
