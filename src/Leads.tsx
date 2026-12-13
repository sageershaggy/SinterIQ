import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  CircleStop,
  ClipboardCheck,
  Dna,
  FileText,
  Globe,
  History,
  Plus,
  ScanLine,
  Search,
  ShieldCheck,
  Sparkles,
  Zap,
  Users,
  Pencil,
  Trash2,
  Phone,
  Mail,
  MessageSquareWarning,
  UserPlus,
  PhoneCall,
  MessageSquare,
} from 'lucide-react';
import { nextStepBands } from '../shared/types';
import type {
  Project,
  Lead,
  Decision,
  Run,
  CriterionResult,
  Evidence,
  NextStep,
  LeadFeedback,
  EmailMessage,
  User,
  ResearchOutcome,
  LeadStatusFilter,
} from '../shared/types';
import { api, date, json, label } from './api';
import {
  Alert,
  Badge,
  CameToUsChip,
  CameToUsRowMeta,
  Empty,
  ExternalLink,
  Modal,
  Spinner,
} from './ui';
import type { WorkingHours } from '../shared/sales';
import { ContactLockedInfo } from './CompanyFacts';
import { GateLock, isLeadLocked, lockMessageFor } from './GateLock';
import { PreviousResearch } from './PreviousResearch';
import { EmailComposer } from './EmailComposer';
import { EmailHistory } from './EmailHistory';
import { CompanyWhatsApp } from './CompanyWhatsApp';
import { LeadAiCostLine } from './LeadAiCostLine';
import { ArchiveTools, ArchivedNotice, LeadArchiveButton } from './ArchiveControls';
import { IncomingReplies } from './IncomingReplies';
import { QualificationJob } from './QualificationJob';
import { ProjectScorecard } from './Scorecard';
import {
  analysisChanged,
  startBrowserAnalysis,
  useBrowserAnalyses,
  type BrowserAnalysisHandle,
} from './analysisActivity';
import { EnrollmentPicker, OutreachOutcomeForm } from './Funnels';
import { CompanyOverview, missingDetails } from './CompanyOverview';
import { CompanyDna } from './CompanyDna';
import './CompanyDna.css';
import {
  FitBands,
  LeadHeader,
  RunFindings,
  SourceLinks,
  fitBandsText,
  ruleOutcomeLabel,
} from './LeadInsight';
import { leadLink, type LeadTab } from './navigation';
import { LeadCalls } from './LeadCalls';
import { LeadStatus } from './LeadStatus';
import { BrandChip, BrandPanel } from './BrandPanel';
import { ContactPlan } from './ContactPlan';
import { LaneChannelChips } from './LaneChannelChips';
import { CheckCompany, ContactLockedCard } from './CheckCompany';
import { FlowLine } from './FlowLine';
import type { Brand } from '../shared/brands';
import {
  flowActionHref,
  flowGuide,
  flowInputFromLead,
  type FlowAction,
} from '../shared/flow';
import { LeadComments } from './LeadComments';
import { useViewAs } from './ViewAs';
import {
  FitQualification,
  LeadCounts,
  LeadFilterBar,
  LeadFilterChips,
  LeadFiltersButton,
  Pager,
  ServiceFitCell,
  SortHeader,
  countView,
  useLeadFacetOptions,
} from './LeadFilters';
import { AssignForCalling, AssignRowButton } from './LeadAssign';
import { AssignDialog } from './AssignDialog';
import {
  canGiveToSales,
  GiveToSalesDialog,
  type HandoffOrigin,
} from './GiveToSales';
import { LeadSales } from './LeadSales';
import { stageLabel, type Stage } from '../shared/stages';
import { ImportModal } from './LeadImport';
import { InquiryDialog } from './InquiryDialog';
import { LeadDiscovery } from './LeadDiscovery';
import { BulkEmailDrafts } from './BulkEmailDrafts';
import {
  ASSIGNED_TO_ME,
  UNASSIGNED,
  emptyFacets,
  facetParams,
  parseFacetParams,
  activeFacetCount,
  type LeadFacets,
  type LeadSummary,
} from '../shared/lead-filters';

export default function Leads({
  project,
  user,
  queue,
  onChange,
  onTraining,
  notify,
  detailId,
  detailTab,
  initialQuery = '',
}: {
  project: Project;
  user: User;
  queue: boolean;
  onChange: () => void;
  onTraining: () => void;
  notify: (text: string) => void;
  detailId: number | null;
  detailTab: LeadTab;
  initialQuery?: string;
}) {
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const base = '/projects/' + project.id;
  const isAdmin = user.role === 'admin';
  const isSales = user.role === 'sales';
  const [leads, setLeads] = useState<Lead[]>([]),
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
  const [search, setSearch] = useState(''),
    [query, setQuery] = useState(''),
    [status, setStatus] = useState<'ALL' | 'REVIEW_QUEUE'>(queue ? 'REVIEW_QUEUE' : 'ALL');
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [refresh, setRefresh] = useState(0);
  // The filter bar's facets and sort, and what the server says about the whole project.
  const [facets, setFacets] = useState<LeadFacets>(() => {
      if (initialQuery) {
        const parsed = parseFacetParams(initialQuery);
        if (activeFacetCount(parsed) > 0 || parsed.sort !== emptyFacets.sort) return parsed;
      }
      return {
        ...emptyFacets,
        assignee: isAdmin || isSales ? [] : [ASSIGNED_TO_ME],
      };
    }),
    [pages, setPages] = useState(1),
    [summary, setSummary] = useState<LeadSummary | null>(null);
  useEffect(() => {
    if (!initialQuery) return;
    const parsed = parseFacetParams(initialQuery);
    if (activeFacetCount(parsed) > 0 || parsed.sort !== emptyFacets.sort) {
      setFacets(parsed);
      setPage(1);
    }
  }, [initialQuery]);
  const facetOptions = useLeadFacetOptions(base, refresh);
  const [filtersOpen, setFiltersOpen] = useState(false),
    filterBarId = useId();
  const defaultStatus = queue ? 'REVIEW_QUEUE' : 'ALL';
  const filtered = Boolean(query) || status !== 'ALL' || activeFacetCount(facets) > 0;
  const changeFacets = (next: LeadFacets) => {
    setFacets(next);
    setPage(1);
  };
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
  const [selected, setSelected] = useState<number[]>([]),
    [create, setCreate] = useState(false),
    [inquiring, setInquiring] = useState(false),
    [importing, setImporting] = useState(false),
    [discovering, setDiscovering] = useState(false);
  const [busy, setBusy] = useState(''),
    mounted = useRef(true);
  const detail = detailId;
  const setDetail = (id: number | null, tab: LeadTab = 'dna') => {
    window.location.hash = id
      ? leadLink(project.id, id, tab, queue)
      : `#projects/${project.id}/${queue ? 'review' : 'leads'}`;
  };
  const exportRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const [exportOpen, setExportOpen] = useState(false),
    [addOpen, setAddOpen] = useState(false),
    [moving, setMoving] = useState<'' | 'QUALIFIED' | 'DISQUALIFIED' | 'QUALIFY_MANY'>(''),
    [confirmDelete, setConfirmDelete] = useState<number[] | null>(null),
    [assigning, setAssigning] = useState<number[] | null>(null),
    [givingLead, setGivingLead] = useState<Lead | null>(null),
    [enrolling, setEnrolling] = useState(false),
    [batchDrafting, setBatchDrafting] = useState(false),
    [matchingApollo, setMatchingApollo] = useState(false);
  const ready = project.active_version && project.revision === project.trained_revision;
  const reload = () => {
    setRefresh((n) => n + 1);
    onChange();
  };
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
  useEffect(() => {
    // The Add companies menu closes on an outside click or Escape.
    if (!addOpen) return;
    const away = (event: MouseEvent) => {
      if (!addRef.current?.contains(event.target as Node)) setAddOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setAddOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [addOpen]);
  useEffect(() => {
    // The Export menu closes on an outside click or Escape.
    if (!exportOpen) return;
    const away = (event: MouseEvent) => {
      if (!exportRef.current?.contains(event.target as Node)) setExportOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExportOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [exportOpen]);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSelected([]);
    const params = new URLSearchParams({
      search: query,
      status,
      page: String(page),
      page_size: '30',
    });
    for (const [key, value] of facetParams(serverFacets)) params.append(key, value);
    api<{ leads: Lead[]; total: number; page: number; pages: number; summary: LeadSummary }>(
      base + '/leads?' + params,
    )
      .then((data) => {
        if (!cancelled) {
          setLeads(data.leads);
          setTotal(data.total);
          setPages(data.pages);
          setSummary(data.summary);
          // The server answers a page past the end with the last page.
          if (data.page !== page) setPage(data.page);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.active_version, project.revision, refresh, page, query, status, facets, viewAs?.id]);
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
  async function deleteLeads(ids: number[]) {
    setBusy('Deleting…');
    setError('');
    try {
      if (ids.length === 1) await api(base + '/leads/' + ids[0], { method: 'DELETE' });
      else await api(base + '/leads/delete', { method: 'POST', body: json({ ids }) });
      if (!mounted.current) return;
      setSelected([]);
      setConfirmDelete(null);
      reload();
      notify(ids.length + ' lead' + (ids.length === 1 ? '' : 's') + ' deleted.');
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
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
    const ids = selected;
    if (!ids.length) return;
    setMoving(decision);
    setError('');
    try {
      const { moved } = await api<{ moved: number; skipped: number }>(base + '/leads/decision', {
        method: 'POST',
        body: json({ ids, decision }),
      });
      if (!mounted.current) return;
      setSelected([]);
      reload();
      const said = decision === 'QUALIFIED' ? 'Qualified' : 'Disqualified';
      notify(
        moved
          ? moved + ' lead' + (moved === 1 ? '' : 's') + ' moved to ' + said + '.'
          : 'Nothing to move: every selected lead was skipped or is already ' + said + '.',
      );
    } catch (e) {
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setMoving('');
    }
  }
  async function qualifyMany() {
    const ids = selected;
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
  async function takeLeads(ids: number[], singleName?: string) {
    if (!ids.length) return;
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
      if (mounted.current) setError((e as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  }
  // The selection bar's Stop: the lead in progress finishes, the rest are not started. The batch
  // is also listed in the header's "Analysis running" indicator, whose Stop does the same, and it
  // carries on when this page is left (one batch per project at a time).
  const stopBatch = useRef(false),
    batch = useRef<BrowserAnalysisHandle | null>(null),
    [stopping, setStopping] = useState(false);
  const batchRunning = useBrowserAnalyses().some(
    (item) => item.project_id === project.id && item.status === 'RUNNING',
  );
  /** Fast decisions (Jev) for the selection: ten leads per request, about a second each. */
  async function bulkQuickDecide() {
    setError('');
    const ids = [...selected];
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
          ' lead' +
          (ids.length - failures.length === 1 ? '' : 's') +
          ': ' +
          tally.LIKELY_QUALIFIED +
          ' likely qualified, ' +
          tally.UNSURE +
          ' unsure, ' +
          tally.LIKELY_NOT +
          ' likely not a target. Filter by "Fast decision" to work through them.',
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
  /**
   * One lead, with a second go if the first did not get an answer back. A qualification is a long
   * request — research, a crawl and several model calls — and a gateway that gives up on it, or a
   * connection that drops, says nothing about the lead. Those leads were being counted as failed,
   * which is what the lead list showed. Anything the server actually decided (a refused key, no
   * credits, training not published, the rate limit) comes back as a plain message and stands.
   */
  async function qualifyOnce(id: number) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await api(base + '/leads/' + id + '/qualify', { method: 'POST', body: json({}) });
      } catch (e) {
        const message = (e as Error).message;
        const worthRetrying =
          /took longer than|timed out|gateway|unreadable response|failed to fetch|network/i.test(
            message,
          );
        if (attempt > 1 || !worthRetrying || stopBatch.current) throw e;
      }
    }
  }
  async function bulkQualify() {
    setError('');
    stopBatch.current = false;
    setStopping(false);
    let completed = 0,
      started = 0,
      halted = '';
    const failures: string[] = [];
    const tracked = (batch.current = startBrowserAnalysis({
      projectId: project.id,
      projectName: project.name,
      total: selected.length,
      onStop: () => {
        stopBatch.current = true;
        setStopping(true);
      },
    }));
    for (const [index, id] of selected.entries()) {
      if (stopBatch.current) break;
      started = index + 1;
      tracked.progress(started, completed);
      setBusy('Qualifying ' + (index + 1) + ' of ' + selected.length + '…');
      try {
        await qualifyOnce(id);
        completed++;
      } catch (e) {
        const message = (e as Error).message;
        failures.push((leads.find((l) => l.id === id)?.name || id) + ': ' + message);
        // Stop burning the window once the server rate limit trips — remaining rows would fail the same way.
        if (/analysis limit reached/i.test(message)) {
          halted = 'The analysis limit was reached; try the rest again shortly.';
          const remaining = selected.length - index - 1;
          if (remaining > 0)
            failures.push(
              remaining +
                ' more lead' +
                (remaining === 1 ? '' : 's') +
                ' skipped until the limit resets.',
            );
          break;
        }
      }
    }
    tracked.finish(completed, halted);
    if (!mounted.current) onChange();
    else {
      setBusy('');
      setStopping(false);
      reload();
      setSelected([]);
      if (failures.length) setError(failures.join(' · '));
      const left = selected.length - started;
      notify(
        stopBatch.current && left > 0
          ? 'Stopped after ' +
              started +
              ' of ' +
              selected.length +
              ' — ' +
              left +
              (left === 1 ? ' lead was' : ' leads were') +
              ' not qualified.'
          : completed + ' lead' + (completed === 1 ? '' : 's') + ' qualified.',
      );
    }
  }
  return (
    <>
      <div hidden={Boolean(detail)}>
        <div className="page-heading">
          <div>
            <span className="eyebrow">
              {queue ? 'FOR REVIEWING ONLY' : 'RESEARCH THAT FOLLOWS YOUR RULES'}
            </span>
            <h1>{queue ? 'Review queue.' : 'Find the right fit.'}</h1>
            <p>
              {queue
                ? 'This queue is only for reviewing: open a lead, check its findings and its email, and record your decision. Nothing here sends email or changes a lead by itself.'
                : 'Analyze your leads against ' +
                  project.name +
                  ' training. Understand the evidence behind the fit.'}
            </p>
          </div>
          <div className="heading-actions">
            {!queue && !isSales && (
              <ArchiveTools project={project} onChange={reload} notify={notify} />
            )}
            <div className="export-menu" ref={addRef}>
              <button
                type="button"
                className="button primary"
                aria-expanded={addOpen}
                aria-haspopup="true"
                disabled={readOnly}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setAddOpen((open) => !open)}
              >
                <Plus size={17} />
                Add companies
                <ChevronDown size={14} />
              </button>
              {addOpen && (
                <div className="export-dropdown" role="menu" aria-label="Add companies">
                  {!isSales && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAddOpen(false);
                        setImporting(true);
                      }}
                    >
                      <strong>Upload a database</strong>
                      <small>A list with email and phone</small>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddOpen(false);
                      setInquiring(true);
                    }}
                  >
                    <strong>Add an inquiry</strong>
                    <small>Phone call, email or by hand</small>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddOpen(false);
                      setCreate(true);
                    }}
                  >
                    <strong>Add one company</strong>
                    <small>Enter a single company record</small>
                  </button>
                  {!queue && !isSales && (
                    <>
                      <div className="export-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setAddOpen(false);
                          setDiscovering(true);
                        }}
                      >
                        <strong>Find online</strong>
                        <small>Search by country and industry</small>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        {!ready && !isSales && (
          <div className="inline-notice">
            <BookOpen size={20} />
            <span>
              <strong>Training comes first.</strong> Publish your current training to start
              qualifying these leads.
            </span>
            <button className="text-button" onClick={onTraining}>
              Open training
              <ArrowRight size={15} />
            </button>
          </div>
        )}
        {!queue && (
          <ProjectScorecard
            projectId={project.id}
            userRole={user.role}
            initialOpen={new URLSearchParams(initialQuery).get('scorecard') === 'open'}
            refresh={refresh}
            onEditTargets={() => {
              window.location.hash = '#settings';
            }}
          />
        )}
        <LeadCounts
          summary={summary}
          active={countView(facets, !query && status === 'ALL')}
          onPick={showCount}
          trainingVersion={ready ? project.active_version : null}
        />
        {error && <Alert>{error}</Alert>}
        {!isSales && (
          <QualificationJob
            project={project}
            refresh={refresh}
            notify={notify}
            onProgress={reload}
          />
        )}
        <section className="panel leads-panel">
          <div className="result-tabs lead-owner-tabs" role="tablist" aria-label="Lead ownership">
            <button
              type="button"
              role="tab"
              aria-selected={ownerTab === 'all'}
              className={ownerTab === 'all' ? 'active' : ''}
              onClick={() => setOwnerTab('all')}
            >
              All
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ownerTab === 'mine'}
              className={ownerTab === 'mine' ? 'active' : ''}
              onClick={() => setOwnerTab('mine')}
            >
              Mine
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={ownerTab === 'unassigned'}
              className={ownerTab === 'unassigned' ? 'active' : ''}
              onClick={() => setOwnerTab('unassigned')}
            >
              Unassigned
            </button>
          </div>
          <div className="table-toolbar">
            <div className="search-input">
              <Search size={17} />
              <input
                aria-label="Search leads"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search company, industry or country…"
              />
            </div>
            <LeadFiltersButton
              open={filtersOpen}
              count={activeFacetCount(facets) + (status !== defaultStatus ? 1 : 0)}
              controls={filterBarId}
              onToggle={() => {
                setFiltersOpen((open) => !open);
                setExportOpen(false);
              }}
            />
            {/*
              Export offers the view on screen first — the status, the search text and the facets
              the table is filtered by, from the same facetParams the table sends — and then the
              four whole-project lists people are asked for by name. Qualified and Disqualified
              are a person's decisions; Not a target is the analysis's own, which is why the two
              rejections are separate files.
            */}
            {!isSales && (
              <div className="export-menu" ref={exportRef}>
                <button
                  className="button secondary"
                  aria-expanded={exportOpen}
                  aria-haspopup="true"
                  onClick={() => setExportOpen((open) => !open)}
                >
                  <ArrowDownToLine size={15} />
                  Export
                  <ChevronDown size={14} />
                </button>
                {exportOpen && (
                  <div className="export-dropdown" role="menu">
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
                      onClick={() => setExportOpen(false)}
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
                          : ''}{' '}
                        · {total} lead{total === 1 ? '' : 's'}
                      </small>
                    </a>
                    <div className="export-divider" />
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
                      onClick={() => setExportOpen(false)}
                    >
                      <strong>Decision-makers (1 row per contact)</strong>
                      <small>Current filter · Company + Name, Designation, Email, Phone, LinkedIn</small>
                    </a>
                    <a
                      role="menuitem"
                      href={'/api' + base + '/leads/export?mode=contacts&status=QUALIFIED'}
                      onClick={() => setExportOpen(false)}
                    >
                      <strong>Qualified decision-makers (1 row per contact)</strong>
                      <small>All qualified leads expanded by contact for outreach sheets</small>
                    </a>
                    <div className="export-divider" />
                    {exportLists.map((item) => (
                      <a
                        key={item.value}
                        role="menuitem"
                        href={'/api' + base + '/leads/export?status=' + item.value}
                        onClick={() => setExportOpen(false)}
                      >
                        <strong>{item.label}</strong>
                        <small>{item.hint}</small>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          {filtersOpen && (
            <LeadFilterBar
              id={filterBarId}
              facets={facets}
              options={facetOptions}
              view={queue ? status : undefined}
              views={queue ? queueViews : undefined}
              onApply={(next, view) => {
                if (view === 'ALL' || view === 'REVIEW_QUEUE') setStatus(view);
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
          {!isSales && selected.length > 0 && (
            <div className="selection-bar">
              <span>
                {selected.length} selected
                <small className="table-subtext"> · up to 20 per batch</small>
              </span>
              <button
                className="button primary"
                disabled={readOnly || !!busy || (Boolean(ready) && batchRunning)}
                title={
                  readOnly
                    ? readOnlyTip
                    : !busy && ready && batchRunning
                      ? 'A batch is still running in this project: see Analysis running at the top'
                      : undefined
                }
                onClick={ready ? bulkQualify : onTraining}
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
              <button
                className="button secondary"
                disabled={readOnly || !!busy || !ready}
                title={
                  readOnly
                    ? readOnlyTip
                    : ready
                      ? 'Jev judges each selected lead against every rule in about a second; it does not change the qualification'
                      : 'Publish the project training first'
                }
                onClick={() => void bulkQuickDecide()}
              >
                <Zap size={15} />
                Fast decision (Jev)
              </button>
              {busy.startsWith('Qualifying') && (
                <button
                  className="button danger"
                  disabled={readOnly || stopping}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => batch.current?.stop()}
                >
                  <CircleStop size={15} />
                  {stopping ? 'Stopping after this lead…' : 'Stop analysis'}
                </button>
              )}
              {isAdmin ? (
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setAssigning(selected)}
                >
                  <UserPlus size={15} />
                  Assign
                </button>
              ) : (
                <button
                  className="button secondary"
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void takeLeads(selected)}
                >
                  <UserPlus size={15} />
                  Take selected
                </button>
              )}
              <button
                className="button secondary"
                disabled={readOnly || !!busy || matchingApollo}
                title={
                  readOnly
                    ? readOnlyTip
                    : 'Cross-match selected leads against your workspace Local Apollo Contact Database ($0 API cost)'
                }
                onClick={async () => {
                  setMatchingApollo(true);
                  setError('');
                  try {
                    const res = await api<{
                      leads_checked: number;
                      leads_enriched: number;
                      contacts_added: number;
                    }>(base + '/leads/match-apollo', {
                      method: 'POST',
                      body: json({ lead_ids: selected }),
                    });
                    reload();
                    notify(
                      res.contacts_added > 0
                        ? `Matched ${res.contacts_added} decision-maker(s) across ${res.leads_enriched} lead(s) from Local Apollo DB.`
                        : `Checked ${res.leads_checked} lead(s) against Local Apollo DB — no new contacts found.`,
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
              <button
                className="button secondary"
                disabled={readOnly || !!busy}
                title={
                  readOnly
                    ? readOnlyTip
                    : 'Generate AI-personalized email drafts for the selected leads and review/send them in one queue'
                }
                onClick={() => setBatchDrafting(true)}
              >
                <Sparkles size={15} />
                Draft emails with AI
              </button>
              <button
                className="button secondary"
                disabled={readOnly || !!busy || !ready}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setEnrolling(true)}
              >
                <Mail size={15} />
                Add to funnel
              </button>
              {/*
                The way out of the review queue. A decision a person makes about the leads in
                front of them: it moves the status and nothing else, so no score changes and
                nothing is re-qualified. Disqualified is their own rejection, kept apart from
                the analysis's Not a target.
              */}
              <button
                className="button secondary"
                disabled={readOnly || !!busy || moving !== ''}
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
              <button
                className="button secondary"
                disabled={readOnly || !!busy || moving !== ''}
                title={
                  readOnly
                    ? readOnlyTip
                    : 'Mark the selected leads Qualified. Their scores and analyses stay as they are.'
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
              <button
                className="button secondary"
                disabled={readOnly || !!busy || moving !== ''}
                title={
                  readOnly
                    ? readOnlyTip
                    : "Mark the selected leads Disqualified: your own rejection, not the AI's."
                }
                onClick={() => void move('DISQUALIFIED')}
              >
                {moving === 'DISQUALIFIED' ? (
                  <Spinner text="Moving…" />
                ) : (
                  <>
                    <CircleSlash size={15} />
                    Move to Disqualified
                  </>
                )}
              </button>
              <button
                className="button danger"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setConfirmDelete(selected)}
              >
                <Trash2 size={15} />
                Delete selected
              </button>
              <button className="text-button" disabled={!!busy} onClick={() => setSelected([])}>
                Clear selection
              </button>
            </div>
          )}
          {loading ? (
            <div className="table-loading">
              <Spinner text="Loading leads…" />
            </div>
          ) : !leads.length ? (
            <Empty
              icon={<ScanLine size={30} />}
              title={filtered ? 'No leads match this view' : 'Your next discovery starts here'}
              action={
                <button
                  className="button secondary"
                  disabled={readOnly}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setCreate(true)}
                >
                  <Plus size={16} />
                  Add a lead
                </button>
              }
            >
              {filtered
                ? 'Try another filter, or add a lead to this project.'
                : 'Add a company and its website, or import a CSV to build your research list.'}
            </Empty>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    {!isSales && (
                      <th className="checkbox-cell">
                        <input
                          type="checkbox"
                          aria-label="Select up to 20 visible leads"
                          disabled={!!busy}
                          checked={
                            selected.length > 0 && selected.length === Math.min(20, leads.length)
                          }
                          onChange={(e) =>
                            setSelected(
                              e.target.checked ? leads.slice(0, 20).map((l) => l.id) : [],
                            )
                          }
                        />
                      </th>
                    )}
                    <SortHeader column="name" facets={facets} onChange={changeFacets}>
                      Company
                    </SortHeader>
                    <th>Contact</th>
                    <SortHeader column="industry" facets={facets} onChange={changeFacets}>
                      Industry / location
                    </SortHeader>
                    <th title="Services the latest qualification rates a good (solid) or possible (outline) fit">
                      Service fit
                    </th>
                    <th>Brand</th>
                    <SortHeader
                      column="score"
                      facets={facets}
                      onChange={changeFacets}
                      title={fitBandsText}
                    >
                      Fit score · qualification
                    </SortHeader>
                    <th>Owner</th>
                    <th>
                      <span className="visually-hidden">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {leads.map((lead) => (
                    <tr key={lead.id}>
                      {!isSales && (
                        <td className="checkbox-cell">
                          <input
                            type="checkbox"
                            aria-label={'Select ' + lead.name}
                            checked={selected.includes(lead.id)}
                            disabled={
                              !!busy || (!selected.includes(lead.id) && selected.length >= 20)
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
                      <td>
                        <div className="lead-company">
                          <span className="lead-monogram">
                            {lead.name.slice(0, 2).toUpperCase()}
                          </span>
                          <div>
                            <button className="lead-name" onClick={() => setDetail(lead.id)}>
                              {lead.name}
                            </button>
                            <ExternalLink url={lead.website} />
                            <CameToUsRowMeta lead={lead} workingHours={workingHours} />
                          </div>
                        </div>
                      </td>
                      <td>
                        {lead.contact_name || lead.has_contact_email || lead.has_contact_phone ? (
                          <>
                            <span className="industry-text">
                              {lead.contact_name || 'Primary contact'}
                            </span>
                            <small className="table-subtext">
                              {lead.contact_role || 'Role not published'}
                            </small>
                            {lead.contact_locked && (
                              <ContactLockedInfo
                                hasEmail={lead.has_contact_email}
                                hasPhone={lead.has_contact_phone}
                              />
                            )}
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <span className="industry-text">{lead.industry || 'Industry unknown'}</span>
                        <small className="table-subtext">
                          {lead.country || 'Location unknown'}
                        </small>
                      </td>
                      <td>
                        <ServiceFitCell lead={lead} />
                      </td>
                      <td>
                        <BrandChip lead={lead} brands={brands} />
                      </td>
                      <td>
                        <FitQualification lead={lead} />
                      </td>
                      <td>
                        {lead.assigned_to_name ? (
                          <span className="industry-text">{lead.assigned_to_name}</span>
                        ) : (
                          <span className="muted">Unassigned</span>
                        )}
                      </td>
                      <td>
                        <div className="row-actions">
                          {!isSales && (
                            <>
                              <button
                                className="button small primary"
                                disabled={readOnly || !!busy}
                                title={
                                  readOnly
                                    ? readOnlyTip
                                    : ready
                                      ? 'Research this lead with AI against training v' +
                                        project.active_version
                                      : 'Publish your training before qualifying leads'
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
                              <button
                                className="button small secondary"
                                onClick={() => setDetail(lead.id, 'email')}
                                aria-label={'Create email for ' + lead.name}
                              >
                                <Mail size={14} />
                                Email
                              </button>
                              {lead.stage === 'REPLIED' && canGiveToSales(lead, user) && (
                                <button
                                  type="button"
                                  className="button small primary"
                                  disabled={readOnly || !!busy}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => setGivingLead(lead)}
                                >
                                  <ArrowRight size={14} />
                                  Give to Sales
                                </button>
                              )}
                              {!isAdmin && lead.assigned_to === null && (
                                <button
                                  type="button"
                                  className="button small secondary"
                                  disabled={readOnly || !!busy}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => void takeLeads([lead.id], lead.name)}
                                  aria-label={'Take ' + lead.name}
                                >
                                  Take it
                                </button>
                              )}
                              {isAdmin && (
                                <AssignRowButton
                                  lead={lead}
                                  disabled={readOnly || !!busy}
                                  onClick={() => setAssigning([lead.id])}
                                />
                              )}
                            </>
                          )}
                          <button
                            className="icon-button"
                            onClick={() => setDetail(lead.id)}
                            aria-label={'Open company page for ' + lead.name}
                            title="Open company page"
                          >
                            <ArrowUpRight size={18} />
                          </button>
                          {!isSales && (
                            <button
                              className="icon-button danger"
                              disabled={readOnly || !!busy}
                              onClick={() => setConfirmDelete([lead.id])}
                              aria-label={'Delete ' + lead.name}
                              title={readOnly ? readOnlyTip : 'Delete lead'}
                            >
                              <Trash2 size={17} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="table-footer">
            <span>
              {total ? Math.min((page - 1) * 30 + 1, total) : 0}–{Math.min(page * 30, total)} of{' '}
              {total} leads
            </span>
            {!isSales && (
              <span className="fine-print">Select up to 20 leads for a qualification batch.</span>
            )}
            <Pager page={page} pages={pages} disabled={loading || !!busy} onPage={setPage} />
          </div>
        </section>
        {enrolling && (
          <EnrollmentPicker
            projectId={project.id}
            leadIds={selected}
            onClose={() => setEnrolling(false)}
            onSaved={(message) => {
              setEnrolling(false);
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
        {confirmDelete && (
          <Modal title="Delete leads" onClose={() => setConfirmDelete(null)}>
            {/* .form-stack carries the modal's padding — a bare child sits flush to the edge. */}
            <div className="form-stack">
              <p>
                Deleting {confirmDelete.length} lead{confirmDelete.length === 1 ? '' : 's'} also
                removes their qualification runs, human reviews and training feedback. Published
                training versions are unaffected. This cannot be undone.
              </p>
              <div className="form-actions">
                <button className="button secondary" onClick={() => setConfirmDelete(null)}>
                  Cancel
                </button>
                <button
                  className="button danger"
                  disabled={!!busy}
                  onClick={() => void deleteLeads(confirmDelete)}
                >
                  {busy ? (
                    <Spinner text="Deleting…" />
                  ) : (
                    <>
                      <Trash2 size={15} />
                      Delete {confirmDelete.length} lead{confirmDelete.length === 1 ? '' : 's'}
                    </>
                  )}
                </button>
              </div>
            </div>
          </Modal>
        )}
        {create && (
          <LeadForm
            projectId={project.id}
            onClose={() => setCreate(false)}
            onSaved={(lead) => {
              setCreate(false);
              reload();
              setDetail(lead.id);
              notify('Lead added to ' + project.name + '.');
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
        {batchDrafting && selected.length > 0 && (
          <BulkEmailDrafts
            projectId={project.id}
            leadIds={selected}
            onClose={() => setBatchDrafting(false)}
            onSent={(message) => {
              reload();
              notify(message);
            }}
          />
        )}
        {discovering && (
          <LeadDiscovery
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
            onQualify={async (ids) => {
              // The project-wide qualification job runs the detailed, evidence-backed pass.
              await api(base + '/qualification-jobs', {
                method: 'POST',
                body: json({ scope: 'ids', lead_ids: ids }),
              });
              analysisChanged();
              setImporting(false);
              reload();
              notify(
                'Detailed qualification started for ' +
                  ids.length +
                  ' lead' +
                  (ids.length === 1 ? '' : 's') +
                  '.',
              );
            }}
          />
        )}
      </div>
      {detail && (
        <LeadDetail
          key={detail}
          project={project}
          user={user}
          brands={brands}
          leadId={detail}
          tab={detailTab}
          onTab={(tab) => setDetail(detail, tab)}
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
            ...(lead ? { revision: lead.revision } : {}),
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
    <Modal title={lead ? 'Edit lead context' : 'Add a research lead'} onClose={onClose}>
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
          <button className="button primary" disabled={busy}>
            {busy ? <Spinner /> : lead ? 'Save changes' : 'Add lead'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
function LeadDetail({
  project,
  user,
  brands,
  leadId,
  onClose,
  onChange,
  onTraining,
  notify,
  tab,
  onTab: setTab,
}: {
  project: Project;
  user: User;
  brands: Brand[];
  leadId: number;
  onClose: () => void;
  onChange: () => void;
  onTraining: () => void;
  notify: (text: string) => void;
  tab: LeadTab;
  onTab: (tab: LeadTab) => void;
}) {
  const isSales = user.role === 'sales';
  const activeTab: LeadTab =
    isSales && (tab === 'campaigns' || tab === 'feedback') ? 'dna' : tab;
  const base = '/projects/' + project.id + '/leads/' + leadId;
  const [lead, setLead] = useState<Lead | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState(false),
    [refresh, setRefresh] = useState(0);
  const [runId, setRunId] = useState<number | null>(null),
    [decision, setDecision] = useState<Decision>('NEEDS_REVIEW'),
    [reviewNotes, setReviewNotes] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [nextBusy, setNextBusy] = useState(false);
  const [scrollTarget, setScrollTarget] = useState<'check' | 'brand' | null>(null);
  const checkPanelRef = useRef<HTMLDivElement | null>(null);
  const brandPanelRef = useRef<HTMLDivElement | null>(null);
  const [givingToSales, setGivingToSales] = useState<{
    origin: HandoffOrigin;
    fromStage?: Stage;
  } | null>(null);
  const [focusReplyId, setFocusReplyId] = useState<number | null>(null);
  const [focusCallId, setFocusCallId] = useState<number | null>(null);
  const canGive = lead ? canGiveToSales(lead, user) : false;
  const [researching, setResearching] = useState(false),
    [research, setResearch] = useState<ResearchOutcome | null>(null),
    // What follows a research pass: the qualification it feeds, or why that has to wait.
    [researchNext, setResearchNext] = useState<{ text: string; training?: boolean } | null>(null);
  const [composeReady, setComposeReady] = useState(false);
  const emailPanelRef = useRef<HTMLDivElement | null>(null);
  const ready = project.active_version && project.revision === project.trained_revision;
  useEffect(() => {
    let cancelled = false;
    api<Lead>(base)
      .then((data) => {
        if (!cancelled) {
          setLead(data);
          setRunId(data.runs?.[0]?.id || null);
          // The recorded review argues against an analysis, so it offers the three decisions an
          // analysis can reach. A lead disqualified by hand starts from the nearest of them.
          setDecision(
            data.status === 'UNREVIEWED'
              ? 'NEEDS_REVIEW'
              : data.status === 'DISQUALIFIED'
                ? 'NOT_A_TARGET'
                : data.status,
          );
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [leadId, refresh, project.revision, project.active_version]);

  useEffect(() => {
    if (tab !== 'email') {
      setComposeReady(false);
      return;
    }
    const timer = setTimeout(() => {
      emailPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
    return () => clearTimeout(timer);
  }, [tab, composeReady]);

  useEffect(() => {
    if (!scrollTarget || activeTab !== 'overview') return;
    const node = scrollTarget === 'check' ? checkPanelRef.current : brandPanelRef.current;
    const timer = setTimeout(() => {
      node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setScrollTarget(null);
    }, 50);
    return () => clearTimeout(timer);
  }, [scrollTarget, activeTab]);

  function openEmailComposer() {
    setComposeReady(true);
    setTab('email');
  }
  const { readOnly, readOnlyTip } = useViewAs();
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
          notify('You have ' + lead.name + ' now. Next: check it.');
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
        setTab('overview');
        setScrollTarget('check');
        return;
      case 'choose_brand':
        setTab('overview');
        setScrollTarget('brand');
        return;
      case 'send_first_email':
      case 'contact_again':
        openEmailComposer();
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
  async function review(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(base + '/review', {
        method: 'POST',
        body: json({
          run_id: lead!.latest_run_id,
          decision,
          notes: reviewNotes,
        }),
      });
      setRefresh((n) => n + 1);
      setReviewNotes('');
      onChange();
      notify('Human review recorded.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (editing && lead)
    return (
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
    );
  return (
    <section className="company-workspace">
      <button className="text-button company-back" onClick={onClose}>
        <ChevronLeft size={16} />
        Back to leads
      </button>
      {/* The header carries the page's main actions and the fit score. The contact details
          and notes live in the overview, with where each one came from. */}
      <LeadHeader
        project={project}
        lead={lead}
        missing={lead ? missingDetails(lead).length : 0}
        ready={!!ready}
        busy={busy}
        researching={researching}
        next={guide}
        onNext={(action) => void handleNextAction(action)}
        nextBusy={nextBusy}
        readOnly={readOnly}
        onEdit={isSales ? undefined : () => setEditing(true)}
        onResearch={isSales ? undefined : () => void researchLead()}
        onQualify={isSales ? undefined : ready ? () => void qualifyLead() : onTraining}
        onEmail={isSales ? undefined : openEmailComposer}
        onGiveToSales={canGive ? () => setGivingToSales({ origin: null }) : undefined}
        canExport={!isSales}
      >
        {lead && (
          <LeadStatus
            base={base}
            projectBase={'/projects/' + project.id}
            lead={lead}
            canDecide={!isSales}
            userRole={user.role}
            onSaved={(crm) => {
              setLead((current) => current && { ...current, ...crm });
              setRefresh((n) => n + 1);
              onChange();
            }}
            onDecided={() => {
              setRefresh((n) => n + 1);
              onChange();
            }}
          />
        )}
        {lead && <CameToUsChip lead={lead} />}
        {lead && <BrandChip lead={lead} brands={brands} />}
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
        {lead && !isSales && (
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
        )}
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
      </LeadHeader>
      {guide && <FlowLine guide={guide} />}
      <div className="lead-detail">
        {error && <Alert>{error}</Alert>}
        {researchNext && (
          <div className="inline-notice" role="status">
            <Search size={18} />
            <span>{researchNext.text}</span>
            {researchNext.training && (
              <button className="text-button" onClick={onTraining}>
                Open training
                <ArrowRight size={15} />
              </button>
            )}
          </div>
        )}
        {!lead ? (
          <Spinner text="Loading research…" />
        ) : (
          <>
            <ArchivedNotice lead={lead} />
            {lead.result_changed_after_retraining && (
              <div className="inline-notice" role="status">
                <CircleAlert size={18} />
                <span>
                  <strong>Result changed after retraining.</strong> The latest check returned{' '}
                  {label(lead.status)}, while this company stays at{' '}
                  {stageLabel(lead.stage || 'NEW')}. Review the new result to resolve.
                </span>
                {!isSales && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setTab('reasoning')}
                  >
                    Review result
                    <ArrowRight size={15} />
                  </button>
                )}
              </div>
            )}
            {lead.legacy_json && <PreviousResearch lead={lead} projectName={project.name} />}
            <>
              <div className="result-tabs" role="tablist" aria-label="Lead details">
                {(
                  [
                    { id: 'dna', title: 'DNA', icon: Dna },
                    { id: 'overview', title: 'Overview', icon: Globe },
                    {
                      id: 'email',
                      title: isSales ? 'Replies' : 'Email & templates',
                      icon: Mail,
                    },
                    ...(!isSales
                      ? [{ id: 'campaigns' as const, title: 'Campaigns', icon: Users }]
                      : []),
                    { id: 'reasoning', title: 'Reasoning', icon: ScanLine },
                    {
                      id: 'evidence',
                      title: 'Source evidence',
                      icon: FileText,
                    },
                    {
                      id: 'history',
                      title: 'Analysis history',
                      icon: History,
                    },
                    ...(!isSales
                      ? [
                          {
                            id: 'feedback' as const,
                            title: 'Training feedback',
                            icon: MessageSquareWarning,
                          },
                        ]
                      : []),
                    {
                      id: 'calls',
                      title: 'Calls',
                      icon: PhoneCall,
                    },
                    { id: 'comments', title: 'Comments', icon: MessageSquare },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    role="tab"
                    aria-selected={activeTab === item.id}
                    onClick={() => setTab(item.id)}
                    className={activeTab === item.id ? 'active' : ''}
                  >
                    <item.icon size={16} />
                    {item.title}
                  </button>
                ))}
              </div>
              {activeTab === 'dna' && (
                <CompanyDna
                  base={base}
                  lead={lead}
                  user={user}
                  readOnly={readOnly}
                  readOnlyTip={readOnlyTip}
                  refreshKey={refresh}
                  notify={notify}
                  onChanged={() => {
                    setRefresh((n) => n + 1);
                    onChange();
                  }}
                />
              )}
              {activeTab === 'overview' && (
                <>
                  <div ref={checkPanelRef}>
                    <CheckCompany
                      projectId={project.id}
                      base={base}
                      lead={lead}
                      user={user}
                      ready={!!ready}
                      onTraining={onTraining}
                      notify={notify}
                      onChanged={() => {
                        setRefresh((n) => n + 1);
                        onChange();
                      }}
                      onQualified={(updated) => {
                        setLead((current) => (current ? { ...current, ...updated } : current));
                        setRefresh((n) => n + 1);
                        onChange();
                        setTab('email');
                      }}
                    />
                  </div>
                  {(lead.handoff || lead.has_handoff) && (
                    <LeadSales
                      projectId={project.id}
                      lead={lead}
                      user={user}
                      brands={brands}
                      notify={notify}
                      onChanged={() => {
                        setRefresh((n) => n + 1);
                        onChange();
                      }}
                      onOpenReply={(messageId) => {
                        setFocusReplyId(messageId);
                        setTab('email');
                      }}
                      onOpenCall={(callId) => {
                        setFocusCallId(callId);
                        setTab('calls');
                      }}
                    />
                  )}
                  <div ref={brandPanelRef}>
                    <BrandPanel
                      base={base}
                      lead={lead}
                      brands={brands}
                      user={user}
                      notify={notify}
                      onSaved={(updated) => {
                        setLead((current) => (current ? { ...current, ...updated } : current));
                        onChange();
                      }}
                    />
                  </div>
                  <ContactPlan base={base} lead={lead} refresh={refresh} />
                  <CompanyOverview
                    base={base}
                    lead={lead}
                    user={user}
                    onTab={setTab}
                    notify={notify}
                    onChanged={() => {
                      setRefresh((n) => n + 1);
                      onChange();
                    }}
                    readOnly={isSales || readOnly}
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
              {activeTab === 'campaigns' && !isSales && (
                <div className="company-campaigns">
                  <div className="section-title">
                    <div>
                      <h3>Email campaigns</h3>
                      <p className="muted">
                        Choose a sequence and track the next follow-up for this company.
                      </p>
                    </div>
                    <button
                      className="button primary"
                      disabled={
                        readOnly ||
                        isLeadLocked(lead) ||
                        lead.stale ||
                        lead.status !== 'QUALIFIED' ||
                        !ready
                      }
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => setEnrolling(true)}
                    >
                      <Plus size={16} />
                      Add to campaign
                    </button>
                  </div>
                  {isLeadLocked(lead) ? (
                    <GateLock
                      message={lockMessageFor(lead)}
                      onOpenCheck={() => setTab('reasoning')}
                    />
                  ) : (
                    (lead.stale || lead.status !== 'QUALIFIED' || !ready) && (
                      <Alert>
                        Campaign enrollment requires a qualified lead on the current published
                        training. You can create an email draft at any time.
                      </Alert>
                    )
                  )}
                  {!lead.campaigns?.length && (
                    <p className="muted">This company has no campaigns yet.</p>
                  )}
                  {lead.campaigns?.map((campaign) => (
                    <article key={campaign.id} className="company-campaign-card">
                      <div>
                        <a href={`#projects/${project.id}/funnels`}>
                          <strong>{campaign.funnel_name}</strong>
                        </a>
                        <small>
                          {campaign.recipient} · {label(campaign.funnel_status)} campaign
                        </small>
                      </div>
                      <Badge value={campaign.status.toLowerCase()}>{label(campaign.status)}</Badge>
                      <p>
                        {campaign.next_step} of {campaign.step_count} messages sent
                      </p>
                      <p>
                        {campaign.status === 'QUEUED'
                          ? campaign.funnel_status === 'ACTIVE'
                            ? 'Next: ' + new Date(campaign.next_send_at).toLocaleString()
                            : 'Waiting for campaign activation'
                          : campaign.reason}
                      </p>
                    </article>
                  ))}
                </div>
              )}
              {activeTab === 'reasoning' && (
                <CheckCompany
                  projectId={project.id}
                  base={base}
                  lead={lead}
                  user={user}
                  ready={!!ready}
                  onTraining={onTraining}
                  notify={notify}
                  onChanged={() => {
                    setRefresh((n) => n + 1);
                    onChange();
                  }}
                  onQualified={(updated) => {
                    setLead((current) => (current ? { ...current, ...updated } : current));
                    setRefresh((n) => n + 1);
                    onChange();
                    setTab('email');
                  }}
                />
              )}
              {activeTab === 'reasoning' && !run && (
                <Empty icon={<ScanLine size={28} />} title="Ready for a closer look">
                  {ready
                    ? 'Run qualification to see the fit score, evidence, rule-by-rule assessment and research gaps.'
                    : 'Publish project training, then return to qualify this lead.'}
                </Empty>
              )}
              {activeTab === 'reasoning' && run && (
                <div className="result-content">
                  <div className="result-metrics">
                    <div>
                      <small>AI DECISION</small>
                      <Badge value={run.result.decision} />
                    </div>
                    <div title={fitBandsText}>
                      <small>FIT SCORE</small>
                      <strong>
                        {run.result.score}
                        <span>/100</span>
                      </strong>
                    </div>
                    <div>
                      <small>CONFIDENCE</small>
                      <strong>
                        {run.result.confidence}
                        <span>%</span>
                      </strong>
                    </div>
                    <div>
                      <small>TRAINING</small>
                      <strong>v{run.training_version}</strong>
                    </div>
                  </div>
                  <FitBands
                    inline
                    score={run.id === lead.latest_run_id && !lead.stale ? run.result.score : null}
                  />
                  <section className="reasoning-summary">
                    <span className="eyebrow">WHY THIS DECISION</span>
                    <p>{run.result.summary}</p>
                    <small>
                      {run.created_by} · {date(run.created_at)} · {run.model}
                    </small>
                  </section>
                  <RunFindings run={run} />
                  {(lead.next_step !== 'NONE' || run.result.outreach?.call_script) && (
                    <section className="outreach-box">
                      <div className="outreach-heading">
                        <NextStepBadge step={lead.next_step} />
                        <small>
                          Fit {run.result.score}/100 · {nextStepLabels[lead.next_step].hint}
                        </small>
                      </div>
                      {lead.contact_name && (
                        <p className="outreach-contact">
                          <Users size={15} />
                          <span>
                            <strong>{lead.contact_name}</strong>
                            {lead.contact_role && <small> · {lead.contact_role}</small>}
                          </span>
                          {!isSales && (
                            <button
                              className="text-button"
                              disabled={readOnly}
                              onClick={() => void eraseContact()}
                              title={readOnly ? readOnlyTip : 'Delete this contact from the lead'}
                            >
                              Remove contact
                            </button>
                          )}
                        </p>
                      )}
                      {run.result.outreach?.why_qualified && (
                        <>
                          <h3>Why this lead qualifies</h3>
                          <p>{run.result.outreach.why_qualified}</p>
                        </>
                      )}
                      {run.result.outreach?.call_script && (
                        <>
                          <h3>Call opener</h3>
                          <blockquote className="call-script">
                            {run.result.outreach.call_script}
                          </blockquote>
                          <small className="fine-print">
                            Read this as a starting point and verify every claim against the
                            evidence tab before contacting anyone.
                          </small>
                        </>
                      )}
                    </section>
                  )}
                  <h3>Qualification criteria</h3>
                  <p className="rule-legend">
                    Every approved rule is evaluated as Meets, Does not meet or Unable to verify.
                    Unable to verify is used only after research could not settle it, and Meets
                    needs a web source or your lead list.
                  </p>
                  <Criteria items={run.result.criteria} kind="criterion" evidence={run.evidence} />
                  <h3>Exclusion checks</h3>
                  {run.result.exclusions.length ? (
                    <Criteria
                      items={run.result.exclusions}
                      kind="exclusion"
                      evidence={run.evidence}
                    />
                  ) : (
                    <p className="muted">No exclusion rules defined in this training version.</p>
                  )}
                  {run.result.gaps.length > 0 && (
                    <section className="gaps-box">
                      <h3>Evidence gaps</h3>
                      <ul>
                        {run.result.gaps.map((gap, i) => (
                          <li key={i}>{gap}</li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {run.result.next_steps.length > 0 && (
                    <>
                      <h3>Next research steps</h3>
                      <ul className="next-steps">
                        {run.result.next_steps.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>
              )}
              {activeTab === 'evidence' && !run && (
                <Empty icon={<ScanLine size={28} />} title="Ready for a closer look">
                  {ready
                    ? 'Run qualification to see the fit score, evidence, rule-by-rule assessment and research gaps.'
                    : 'Publish project training, then return to qualify this lead.'}
                </Empty>
              )}
              {activeTab === 'evidence' && run && (
                <div className="evidence-list">
                  <p className="muted">
                    These are the exact source excerpts supplied to this analysis. Source IDs
                    connect them to the reasoning.
                  </p>
                  {run.evidence.map((item) => (
                    <details key={item.id}>
                      <summary>
                        <span className="evidence-id">{item.id}</span>
                        {item.title}
                      </summary>
                      <div className="evidence-content">
                        {item.url && <ExternalLink url={item.url} />}
                        <small>Captured {date(item.captured_at)}</small>
                        <pre>{item.content}</pre>
                      </div>
                    </details>
                  ))}
                </div>
              )}
              {activeTab === 'history' && !run && (
                <Empty icon={<ScanLine size={28} />} title="Ready for a closer look">
                  {ready
                    ? 'Run qualification to see the fit score, evidence, rule-by-rule assessment and research gaps.'
                    : 'Publish project training, then return to qualify this lead.'}
                </Empty>
              )}
              {activeTab === 'history' && run && (
                <div className="history-list">
                  <h3>Qualification runs</h3>
                  {lead.runs?.map((item) => (
                    <button
                      className={'run-history ' + (item.id === runId ? 'selected' : '')}
                      key={item.id}
                      onClick={() => {
                        setRunId(item.id);
                        setTab('reasoning');
                      }}
                    >
                      <span>
                        <strong>
                          Training v{item.training_version} · lead revision {item.lead_revision}
                        </strong>
                        <small>
                          {date(item.created_at)} · {item.created_by} · {item.model}
                        </small>
                      </span>
                      <Badge value={item.result.decision} />
                      <ArrowRight size={16} />
                    </button>
                  ))}
                  <h3>Human review record</h3>
                  {lead.reviews?.length ? (
                    lead.reviews.map((item) => (
                      <div className="human-review-history" key={item.id}>
                        <div>
                          <Badge value={item.decision} />
                          <small>
                            {item.created_by} · {date(item.created_at)} · analysis #{item.run_id}
                          </small>
                        </div>
                        <p>{item.notes}</p>
                      </div>
                    ))
                  ) : (
                    <p className="muted">No human reviews yet.</p>
                  )}
                </div>
              )}
              {activeTab === 'email' && (
                <div className="feedback-tab" ref={emailPanelRef}>
                  <LeadAiCostLine base={base} refresh={refresh} />
                  {!isSales && (
                    <>
                      {isLeadLocked(lead) ? (
                        <ContactLockedCard
                          lead={lead}
                          onOpenCheck={() => setTab('reasoning')}
                        />
                      ) : (
                        <EmailComposer
                          base={base}
                          lead={lead}
                          brands={brands}
                          startEditing={composeReady}
                          onCampaign={() => setTab('campaigns')}
                          onOpenCheck={() => setTab('reasoning')}
                          onChangeBrand={
                            !lead.brand_fixed_at &&
                            (user.role === 'admin' ||
                              (user.role === 'researcher' && lead.assigned_to === user.id))
                              ? () => setTab('overview')
                              : undefined
                          }
                          onSent={() => {
                            setRefresh((n) => n + 1);
                            onChange();
                            notify('Email sent and logged against this lead.');
                          }}
                        />
                      )}
                      <OutreachOutcomeForm
                        base={base}
                        lead={lead}
                        onSaved={() => {
                          setRefresh((n) => n + 1);
                          onChange();
                          notify('Response recorded. Further sequence messages stopped.');
                        }}
                      />
                    </>
                  )}
                  <IncomingReplies
                    base={base}
                    readOnly={isSales || readOnly}
                    highlightMessageId={focusReplyId}
                    onGiveToSales={
                      canGive
                        ? (message) =>
                            setGivingToSales({
                              origin: { kind: 'reply', id: message.id, text: message.body },
                            })
                        : undefined
                    }
                    onSent={() => {
                      setRefresh((n) => n + 1);
                      onChange();
                    }}
                  />
                  <CompanyWhatsApp
                    base={base}
                    lead={lead}
                    user={user}
                    refresh={refresh}
                    notify={notify}
                  />
                  <EmailHistory
                    base={base}
                    emails={lead.emails || []}
                    loadFiles={!isSales}
                  />
                </div>
              )}
              {activeTab === 'calls' && (
                <LeadCalls
                  projectId={project.id}
                  lead={lead}
                  calls={lead.calls || []}
                  highlightCallId={focusCallId}
                  onOpenCheck={() => setTab('reasoning')}
                  onGiveToSales={
                    canGive
                      ? ({ callId, notes, stage }) =>
                          setGivingToSales({
                            origin: callId ? { kind: 'call', id: callId, text: notes } : null,
                            fromStage: stage,
                          })
                      : undefined
                  }
                  onSaved={(row) => {
                    if (row?.stage) {
                      setLead((current) => (current ? { ...current, stage: row.stage } : current));
                    }
                    setRefresh((n) => n + 1);
                    onChange();
                    notify('Call status saved to the call history.');
                  }}
                />
              )}
              {activeTab === 'comments' && (
                <LeadComments
                  base={base}
                  lead={lead}
                  onSaved={(crm) => {
              setLead((current) => current && { ...current, ...crm });
              setRefresh((n) => n + 1);
              onChange();
            }}
                />
              )}
              {activeTab === 'feedback' && !isSales && (
                <FeedbackTab
                  base={base}
                  runId={runId}
                  feedback={lead.feedback || []}
                  onSaved={() => {
                    setRefresh((n) => n + 1);
                    onChange();
                    notify(
                      'Feedback saved to the training library. Publish a new training version to apply it.',
                    );
                  }}
                />
              )}
              {runId !== lead.latest_run_id && (
                <div className="inline-notice">
                  <History size={17} />
                  <span>You are viewing an earlier analysis.</span>
                  <button className="text-button" onClick={() => setRunId(lead.latest_run_id)}>
                    View latest
                  </button>
                </div>
              )}
              {!isSales &&
                activeTab === 'reasoning' &&
                run &&
                runId === lead.latest_run_id &&
                !lead.stale && (
                <form className="human-review-form" onSubmit={review}>
                  <div className="section-title">
                    <h3>
                      <ShieldCheck size={18} />
                      Record your review
                    </h3>
                    <span className="muted">
                      {lead.reviewed ? 'Add a follow-up decision' : 'Human judgment'}
                    </span>
                  </div>
                  <label>
                    Final decision
                    <select
                      value={decision}
                      onChange={(e) => setDecision(e.target.value as Decision)}
                    >
                      <option value="QUALIFIED">Qualified</option>
                      <option value="NOT_A_TARGET">Not a target</option>
                      <option value="NEEDS_REVIEW">Needs more research</option>
                    </select>
                  </label>
                  <label>
                    Your reasoning
                    <textarea
                      rows={3}
                      value={reviewNotes}
                      onChange={(e) => setReviewNotes(e.target.value)}
                      minLength={15}
                      maxLength={6000}
                      required
                      placeholder="Explain the evidence you checked and why you agree or disagree…"
                    />
                  </label>
                  <button
                    className="button primary"
                    disabled={readOnly || busy || reviewNotes.trim().length < 15}
                    title={readOnly ? readOnlyTip : undefined}
                  >
                    <ClipboardCheck size={16} />
                    Save review
                  </button>
                </form>
              )}
            </>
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
function Criteria({
  items,
  kind,
  evidence,
}: {
  items: CriterionResult[];
  kind: 'criterion' | 'exclusion';
  /** The run's evidence, so each cited id links to the page it came from. */
  evidence: Evidence[];
}) {
  return (
    <div className="criteria-list">
      {items.map((item, index) => (
        <div className="criterion" key={index}>
          <div>
            <span className="criterion-number">{String(index + 1).padStart(2, '0')}</span>
            <strong>{item.criterion}</strong>
            <Badge value={item.outcome}>{ruleOutcomeLabel(item.outcome, kind)}</Badge>
          </div>
          <p>{item.evidence}</p>
          <SourceLinks ids={item.source_ids} evidence={evidence} />
        </div>
      ))}
    </div>
  );
}

const nextStepLabels: Record<NextStep, { label: string; hint: string }> = {
  CALL_READY: { label: 'Call ready', hint: 'Strong fit. Use the call script on the lead.' },
  SEND_EMAIL: { label: 'Send an email', hint: 'Good fit. Open with an email before calling.' },
  REVIEW_WITH_CLIENT: {
    label: 'Review with client',
    hint: 'Partial fit or open questions. Confirm before any outreach.',
  },
  NONE: { label: 'No outreach', hint: 'Not a target, or not qualified against current training.' },
};
export function NextStepBadge({ step }: { step: NextStep }) {
  const meta = nextStepLabels[step];
  const icon =
    step === 'CALL_READY' ? <Phone size={12} /> : step === 'SEND_EMAIL' ? <Mail size={12} /> : null;
  return (
    <span className={'next-step next-step-' + step.toLowerCase()} title={meta.hint}>
      {icon}
      {meta.label}
    </span>
  );
}
/**
 * Lead-level correction. It never rewrites the stored analysis; it joins the project
 * training library so the next published version reflects the reviewer's judgment.
 */
function FeedbackTab({
  base,
  runId,
  feedback,
  onSaved,
}: {
  base: string;
  runId: number | null;
  feedback: LeadFeedback[];
  onSaved: () => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [verdict, setVerdict] = useState<'CORRECT' | 'INCORRECT'>('INCORRECT');
  const [expected, setExpected] = useState<Decision>('NOT_A_TARGET');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <div className="feedback-tab">
      <p className="muted">
        Tell the project what this analysis got right or wrong. Corrections become part of the
        training library and are applied when an administrator publishes the next training version.
        The stored analysis and the lead&apos;s decision are never rewritten.
      </p>
      {error && <Alert>{error}</Alert>}
      <form
        className="form-stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await api(base + '/feedback', {
              method: 'POST',
              body: json({
                run_id: runId,
                verdict,
                expected_decision: verdict === 'INCORRECT' ? expected : null,
                notes,
              }),
            });
            setNotes('');
            onSaved();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          This qualification was
          <select value={verdict} onChange={(e) => setVerdict(e.target.value as typeof verdict)}>
            <option value="INCORRECT">Wrong — the training needs to change</option>
            <option value="CORRECT">Right — reinforce this reasoning</option>
          </select>
        </label>
        {verdict === 'INCORRECT' && (
          <label>
            It should have been
            <select value={expected} onChange={(e) => setExpected(e.target.value as Decision)}>
              <option value="NOT_A_TARGET">Not a target</option>
              <option value="QUALIFIED">Qualified</option>
              <option value="NEEDS_REVIEW">Needs review</option>
            </select>
          </label>
        )}
        <label>
          What the training should learn
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={4}
            minLength={15}
            maxLength={4000}
            required
            placeholder="Explain the rule or distinction that was missed, so future research applies it."
          />
          <small>At least 15 characters. Describe the rule, not just this one company.</small>
        </label>
        <div className="form-actions">
          <button
            className="button primary"
            disabled={readOnly || busy}
            title={readOnly ? readOnlyTip : undefined}
          >
            {busy ? <Spinner text="Saving…" /> : 'Add to training library'}
          </button>
        </div>
      </form>
      <h3>Feedback on this lead</h3>
      {feedback.length ? (
        feedback.map((item) => (
          <div className="human-review-history" key={item.id}>
            <div>
              <Badge value={item.verdict === 'CORRECT' ? 'QUALIFIED' : 'NEEDS_REVIEW'}>
                {item.verdict === 'CORRECT' ? 'Confirmed' : 'Corrected'}
              </Badge>
              <small>
                {item.created_by} · {date(item.created_at)} ·{' '}
                {item.applied_version
                  ? 'applied in training v' + item.applied_version
                  : 'awaiting the next published training version'}
              </small>
            </div>
            {item.expected_decision && (
              <p>
                <strong>Should have been:</strong> {label(item.expected_decision)}
              </p>
            )}
            <p>{item.notes}</p>
          </div>
        ))
      ) : (
        <p className="muted">No feedback recorded for this lead yet.</p>
      )}
    </div>
  );
}

/** The Review queue's "Show" choice in the filter bar; the first is the page's default. */
const queueViews = [
  { value: 'REVIEW_QUEUE', label: 'Review queue' },
  { value: 'ALL', label: 'All leads' },
];

/**
 * The whole-project lists the Export menu offers below the current filter, named as the people
 * who ask for them name them. Each is a plain status, so the file holds exactly the leads the
 * list's own badge shows: the two rejections stay separate because one is a person's decision
 * and the other is the analysis's.
 */
const exportLists = [
  { value: 'QUALIFIED', label: 'Qualified', hint: 'Qualified on the current training' },
  { value: 'DISQUALIFIED', label: 'Disqualified', hint: 'Rejected by hand by your team' },
  { value: 'NEEDS_REVIEW', label: 'Needs review', hint: 'Waiting for a person to decide' },
  { value: 'NOT_A_TARGET', label: 'Not a target', hint: 'The analysis ruled these out' },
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
        { value: 'ALL', label: 'All leads' },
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
        { value: 'NOT_A_TARGET', label: 'Not a target' },
        // A person's own rejection, which no analysis produces.
        { value: 'DISQUALIFIED', label: 'Disqualified' },
        { value: 'UNREVIEWED', label: 'Unreviewed' },
      ],
    },
    {
      name: 'Lead Status & Outreach',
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
