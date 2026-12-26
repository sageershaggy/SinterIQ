import { isLeadLocked } from './GateLock';
import { ContactSearchStatus } from './CompanyContact';
import { TipButton } from './ui/InfoTip';
import { RecordLayout, RefreshLine, Skeleton } from './ui';
import { lastSeen, projectScope, rememberSeen, withoutChannels } from './lastSeen';
import { RecordActivity, RecordTasks, useRecordActivity } from './RecordActivity';
import { DealCard } from './DealFields';
import { CompanyAudit } from './Audits';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Building2,
  BookOpen,
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Plus,
  ScanLine,
  Search,
  Sparkles,
  Zap,
  Trash2,
  Mail,
  UserPlus,
} from 'lucide-react';
import { nextStepBands } from '../shared/types';
import type {
  Project,
  Lead,
  Run,
  User,
  ResearchOutcome,
  LeadStatusFilter,
} from '../shared/types';
import { api, ApiError, discardSeenOnError, json, label } from './api';
import {
  ActionWithTip,
  Alert,
  CameToUsRowMeta,
  Badge,
  ContactedAgainBadge,
  DataTable,
  EmptyState,
  ExternalLink,
  ListLoadError,
  ListViewPicker,
  Menu,
  MenuItem,
  Modal,
  PageHeader,
  PageHelp,
  Spinner,
} from './ui';
import type { WorkingHours } from '../shared/sales';
import { ContactLockedInfo } from './CompanyFacts';
import { PreviousResearch } from './PreviousResearch';
import { ArchiveTools, ArchivedNotice, LeadArchiveButton } from './ArchiveControls';
import { QualificationJob } from './QualificationJob';
import { ProjectScorecard } from './Scorecard';
import { analysisChanged } from './analysisActivity';
import { SelectedQualification } from './QualificationConfirm';
import { EnrollmentPicker } from './Funnels';
import { missingDetails } from './CompanyOverview';
import './CompanyDna.css';
import './CompanyProfile.css';
import { LeadHeader, fitBandsText } from './LeadInsight';
import { leadLink, type LeadSection, type LeadTab } from './navigation';
import { DecisionInsights } from './GuidedDecision';
import { BrandChip, BrandChoice } from './BrandPanel';
import { LaneChannelChips } from './LaneChannelChips';
import './Leads.css';
import type { Brand } from '../shared/brands';
import {
  flowActionHref,
  flowGuide,
  flowInputFromLead,
  type FlowAction,
} from '../shared/flow';
import { CompanyTabBar } from './CompanyTabsView';
import { CompanyContactInputs, shownDetails } from './CompanyContact';
import { CompanyProfile } from './CompanyProfile';
import { CompanyOutreach } from './CompanyOutreach';
import { CompanyQualification } from './CompanyQualification';
import { CompanyActivity } from './CompanyActivity';
import { useViewAs } from './ViewAs';
import { BriefButton } from './assistant/CompanyBrief';
import {
  CompanyScore,
  FitQualification,
  LeadCounts,
  LeadFilterBar,
  LeadFilterChips,
  LeadFiltersButton,
  Pager,
  ServiceFitCell,
  SortHeader,
  countView,
} from './LeadFilters';
import { useLeadFacetOptions } from './companyFilterLabels';
import { AssignForCalling } from './LeadAssign';
import { AssignDialog } from './AssignDialog';
import {
  canGiveToSales,
  GiveToSalesDialog,
  type HandoffOrigin,
} from './GiveToSales';
import { stageLabel, type Stage } from '../shared/stages';
import { ImportModal } from './LeadImport';
import { InquiryDialog } from './InquiryDialog';
import { LeadDiscovery } from './LeadDiscovery';
import { BulkEmailDrafts } from './BulkEmailDrafts';
import {
  leadSorts,
  ASSIGNED_TO_ME,
  UNASSIGNED,
  emptyFacets,
  facetParams,
  parseFacetParams,
  activeFacetCount,
  type LeadFacets,
  type LeadSummary,
} from '../shared/lead-filters';

export { NextStepBadge } from './CompanyQualification';

import { SavedViews, StageAge, viewFilters, viewFacets } from './SavedViews';
import { viewColumns } from '../shared/saved-views';
export function listFiltersFromQuery(query: string, queue: boolean) {
  if (!query) return null;
  const facets = parseFacetParams(query);
  const params = new URLSearchParams(query);
  const status = params.get('status');
  const search = params.get('search');
  if (!activeFacetCount(facets) && facets.sort === emptyFacets.sort && !status && search === null)
    return null;
  return {
    facets,
    search: search ?? '',
    status: status === 'REVIEW_QUEUE' || status === 'RESEARCH_QUEUE' || status === 'ALL'
      ? status
      : queue ? 'REVIEW_QUEUE' : 'ALL',
  } as const;
}

export function defaultListFilters(queue: boolean, role: User['role']) {
  return {
    search: '',
    status: queue ? 'REVIEW_QUEUE' : 'ALL',
    facets: { ...emptyFacets, assignee: role === 'researcher' ? [ASSIGNED_TO_ME] : [] },
  } as const;
}

export function companyNextStep(lead: Lead, brands: readonly Brand[], user: User) {
  const input = flowInputFromLead(lead, brands);
  // List rows omit the delivery history. Do not infer that an email has been sent.
  if (lead.is_first_email === undefined) input.first_email_ready = undefined;
  if (input.stage === 'QUALIFIED' && input.assigned_to == null) return 'Assign an owner';
  const next = flowGuide(input, user);
  return next.action?.label ?? next.chip ?? next.text;
}

function ContactReason({ lead }: { lead: Lead }) {
  const result = lead.runs?.find((run) => run.id === lead.latest_run_id)?.result;
  const reason = result?.opportunity?.summary || result?.outreach?.why_qualified;
  if (!reason || lead.stale) return null;
  return (
    <section className="contact-reason">
      <h3>Why contact them now</h3>
      <p>{reason}</p>
    </section>
  );
}

type CompanyPage = { leads: Lead[]; total: number; page: number; pages: number; summary: LeadSummary };

export default function Leads({
  project,
  user,
  refresh,
  queue,
  onChange,
  onTraining,
  notify,
  detailId,
  detailTab,
  detailSection,
  initialQuery = '',
  listRequest = null,
}: {
  project: Project;
  user: User;
  queue: boolean;
  refresh: number;
  onChange: () => void;
  onTraining: () => void;
  notify: (text: string) => void;
  detailId: number | null;
  detailTab: LeadTab;
  detailSection?: LeadSection;
  initialQuery?: string;
  listRequest?: { query: string } | null;
}) {
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const base = '/projects/' + project.id;
  const isAdmin = user.role === 'admin';
  const isSales = user.role === 'sales';
  const [leads, setLeads] = useState<Lead[]>([]),
    [loadedListScope, setLoadedListScope] = useState<string | null>(null),
    [brands, setBrands] = useState<Brand[]>([]),
    [workingHours, setWorkingHours] = useState<WorkingHours | undefined>(undefined),
    [total, setTotal] = useState(0),
    [page, setPage] = useState(1);
  useEffect(() => {
    let cancelled = false;
    api<Brand[]>(isAdmin ? '/brands?archived=1' : '/brands')
      .then((data) => {
        if (!cancelled) setBrands(data);
      })
      .catch(() => {});
    api<WorkingHours>('/settings/working-hours')
      .then((hours) => {
        if (!cancelled) setWorkingHours(hours);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);
  // The page's view: the Review queue, or every lead (the count tiles and the queue's "Show").
  // Everything else the old status dropdown offered is a facet in the filter bar now.
  const filters = useMemo(() => listFiltersFromQuery(initialQuery, queue), [initialQuery, queue]);
  const defaults = useMemo(() => defaultListFilters(queue, user.role), [queue, user.role]);
  const defaultStatus = defaults.status;
  const [search, setSearch] = useState(filters?.search ?? ''),
    [query, setQuery] = useState(filters?.search ?? ''),
    [status, setStatus] = useState(filters?.status ?? defaultStatus);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [retryList, setRetryList] = useState(0);
  const scorecardOpen = new URLSearchParams(initialQuery).get('scorecard') === 'open';
  const summaryRef = useRef<HTMLDetailsElement>(null);
  const positionedSummary = useRef(false);
  useEffect(() => {
    if (!scorecardOpen || detailId || queue) {
      positionedSummary.current = false;
      return;
    }
    if (loading || positionedSummary.current) return;
    const target = summaryRef.current;
    if (!target) return;
    positionedSummary.current = true;
    target.open = true;
    target.querySelector('summary')?.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start' });
  }, [scorecardOpen, detailId, queue, loading]);
  // The filter bar's facets and sort, and what the server says about the whole project.
  const [facets, setFacets] = useState<LeadFacets>(filters?.facets ?? defaults.facets),
    [pages, setPages] = useState(1),
    [summary, setSummary] = useState<LeadSummary | null>(null);
  // An explicit list click can repeat the same hash. Closing a detail still keeps manual filters.
  const lastRequest = useRef(listRequest);
  useEffect(() => {
    const next = listRequest && listRequest !== lastRequest.current
      ? listFiltersFromQuery(listRequest.query, queue) ?? defaults
      : filters;
    lastRequest.current = listRequest;
    if (next) {
      setSearch(next.search);
      setQuery(next.search);
      setStatus(next.status);
      setFacets(next.facets);
      setPage(1);
    }
  }, [filters, listRequest, queue, defaults]);
  const facetOptions = useLeadFacetOptions(base, refresh);
  const [filtersOpen, setFiltersOpen] = useState(false),
    filterBarId = useId();
  const filtered = Boolean(query) || status !== 'ALL' || activeFacetCount(facets) > 0;
  const changeFacets = (next: LeadFacets) => {
    setFacets(next);
    setPage(1);
  };
  const [shown, setShown] = useState(viewColumns.companies);
  const ownerTab =
    facets.assignee.length === 0
      ? 'all'
      : facets.assignee.length === 1 &&
          (facets.assignee[0] === ASSIGNED_TO_ME ||
            (viewAs && facets.assignee[0] === String(viewAs.id)))
        ? 'mine'
        : facets.assignee.length === 1 && facets.assignee[0] === UNASSIGNED
          ? 'unassigned'
          : null;
  const setOwnerTab = (next: 'all' | 'mine' | 'unassigned') =>
    changeFacets({
      ...facets,
      assignee: next === 'all' ? [] : next === 'mine' ? [ASSIGNED_TO_ME] : [UNASSIGNED],
    });
  const serverFacets: LeadFacets = viewAs
    ? {
        ...facets,
        assignee: facets.assignee.map((v) => (v === ASSIGNED_TO_ME ? String(viewAs.id) : v)),
        creator: facets.creator.map((v) => (v === ASSIGNED_TO_ME ? String(viewAs.id) : v)),
      }
    : facets;
  /** A count tile shows the whole project, or one qualification state of it. */
  const showCount = (state: LeadFacets['qualification'][number] | null) => {
    setSearch('');
    setQuery('');
    setStatus('ALL');
    changeFacets({ ...emptyFacets, sort: facets.sort, qualification: state ? [state] : [] });
  };
  const clearAll = () => {
    setSearch('');
    setQuery('');
    setStatus(defaultStatus);
    changeFacets(emptyFacets);
  };
  const [rawSelected, setSelected] = useState<number[]>([]),
    [create, setCreate] = useState(false),
    [inquiring, setInquiring] = useState(false),
    [importing, setImporting] = useState(false),
    [discovering, setDiscovering] = useState(false);
  useEffect(() => {
    if (!isAdmin || readOnly) return;
    const action = new URLSearchParams(initialQuery).get('setup');
    if (action === 'add') setCreate(true);
    if (action === 'import') setImporting(true);
    if (action === 'discover') setDiscovering(true);
  }, [initialQuery, isAdmin, readOnly]);
  const [busy, setBusy] = useState(''),
    mounted = useRef(true);
  const detail = detailId;
  const setDetail = (id: number | null, tab: LeadTab = 'profile', section?: LeadSection) => {
    window.location.hash = id
      ? leadLink(project.id, id, tab, queue, section)
      : `#projects/${project.id}/${queue ? 'review' : 'leads'}`;
  };
  const [moving, setMoving] = useState<'' | 'QUALIFIED' | 'DISQUALIFIED' | 'QUALIFY_MANY'>(''),
    [confirmDelete, setConfirmDelete] = useState<{ ids: number[]; names: string[] } | null>(null),
    [deleteError, setDeleteError] = useState(''),
    [assigning, setAssigning] = useState<number[] | null>(null),
    [givingLead, setGivingLead] = useState<Lead | null>(null),
    [enrolling, setEnrolling] = useState(false),
    [enrollingIds, setEnrollingIds] = useState<number[]>([]),
    [batchDrafting, setBatchDrafting] = useState(false),
    [batchDraftIds, setBatchDraftIds] = useState<number[]>([]),
    [matchingApollo, setMatchingApollo] = useState(false);
  const ready = project.active_version && project.revision === project.trained_revision;
  const reload = onChange;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);
  const buildLeadsQuery = (targetPage: number) => {
    const params = new URLSearchParams({
      search: query,
      status,
      page: String(targetPage),
      page_size: '30',
    });
    for (const [key, value] of facetParams(serverFacets)) params.append(key, value);
    return params.toString();
  };
  const viewer = projectScope(project, 'leads') + `${user.id}:${user.role}:${viewAs?.id ?? 'self'}`;
  const listUrl = base + '/leads?' + buildLeadsQuery(page);
  const listScope = viewer + ':' + listUrl;
  const kept = lastSeen<CompanyPage>(listScope);
  const live = loadedListScope === listScope || (loadedListScope === null && !loading && leads.length > 0);
  const sameListScope = live || !!kept;
  const rowsLocked = !live || loading || !!loadError;
  const actionsDisabled = readOnly || rowsLocked || !!busy;
  // These rows carry changes just made here. The kept copy would briefly undo them.
  const shownLeads = !live ? kept?.leads ?? [] : loading || loadError ? leads.map(withoutChannels) : leads;
  const shownTotal = live ? total : kept?.total ?? 0;
  const shownPages = live ? pages : kept?.pages ?? 1;
  const shownIdSet = useMemo(() => new Set(shownLeads.map((lead) => lead.id)), [shownLeads]);
  const selected = useMemo(
    () => rawSelected.filter((id) => shownIdSet.has(id)),
    [rawSelected, shownIdSet],
  );
  const visibleSelected = selected;
  const selectionScope = `${listScope}|${search}`;
  const prevSelectionScope = useRef(selectionScope);

  useEffect(() => {
    if (prevSelectionScope.current !== selectionScope) {
      prevSelectionScope.current = selectionScope;
      setSelected([]);
      setError('');
    }
  }, [selectionScope]);

  useEffect(() => {
    setEnrolling(false);
    setEnrollingIds([]);
    setBatchDrafting(false);
    setBatchDraftIds([]);
  }, [project.id]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setLoadedListScope((previous) => previous === listScope ? previous : '');
    api<CompanyPage>(listUrl)
      .then((data) => {
        if (!cancelled) {
          const answeredScope = viewer + ':' + base + '/leads?' + buildLeadsQuery(data.page);
          rememberSeen(answeredScope, { ...data, leads: data.leads.map(withoutChannels) });
          setLeads(data.leads);
          // Rows ticked while the old list was still showing may not be in the new one.
          const shownIds = new Set(data.leads.map((lead) => lead.id));
          setSelected((ids) => ids.filter((id) => shownIds.has(id)));
          setTotal(data.total);
          setPages(data.pages);
          setSummary(data.summary);
          // The server answers a page past the end with the last page.
          if (data.page !== page) setPage(data.page);
          setLoadedListScope(answeredScope);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (cancelled) return;
        if (discardSeenOnError(viewer + ':', e)) {
          setLoadedListScope('');
          setLeads([]);
          setSummary(null);
        }
        setLoadError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.active_version, project.revision, refresh, page, query, status, facets, viewAs?.id, retryList, listScope]);
  async function qualifyOne(lead: Lead) {
    setBusy('lead-' + lead.id);
    setError('');
    try {
      await api(base + '/leads/' + lead.id + '/qualify', { method: 'POST', body: json({}) });
      if (!mounted.current) return;
      reload();
      notify(lead.name + ' researched. Open it to see the evidence.');
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  function askToDelete(ids: number[], name?: string) {
    if (isSales || readOnly || busy || !ids.length) return;
    setDeleteError('');
    const names = name ? [name] : shownLeads.filter((company) => ids.includes(company.id)).map((company) => company.name);
    if (names.length === ids.length) setConfirmDelete({ ids, names });
  }
  useEffect(() => {
    setConfirmDelete(null);
  }, [detail, project.id, readOnly]);

  async function deleteLeads(ids: number[]) {
    if (isSales || readOnly || busy) return;
    setDeleteError('');
    setBusy('Deleting…');
    setError('');
    try {
      const { deleted } = ids.length === 1
        ? await api<{ deleted: number }>(base + '/leads/' + ids[0], { method: 'DELETE' })
        : await api<{ deleted: number }>(base + '/leads/delete', { method: 'POST', body: json({ ids }) });
      if (!mounted.current) return;
      setSelected([]);
      setConfirmDelete(null);
      if (detail && ids.includes(detail)) setDetail(null);
      reload();
      notify(deleted === 1 ? 'Company deleted.' : deleted + ' companies deleted.');
    } catch (e) {
      if (mounted.current) setDeleteError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  /**
   * Moves the selected leads to a decision a person made. Status only: the server writes no run
   * and moves no revision, so nothing goes stale and nothing is re-qualified. Leads already on
   * that decision are not counted, which is why the server's own number is the one reported.
   */
  async function move(decision: 'QUALIFIED' | 'DISQUALIFIED') {
    const ids = visibleSelected;
    if (!ids.length) return;
    setMoving(decision);
    setError('');
    try {
      const { moved, skipped } = await api<{ moved: number; skipped: number }>(base + '/leads/decision', {
        method: 'POST',
        body: json({ ids, decision }),
      });
      if (!mounted.current) return;
      setSelected([]);
      reload();
      const said = decision === 'QUALIFIED' ? 'Qualified' : 'Not a fit';
      notify(
        moved
          ? moved + (moved === 1 ? ' company' : ' companies') + ' moved to ' + said + (skipped ? '. Skipped '+skipped+' — review mismatches individually.' : '.')
          : 'No changes. Open a company to explain an override or check eligibility.',
      );
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setMoving('');
    }
  }
  async function qualifyMany() {
    const ids = visibleSelected;
    if (!ids.length) return;
    setMoving('QUALIFY_MANY');
    setError('');
    try {
      const { qualified } = await api<{ qualified: number; skipped: number }>(
        base + '/leads/qualify-many',
        {
          method: 'POST',
          body: json({ ids }),
        },
      );
      if (!mounted.current) return;
      setSelected([]);
      reload();
      notify('Qualified ' + qualified + ' of ' + ids.length);
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setMoving('');
    }
  }
  async function takeLeads(rawIds: number[], singleName?: string) {
    if (actionsDisabled) return;
    const ids = singleName ? rawIds : rawIds.filter((id) => shownIdSet.has(id));
    if (!ids.length) return;
    // Only the row's direct Take action previews ownership. Bulk selections wait for the server.
    const previous = singleName && ids.length === 1 ? leads.find((row) => row.id === ids[0]) : undefined;
    const preview = previous && { ...previous, assigned_to: user.id, assigned_to_name: user.name };
    if (preview) setLeads((rows) => rows.map((row) => row === previous ? preview : row));
    setBusy('Taking…');
    setError('');
    try {
      if (ids.length === 1)
        await api(base + '/leads/' + ids[0] + '/assignment', {
          method: 'PUT',
          body: json({ account_id: user.id }),
        });
      else
        await api(base + '/leads/assign', {
          method: 'POST',
          body: json({ ids, account_id: user.id }),
        });
      if (!mounted.current) return;
      setSelected([]);
      reload();
      const name =
        singleName ||
        (ids.length === 1 ? leads.find((item) => item.id === ids[0])?.name : undefined);
      notify(
        ids.length === 1 && name
          ? 'You have ' + name + ' now. Next: check it.'
          : ids.length === 1
            ? 'Company assigned to you. Next: check it.'
            : ids.length + ' companies assigned to you.',
      );
    } catch (e) {
      if (!mounted.current) return;
      // A newer list response may already have replaced the preview.
      if (previous) setLeads((rows) => rows.map((row) => row === preview ? previous : row));
      setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  const [qualifyingIds, setQualifyingIds] = useState<number[] | null>(null);
  /** Fast decisions (Jev) for the selection: ten leads per request, about a second each. */
  async function bulkQuickDecide() {
    setError('');
    const ids = [...visibleSelected];
    if (!ids.length) return;
    const tally = { LIKELY_QUALIFIED: 0, UNSURE: 0, LIKELY_NOT: 0 };
    const failures: string[] = [];
    try {
      for (let start = 0; start < ids.length; start += 10) {
        if (!mounted.current) return;
        setBusy('Fast decision ' + Math.min(start + 10, ids.length) + ' of ' + ids.length + '…');
        const { results } = await api<{
          results: Array<{ lead_id: number; decision?: { verdict: keyof typeof tally }; error?: string }>;
        }>(base + '/quick-decisions', {
          method: 'POST',
          body: json({ lead_ids: ids.slice(start, start + 10) }),
        });
        for (const item of results) {
          if (item.decision) tally[item.decision.verdict]++;
          else
            failures.push(
              (leads.find((l) => l.id === item.lead_id)?.name || item.lead_id) + ': ' + item.error,
            );
        }
      }
      notify(
        'Fast decision on ' +
          (ids.length - failures.length) +
          (ids.length - failures.length === 1 ? ' company' : ' companies') +
          ': ' +
          tally.LIKELY_QUALIFIED +
          ' likely qualified, ' +
          tally.UNSURE +
          ' unsure, ' +
          tally.LIKELY_NOT +
          ' likely not a fit. Filter by "Fast decision" to work through them.',
      );
      if (failures.length) setError(failures.slice(0, 5).join(' · '));
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) {
        setBusy('');
        reload();
      }
    }
  }
  const counts = (
    <LeadCounts
      summary={live ? summary : kept?.summary ?? null}
      active={countView(facets, !query && status === 'ALL')}
      onPick={showCount}
      trainingVersion={!isSales && ready ? project.active_version : null}
      hideTraining={isSales}
    />
  );
  return (
    <>
      <div hidden={Boolean(detail)}>
        <PageHeader
          icon={<Building2 size={21} />}
          object={queue ? 'For reviewing only' : 'Companies'}
          helpId={queue ? 'review' : 'leads'}
          helpRole={user.role}
          title={queue ? 'Review queue.' : 'Companies'}
          meta={
            queue ? (
              'This queue is only for reviewing: open a company, check its findings and its email, and record your decision. Nothing here sends email or changes a company by itself.'
            ) : loadError && !shownLeads.length ? undefined : (
              <>
                {sameListScope && (
                  <>
                    {shownTotal.toLocaleString()} {shownTotal === 1 ? 'company' : 'companies'} ·{' '}
                  </>
                )}
                Sorted by {leadSorts.find((s) => s.value === facets.sort)?.label}
              </>
            )
          }
          actions={
            <>
              <Menu
                tip="companies.add_menu"
                label="Add companies"
                trigger={
                  <>
                    <Plus size={16} />
                    Add companies
                  </>
                }
                primary
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
              >
                {!isSales && (
                  <MenuItem tip="companies.add_upload">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setImporting(true);
                      }}
                    >
                      <strong>Upload a database</strong>
                      <small>A list with email and phone</small>
                    </button>
                  </MenuItem>
                )}
                <MenuItem tip="companies.add_inquiry">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setInquiring(true);
                    }}
                  >
                    <strong>Add an inquiry</strong>
                    <small>Phone call, email or by hand</small>
                  </button>
                </MenuItem>
                <MenuItem tip="companies.add_one">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setCreate(true);
                    }}
                  >
                    <strong>Add one company</strong>
                    <small>Enter a single company record</small>
                  </button>
                </MenuItem>
                {!queue && !isSales && (
                  <>
                    <div className="export-divider" />
                    <MenuItem tip="companies.add_discover">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setDiscovering(true);
                        }}
                      >
                        <strong>Find online</strong>
                        <small>Find buyers by service and location</small>
                      </button>
                    </MenuItem>
                  </>
                )}
              </Menu>

            </>
          }
        />
        {error && <Alert>{error}</Alert>}
        {!isSales && (
          <QualificationJob
            project={project}
            refresh={refresh}
            notify={notify}
            onShowResults={reload}
          />
        )}
        <section className="panel leads-panel">
          {queue && <ListViewPicker value={ownerTab} onChange={setOwnerTab} />}
          <div className="table-toolbar">
            <div className="search-input">
              <Search size={17} />
              <input
                aria-label="Search companies"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search company, industry or country…"
              />
            </div>
            {!queue && (
              <SavedViews
                project={project}
                user={user}
                page="companies"
                builtin={ownerTab}
                current={{
                  filters: { ...viewFilters(facets), search, status },
                  columns: shown,
                  sort: facets.sort,
                }}
                onApply={(v) => {
                  const f = listFiltersFromQuery(
                    new URLSearchParams({
                      search: String(v.filters.search || ''),
                      status: String(v.filters.status || 'ALL'),
                    }).toString(),
                    false,
                  )!;
                  setSearch(f.search);
                  setQuery(f.search);
                  setStatus(f.status);
                  changeFacets(viewFacets(v));
                  setShown(v.columns);
                }}
                onColumns={setShown}
                onBuiltin={(v) => {
                  clearAll();
                  changeFacets({
                    ...emptyFacets,
                    assignee: v === 'mine' ? ['me'] : v === 'unassigned' ? ['none'] : [],
                  });
                }}
              />
            )}
            <LeadFiltersButton
              open={filtersOpen}
              count={activeFacetCount(facets) + (status !== defaultStatus ? 1 : 0)}
              controls={filterBarId}
              onToggle={() => {
                setFiltersOpen((open) => !open);
              }}
            />
          </div>
          {filtersOpen && (
            <LeadFilterBar
              id={filterBarId}
              facets={facets}
              options={facetOptions}
              view={queue ? status : undefined}
              views={queue ? queueViews : undefined}
              onApply={(next, view) => {
                if (view === 'ALL' || view === 'REVIEW_QUEUE' || view==='RESEARCH_QUEUE') setStatus(view);
                changeFacets(next);
              }}
              onClose={() => setFiltersOpen(false)}
            />
          )}
          <LeadFilterChips
            facets={facets}
            options={facetOptions}
            onChange={changeFacets}
            onClearAll={clearAll}
            extra={[
              ...(query
                ? [
                    {
                      key: 'search',
                      label: 'Search: “' + query + '”',
                      onRemove: () => setSearch(''),
                    },
                  ]
                : []),
              ...(status !== defaultStatus
                ? [
                    {
                      key: 'status',
                      label:
                        'View: ' +
                        (statusFilters(queue).find((o) => o.value === status)?.label || status),
                      onRemove: () => {
                        setStatus(defaultStatus);
                        setPage(1);
                      },
                    },
                  ]
                : []),
            ]}
          />
          {!isSales && visibleSelected.length > 0 && (
            <div className="selection-bar">
              <span>
                {visibleSelected.length} selected
                <small className="table-subtext"> · select up to 20</small>
              </span>
              <ActionWithTip id="companies.delete">
                <button
                  className="button danger"
                  disabled={actionsDisabled}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => askToDelete(visibleSelected)}
                >
                  <Trash2 size={15} />
                  Delete selected
                </button>
              </ActionWithTip>
              <TipButton tip="Deselect the companies you picked." className="text-button" disabled={!!busy} onClick={() => setSelected([])}>
                Clear selection
              </TipButton>
              <ActionWithTip id="companies.bulk_qualify">
                <button
                  className="button primary"
                  disabled={actionsDisabled}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={ready ? () => setQualifyingIds([...selected]) : onTraining}
                >
                  {busy ? (
                    <Spinner text={busy} />
                  ) : (
                    <>
                      <Sparkles size={15} />
                      {ready ? 'Run AI qualification' : 'Set up qualification'}
                    </>
                  )}
                </button>
              </ActionWithTip>
              <ActionWithTip id="companies.quick_screen">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || !ready}
                  title={
                    readOnly
                      ? readOnlyTip
                      : ready
                        ? 'Jev judges each selected company against every rule in about a second; it does not change the qualification'
                        : 'Publish the project training first'
                  }
                  onClick={() => void bulkQuickDecide()}
                >
                  <Zap size={15} />
                  Fast decision (Jev)
                </button>
              </ActionWithTip>
              {isAdmin ? (
                <ActionWithTip id="companies.bulk_assign">
                  <button
                    className="button secondary"
                    disabled={actionsDisabled}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => visibleSelected.length && setAssigning([...visibleSelected])}
                  >
                    <UserPlus size={15} />
                    Assign
                  </button>
                </ActionWithTip>
              ) : (
                <ActionWithTip id="companies.take_ownership">
                  <button
                    className="button secondary"
                    disabled={actionsDisabled}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => void takeLeads(visibleSelected)}
                  >
                    <UserPlus size={15} />
                    Take selected
                  </button>
                </ActionWithTip>
              )}
              <ActionWithTip id="companies.match_contacts">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || matchingApollo}
                  title={
                    readOnly
                      ? readOnlyTip
                      : 'Cross-match selected companies against your workspace Local Apollo Contact Database ($0 API cost)'
                  }
                  onClick={async () => {
                    const ids = [...visibleSelected];
                    if (!ids.length) return;
                    setMatchingApollo(true);
                    setError('');
                    try {
                      const res = await api<{
                        leads_checked: number;
                        leads_enriched: number;
                        contacts_added: number;
                        leads_erased?: number;
                      }>(base + '/leads/match-apollo', {
                        method: 'POST',
                        body: json({ lead_ids: ids }),
                      });
                      reload();
                      notify(
                        (res.contacts_added > 0
                          ? `Matched ${res.contacts_added} decision-maker(s) across ${res.leads_enriched} ${res.leads_enriched === 1 ? 'company' : 'companies'} from Local Apollo DB.`
                          : `Checked ${res.leads_checked} ${res.leads_checked === 1 ? 'company' : 'companies'} against Local Apollo DB — no new contacts found.`) +
                          (res.leads_erased
                            ? ` ${res.leads_erased} ${res.leads_erased === 1 ? 'company was' : 'companies were'} left out because the contacts there were erased.`
                            : ''),
                      );
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setMatchingApollo(false);
                    }
                  }}
                >
                  {matchingApollo ? 'Matching Apollo…' : 'Match Apollo DB'}
                </button>
              </ActionWithTip>
              <ActionWithTip id="companies.bulk_draft_email">
                <button
                  className="button secondary"
                  disabled={actionsDisabled}
                  title={
                    readOnly
                      ? readOnlyTip
                      : 'Generate AI-personalized email drafts for the selected companies and review/send them in one queue'
                  }
                  onClick={() => {
                    if (!visibleSelected.length) return;
                    setBatchDraftIds([...visibleSelected]);
                    setBatchDrafting(true);
                  }}
                >
                  <Sparkles size={15} />
                  Draft emails with AI
                </button>
              </ActionWithTip>
              <ActionWithTip id="company.sequence_add">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || !ready}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => {
                    if (!visibleSelected.length) return;
                    setEnrollingIds([...visibleSelected]);
                    setEnrolling(true);
                  }}
                >
                  <Mail size={15} />
                  Add to funnel
                </button>
              </ActionWithTip>
              {/*
                The way out of the review queue. A decision a person makes about the leads in
                front of them: it moves the status and nothing else, so no score changes and
                nothing is re-qualified. Disqualified is their own rejection, kept apart from
                the analysis's Not a target.
              */}
              <ActionWithTip id="companies.bulk_qualify_decision">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || moving !== ''}
                  title={
                    readOnly
                      ? readOnlyTip
                      : 'Qualify selected assigned companies that passed the check at or above the qualifying score.'
                  }
                  onClick={() => void qualifyMany()}
                >
                  {moving === 'QUALIFY_MANY' ? (
                    <Spinner text="Qualifying…" />
                  ) : (
                    <>
                      <CircleCheck size={15} />
                      Qualify
                    </>
                  )}
                </button>
              </ActionWithTip>
              <ActionWithTip id="companies.bulk_qualify_decision">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || moving !== ''}
                  title={
                    readOnly
                      ? readOnlyTip
                      : 'Mark the selected companies Qualified. Their scores and analyses stay as they are.'
                  }
                  onClick={() => void move('QUALIFIED')}
                >
                  {moving === 'QUALIFIED' ? (
                    <Spinner text="Moving…" />
                  ) : (
                    <>
                      <CircleCheck size={15} />
                      Move to Qualified
                    </>
                  )}
                </button>
              </ActionWithTip>
              <ActionWithTip id="companies.bulk_qualify_decision">
                <button
                  className="button secondary"
                  disabled={actionsDisabled || moving !== ''}
                  title={
                    readOnly
                      ? readOnlyTip
                      : "Mark selected companies as not a fit. Review AI disagreements individually."
                  }
                  onClick={() => void move('DISQUALIFIED')}
                >
                  {moving === 'DISQUALIFIED' ? (
                    <Spinner text="Moving…" />
                  ) : (
                    <>
                      <CircleSlash size={15} />
                      Mark as not a fit
                    </>
                  )}
                </button>
              </ActionWithTip>
            </div>
          )}
        {!ready && !isSales && (
          <div className="inline-notice">
            <BookOpen size={20} />
            <span>
              <strong>Training comes first.</strong> Publish your current training to start
              qualifying these companies.
            </span>
            <TipButton tip="Open training to prepare the project rules." className="text-button" onClick={onTraining}>
              Open training
              <ArrowRight size={15} />
            </TipButton>
          </div>
        )}
          {loadError && (
            <ListLoadError what="companies" error={loadError} onRetry={() => setRetryList((n) => n + 1)} />
          )}
          <RefreshLine active={loading && sameListScope} />
          {!sameListScope && !loadError ? (
            <Skeleton text="Loading companies…" />
          ) : !shownLeads.length ? loadError ? null : (
            <EmptyState
              icon={<ScanLine size={30} />}
              title={filtered ? 'No companies match this view' : 'Your next discovery starts here'}
              action={
                <ActionWithTip id="companies.add_one">
                  <button
                    className="button secondary"
                    disabled={readOnly}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={() => setCreate(true)}
                  >
                    <Plus size={16} />
                    Add a company
                  </button>
                </ActionWithTip>
              }
            >
              {filtered
                ? 'Try another filter, or add a company to this project.'
                : 'Add a company and its website, or import a CSV to build your research list.'}
            </EmptyState>
          ) : (
            <DataTable
              label="Companies"
              className="company-grid"
              head={
                <>
                  {!isSales && (
                    <th className="checkbox-cell">
                      <input
                        type="checkbox"
                        aria-label="Select up to 20 visible companies"
                        disabled={rowsLocked || !!busy}
                        checked={
                          visibleSelected.length > 0 &&
                          visibleSelected.length === Math.min(20, shownLeads.length)
                        }
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? shownLeads.slice(0, 20).map((l) => l.id) : [],
                          )
                        }
                      />
                    </th>
                  )}
                  <SortHeader
                    column="name"
                    secondary={shown.includes('industry') ? 'industry' : undefined}
                    facets={facets}
                    onChange={changeFacets}
                  >
                    Company
                  </SortHeader>
                  {shown.includes('score') && (
                    <SortHeader
                      column="score"
                      facets={facets}
                      onChange={changeFacets}
                      title={fitBandsText}
                    >
                      Fit
                    </SortHeader>
                  )}
                  <th>Next step</th>
                  {shown.includes('owner') && <th>Owner</th>}
                  {shown.includes('brand') && <th>Brand</th>}
                  <th className="company-quick-actions">Actions</th>
                </>
              }
            >
              {shownLeads.map((lead) => (
                <Fragment key={lead.id}>
                  <tr className="company-main">
                    {!isSales && (
                      <td className="checkbox-cell">
                        <input
                          type="checkbox"
                          aria-label={'Select ' + lead.name}
                          checked={visibleSelected.includes(lead.id)}
                          disabled={
                            rowsLocked || !!busy ||
                            (!visibleSelected.includes(lead.id) && visibleSelected.length >= 20)
                          }
                          onChange={(e) =>
                            setSelected((ids) =>
                              e.target.checked
                                ? [...ids, lead.id]
                                : ids.filter((id) => id !== lead.id),
                            )
                          }
                        />
                      </td>
                    )}
                    <td data-label="Company">
                      <div>
                        <div className="lead-company">
                          <span className="lead-monogram">{lead.name.slice(0, 2).toUpperCase()}</span>
                          <div>
                            <TipButton
                              tip="Open this company’s record."
                              className="lead-name"
                              title={lead.name}
                              onClick={() => setDetail(lead.id)}
                            >
                              {lead.name}
                            </TipButton>
                            <small className="table-subtext" title={[lead.industry, lead.city].filter(Boolean).join(', ')}>
                              {[lead.industry || 'Industry unknown', lead.city].filter(Boolean).join(', ')}
                            </small>
                          </div>
                        </div>
                      </div>
                    </td>
                    {shown.includes('score') && (
                      <td data-label="Fit score">
                        <div>
                          <CompanyScore lead={lead} />
                        </div>
                      </td>
                    )}
                    <td data-label="Next step">{companyNextStep(lead, brands, user)}</td>
                    {shown.includes('owner') && (
                      <td data-label="Owner">
                        <div>
                          {lead.assigned_to_name ? (
                            <span className="industry-text" title={lead.assigned_to_name}>
                              {lead.assigned_to_name}
                            </span>
                          ) : (
                            <span className="muted">Unassigned</span>
                          )}
                        </div>
                      </td>
                    )}

                    {shown.includes('brand') && (
                      <td data-label="Brand">
                        <div>
                          <BrandChoice base={base + '/leads/' + lead.id} lead={lead}
                            brands={brands} user={user} notify={notify} disabled={rowsLocked || !!busy || !!project.archived_at}
                            onSaved={(updated) => {
                              setLeads(rows => rows.map(row => row.id === lead.id ? {...row, brand_id:updated.brand_id} : row));
                              reload();
                            }} />
                        </div>
                      </td>
                    )}
                    <td className="company-quick-actions">
                      <Menu key={rowsLocked ? 'locked' : 'ready'} label={'Actions for ' + lead.name} disabled={rowsLocked}>
                        <MenuItem tip="companies.row_open">
                          <button
                            type="button"
                            onClick={() => setDetail(lead.id)}
                            aria-label={'Open company page for ' + lead.name}
                            title="Open company page"
                          >
                            Open
                          </button>
                        </MenuItem>
                        {!isSales && (
                          <>
                            {isAdmin && (
                              <MenuItem tip="company.assign">
                                <button
                                  type="button"
                                  disabled={actionsDisabled}
                                  title={
                                    readOnly
                                      ? readOnlyTip
                                      : lead.assigned_to_name
                                        ? 'Assigned to ' + lead.assigned_to_name + '. Change the person'
                                        : 'Assign'
                                  }
                                  onClick={() => setAssigning([lead.id])}
                                >
                                  <UserPlus size={15} />
                                  Assign
                                </button>
                              </MenuItem>
                            )}
                            <MenuItem tip="company.qualify">
                              <button
                                className="button small primary"
                                disabled={actionsDisabled}
                                title={
                                  readOnly
                                    ? readOnlyTip
                                    : ready
                                      ? 'Research this company with AI against training v' +
                                        project.active_version
                                      : 'Publish your training before qualifying companies'
                                }
                                onClick={() => (ready ? void qualifyOne(lead) : onTraining())}
                              >
                                {busy === 'lead-' + lead.id ? (
                                  <Spinner text="" />
                                ) : (
                                  <>
                                    <Sparkles size={14} />
                                    {!ready
                                      ? 'Set up'
                                      : lead.latest_run_id
                                        ? 'Re-analyze'
                                        : 'Analyze with AI'}
                                  </>
                                )}
                              </button>
                            </MenuItem>
                            <MenuItem tip="company.email">
                              <button
                                className="button small secondary"
                                disabled={rowsLocked}
                                onClick={() => setDetail(lead.id, 'outreach', 'email')}
                                aria-label={'Create email for ' + lead.name}
                              >
                                <Mail size={14} />
                                Email
                              </button>
                            </MenuItem>
                            {lead.stage === 'REPLIED' && canGiveToSales(lead, user) && (
                              <MenuItem tip="company.give_to_sales">
                                <button
                                  type="button"
                                  className="button small primary"
                                  disabled={actionsDisabled}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => setGivingLead(lead)}
                                >
                                  <ArrowRight size={14} />
                                  Give to Sales
                                </button>
                              </MenuItem>
                            )}
                            {!lead.archived_at && (
                              <BriefButton id={lead.id} stage={lead.stage ?? 'NEW'} inMenu />
                            )}
                            {!isAdmin && lead.assigned_to === null && (
                              <MenuItem tip="companies.take_ownership">
                                <button
                                  type="button"
                                  className="button small secondary"
                                  disabled={actionsDisabled}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => void takeLeads([lead.id], lead.name)}
                                  aria-label={'Take ' + lead.name}
                                >
                                  Take it
                                </button>
                              </MenuItem>
                            )}

                            <LeadArchiveButton
                              base={base + '/leads/' + lead.id}
                              lead={lead}
                              notify={notify}
                              onChange={() => {
                                setSelected((ids) => ids.filter((id) => id !== lead.id));
                                reload();
                              }}
                            />
                            <MenuItem tip="companies.delete">
                              <button
                                type="button"
                                className="danger"
                                aria-label={'Delete ' + lead.name}
                                disabled={actionsDisabled}
                                onClick={() => askToDelete([lead.id], lead.name)}
                                title={readOnly ? readOnlyTip : 'Delete company'}
                              >
                                <Trash2 size={15} />
                                Delete
                              </button>
                            </MenuItem>
                          </>
                        )}
                      </Menu>
                    </td>
                  </tr>
                  <tr className="company-fact-row">
                    <td
                      colSpan={
                        (isSales ? 3 : 4) +
                        shown.filter((key) => key === 'owner' || key === 'score' || key === 'brand').length
                      }
                    >
                      <div className="company-fact-line">
                        <ExternalLink url={lead.website} />
                        {lead.contact_status && (
                          <div className="table-subtext">
                            <ContactSearchStatus lead={lead} />
                          </div>
                        )}
                        <StageAge entered={lead.entered_at} />
                        {lead.potential_partner && <Badge>Potential partner</Badge>}
                        <ContactedAgainBadge lead={lead} />
                        <CameToUsRowMeta lead={lead} workingHours={workingHours} />
                        {shown.includes('score') && <FitQualification lead={lead} showTrainingVersion={!isSales} />}
                        {shown.includes('contact') && (
                          <div className="company-contact-fact">
                            Contact
                            {lead.contact_name || lead.has_contact_email || lead.has_contact_phone ? (
                              <>
                                <span className="industry-text" title={lead.contact_name || undefined}>
                                  {lead.contact_name || 'Primary contact'}
                                </span>
                                <small className="table-subtext">
                                  {lead.contact_role || 'Role not published'}
                                </small>
                                {!lead.contact_locked && (lead.contact_email || lead.contact_phone) && (
                                  <small className="table-subtext">
                                    {[lead.contact_email, lead.contact_phone].filter(Boolean).join(' · ')}
                                  </small>
                                )}
                                {!rowsLocked && lead.contact_locked && (
                                  <details className="company-lock">
                                    <summary>Contact locked</summary>
                                    <ContactLockedInfo
                                      hasEmail={lead.has_contact_email}
                                      hasPhone={lead.has_contact_phone}
                                    />
                                  </details>
                                )}
                              </>
                            ) : (
                              <span className="muted">Not found</span>
                            )}
                          </div>
                        )}
                        {shown.includes('service') && (
                          <div title="Services the latest qualification rates a good (solid) or possible (outline) fit">
                            Service fit <ServiceFitCell lead={lead} />
                          </div>
                        )}
                        {shown.includes('industry') && <span>{lead.country || 'Location unknown'}</span>}
                      </div>
                    </td>
                  </tr>
                </Fragment>
              ))}
            </DataTable>
          )}
          {sameListScope && !(loadError && !shownLeads.length) ? (
            <div className="table-footer">
              <span>
                {shownTotal ? Math.min((page - 1) * 30 + 1, shownTotal) : 0}–{Math.min(page * 30, shownTotal)} of{' '}
                {shownTotal} {shownTotal === 1 ? 'company' : 'companies'}
              </span>
              {!isSales && (
                <span className="fine-print">Select up to 20 companies for group actions.</span>
              )}
              <Pager page={page} pages={shownPages} disabled={loading || !!busy} onPage={setPage} />
            </div>
          ) : (
            page > 1 &&
            loadError && (
              <div className="table-footer">
                <button
                  type="button"
                  className="button secondary small"
                  disabled={loading || !!busy}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </button>
                <span>Page {page}</span>
              </div>
            )
          )}
        </section>
        <div className="company-tools">
          {!queue && !isSales && (
            <ArchiveTools project={project} onChange={reload} notify={notify} />
          )}
          {!isSales && (
            <Menu
              tip="companies.export_menu"
              label="More actions and export"
              trigger={
                <>
                  <ArrowDownToLine size={15} />
                  Export
                </>
              }
            >
              <MenuItem tip="companies.export_csv">
                <a
                  role="menuitem"
                  href={
                    '/api' +
                    base +
                    '/leads/export?' +
                    new URLSearchParams([
                      ['status', status],
                      ['search', query],
                      ...facetParams(serverFacets),
                    ])
                  }
                >
                  <strong>Current filter</strong>
                  <small>
                    {statusFilters(queue).find((o) => o.value === status)?.label}
                    {query ? ' · matching “' + query + '”' : ''}
                    {activeFacetCount(facets)
                      ? ' · ' +
                        activeFacetCount(facets) +
                        ' filter' +
                        (activeFacetCount(facets) === 1 ? '' : 's')
                      : ''}
                    {sameListScope && (
                      <>
                        {' '}
                        · {shownTotal} {shownTotal === 1 ? 'company' : 'companies'}
                      </>
                    )}
                  </small>
                </a>
              </MenuItem>
              <div className="export-divider" />
              <MenuItem tip="companies.export_csv">
                <a
                  role="menuitem"
                  href={
                    '/api' +
                    base +
                    '/leads/export?' +
                    new URLSearchParams([
                      ['mode', 'contacts'],
                      ['status', status],
                      ['search', query],
                      ...facetParams(serverFacets),
                    ])
                  }
                >
                  <strong>Decision-makers (1 row per contact)</strong>
                  <small>
                    Current filter · Company + Name, Designation, Email, Phone, LinkedIn
                  </small>
                </a>
              </MenuItem>
              <MenuItem tip="companies.export_csv">
                <a
                  role="menuitem"
                  href={'/api' + base + '/leads/export?mode=contacts&status=QUALIFIED'}
                >
                  <strong>Qualified decision-makers (1 row per contact)</strong>
                  <small>All qualified companies expanded by contact for outreach sheets</small>
                </a>
              </MenuItem>
              <div className="export-divider" />
              {exportLists.map((item) => (
                <MenuItem key={item.value} tip="companies.export_csv">
                  <a
                    role="menuitem"
                    href={'/api' + base + '/leads/export?status=' + item.value}
                  >
                    <strong>{item.label}</strong>
                    <small>{item.hint}</small>
                  </a>
                </MenuItem>
              ))}
            </Menu>
          )}
          {queue ? (
            counts
          ) : (
            <details
              className="companies-summary"
              ref={summaryRef}
              open={scorecardOpen}
            >
              <summary>Summary</summary>
              <ProjectScorecard
                projectId={project.id}
                userRole={user.role}
                initialOpen={scorecardOpen}
                refresh={refresh}
                onEditTargets={() => {
                  window.location.hash = '#settings?section=targets';
                }}
              />
              {counts}
              {facetOptions.stage.length > 0 && (
                <div className="companies-stages" role="group" aria-label="Project totals by stage">
                  {facetOptions.stage.map(({ value, count }) => (
                    <span key={value}>
                      {stageLabel(value)} <strong>{count.toLocaleString()}</strong>
                    </span>
                  ))}
                </div>
              )}
            </details>
          )}
          {!isSales && (
            <div className="guided-queues">
              {!queue && (
                <TipButton
                  tip="Show companies waiting for a website contact or marked Needs AI."
                  className="button secondary"
                  aria-pressed={facets.contact_email.includes('find_contact')}
                  onClick={() => {
                    setStatus('ALL');
                    changeFacets({ ...facets, contact_email: facets.contact_email.includes('find_contact') ? [] : ['find_contact'] });
                    setSelected([]);
                  }}
                >
                  Find contact
                </TipButton>
              )}
              <TipButton
                tip="Switch between flagged companies and the regular list."
                className="button secondary"
                aria-pressed={status === 'RESEARCH_QUEUE'}
                onClick={() => {
                  setStatus(status === 'RESEARCH_QUEUE' ? defaultStatus : 'RESEARCH_QUEUE');
                  setPage(1);
                  setSelected([]);
                }}
              >
                {status === 'RESEARCH_QUEUE' ? 'Exit research queue' : 'Needs research'}
              </TipButton>
              <span>Companies your team flagged for follow-up research</span>
              {user.role === 'admin' && (
                <DecisionInsights key={project.id} projectId={project.id} refresh={refresh} />
              )}
            </div>
          )}
        </div>
        {enrolling && enrollingIds.length > 0 && (
          <EnrollmentPicker
            projectId={project.id}
            leadIds={enrollingIds}
            onClose={() => {
              setEnrolling(false);
              setEnrollingIds([]);
            }}
            onSaved={(message) => {
              setEnrolling(false);
              setEnrollingIds([]);
              reload();
              notify(message);
            }}
          />
        )}
        {givingLead && (
          <GiveToSalesDialog
            projectId={project.id}
            lead={givingLead}
            origin={null}
            onClose={() => setGivingLead(null)}
            onGiven={(_handoff, toast) => {
              setGivingLead(null);
              reload();
              notify(toast);
            }}
          />
        )}
        {isAdmin && assigning && (
          <AssignDialog
            projectId={project.id}
            leadIds={assigning}
            leadName={
              assigning.length === 1
                ? leads.find((item) => item.id === assigning[0])?.name
                : undefined
            }
            currentAssigneeId={
              assigning.length === 1
                ? (leads.find((item) => item.id === assigning[0])?.assigned_to ?? null)
                : undefined
            }
            onClose={() => setAssigning(null)}
            onAssigned={(toast) => {
              setAssigning(null);
              setSelected([]);
              reload();
              notify(toast);
            }}
          />
        )}
        {create && (
          <LeadForm
            projectId={project.id}
            onClose={() => setCreate(false)}
            onSaved={(lead) => {
              setCreate(false);
              reload();
              setDetail(lead.id);
              notify('Company added to ' + project.name + '.');
            }}
          />
        )}
        {inquiring && (
          <InquiryDialog
            projectId={project.id}
            user={user}
            onClose={() => setInquiring(false)}
            onSaved={(lead) => {
              setInquiring(false);
              reload();
              setDetail(lead.id);
              notify(lead.name + ' added');
            }}
          />
        )}
        {batchDrafting && batchDraftIds.length > 0 && (
          <BulkEmailDrafts
            projectId={project.id}
            leadIds={batchDraftIds}
            onClose={() => {
              setBatchDrafting(false);
              setBatchDraftIds([]);
            }}
            onSent={(message) => {
              reload();
              notify(message);
            }}
          />
        )}
        {discovering && (
          <LeadDiscovery
            key={project.id}
            project={project}
            onClose={() => setDiscovering(false)}
            onImported={(message, startedJob) => {
              if (startedJob) analysisChanged();
              reload();
              notify(message);
            }}
          />
        )}
        {importing && (
          <ImportModal
            projectId={project.id}
            isAdmin={isAdmin}
            onClose={() => setImporting(false)}
            onImported={(message) => {
              reload();
              notify(message);
            }}
          />
        )}
      </div>
      {qualifyingIds && !readOnly && !isSales && (
        <SelectedQualification
          projectId={project.id}
          ids={qualifyingIds}
          onClose={() => setQualifyingIds(null)}
          onStarted={(message) => {
            setSelected([]);
            reload();
            notify(message);
          }}
        />
      )}
      {confirmDelete && !isSales && !readOnly && (
        <Modal
          title={confirmDelete.ids.length === 1 ? 'Delete company' : 'Delete companies'}
          onClose={() => { if (!busy) setConfirmDelete(null); }}
        >
          <div className="form-stack">
            <p>
              Permanently delete <strong>{confirmDelete.ids.length === 1
                ? confirmDelete.names[0] : confirmDelete.ids.length + ' selected companies'}</strong> from {project.name}?
            </p>
            {confirmDelete.ids.length > 1 && (
              <ul className="delete-company-names">
                {confirmDelete.names.map((name, index) => <li key={index}>{name}</li>)}
              </ul>
            )}
            <p>
              This removes company records, DNA, qualifications, reviews, feedback and call logs.
              Published training, recipient limits and opt-outs are kept. This cannot be undone.
            </p>
            {deleteError && <Alert>{deleteError}</Alert>}
            <div className="form-actions">
              <button className="button secondary" disabled={!!busy} onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <ActionWithTip id="companies.delete">
                <button className="button danger" disabled={!!busy} onClick={() => void deleteLeads(confirmDelete.ids)}>
                  {busy ? <Spinner text="Deleting" /> : (
                    <><Trash2 size={15} />{confirmDelete.ids.length === 1 ? 'Delete company' : 'Delete companies'}</>
                  )}
                </button>
              </ActionWithTip>
            </div>
          </div>
        </Modal>
      )}
      {detail && (
        <LeadDetail
          refresh={refresh}
          key={detail}
          project={project}
          user={user}
          brands={brands}
          leadId={detail}
          onDelete={(company) => askToDelete([company.id], company.name)}
          tab={detailTab}
          section={detailSection}
          onTab={(tab, section) => setDetail(detail, tab, section)}
          onClose={() => setDetail(null)}
          onChange={reload}
          onTraining={() => {
            setDetail(null);
            onTraining();
          }}
          notify={notify}
        />
      )}
    </>
  );
}
function LeadForm({
  projectId,
  lead,
  onClose,
  onSaved,
}: {
  projectId: number;
  lead?: Lead;
  onClose: () => void;
  onSaved: (lead: Lead) => void;
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  // The page may refresh the company behind this form. The inputs keep what they opened with.
  const [shown] = useState(() => (lead ? shownDetails(lead) : null));
  const [revision] = useState(lead?.revision);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setBusy(true);
    const data = Object.fromEntries(new FormData(e.currentTarget));
    try {
      onSaved(
        await api<Lead>('/projects/' + projectId + '/leads' + (lead ? '/' + lead.id : ''), {
          method: lead ? 'PUT' : 'POST',
          body: json({
            ...data,
            ...(lead ? { revision, shown } : {}),
          }),
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={lead ? 'Edit company details' : 'Add a company'} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <label>
          Company name
          <input name="name" required defaultValue={lead?.name} maxLength={200} autoFocus />
        </label>
        <label>
          Company website
          <input
            name="website"
            type="url"
            defaultValue={lead?.website}
            placeholder="https://example.com"
            maxLength={2000}
          />
          <small>A website helps support qualification with public evidence.</small>
        </label>
        <div className="form-grid">
          <label>
            Country
            <input name="country" defaultValue={lead?.country} maxLength={120} />
          </label>
          <label>
            City
            <input name="city" defaultValue={lead?.city} maxLength={120} />
          </label>
        </div>
        <div className="form-grid">
          <label>
            Industry
            <input name="industry" defaultValue={lead?.industry} maxLength={200} />
          </label>
          <label>
            Employees
            <input
              name="employee_count"
              defaultValue={lead?.employee_count}
              maxLength={60}
              placeholder="e.g. 150 or 50–200"
            />
          </label>
        </div>
        <CompanyContactInputs lead={lead} />
        <fieldset className="form-fieldset">
          <legend>Contact person</legend>
          <div className="form-grid">
            <label>
              Name
              <input name="contact_name" defaultValue={lead?.contact_name} maxLength={200} />
            </label>
            <label>
              Job title
              <input name="contact_role" defaultValue={lead?.contact_role} maxLength={200} />
            </label>
          </div>
          <div className="form-grid">
            <label>
              Email
              <input
                name="contact_email"
                type="email"
                defaultValue={lead?.contact_email}
                placeholder={lead?.contact_locked ? 'Hidden until qualified' : undefined}
                maxLength={200}
              />
            </label>
            <label>
              Phone
              <input
                name="contact_phone"
                defaultValue={lead?.contact_phone}
                placeholder={lead?.contact_locked ? 'Hidden until qualified' : undefined}
                maxLength={40}
              />
            </label>
          </div>
          <small>
            {lead?.contact_locked
              ? 'Email and phone are hidden until this company is qualified. Leave empty to keep the stored value; type a new value to replace it.'
              : 'Research fills these in from the company website when it publishes them. Anything you enter here is kept as-is.'}
          </small>
        </fieldset>
        <label>
          Research context
          <textarea
            name="notes"
            rows={5}
            defaultValue={lead?.notes}
            maxLength={10000}
            placeholder="Known products, applications, company size, engineering capability or questions to investigate…"
          />
        </label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button className="button secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="companies.save_company">
            <button className="button primary" disabled={busy}>
              {busy ? <Spinner /> : lead ? 'Save changes' : 'Add company'}
            </button>
          </ActionWithTip>
        </div>
      </form>
    </Modal>
  );
}
function LeadDetail({
  project,
  refresh: pageRefresh,
  user,
  brands,
  leadId,
  onDelete,
  onClose,
  onChange,
  onTraining,
  notify,
  tab,
  section,
  onTab: setTab,
}: {
  project: Project;
  user: User;
  brands: Brand[];
  leadId: number;
  refresh: number;
  onDelete: (company: Lead) => void;
  onClose: () => void;
  onChange: () => void;
  onTraining: () => void;
  notify: (text: string) => void;
  tab: LeadTab;
  section?: LeadSection;
  onTab: (tab: LeadTab, section?: LeadSection) => void;
}) {
  const isSales = user.role === 'sales';
  const activeTab: LeadTab = tab;
  const base = '/projects/' + project.id + '/leads/' + leadId;
  const [lead, setLead] = useState<Lead | null>(null),
    [loadError, setLoadError] = useState(''),
    [unavailable, setUnavailable] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [refresh, setRefresh] = useState(0);
  const [runId, setRunId] = useState<number | null>(null);
  const newestRun = useRef<number | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [nextBusy, setNextBusy] = useState(false);
  const workspace = useRef<HTMLElement>(null);
  useEffect(() => {
    if (tab !== 'profile' || !section || !lead) return;
    const target = workspace.current?.querySelector('[data-profile-section="' + section + '"]');
    (target ?? workspace.current)?.scrollIntoView({ block: 'start' });
  }, [tab, section, lead?.id]);
  const [scrollTarget, setScrollTarget] = useState<'check' | 'brand' | null>(null);
  const checkPanelRef = useRef<HTMLDivElement | null>(null);
  const brandPanelRef = useRef<HTMLDivElement | null>(null);
  const [givingToSales, setGivingToSales] = useState<{
    origin: HandoffOrigin;
    fromStage?: Stage;
  } | null>(null);
  const [focusReplyId, setFocusReplyId] = useState<number | null>(null);
  const [focusCallId, setFocusCallId] = useState<number | null>(null);
  const activity = useRecordActivity(base, refresh + pageRefresh, !lead || isLeadLocked(lead));
  const canGive = lead ? canGiveToSales(lead, user) : false;
  const [researching, setResearching] = useState(false),
    [research, setResearch] = useState<ResearchOutcome | null>(null),
    // What follows a research pass: the qualification it feeds, or why that has to wait.
    [researchNext, setResearchNext] = useState<{ text: string; training?: boolean } | null>(null);
  const [composeReady, setComposeReady] = useState(false);
  const ready = project.active_version && project.revision === project.trained_revision;
  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    setUnavailable(false);
    api<Lead>(base)
      .then((data) => {
        if (!cancelled) {
          setLead(data);
          setLoadError('');
          setUnavailable(false);
          // Move to a new check only. Any other refresh keeps the check the person is reading.
          const newest = data.runs?.[0]?.id ?? null;
          if (newest !== newestRun.current) setRunId(newest);
          newestRun.current = newest;
        }
      })
      .catch((e) => {
        if (!cancelled) {
          if (e instanceof ApiError && (e.status === 404 || e.status === 403)) {
            setLead(null);
            setUnavailable(true);
            setLoadError('');
          } else {
            setUnavailable(false);
            setLoadError((e as Error).message);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [leadId, refresh, pageRefresh, project.revision, project.active_version]);

  useEffect(() => {
    if (tab !== 'outreach') {
      setComposeReady(false);
    }
  }, [tab]);

  useEffect(() => {
    if (!scrollTarget || activeTab !== 'profile') return;
    const node = scrollTarget === 'check' ? checkPanelRef.current : brandPanelRef.current;
    const timer = setTimeout(() => {
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setScrollTarget(null);
    }, 50);
    return () => clearTimeout(timer);
  }, [scrollTarget, activeTab]);

  function openEmailComposer() {
    setComposeReady(true);
    setTab('outreach', 'email');
  }
  const { readOnly, readOnlyTip } = useViewAs();
  async function resolveHold(action: 'keep' | 'move') {
    try {
      setError('');
      await api(base + '/outreach-hold', {
        method: 'POST', body: json({ action, run_id: lead?.latest_run_id }),
      });
      setRefresh(n => n + 1);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const crmLocked = readOnly || !!project.archived_at || !!lead?.archived_at;
  const crmChanged = () => {
    setRefresh((n) => n + 1);
    onChange();
  };
  const guide = lead ? flowGuide(flowInputFromLead(lead, brands), user) : null;
  async function handleNextAction(action: FlowAction) {
    if (!lead) return;
    const href = flowActionHref(action, project.id);
    if (href) {
      window.location.hash = href;
      return;
    }
    switch (action) {
      case 'assign':
        setAssigning(true);
        return;
      case 'take':
        setNextBusy(true);
        setError('');
        try {
          await api('/projects/' + project.id + '/leads/' + lead.id + '/assignment', {
            method: 'PUT',
            body: json({ account_id: user.id }),
          });
          setRefresh((n) => n + 1);
          onChange();
          notify(
            lead.stage === 'QUALIFIED'
              ? 'You now own ' + lead.name + '.'
              : 'You have ' + lead.name + ' now. Next: check it.',
          );
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setNextBusy(false);
        }
        return;
      case 'check':
        if (!ready) {
          onTraining();
          return;
        }
        void qualifyLead();
        return;
      case 'qualify_or_not':
        setTab('qualification','reasoning');
        return;
      case 'choose_brand':
        setTab('profile');
        setScrollTarget('brand');
        return;
      case 'send_first_email':
      case 'contact_again':
        if (action === 'contact_again' && lead.follow_up_due === 'call') setTab('outreach', 'calls');
        else openEmailComposer();
        return;
      case 'give_to_sales':
        setGivingToSales({ origin: null });
        return;
      case 'reopen':
        setNextBusy(true);
        setError('');
        try {
          await api<Lead>(base + '/reopen', {
            method: 'POST',
            body: json({ from_stage: 'NOT_A_FIT' }),
          });
          setRefresh((n) => n + 1);
          onChange();
          notify(lead.name + ' reopened.');
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setNextBusy(false);
        }
        return;
    }
  }
  const run = lead?.runs?.find((r) => r.id === runId);
  async function qualifyLead() {
    setBusy(true);
    setError('');
    try {
      const { result } = await api<{ result: Run['result'] }>(base + '/qualify', {
        method: 'POST',
        body: json({}),
      });
      setRefresh((n) => n + 1);
      onChange();
      // Qualification researches blank details first; say so when it filled any.
      const filled = result.research?.ran ? result.research.filled.length : 0;
      notify(
        (filled
          ? 'Researched first and filled ' + filled + (filled === 1 ? ' detail' : ' details') + '. '
          : '') + 'Qualification complete. Review the evidence and reasoning.',
      );
      return result;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }
  /**
   * Fills this record's blanks from the company's own website, then carries on into the
   * qualification that research exists to feed. The analysis reuses this pass (it ran on the
   * same version of the record), so nothing is researched twice. A lead whose qualification is
   * still current is left alone, and without published training the lead waits for it.
   */
  async function researchLead() {
    setResearching(true);
    setError('');
    setResearchNext(null);
    let outcome: ResearchOutcome;
    try {
      outcome = await api<ResearchOutcome>(base + '/research', {
        method: 'POST',
        body: json({}),
      });
      setResearch(outcome);
    } catch (e) {
      // Clear the previous report: leaving it up would read as "ran again, found nothing".
      setResearch(null);
      setError((e as Error).message);
      return;
    } finally {
      setResearching(false);
    }
    const filled = outcome.applied?.length || 0;
    const found = filled
      ? filled === 1
        ? 'one detail filled in'
        : filled + ' details filled in'
      : 'nothing new found';
    setRefresh((n) => n + 1);
    onChange();
    const fresh = await api<Lead>(base).catch(() => null);
    if (fresh?.latest_run_id && !fresh.stale) {
      setResearchNext({
        text: 'Research completed — ' + found + '. The current qualification still stands.',
      });
      return;
    }
    if (!ready) {
      setResearchNext({
        text: 'Research completed — ready for qualification once the training is published.',
        training: true,
      });
      return;
    }
    setResearchNext({
      text: filled
        ? 'Research completed — qualifying now…'
        : 'Research completed — nothing new found. Qualifying with what is on record…',
    });
    const result = await qualifyLead();
    setResearchNext({
      text: result
        ? 'Research completed, then qualified: ' +
          label(result.decision) +
          ' · fit ' +
          result.score +
          '/100. The reasoning tab shows why.'
        : 'Research completed — ready for qualification.',
    });
  }
  async function eraseContact() {
    setError('');
    try {
      const updated = await api<Lead & { whatsapp_notice?: string }>(base + '/contact', {
        method: 'DELETE',
      });
      setRefresh((n) => n + 1);
      notify(
        updated.whatsapp_notice
          ? 'Contact removed from this lead. ' + updated.whatsapp_notice
          : 'Contact removed from this lead.',
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section ref={workspace} className="company-workspace" data-profile-section="details">
      <TipButton tip="Return to the company list." className="text-button company-back" onClick={onClose}>
        <ChevronLeft size={16} />
        Back to companies
      </TipButton>
      {editing && lead && (
        <LeadForm
          projectId={project.id}
          lead={lead}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setRefresh((n) => n + 1);
            onChange();
            notify('Lead context updated. Requalify to use the new information.');
          }}
        />
      )}
      {/* The header carries the page's main actions and the fit score. The contact details
          and notes live in the overview, with where each one came from. */}
      <LeadHeader
        key={base}
        compact={activeTab === 'qualification'}
        project={project}
        lead={lead}
        loading={!lead && !loadError && !unavailable}
        missing={lead ? missingDetails(lead).length : 0}
        ready={!!ready}
        busy={busy}
        researching={researching}
        next={guide}
        onNext={(action) => void handleNextAction(action)}
        nextBusy={nextBusy}
        readOnly={crmLocked}
        onEdit={isSales ? undefined : () => setEditing(true)}
        onResearch={isSales ? undefined : () => void researchLead()}
        onQualify={isSales ? undefined : ready ? () => void qualifyLead() : onTraining}
        onEmail={isSales ? undefined : openEmailComposer}
        onGiveToSales={canGive ? () => setGivingToSales({ origin: null }) : undefined}
        canExport={!isSales}
        status={{
          base,
          userRole: user.role,
          onSaved: (crm) => {
            setLead((current) => current && { ...current, ...crm });
            setRefresh((n) => n + 1);
            onChange();
          },
        }}
        brandLabel={lead && <BrandChip plain lead={lead} brands={brands} />}
        brand={lead && <BrandChoice {...{base, lead, brands, user, notify}} disabled={crmLocked}
          onSaved={(updated) => {
            setLead(current => current && {...current, brand_id: updated.brand_id});
            crmChanged();
          }} />}
        onCheck={() => {
          setTab('profile');
          setScrollTarget('check');
        }}
        onOpenMail={() => setTab('outreach', 'email')}
        lane={
          <>
            {lead && (
              <LaneChannelChips
                base={base}
                lead={lead}
                user={user}
                onSaved={(updated) => {
                  setLead((current) => (current ? { ...current, ...updated } : updated));
                  onChange();
                }}
                notify={notify}
              />
            )}
          </>
        }
        owner={
          lead &&
          !isSales && (
            <AssignForCalling
              projectId={project.id}
              projectName={project.name}
              lead={lead}
              user={user}
              onSaved={() => {
                setRefresh((n) => n + 1);
                onChange();
              }}
              notify={notify}
            />
          )
        }
        brief={
          lead &&
          !lead.archived_at && (
            <BriefButton
              id={lead.id}
              stage={lead.stage ?? 'NEW'}
              booked={Boolean(lead.scheduled_call?.scheduled_at)}
            />
          )
        }
      >
        {lead && !isSales && (
          <LeadArchiveButton
            base={base}
            lead={lead}
            notify={notify}
            onChange={() => {
              setRefresh((n) => n + 1);
              onChange();
            }}
          />
        )}
        {lead && !isSales && (
          <MenuItem tip="company.delete">
            <button
              type="button"
              className="button small danger"
              disabled={readOnly || busy || researching || nextBusy}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => onDelete(lead)}
            >
              <Trash2 size={15} /> Delete company
            </button>
          </MenuItem>
        )}
      </LeadHeader>
      {lead && !lead.archived_at && <CompanyAudit key={'audit:' + base} base={base} stage={lead.stage || 'NEW'} admin={user.role==='admin'} changed={()=>{setRefresh(n=>n+1);onChange()}}/>}
      <div className="lead-detail">
        {error && <Alert>{error}</Alert>}
        {loadError && lead && (
          <ListLoadError
            what="company"
            error={loadError}
            onRetry={() => {
              setLoadError('');
              setRefresh((n) => n + 1);
            }}
          />
        )}
        {researchNext && (
          <div className="inline-notice" role="status">
            <Search size={18} />
            <span>{researchNext.text}</span>
            {researchNext.training && (
              <TipButton tip="Open training to prepare the project rules." className="text-button" onClick={onTraining}>
                Open training
                <ArrowRight size={15} />
              </TipButton>
            )}
          </div>
        )}
        {!lead ? (
          unavailable ? (
            <Alert>This company is not available.</Alert>
          ) : loadError ? (
            <ListLoadError
              what="company"
              error={loadError}
              onRetry={() => {
                setLoadError('');
                setRefresh((n) => n + 1);
              }}
            />
          ) : (
            <Spinner text="Loading research…" />
          )
        ) : (
          <>
            <ArchivedNotice lead={lead} />
            {lead.stale && lead.latest_run_id && lead.qualified_revision === null && (
              <div className="inline-notice" role="status">
                <CircleAlert size={18} />
                <span>
                  <strong>Company DNA changed since the last check.</strong> The previous score
                  uses older evidence. Recheck before deciding whether to contact this company.
                </span>
                {!isSales && !lead.archived_at && (
                  <TipButton
                    tip="Check the updated evidence or open training if needed."
                    type="button"
                    className="text-button"
                    disabled={readOnly || busy || researching}
                    onClick={ready ? () => void qualifyLead() : onTraining}
                  >
                    {ready ? 'Run AI qualification again' : 'Open training'}
                  </TipButton>
                )}
              </div>
            )}
            {lead.outreach_hold && (
              <div className="inline-notice" role="alert">
                <CircleAlert size={18} />
                <span>New check disagrees: {label(lead.outreach_hold)}. Review before more outreach.
                  {' '}Scheduled mail is paused.{lead.stale && ' Run a new check to resolve this hold.'}</span>
                {!crmLocked && !lead.stale && !isSales && (user.role === 'admin' || lead.assigned_to === user.id) && (
                  <>
                    <TipButton tip="Record your review and allow pending emails to resume." className="text-button"
                      onClick={() => void resolveHold('keep')}>Keep qualified</TipButton>
                    <TipButton tip="Accept this check and lock outreach for the company." className="text-button"
                      onClick={() => void resolveHold('move')}>
                      Move to {lead.outreach_hold === 'NOT_A_TARGET' ? 'Not a fit' : lead.assigned_to ? 'Assigned' : 'New'}
                    </TipButton>
                  </>
                )}
              </div>
            )}
            {!lead.outreach_hold && lead.result_changed_after_retraining && (
              <div className="inline-notice" role="status">
                <CircleAlert size={18} />
                <span>
                  <strong>Result changed after retraining.</strong> The latest check returned{' '}
                  {label(lead.status)}, while this company stays at{' '}
                  {stageLabel(lead.stage || 'NEW')}. Review the new result to resolve.
                </span>
                {!isSales && (
                  <TipButton
                    tip="Inspect the result that changed after retraining."
                    type="button"
                    className="text-button"
                    onClick={() => setTab('qualification', 'reasoning')}
                  >
                    Review result
                    <ArrowRight size={15} />
                  </TipButton>
                )}
              </div>
            )}
            {lead.legacy_json && <PreviousResearch lead={lead} projectName={project.name} />}
            <RecordLayout
              activity={
                <RecordActivity
                  key={base}
                  lead={lead}
                  base={base}
                  {...activity}
                  locked={crmLocked}
                  onEmail={() =>
                    isSales || isLeadLocked(lead)
                      ? setTab('outreach', 'email')
                      : openEmailComposer()
                  }
                  onCall={() => setTab('outreach', 'calls')}
                  onChanged={crmChanged}
                />
              }
            >
              <CompanyTabBar activeTab={activeTab} onSelect={(next) => setTab(next)} />
              <div
                data-profile-section={activeTab === 'profile' ? 'deals' : undefined}
                role="tabpanel"
                id={'company-tabpanel-' + activeTab}
                aria-labelledby={'company-tab-' + activeTab}
              >
                <PageHelp id={`company:${activeTab}`} role={user.role} compact />
                {activeTab === 'profile' && (
                  <>
                    <ContactReason lead={lead} />
                    <CompanyProfile
                      afterContact={
                        <>
                          <DealCard
                            key={base}
                            base={base}
                            user={user}
                            lead={lead}
                            refresh={refresh + pageRefresh}
                            readOnly={crmLocked}
                            onChanged={crmChanged}
                          />
                          <RecordTasks
                            tasks={activity.tasks}
                            loading={activity.tasksLoading}
                            loadError={activity.tasksError}
                            onRetry={activity.reload}
                            user={user}
                            lead={lead}
                            locked={crmLocked}
                          />
                        </>
                      }
                      project={project}
                      base={base}
                      lead={lead}
                      user={user}
                      brands={brands}
                      ready={!!ready}
                      readOnly={readOnly}
                      readOnlyTip={readOnlyTip}
                      refreshKey={refresh + pageRefresh}
                      onEditDetails={
                        isSales || busy || researching ? undefined : () => setEditing(true)
                      }
                      checkPanelRef={checkPanelRef}
                      brandPanelRef={brandPanelRef}
                      onTraining={onTraining}
                      onTab={setTab}
                      onJumpCheck={() => {
                        setTab('profile');
                        setScrollTarget('check');
                      }}
                      onLeadPatch={(patch) =>
                        setLead((current) => (current ? { ...current, ...patch } : current))
                      }
                      onChanged={() => {
                        setRefresh((n) => n + 1);
                        onChange();
                      }}
                      onFocusReply={setFocusReplyId}
                      onFocusCall={setFocusCallId}
                      notify={notify}
                      research={{
                        missing: missingDetails(lead),
                        outcome: research,
                        running: researching,
                        busy,
                        ready: !!ready,
                        onRun: () => void researchLead(),
                        onQualify: () => (ready ? void qualifyLead() : onTraining()),
                      }}
                    />
                  </>
                )}
                {activeTab === 'outreach' && (
                  <CompanyOutreach
                    project={project}
                    base={base}
                    lead={lead}
                    user={user}
                    brands={brands}
                    ready={!!ready}
                    readOnly={readOnly}
                    readOnlyTip={readOnlyTip}
                    refresh={refresh}
                    section={section}
                    composeReady={composeReady}
                    focusReplyId={focusReplyId}
                    focusCallId={focusCallId}
                    canGive={canGive}
                    onTab={setTab}
                    onJumpCheck={() => {
                      setTab('profile');
                      setScrollTarget('check');
                    }}
                    onJumpBrand={() => {
                      setTab('profile');
                      setScrollTarget('brand');
                    }}
                    onEnroll={() => setEnrolling(true)}
                    onGiveToSales={setGivingToSales}
                    onLeadPatch={(patch) =>
                      setLead((current) => (current ? { ...current, ...patch } : current))
                    }
                    onChanged={() => {
                      setRefresh((n) => n + 1);
                      onChange();
                    }}
                    notify={notify}
                  />
                )}
                {activeTab === 'qualification' && (
                  <CompanyQualification
                    project={project}
                    base={base}
                    lead={lead}
                    user={user}
                    ready={!!ready}
                    readOnly={readOnly}
                    readOnlyTip={readOnlyTip}
                    section={section}
                    run={run}
                    runId={runId}
                    onSelectRun={setRunId}
                    onEraseContact={() => void eraseContact()}
                    onQualify={() => (ready ? void qualifyLead() : onTraining())}
                    onTraining={onTraining}
                    onTab={setTab}
                    onLeadPatch={(patch) =>
                      setLead((current) => (current ? { ...current, ...patch } : current))
                    }
                    onChanged={() => {
                      setRefresh((n) => n + 1);
                      onChange();
                    }}
                    notify={notify}
                  />
                )}
                {activeTab === 'activity' && (
                  <CompanyActivity
                    base={base}
                    lead={lead}
                    isSales={isSales}
                    refreshKey={refresh}
                    section={section}
                    onTab={setTab}
                    onCrmSaved={(crm) => {
                      setLead((current) => current && { ...current, ...crm });
                      setRefresh((n) => n + 1);
                      onChange();
                    }}
                  />
                )}
              </div>
            </RecordLayout>
          </>
        )}
      </div>
      {assigning && lead && (
        <AssignDialog
          projectId={project.id}
          leadIds={[lead.id]}
          leadName={lead.name}
          currentAssigneeId={lead.assigned_to}
          onClose={() => setAssigning(false)}
          onAssigned={(toast) => {
            setAssigning(false);
            setRefresh((n) => n + 1);
            onChange();
            notify(toast);
          }}
        />
      )}
      {givingToSales && lead && (
        <GiveToSalesDialog
          projectId={project.id}
          lead={lead}
          origin={givingToSales.origin}
          fromStage={givingToSales.fromStage}
          onClose={() => setGivingToSales(null)}
          onGiven={(handoff, toast) => {
            setGivingToSales(null);
            setLead((current) => (current ? { ...current, handoff } : current));
            setRefresh((n) => n + 1);
            onChange();
            notify(toast);
          }}
        />
      )}
      {enrolling && (
        <EnrollmentPicker
          projectId={project.id}
          leadIds={[leadId]}
          onClose={() => setEnrolling(false)}
          onSaved={(message) => {
            setEnrolling(false);
            setRefresh((n) => n + 1);
            onChange();
            notify(message);
          }}
        />
      )}
    </section>
  );
}
/** The Review queue's "Show" choice in the filter bar; the first is the page's default. */
const queueViews = [
  { value: 'REVIEW_QUEUE', label: 'Review queue' },
  {value:'RESEARCH_QUEUE',label:'Needs research'},
  { value: 'ALL', label: 'All companies' },
];

/**
 * The whole-project lists the Export menu offers below the current filter, named as the people
 * who ask for them name them. Each is a plain status, so the file holds exactly the leads the
 * list's own badge shows: the two rejections stay separate because one is a person's decision
 * and the other is the analysis's.
 */
const exportLists = [
  { value: 'QUALIFIED', label: 'Qualified', hint: 'Qualified on the current training' },
  { value: 'DISQUALIFIED', label: 'Not a fit', hint: 'Rejected by hand by your team' },
  { value: 'NEEDS_REVIEW', label: 'Needs review', hint: 'Waiting for a person to decide' },
  { value: 'NOT_A_TARGET', label: 'AI suggests not a fit', hint: 'The analysis ruled these out' },
  { value: 'POTENTIAL_PARTNER', label: 'Potential partners', hint: 'Companies selling similar services' },
] as const;

/**
 * The views the filter bar's "AI qualification" choice offers, which is also what the page's
 * status is and therefore what Export sends. The values come from the shared vocabulary so the
 * server enum and this list cannot drift; ASSIGNED_TO_ME is the one client-only value, being the
 * ASSIGNED view narrowed to the signed-in account, which the server expresses as
 * status=ASSIGNED&assigned_to=me.
 */
type FilterValue = LeadStatusFilter | 'ASSIGNED_TO_ME';
type FilterOption = { value: FilterValue; label: string };
type FilterGroup = { name?: string; options: FilterOption[] };

function statusFilterGroups(queue: boolean): FilterGroup[] {
  return [
    {
      options: [
        { value: 'ALL', label: 'All companies' },{value:'RESEARCH_QUEUE',label:'Needs research'},
        ...(queue
          ? [{ value: 'REVIEW_QUEUE' as FilterValue, label: 'All awaiting research' }]
          : []),
      ],
    },
    {
      name: 'AI Qualification',
      options: [
        { value: 'QUALIFIED', label: 'Qualified' },
        { value: 'NEEDS_REVIEW', label: 'Needs review' },
        { value: 'NOT_A_TARGET', label: 'AI suggests not a fit' },
        { value: 'POTENTIAL_PARTNER', label: 'Potential partners' },
        // A person's own rejection, which no analysis produces.
        { value: 'DISQUALIFIED', label: 'Not a fit' },
        { value: 'UNREVIEWED', label: 'Unreviewed' },
      ],
    },
    {
      name: 'Company Status & Outreach',
      options: [
        { value: 'STALE', label: 'Updated / Requalification needed' },
        { value: 'CALL_READY', label: 'Call ready (' + nextStepBands.call + '–100)' },
        {
          value: 'SEND_EMAIL',
          label: 'Send an email (' + nextStepBands.email + '–' + (nextStepBands.call - 1) + ')',
        },
        {
          value: 'REVIEW_WITH_CLIENT',
          label:
            'Review with client (' + nextStepBands.review + '–' + (nextStepBands.email - 1) + ')',
        },
        { value: 'ASSIGNED_TO_ME', label: 'Assigned to me' },
        { value: 'ASSIGNED', label: 'Assigned for calling (anyone)' },
        { value: 'UNASSIGNED', label: 'No person yet' },
      ],
    },
    {
      name: 'Data Gaps',
      options: [
        { value: 'NEEDS_RESEARCH', label: 'Missing website, industry or location' },
        { value: 'NO_WEBSITE', label: 'No website yet' },
      ],
    },
  ];
}

function statusFilters(queue: boolean): FilterOption[] {
  return statusFilterGroups(queue).flatMap((g) => g.options);
}
