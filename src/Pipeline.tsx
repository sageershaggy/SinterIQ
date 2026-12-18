import type { BoardCard, BoardColumn } from '../server/pipeline-board';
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
import {
  Alert,
  daysInStage,
  Avatar,
  Badge,
  DataTable,
  EmptyState,
  Kanban,
  Menu,
  PageHeader,
  Spinner,
  Tabs,
} from './ui';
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
  const [mode, setMode] = useState('kanban');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [facets, setFacets] = useState<LeadFacetOptions | null>(null);
  const [selectedStage, setSelectedStage] = useState<Stage | null>(null);
  const [assignee, setAssignee] = useState<string>('');
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);

  const [loadingLeads, setLoadingLeads] = useState(true);
  const [error, setError] = useState('');
  const [facetError, setFacetError] = useState('');

  const scorecardInitialOpen = useMemo(
    () => new URLSearchParams(query.replace(/^\?/, '')).get('scorecard') === 'open',
    [query],
  );

  useEffect(() => {
    let cancelled = false;

    api<LeadFacetOptions>(`/projects/${project.id}/lead-facets`)
      .then((res) => {
        if (!cancelled) {
          setFacets(res);
          setFacetError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setFacetError((err as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh]);

  const boardUrl =
    '/projects/' +
    project.id +
    '/pipeline-board?' +
    new URLSearchParams(assignee ? { assignee } : {});
  const [columns, setColumns] = useState<BoardColumn[] | null>(null);
  const [boardError, setBoardError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setBoardError('');
    setColumns(null);
    api<{ columns: BoardColumn[] }>(boardUrl, { signal: request.signal })
      .then((result) => {
        if (request.signal.aborted) return;
        setColumns(result.columns);
        setSelectedStage((current) =>
          result.columns.some((c) => c.stage === current) ? current : null,
        );
      })
      .catch((err) => {
        if (!request.signal.aborted) setBoardError(err.message);
      });
    return () => request.abort();
  }, [boardUrl, refresh]);

  const visibleStages = useMemo(
    () => PIPELINE_STAGES.filter((stage) => columns?.some((c) => c.stage === stage)),
    [columns],
  );
  const allStages = visibleStages.length === stages.length ? [] : visibleStages;
  async function loadMore(column: BoardColumn) {
    const signal = controller.current!.signal;
    const url = boardUrl + '&stage=' + column.stage + '&offset=' + column.cards.length;
    const result = await api<{ columns: BoardColumn[] }>(url, { signal });
    if (signal.aborted) return;
    const next = result.columns[0];
    setColumns(
      (current) =>
        current?.flatMap((c) => {
          if (c.stage !== column.stage) return [c];
          if (!next) return [];
          const existing = new Set(c.cards.map((card) => card.id));
          return [
            {
              ...next,
              cards: [...c.cards, ...next.cards.filter((card) => !existing.has(card.id))],
            },
          ];
        }) ?? null,
    );
  }

  useEffect(() => {
    if (mode !== 'table' || !columns) return;
    let cancelled = false;
    setLoadingLeads(true);
    setLeads([]);
    setError('');
    const params = new URLSearchParams([
      ['page', String(page)],
      ['page_size', '50'],
      ...facetParams({
        ...emptyFacets,
        lead_status: selectedStage ? [selectedStage] : allStages,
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
  }, [project.id, selectedStage, assignee, refresh, mode, page, columns]);

  const activeTotal = columns?.reduce(
    (sum, c) => (c.stage === 'LOST' || c.stage === 'NOT_A_FIT' ? sum : sum + c.count),
    0,
  );

  const drilldownHref = leadsFilterLink(project.id, {
    ...emptyFacets,
    lead_status: mode === 'table' && selectedStage ? [selectedStage] : allStages,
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
            Pipeline <Badge>{activeTotal ?? '…'}</Badge>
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

      {boardError && <Alert>{boardError}</Alert>}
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
            content: boardError ? null : !columns ? (
              <Spinner text="Loading stages…" />
            ) : (
              <Kanban
                columns={visibleStages.map((stage) => {
                  const column = columns.find((c) => c.stage === stage)!;
                  return {
                    id: stage,
                    label: stageLabels[stage],
                    count: column.count,
                    children: (
                      <ColumnCards
                        column={column}
                        projectId={project.id}
                        loadMore={loadMore}
                        onStage={(stage) => {
                          setPage(1);
                          setSelectedStage(stage);
                          setMode('table');
                        }}
                      />
                    ),
                  };
                })}
              />
            ),
          },
          {
            id: 'table',
            label: 'Table',
            content: boardError ? null : !columns ? (
              <Spinner text="Loading stages…" />
            ) : (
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
                  <div className="pipeline-stage-grid" role="group" aria-label="Filter by stage">
                    {visibleStages.map((stage) => {
                      const count = columns.find((c) => c.stage === stage)!.count;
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

function ColumnCards({
  projectId,
  column,
  onStage,
  loadMore,
}: {
  projectId: number;
  column: BoardColumn;
  onStage: (stage: Stage) => void;
  loadMore: (column: BoardColumn) => Promise<void>;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const firstNew = useRef<HTMLAnchorElement | null>(null);
  const [focusIndex, setFocusIndex] = useState(-1);
  const { stage, cards, count } = column;
  useEffect(() => {
    if (focusIndex >= 0 && firstNew.current) {
      firstNew.current.focus();
      setFocusIndex(-1);
    }
  }, [cards, focusIndex]);
  return (
    <>
      <button
        className="text-button pipeline-select-stage"
        type="button"
        onClick={() => onStage(stage)}
      >
        View {stageLabels[stage]} in table <ArrowRight size={14} />
      </button>
      {!count && <p className="muted">No companies</p>}
      {cards.map((card, index) => (
        <CompanyCard
          key={card.id}
          projectId={projectId}
          lead={card}
          linkRef={index === focusIndex ? firstNew : undefined}
        />
      ))}
      {error && <Alert>{error}</Alert>}
      {count > cards.length && (
        <button
          type="button"
          className="button secondary small"
          aria-label={'Load more in ' + stageLabels[stage]}
          aria-disabled={loading}
          onClick={async (e) => {
            if (loading) return;
            const trigger = e.currentTarget;
            setLoading(true);
            setError('');
            try {
              await loadMore(column);
              if (document.activeElement === trigger) setFocusIndex(cards.length);
            } catch (err) {
              if ((err as Error).name !== 'AbortError') setError((err as Error).message);
            } finally {
              setLoading(false);
            }
          }}
        >
          {loading ? 'Loading…' : 'Load more'} ({cards.length} of {count})
        </button>
      )}
    </>
  );
}

function CompanyCard({
  projectId,
  lead,
  linkRef,
}: {
  projectId: number;
  lead: BoardCard;
  linkRef?: React.Ref<HTMLAnchorElement>;
}) {
  const href = leadLink(projectId, lead.id);
  const age = daysInStage(lead.entered_at);
  return (
    <article className="pipeline-card">
      <a ref={linkRef} className="pipeline-company-name" href={href}>
        {lead.name}
      </a>
      <Menu label={'Actions for ' + lead.name}>
        <a href={href}>Open</a>
      </Menu>
      <footer>
        <Avatar name={lead.assigned_to_name} />
        <span>
          {age === null
            ? 'Time in stage unavailable'
            : age + ' ' + (age === 1 ? 'day' : 'days') + ' in stage'}
        </span>
        {lead.score !== null && <Badge>Fit {lead.score}</Badge>}
      </footer>
    </article>
  );
}
