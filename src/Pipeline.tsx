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
import { api, discardSeenOnError, json } from './api';
import { forgetSeenScope, lastSeen, projectScope, rememberSeen, withoutChannels } from './lastSeen';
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
  RefreshLine,
  Skeleton,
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

interface BoardResponse {
  columns: BoardColumn[];
  today: string;
}

// A company changes stage as a unit, even when it has several open deals.
// With `leaves` it may no longer match the filters, so only the server says where it shows next.
function moveCompany(columns: BoardColumn[], id: number, from: Stage, to: Stage, leaves: boolean) {
  const entered_at = new Date().toISOString();
  const moved = columns
    .find((c) => c.stage === from)!
    .cards
    .filter((card) => card.id === id)
    .map((card) => ({ ...card, entered_at, stalled: false }));
  return columns.map((column) => {
    if (column.stage !== from && column.stage !== to) return column;
    const change = column.stage === from ? -1 : 1;
    if (leaves && change > 0) return { ...column, totals: [] };
    return {
      ...column,
      // Only a fresh board knows the forecast after a stage change.
      totals: [],
      count: column.count + change * moved.length,
      companies: (column.companies ?? column.count) + change,
      cards:
        change < 0
          ? column.cards.filter((card) => card.id !== id)
          : [...moved, ...column.cards],
    };
  });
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
  const [facets, setFacets] = useState<LeadFacetOptions | null>(null);
  const [selectedStage, setSelectedStage] = useState<Stage | null>(null);
  const [version, reload] = useState(0);
  const refresh = parentRefresh + version;
  const { readOnly, viewAs } = useViewAs();
  const viewer = projectScope(project, 'pipeline') + `${user.id}:${viewAs?.id ?? ''}`;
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
    if (readOnly || project.archived_at || boardLocked || controller.current?.signal.aborted) return;
    const current = shownColumns
      ?.find((c) => c.stage === move.from)
      ?.cards.find((card) => cardKey(card) === cardKey(move.card));
    if (
      !shownColumns ||
      !current?.move ||
      !visibleStages.includes(to) ||
      !boardMoves(current.move, move.from, user.role).includes(to)
    ) {
      setPending(undefined);
      return;
    }
    if (!confirmed && (isBackwardMove(move.from, to) || to === 'NOT_A_FIT')) {
      setReason('');
      setPending({ move, to });
      return;
    }
    if (to === 'NOT_A_FIT' && !reason.trim()) return;
    setPending(undefined);
    // Invalidate in-flight column pages before applying the local move.
    controller.current?.abort();
    setMoving(true);
    const leaves = !!(filters.inactive.length || filters.lead_status.length || filters.focus);
    setColumns(moveCompany(shownColumns, move.card.id, move.from, to, leaves));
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
      // Kept boards and tables still show it in the old stage.
      forgetSeenScope(viewer + ':');
    } catch (e) {
      setColumns(shownColumns);
      setMoveError((e as Error).message);
    } finally {
      setMoving(false);
      reload((n) => n + 1);
    }
  };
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
  const boardKey = viewer + ':' + boardUrl;
  const keptBoard = lastSeen<BoardResponse>(boardKey);
  const [columns, setColumns] = useState<BoardColumn[] | null>(null);
  const [today, setToday] = useState('');
  const [loadedBoardKey, setLoadedBoardKey] = useState(boardKey);
  const shownColumns = (loadedBoardKey === boardKey ? columns : null) ?? keptBoard?.columns;
  const [retryBoard, setRetryBoard] = useState(0);
  const boardRequest = useMemo(
    () => ({ boardKey, refresh, retryBoard, moving }),
    [boardKey, refresh, retryBoard, moving],
  );
  const [boardResult, setBoardResult] = useState<{ request: typeof boardRequest; error?: string }>();
  const boardError = boardResult?.request === boardRequest ? boardResult.error : undefined;
  const boardLoading = boardResult?.request !== boardRequest && !moving;
  const boardLocked = moving || boardLoading || !!boardError;
  const controller = useRef<AbortController | null>(null);
  const latestBoard = useRef(boardRequest);
  latestBoard.current = boardRequest;
  function discardBoard(error: unknown) {
    if (!discardSeenOnError(viewer + ':', error)) return;
    // An older answer still on its way must not bring the board back.
    controller.current?.abort();
    setBoardResult({ request: latestBoard.current, error: (error as Error).message });
    setColumns(null);
    setTableResult(undefined);
    setPending(undefined);
    setMenu(null);
    setDrag(null);
  }
  useEffect(() => {
    if (moving) return;
    const request = new AbortController();
    controller.current = request;
    api<BoardResponse>(boardUrl, { signal: request.signal })
      .then((result) => {
        if (request.signal.aborted) return;
        rememberSeen(boardKey, result);
        setToday(result.today);
        setColumns(result.columns);
        setLoadedBoardKey(boardKey);
        setBoardResult({ request: boardRequest });
        setSelectedStage((current) =>
          result.columns.some((c) => c.stage === current) ? current : null,
        );
      })
      .catch((err) => {
        if (request.signal.aborted) return;
        discardBoard(err);
        setBoardResult({ request: boardRequest, error: err.message });
      });
    return () => request.abort();
  }, [boardRequest, boardKey, boardUrl, moving]);

  const visibleStages = useMemo(
    () => PIPELINE_STAGES.filter((stage) => shownColumns?.some((c) => c.stage === stage)),
    [shownColumns],
  );
  const allStages = visibleStages.length === stages.length ? [] : visibleStages;
  async function loadMore(column: BoardColumn) {
    if (boardLocked) return;
    const signal = controller.current!.signal;
    const url = boardUrl + '&stage=' + column.stage + '&offset=' + column.cards.length;
    const result = await api<{ columns: BoardColumn[] }>(url, { signal }).catch((error) => {
      if (!signal.aborted) discardBoard(error);
      throw error;
    });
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
  const tableUrl = `/projects/${project.id}/leads?${params.toString()}`;
  const tableKey = boardKey + '|' + tableUrl;
  const [retryTable, setRetryTable] = useState(0);
  const tableEnabled = mode === 'table' && !!shownColumns && !moving;
  const tableRequest = useMemo(
    () => ({ tableKey, refresh, retryTable, tableEnabled }),
    [tableKey, refresh, retryTable, tableEnabled],
  );
  const [tableResult, setTableResult] = useState<{
    request: typeof tableRequest;
    data?: LeadsListResponse;
    error?: string;
  }>();
  const tableLoadError = tableResult?.request === tableRequest ? tableResult.error : undefined;
  const loadingLeads = tableEnabled && tableResult?.request !== tableRequest;
  const table = tableResult?.request === tableRequest && tableResult.data
    ? tableResult.data
    : lastSeen<LeadsListResponse>(tableKey);
  const shownLeads = table?.leads ?? [];
  const shownTotal = table?.total ?? 0;

  useEffect(() => {
    if (!tableEnabled) return;
    let cancelled = false;
    api<LeadsListResponse>(tableUrl)
      .then((res) => {
        if (cancelled) return;
        if (res.page === page)
          rememberSeen(tableKey, { ...res, leads: res.leads.map(withoutChannels) });
        setTableResult({ request: tableRequest, data: res });
        setPage(res.page);
      })
      .catch((err) => {
        if (cancelled) return;
        // A refusal covers the whole project, so the board goes too.
        discardBoard(err);
        setTableResult({ request: tableRequest, error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [tableRequest, tableEnabled, tableKey, tableUrl, page]);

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
                disabled={boardLocked}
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
                disabled={boardLocked || (pending.to === 'NOT_A_FIT' && !reason.trim())}
              >
                Move company
              </button>
            </ActionWithTip>
          </form>
        </Modal>
      )}
      {mode === 'table' && boardAlerts}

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
                      setRetryBoard((n) => n + 1);
                    }}
                  />
                )}
                <RefreshLine active={!!shownColumns && boardLoading} />
                {!shownColumns ? (
                  !boardError && <Skeleton shape="cards" text="Loading stages…" />
                ) : !(boardError && visibleStages.length === 0) ? (
                  <Kanban
                    columns={visibleStages.map((stage) => {
                      const column = shownColumns.find((c) => c.stage === stage)!;
                      return {
                        id: stage,
                        label: stageLabels[stage],
                        count: column.count,
                        canDrop: !boardLocked && drag?.allowed.includes(stage),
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
                            today={loadedBoardKey === boardKey && columns ? today : keptBoard?.today ?? ''}
                            locked={boardLocked}
                            actions={(card) => {
                              const allowed =
                                card.move && !readOnly && !project.archived_at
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
                      setRetryBoard((n) => n + 1);
                    }}
                  />
                )}
                <RefreshLine active={!!shownColumns && boardLoading} />
                {!shownColumns ? (
                  !boardError && <Skeleton text="Loading stages…" />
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
                          {table && !(tableLoadError && shownLeads.length === 0) && (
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
                            setRetryTable((n) => n + 1);
                          }}
                        />
                      )}
                      <RefreshLine active={!!table && loadingLeads && !boardLoading} />
                      {!table && !tableLoadError ? (
                        <div className="pipeline-list-state">
                          <Skeleton text="Loading companies…" />
                        </div>
                      ) : tableLoadError && shownLeads.length === 0 ? (
                        <ListLoadError
                          what="companies"
                          error={tableLoadError}
                          onRetry={() => {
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
                            pages={table?.pages ?? 1}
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
  locked,
  today,
  actions,
  projectId,
  column,
  onStage,
  loadMore,
}: {
  projectId: number;
  column: BoardColumn;
  locked: boolean;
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
          locked={locked}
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
            disabled={locked}
            aria-disabled={loading || locked}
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
  locked,
  today,
  actions,
  projectId,
  lead,
  linkRef,
}: {
  projectId: number;
  locked: boolean;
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
      draggable={!!actions && !locked}
      onDragStart={(e) => {
        if (!actions || locked) {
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
          <TipButton tip="Choose a new stage for this company." disabled={locked} onClick={actions.menu}>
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
