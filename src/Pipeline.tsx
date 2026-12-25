import { suggestionFilter } from '../shared/assistant';
import { TipButton } from './ui/InfoTip';
import { SavedViews, StageAge, viewFacets, viewFilters } from './SavedViews';
import { viewColumns } from '../shared/saved-views';
import { BoardDeal, boardMoves, PipelineSummary } from './Forecast';
import { useViewAs } from './ViewAs';
import { Modal } from './ui';
import { isBackwardMove } from '../shared/stages';
import type { BoardCard, BoardColumn } from '../server/pipeline-board';
import { useEffect, useLayoutEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import { ArrowRight, Columns3, Maximize2, Minimize2 } from 'lucide-react';
import {
  emptyFacets,
  leadSorts,
  inactiveDays,
  type LeadFacets,
  parseFacetParams,
  facetParams,
  UNASSIGNED,
  type LeadFacetOptions,
} from '../shared/lead-filters';
import { pageHelp } from '../shared/page-help';
import { stageLabels, stages, type Stage } from '../shared/stages';
import type { Lead, Project, User } from '../shared/types';
import { api, json } from './api';
import { leadLink, leadsFilterLink } from './navigation';
import { ProjectScorecard } from './Scorecard';
import {
  ActionWithTip,
  Alert,
  daysInStage,
  Avatar,
  Badge,
  DataTable,
  EmptyState,
  Kanban,
  ListLoadError,
  Menu,
  PageHeader,
  PageHelp,
  Spinner,
  Tabs,
} from './ui';
import { Pager, LeadFilterChips } from './LeadFilters';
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
  refresh: parentRefresh,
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
  const [version, reload] = useState(0);
  const refresh = parentRefresh + version;
  const { readOnly } = useViewAs();
  const [shown, setShown] = useState(viewColumns.pipeline);
  const [filters, setFilters] = useState<LeadFacets>(() => {
    const { inactive, assignee, lead_status, sort } = parseFacetParams(query);
    const focus = suggestionFilter('pipeline', new URLSearchParams(query).get('focus'));
    return { ...emptyFacets, inactive, assignee, lead_status, sort, focus };
  });
  const assignee = filters.assignee[0] || '';
  const stalled =
    filters.inactive[0] === '7' &&
    filters.lead_status.includes('CALL_BOOKED') &&
    filters.lead_status.includes('PROPOSAL');
  const update = (next: LeadFacets) => {
    setFilters(next);
    setSelectedStage(null);
    setPage(1);
  };
  const [today, setToday] = useState('');
  type Move = { card: BoardCard; from: Stage; allowed: Stage[] };
  const [drag, setDrag] = useState<Move | null>(null),
    [menu, setMenu] = useState<Move | null>(null);
  const [moving, setMoving] = useState(false),
    [moveError, setMoveError] = useState('');
  const [pending, setPending] = useState<{ move: Move; to: Stage }>();
  const [reason, setReason] = useState('');
  const changed = async (move: Move, to: Stage, confirmed = false) => {
    setDrag(null);
    setMenu(null);
    if (readOnly || project.archived_at || moving || !move.allowed.includes(to)) return;
    if (!confirmed && (isBackwardMove(move.from, to) || to === 'NOT_A_FIT')) {
      setReason('');
      setPending({ move, to });
      return;
    }
    if (to === 'NOT_A_FIT' && !reason.trim()) return;
    setPending(undefined);
    setMoving(true);
    setMoveError('');
    try {
      await api('/projects/' + project.id + '/leads/' + move.card.id + '/pipeline-status', {
        method: 'PUT',
        body: json({
          from: move.from,
          status: to,
          ...(confirmed && reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
    } catch (e) {
      setMoveError((e as Error).message);
    } finally {
      setMoving(false);
      reload((n) => n + 1);
    }
  };
  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [loadedTableScope, setLoadedTableScope] = useState<string | null>(null);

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
    new URLSearchParams([['details', '1'], ...facetParams(filters)]);
  const [columns, setColumns] = useState<BoardColumn[] | null>(null);
  const [loadedBoardUrl, setLoadedBoardUrl] = useState<string | null>(null);
  const shownColumns = loadedBoardUrl !== null && loadedBoardUrl !== boardUrl ? null : columns;
  const [boardError, setBoardError] = useState('');
  const [retryBoard, setRetryBoard] = useState(0);
  const [tableLoadError, setTableLoadError] = useState('');
  const [retryTable, setRetryTable] = useState(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    setBoardError('');
    api<{ columns: BoardColumn[]; today: string }>(boardUrl, { signal: request.signal })
      .then((result) => {
        if (request.signal.aborted) return;
        setToday(result.today);
        setColumns(result.columns);
        setLoadedBoardUrl(boardUrl);
        setSelectedStage((current) =>
          result.columns.some((c) => c.stage === current) ? current : null,
        );
      })
      .catch((err) => {
        if (!request.signal.aborted) setBoardError(err.message);
      });
    return () => request.abort();
  }, [boardUrl, refresh, retryBoard]);

  const visibleStages = useMemo(
    () => PIPELINE_STAGES.filter((stage) => shownColumns?.some((c) => c.stage === stage)),
    [shownColumns],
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
          const existing = new Set(c.cards.map(cardKey));
          return [
            {
              ...next,
              cards: [...c.cards, ...next.cards.filter((card) => !existing.has(cardKey(card)))],
            },
          ];
        }) ?? null,
    );
  }

  const tableScope = `${boardUrl}|${selectedStage ?? ''}|${page}`;
  const staleTableScope = loadedTableScope !== null && loadedTableScope !== tableScope;
  const sameTableScope =
    loadedTableScope === tableScope || (!staleTableScope && !loadingLeads && leads.length > 0);
  const shownLeads = staleTableScope ? [] : leads;
  const shownTotal = staleTableScope ? 0 : total;

  useEffect(() => {
    setTableLoadError('');
    if (mode !== 'table' || !shownColumns) return;
    let cancelled = false;
    setLoadingLeads(true);
    setError('');
    const params = new URLSearchParams([
      ['page', String(page)],
      ['page_size', '50'],
      ...facetParams({
        ...filters,
        lead_status: selectedStage
          ? [selectedStage]
          : filters.lead_status.length
            ? filters.lead_status
            : allStages,
      }),
    ]);
    api<LeadsListResponse>(`/projects/${project.id}/leads?${params.toString()}`)
      .then((res) => {
        if (!cancelled) {
          setLeads(res.leads);
          setTotal(res.total);
          setPages(res.pages);
          setPage(res.page);
          setLoadedTableScope(`${boardUrl}|${selectedStage ?? ''}|${res.page}`);
          setTableLoadError('');
          setError('');
        }
      })
      .catch((err) => {
        if (!cancelled) setTableLoadError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoadingLeads(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, selectedStage, filters, refresh, mode, page, shownColumns, retryTable]);

  const activeTotal = shownColumns?.reduce(
    (sum, c) => sum + (mode === 'table' ? (c.companies ?? c.count) : c.count),
    0,
  );

  const drilldownHref = leadsFilterLink(project.id, {
    ...filters,
    lead_status:
      mode === 'table' && selectedStage
        ? [selectedStage]
        : filters.lead_status.length
          ? filters.lead_status
          : allStages,
  });

  const assigneeOptions = (facets?.assignee ?? []).filter(
    (opt) => opt.value !== UNASSIGNED && opt.value !== '',
  );
  const boardFilters = (
    <>
      <label className="pipeline-owner-filter">
        <span className="visually-hidden">Filter by owner</span>
        <select
          aria-label="Filter by owner"
          value={assignee}
          onChange={(e) => update({ ...filters, assignee: e.target.value ? [e.target.value] : [] })}
        >
          <option value="">All owners</option>
          <option value="me">Mine</option>
          <option value={UNASSIGNED}>No person</option>
          {assigneeOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label} ({opt.count})
            </option>
          ))}
        </select>
      </label>
      <select
        aria-label="No activity for"
        value={filters.inactive[0] ?? ''}
        onChange={(e) =>
          update({
            ...filters,
            inactive: e.target.value ? [e.target.value as '7' | '14' | '30'] : [],
          })
        }
      >
        <option value="">Any activity</option>
        {inactiveDays.map((d) => (
          <option key={d} value={d}>
            No activity for {d} days
          </option>
        ))}
      </select>
      <select
        aria-label="Sort companies"
        value={filters.sort}
        onChange={(e) => update({ ...filters, sort: e.target.value as LeadFacets['sort'] })}
      >
        {leadSorts.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
    </>
  );
  const boardAlerts = (
    <>
      {moveError && <Alert>{moveError}</Alert>}
      {facetError && <Alert>{facetError}</Alert>}
    </>
  );

  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const renderHeader = (tabList: ReactNode) => (
    <>
      <PageHeader
        icon={<Columns3 size={20} />}
        object={project.name}
        helpId="pipeline"
        helpRole={user.role}
        title="Pipeline"
        meta={
          <>
            {!(boardError && activeTotal == null) && (
              <span>
                {activeTotal == null
                  ? 'Loading companies…'
                  : activeTotal + (activeTotal === 1 ? ' company' : ' companies')}
              </span>
            )}
            <SavedViews
              page="pipeline"
              project={project}
              user={user}
              builtin={
                filters.focus
                  ? null
                  : stalled
                    ? 'stalled'
                    : assignee === 'me'
                      ? 'mine'
                      : assignee === 'none'
                        ? 'unassigned'
                        : assignee
                          ? null
                          : 'all'
              }
              current={{
                filters: viewFilters(
                  selectedStage && mode === 'table'
                    ? { ...filters, lead_status: [selectedStage] }
                    : filters,
                ),
                sort: filters.sort,
                columns: shown,
              }}
              onApply={(v) => {
                setShown(v.columns);
                update(viewFacets(v));
              }}
              onColumns={setShown}
              onBuiltin={(key) =>
                update({
                  ...emptyFacets,
                  assignee: key === 'mine' ? ['me'] : key === 'unassigned' ? ['none'] : [],
                  ...(key === 'stalled'
                    ? { lead_status: ['CALL_BOOKED', 'PROPOSAL'], inactive: ['7'] }
                    : {}),
                })
              }
            />
          </>
        }
        actions={
          <div className="pipeline-controls">
            {boardFilters}
            {tabList}
            <ActionWithTip id="pipeline.open_companies">
              <a className="button secondary" href={drilldownHref}>
                Open in Companies
                <ArrowRight size={15} aria-hidden="true" />
              </a>
            </ActionWithTip>
            {mode === 'kanban' && !project.archived_at && (
              <ActionWithTip id="pipeline.full_screen">
                <button
                  ref={trigger}
                  type="button"
                  className="button secondary"
                  data-readonly-allow="1"
                  aria-haspopup="dialog"
                  onClick={() => setExpanded(true)}
                >
                  <Maximize2 size={15} aria-hidden="true" />
                  Full screen
                </button>
              </ActionWithTip>
            )}
          </div>
        }
      />
      {facets && (
        <LeadFilterChips
          facets={filters}
          options={facets}
          onChange={update}
          extra={
            mode === 'table' && selectedStage
              ? [
                  {
                    key: 'selected',
                    label: stageLabels[selectedStage],
                    onRemove: () => setSelectedStage(null),
                  },
                ]
              : []
          }
          onClearAll={() => update(emptyFacets)}
        />
      )}
    </>
  );
  return (
    <div className="pipeline-page">
      {menu && (
        <Modal title={'Move ' + menu.card.name + ' to…'} onClose={() => setMenu(null)}>
          <div className="crm-form">
            {menu.allowed.map((s) => (
              <TipButton
                tip="Select the next stage for this company."
                key={s}
                className="button secondary"
                onClick={() => void changed(menu, s)}
              >
                {stageLabels[s]}
              </TipButton>
            ))}
          </div>
        </Modal>
      )}
      {pending && (
        <Modal title={'Move to ' + stageLabels[pending.to]} onClose={() => setPending(undefined)}>
          <form
            className="crm-form"
            onSubmit={(e) => {
              e.preventDefault();
              void changed(pending.move, pending.to, true);
            }}
          >
            <p>
              Move {pending.move.card.name} from {stageLabels[pending.move.from]} to{' '}
              {stageLabels[pending.to]}?
            </p>
            <label>
              Reason {pending.to === 'NOT_A_FIT' ? '(required)' : '(optional)'}
              <input
                value={reason}
                maxLength={200}
                required={pending.to === 'NOT_A_FIT'}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <ActionWithTip id="pipeline.move_confirm">
              <button
                className="button primary"
                disabled={pending.to === 'NOT_A_FIT' && !reason.trim()}
              >
                Move company
              </button>
            </ActionWithTip>
          </form>
        </Modal>
      )}
      {mode === 'table' && boardAlerts}
      {mode === 'table' && error && <Alert>{error}</Alert>}

      <Tabs
        renderHeader={renderHeader}
        label="Pipeline view"
        value={mode}
        onChange={setMode}
        tabs={[
          {
            id: 'kanban',
            label: 'Kanban',
            hint: pageHelp['pipeline:kanban'].short,
            content: (
              <PipelineBoard
                project={project}
                filters={boardFilters}
                expanded={expanded}
                setExpanded={setExpanded}
                trigger={trigger}
              >
                {boardAlerts}
                {boardError && (
                  <ListLoadError
                    what="pipeline"
                    error={boardError}
                    onRetry={() => {
                      setBoardError('');
                      setRetryBoard((n) => n + 1);
                    }}
                  />
                )}
                {!shownColumns ? (
                  !boardError && <Spinner text="Loading stages…" />
                ) : !(boardError && visibleStages.length === 0) ? (
                  <Kanban
                    columns={visibleStages.map((stage) => {
                      const column = shownColumns.find((c) => c.stage === stage)!;
                      return {
                        id: stage,
                        label: stageLabels[stage],
                        count: column.count,
                        canDrop: drag?.allowed.includes(stage),
                        drop: () => {
                          if (drag) void changed(drag, stage);
                        },
                        summary: column.totals.length ? (
                          <small
                            title={
                              'Weighted · ' +
                              column.totals
                                .map((t) => t.currency + ' ' + t.weighted.toLocaleString())
                                .join(' · ')
                            }
                          >
                            {column.totals
                              .map((t) => t.currency + ' ' + t.amount.toLocaleString())
                              .join(' · ')}
                          </small>
                        ) : null,
                        children: (
                          <ColumnCards
                            column={column}
                            today={today}
                            actions={(card) => {
                              const allowed =
                                card.move && !readOnly && !project.archived_at && !moving
                                  ? boardMoves(card.move, stage, user.role).filter((s) =>
                                      visibleStages.includes(s),
                                    )
                                  : [];
                              const move = { card, from: stage, allowed };
                              return allowed.length
                                ? {
                                    start: () => setDrag(move),
                                    end: () => setDrag(null),
                                    menu: () => setMenu(move),
                                  }
                                : undefined;
                            }}
                            projectId={project.id}
                            loadMore={loadMore}
                            onStage={(stage) => {
                              setPage(1);
                              setSelectedStage(stage);
                              setExpanded(false);
                              setMode('table');
                            }}
                          />
                        ),
                      };
                    })}
                  />
                ) : null}
              </PipelineBoard>
            ),
          },
          {
            id: 'table',
            label: 'Table',
            hint: pageHelp['pipeline:table'].short,
            content: (
              <>
                <PageHelp id="pipeline:table" role={user.role} compact />
                {boardError && (
                  <ListLoadError
                    what="pipeline"
                    error={boardError}
                    onRetry={() => {
                      setBoardError('');
                      setRetryBoard((n) => n + 1);
                    }}
                  />
                )}
                {!shownColumns ? (
                  !boardError && <Spinner text="Loading stages…" />
                ) : !(boardError && visibleStages.length === 0) ? (
                  <>
                    <section className="panel pipeline-stages-panel" aria-label="Pipeline stages">
                      <div className="pipeline-stages-head">
                        <h2>Stages</h2>
                        {selectedStage && (
                          <ActionWithTip id="pipeline.show_all_stages">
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
                          </ActionWithTip>
                        )}
                      </div>
                      <div
                        className="pipeline-stage-grid"
                        role="group"
                        aria-label="Filter by stage"
                      >
                        {visibleStages.map((stage) => {
                          const column = shownColumns.find((c) => c.stage === stage)!;
                          const count = column.companies ?? column.count;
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
                          {sameTableScope && !(tableLoadError && shownLeads.length === 0) && (
                            <p className="muted">
                              Showing {shownLeads.length} of {shownTotal}{' '}
                              {shownTotal === 1 ? 'company' : 'companies'}
                            </p>
                          )}
                        </div>
                        <a className="text-button" href={drilldownHref}>
                          Filter in Companies
                          <ArrowRight size={14} aria-hidden="true" />
                        </a>
                      </div>

                      {tableLoadError && shownLeads.length > 0 && (
                        <ListLoadError
                          what="companies"
                          error={tableLoadError}
                          onRetry={() => {
                            setTableLoadError('');
                            setRetryTable((n) => n + 1);
                          }}
                        />
                      )}
                      {!sameTableScope && (loadingLeads || !tableLoadError) ? (
                        <div className="pipeline-list-state">
                          <Spinner text="Loading companies…" />
                        </div>
                      ) : tableLoadError && shownLeads.length === 0 ? (
                        <ListLoadError
                          what="companies"
                          error={tableLoadError}
                          onRetry={() => {
                            setTableLoadError('');
                            setRetryTable((n) => n + 1);
                          }}
                        />
                      ) : shownLeads.length === 0 ? (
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
                                {shown.includes('lane') && <th>Lane</th>}
                                {shown.includes('score') && <th>Fit score</th>}
                                {shown.includes('owner') && <th>Owner</th>}
                                <th>Actions</th>
                              </>
                            }
                          >
                            {shownLeads.map((lead) => (
                              <tr key={lead.id}>
                                <td>
                                  <a
                                    className="pipeline-company-name"
                                    href={leadLink(project.id, lead.id)}
                                  >
                                    {lead.name}
                                  </a>
                                  <StageAge entered={lead.entered_at} />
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
                                {shown.includes('lane') && (
                                  <td data-label="Lane">
                                    <div>
                                      {lead.lane ? (
                                        <span className={'lane-tag ' + laneToneClass(lead.lane)}>
                                          {lead.lane}
                                        </span>
                                      ) : (
                                        'Not set'
                                      )}
                                    </div>
                                  </td>
                                )}
                                {shown.includes('score') && (
                                  <td data-label="Fit score">{lead.score ?? 'Not scored'}</td>
                                )}
                                {shown.includes('owner') && (
                                  <td data-label="Owner">
                                    {lead.assigned_to_name || 'Unassigned'}
                                  </td>
                                )}
                                <td>
                                  <a className="text-button" href={leadLink(project.id, lead.id)}>
                                    Open <ArrowRight size={13} />
                                  </a>
                                </td>
                              </tr>
                            ))}
                          </DataTable>
                          <Pager
                            page={page}
                            pages={pages}
                            disabled={loadingLeads}
                            onPage={setPage}
                          />
                        </>
                      )}
                    </section>
                  </>
                ) : null}
              </>
            ),
          },
        ]}
      />
      <ProjectScorecard
        compact
        projectId={project.id}
        userRole={user.role}
        initialOpen={scorecardInitialOpen}
        refresh={refresh}
        onEditTargets={() => {
          window.location.hash = '#settings?section=targets';
        }}
      />

      <PipelineSummary
        projectId={project.id}
        refresh={refresh}
        help={mode === 'kanban' && <PageHelp id="pipeline:kanban" role={user.role} compact />}
      />
    </div>
  );
}

function PipelineBoard({
  project,
  expanded,
  setExpanded,
  trigger,
  filters,
  children,
}: {
  project: Project;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
  filters: ReactNode;
  children: ReactNode;
}) {
  const overlay = useRef<HTMLDialogElement>(null);
  const fullScreen = expanded && !project.archived_at;

  useLayoutEffect(() => {
    const dialog = overlay.current;
    if (!fullScreen || !dialog) return;
    const button = trigger.current;
    // Native modal stacking keeps the shell inert and gives later dialogs Escape first.
    dialog.showModal();
    dialog.focus({ preventScroll: true });

    const root = document.documentElement;
    const onFullScreenChange = () => {
      if (!document.fullscreenElement) setExpanded(false);
    };
    document.addEventListener('fullscreenchange', onFullScreenChange);
    // Only unwind a request made by this board, even if it finishes after navigation.
    const request = (async () => {
      if (document.fullscreenElement || !root.requestFullscreen) return false;
      try {
        await root.requestFullscreen();
        return true;
      } catch {
        return false;
      }
    })();
    return () => {
      document.removeEventListener('fullscreenchange', onFullScreenChange);
      dialog.close();
      void request.then((entered) => {
        if (entered && document.fullscreenElement === root)
          void document.exitFullscreen().catch(() => {});
      });
      button?.focus({ preventScroll: true });
    };
  }, [fullScreen, setExpanded, trigger]);

  return (
    <>
      {fullScreen ? (
        <dialog
          ref={overlay}
          className="pipeline-fullscreen"
          role="dialog"
          aria-modal="true"
          aria-label={project.name + ' Kanban board'}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!event.currentTarget.querySelector('[role="menu"]')) setExpanded(false);
          }}
          onClick={(event) => {
            if (
              !event.defaultPrevented &&
              event.button === 0 &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.altKey &&
              (event.target as Element).closest('a[href]:not([target])')
            )
              setExpanded(false);
          }}
        >
          <header className="ui-actions">
            <div className="pipeline-board-title">
              <span title={project.name}>{project.name}</span>
              <h2>Kanban board</h2>
            </div>
            <div className="pipeline-controls">{filters}</div>
            <ActionWithTip id="pipeline.exit_full_screen">
              <button
                type="button"
                className="button secondary"
                data-readonly-allow="1"
                onClick={() => setExpanded(false)}
              >
                <Minimize2 size={15} aria-hidden="true" />
                Exit full screen
              </button>
            </ActionWithTip>
          </header>
          {children}
        </dialog>
      ) : (
        children
      )}
    </>
  );
}

type MoveActions = { start: () => void; end: () => void; menu: () => void };
function cardKey(card: BoardCard) {
  return card.deal_id ? 'deal-' + card.deal_id : 'lead-' + card.id;
}

function ColumnCards({
  today,
  actions,
  projectId,
  column,
  onStage,
  loadMore,
}: {
  projectId: number;
  column: BoardColumn;
  today: string;
  actions: (card: BoardCard) => MoveActions | undefined;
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
      {!count && <p className="muted">No companies</p>}
      {cards.map((card, index) => (
        <CompanyCard
          key={cardKey(card)}
          projectId={projectId}
          lead={card}
          today={today}
          actions={actions(card)}
          linkRef={index === focusIndex ? firstNew : undefined}
        />
      ))}
      <TipButton
        tip="Show companies in this stage in the table."
        className="text-button pipeline-select-stage"
        type="button"
        onClick={() => onStage(stage)}
      >
        View {stageLabels[stage]} in table <ArrowRight size={14} />
      </TipButton>
      {error && <Alert>{error}</Alert>}
      {count > cards.length && (
        <ActionWithTip id="pipeline.load_more">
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
        </ActionWithTip>
      )}
    </>
  );
}

function CompanyCard({
  today,
  actions,
  projectId,
  lead,
  linkRef,
}: {
  projectId: number;
  lead: BoardCard;
  today: string;
  actions?: MoveActions;
  linkRef?: React.Ref<HTMLAnchorElement>;
}) {
  const href = leadLink(projectId, lead.id);
  const age = daysInStage(lead.entered_at);
  return (
    <article
      className="pipeline-card"
      draggable={!!actions}
      onDragStart={(e) => {
        if (!actions) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(lead.id));
        actions.start();
      }}
      onDragEnd={actions?.end}
    >
      <a draggable={false} ref={linkRef} className="pipeline-company-name" href={href}>
        {lead.name}
        {lead.deal_name && <> · {lead.deal_name}</>}
      </a>
      <Menu label={'Actions for ' + lead.name + (lead.deal_name ? ' · ' + lead.deal_name : '')}>
        <a href={href}>Open</a>
        {actions && (
          <TipButton tip="Choose a new stage for this company." onClick={actions.menu}>
            {lead.deal_id ? 'Move company…' : 'Move to…'}
          </TipButton>
        )}
      </Menu>
      <BoardDeal {...lead} today={today} />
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
