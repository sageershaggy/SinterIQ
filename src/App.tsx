import { AgyBanner } from './AgyBanner';
import { UpdateNotice } from './UpdateNotice';
import { useEffect, useMemo, useRef, useState, lazy, Suspense, type CSSProperties, type FormEvent } from 'react';
import {
  Archive,
  ArrowRight,
  BarChart3,
  BookOpen,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarCheck,
  ListChecks,
  Check,
  ChevronDown,
  Columns3,
  FolderOpen,
  GitMerge,
  Globe,
  History,
  LayoutGrid,
  Library,
  Plus,
  Route,
  ScanLine,
  Search,
  Sparkles,
  Send,
  Radio,
  Settings as SettingsIcon,
  ShieldCheck,
  Users,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Inbox as InboxIcon,
  Mail,
  Megaphone,
  PhoneCall,
  Trash2,
} from 'lucide-react';
import type { Account, Project, User } from '../shared/types';
import type { ProjectAiMemberResponse } from '../shared/project-ai';
import type { GuideMode } from '../shared/guides';
import { auditActionLabel } from '../shared/audit-labels';
import { shortBuild, type BuildInfo } from '../shared/build';
import {
  defaultNavGroupState,
  ensureGroupExpanded,
  firstProjectView,
  isProjectViewVisible,
  pageTitleFor,
  pageTitles,
  resolveSelectedProjectId,
  selectedProjectStorageKey,
  startRouteFor,
  switchProjectHash,
  visibleNavGroups,
  type NavChildItem,
  type NavGroupId,
} from '../shared/project-nav';
import { pageHelp } from '../shared/page-help';
import { stageLabels } from '../shared/stages';
import type { WorkspaceProfile } from '../shared/workspace-profile';
import { api, ApiError, date, json, setApiViewAs, type Session } from './api';
import {
  VIEW_AS_READ_ONLY_TIP,
  viewAsEndToast,
  viewAsStartToast,
  type ViewAsTarget,
} from '../shared/view-as';
import { ViewAsBar, ViewAsContext, ViewAsSwitcher } from './ViewAs';
import {
  ActionWithTip,
  InfoTip,
  Alert,
  Badge,
  Brand,
  Empty,
  ExternalLink,
  ListLoadError,
  Modal,
  NewBadge,
  PageHeader, PageHelp,
  Skeleton,
  Spinner,
  TipButton,
  Toast,
  UtilityBar,
} from './ui';
import { Notifications } from './Notifications';
import { MyTasks, TaskDock } from './MyTasks';
import { AccountMenu } from './AccountMenu';
import { FestiveProvider, FestiveSlot } from './festive/Festive';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ProjectBadge, ProjectColours } from './ProjectBadge';
import { ProjectBranding } from './ProjectBranding';
import './ProjectBranding.css';
import { ProjectAiHeaderBadge, ProjectAiSettings } from './ProjectAiSettings';
import { applyPalette } from './palette';
import { isPaletteShortcut } from './ui/keyboard';
import { CommandPalette } from './CommandPalette';
import { AnalysisIndicator } from './AnalysisIndicator';
import { AssistantPanel, useAssistantOpen } from './assistant/AssistantPanel';
import { BriefLauncher } from './assistant/CompanyBrief';
import { pageContext } from './assistant/pageContext';
import { ProjectLibrary } from './ProjectLibrary';
import { DeleteProjectDialog } from './DeleteProject';
import { ConversionDashboard } from './ConversionDashboard';
import { NoPersonYet } from './NoPersonYet';
import { CheckTheseCompanies } from './CheckTheseCompanies';
import { NotFitWeek } from './NotFitWeek';
import { BusinessDevelopmentToday, DailyEmailProgressCell } from './DailyProgress';
import { useOnboarding } from './useOnboarding';
import { NoProject } from './NoProject';
import { ExtensionSettings } from './ExtensionSettings';
import { focusedList, leadLink, readRoute, type View } from './navigation';
import './Shell.css';
const Training = lazy(() => import('./Training'));
const ApprovedAnswers = lazy(() => import('./ApprovedAnswers'));
const Today = lazy(() => import('./Today'));
const Leads = lazy(() => import('./Leads'));
const LeadLibrary = lazy(() => import('./LeadLibrary'));
const Pipeline = lazy(() => import('./Pipeline'));
const Funnels = lazy(() => import('./Funnels'));
const Settings = lazy(() => import('./Settings'));
const Mailbox = lazy(() => import('./Mailbox'));
const Inbox = lazy(() => import('./Inbox'));
const Calls = lazy(() => import('./Calls'));
const DailyList = lazy(() => import('./DailyList').then((m) => ({ default: m.DailyList })));
const SalesLeads = lazy(() => import('./SalesLeads'));
const ResearchLog = lazy(() => import('./ResearchLog'));
const Signals = lazy(() => import('./Signals'));
const Campaigns = lazy(() => import('./Campaigns'));
const InquiriesInbox = lazy(() =>
  import('./InquiriesInbox').then((m) => ({ default: m.InquiriesInbox })),
);
const Duplicates = lazy(() => import('./Duplicates').then((m) => ({ default: m.Duplicates })));
const AssignRules = lazy(() => import('./AssignRules').then((m) => ({ default: m.AssignRules })));
const WebsiteForms = lazy(() =>
  import('./WebsiteForms').then((m) => ({ default: m.WebsiteForms })),
);
const CheckOutcomes = lazy(() =>
  import('./CheckOutcomes').then((m) => ({ default: m.CheckOutcomes })),
);

let buildRequest: Promise<BuildInfo | undefined> | undefined;

function loadBuild() {
  buildRequest ??= fetch('/api/health')
    .then(async (response) => {
      if (response.ok || response.status === 503) {
        const health: { build?: BuildInfo } = await response.json();
        return health.build;
      }
    })
    .catch(() => undefined);
  return buildRequest;
}

const navGroupsStorageKey = 'imt_nav_groups_v3';

function readStoredProjectId(userId: number): number | null {
  try {
    const raw = window.localStorage.getItem(selectedProjectStorageKey(userId));
    if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
    return Number(raw);
  } catch {
    return null;
  }
}

function writeStoredProjectId(userId: number, projectId: number | null) {
  try {
    const key = selectedProjectStorageKey(userId);
    if (projectId === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(projectId));
  } catch {
    // Ignore storage errors (e.g. restricted browser contexts).
  }
}

function readNavGroupState(initialView: View, role: User['role']): Record<NavGroupId, boolean> {
  const state: Record<NavGroupId, boolean> = { ...defaultNavGroupState };
  try {
    const raw = window.localStorage.getItem(navGroupsStorageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<NavGroupId, unknown>>;
      for (const id of Object.keys(state) as NavGroupId[])
        if (typeof parsed[id] === 'boolean') state[id] = parsed[id];
    }
  } catch {
    // Fall back to default state.
  }
  return ensureGroupExpanded(state, initialView, role);
}

function writeNavGroupState(state: Record<NavGroupId, boolean>) {
  try {
    window.localStorage.setItem(navGroupsStorageKey, JSON.stringify(state));
  } catch {
    // Ignore storage errors.
  }
}

const Onboarding = lazy(() => import('./Onboarding'));
const navIcons: Record<View, typeof ScanLine> = {
  today: CalendarDays,
  projects: FolderOpen,
  welcome: FolderOpen,
  settings: SettingsIcon,
  leads: Building2,
  'lead-library': Library,
  campaigns: Megaphone,
  signals: Radio,
  pipeline: Columns3,
  funnels: Send,
  inbox: InboxIcon,
  calls: PhoneCall,
  tasks: ListChecks,
  sales: Briefcase,
  training: BookOpen,
  answers: BookOpen,
  overview: LayoutGrid,
  review: ShieldCheck,
  mailbox: Mail,
  activity: History,
  inquiries: InboxIcon,
  duplicates: GitMerge,
  'assign-rules': Route,
  'website-forms': Globe,
  'check-outcomes': BarChart3,
  'daily-list': CalendarCheck,
};

export { ViewAsContext } from './ViewAs';

export default function App({
  user,
  guideVersion,
  onGuideMode,
  initialViewAs = null,
  onLogout,
}: {
  user: User;
  guideVersion?: () => number;
  onGuideMode: (mode: GuideMode, version?: number) => void;
  initialViewAs?: ViewAsTarget | null;
  onLogout: () => Promise<void>;
}) {
  const [identity, setIdentity] = useState<WorkspaceProfile & { logoVersion: number }>();
  useEffect(() => {
    let current = true;
    const load = () => api<WorkspaceProfile>('/workspace').then((profile) => {
      if (!current) return;
      // One browser session belongs to one install. Refresh display names without changing keys.
      Object.assign(stageLabels, profile.stage_labels);
      // A replacement logo must retry even when has_logo stays true.
      setIdentity({ ...profile, logoVersion: Date.now() });
    }).catch(() => undefined);
    void load();
    window.addEventListener('imt:workspace', load);
    return () => { current = false; window.removeEventListener('imt:workspace', load); };
  }, []);
  const product = identity?.product_name || 'IMT';
  const [build, setBuild] = useState<BuildInfo>();
  const [projects, setProjects] = useState<Project[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [viewAs, setViewAs] = useState<ViewAsTarget | null>(
    user.role === 'admin' ? initialViewAs : null,
  );
  const [switchingViewAs, setSwitchingViewAs] = useState(false);
  const [route, setRoute] = useState(readRoute);
  const [listRequest, setListRequest] = useState<{ query: string } | null>(null);
  const [view, setView] = useState<View>(route.view),
    [selected, setSelected] = useState<number | null>(
      () => route.projectId ?? readStoredProjectId(user.id),
    ),
    [navGroups, setNavGroups] = useState<Record<NavGroupId, boolean>>(() =>
      readNavGroupState(route.view, (user.role === 'admin' && initialViewAs ? initialViewAs.role : user.role)),
    );
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('imt.navCollapsed') === '1';
    } catch {
      return false;
    }
  });
  function toggleNavigation() {
    setNavCollapsed(!navCollapsed);
    try {
      window.localStorage.setItem('imt.navCollapsed', navCollapsed ? '0' : '1');
    } catch {
      // The control also works when storage is unavailable.
    }
  }
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newProject, setNewProject] = useState(false),
    [editProject, setEditProject] = useState(false),
    [menu, setMenu] = useState(false),
    [deleting, setDeleting] = useState<Project | null>(null);
  const [refresh, setRefresh] = useState(0),
    [notice, setNotice] = useState(''),
    [waitingCount, setWaitingCount] = useState(0),
    [projectAi, setProjectAi] = useState<ProjectAiMemberResponse | null>(null);

  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menu) return;
    const trigger = mobileTrigger.current;
    const desktop = window.matchMedia('(min-width: 901px)');
    const close = () => setMenu(false);
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !navigation.current?.querySelector('[role="menu"], dialog[open]')
      )
        close();
    };
    navigation.current?.querySelector('button')?.focus();
    desktop.addEventListener('change', close);
    document.addEventListener('keydown', escape);
    return () => {
      desktop.removeEventListener('change', close);
      document.removeEventListener('keydown', escape);
      if (!desktop.matches && !document.querySelector('dialog[open]')) trigger?.focus();
    };
  }, [menu]);

  const [checkedRoute, setCheckedRoute] = useState<number | null>(null);
  const showLibrary = view === 'projects';
  const onProjectView = view !== 'welcome' && view !== 'projects' && view !== 'settings';
  const viewedAccount = viewAs ? accounts.find((a) => a.id === viewAs.id) : undefined;
  const effectiveUser: User = viewAs
    ? {
        id: viewAs.id,
        username: viewedAccount?.username ?? '',
        name: viewAs.name,
        role: viewAs.role,
      }
    : user;
  const canSetUp = user.role === 'admin' && !viewAs;
  const setup = useOnboarding(canSetUp, refresh, view);
  useEffect(() => {
    if (view === 'welcome' && !canSetUp) window.location.replace('#today');
  }, [view, canSetUp]);
  const visibleProjects = useMemo(
    () => viewAs ? projects.filter((p) => viewAs.project_ids.includes(p.id)) : projects,
    [projects, viewAs],
  );
  const projectColours = useMemo(
    () => new Map(visibleProjects.map((p) => [p.id, p.brand_colour])),
    [visibleProjects],
  );
  const activeProjects = useMemo(
    () => visibleProjects.filter((p) => !p.archived_at),
    [visibleProjects],
  );
  const project = visibleProjects.find((p) => p.id === selected);
  const routeProject =
    route.projectId !== null ? visibleProjects.find((p) => p.id === route.projectId) : undefined;
  const activeProject =
    view === 'welcome' || view === 'projects' || view === 'settings'
      ? project
      : view === 'today' && route.projectId === null
        ? project
        : routeProject;
  const archived = onProjectView && Boolean(activeProject?.archived_at);
  const readOnly = Boolean(viewAs) || archived;
  // The menu can change view before the new project hash arrives from Settings.
  const assistantProject = route.projectId === null ? project : activeProject;
  const assistantContext =
    activeProject &&
    !activeProject.archived_at &&
    route.view === view &&
    (route.projectId === null || route.projectId === activeProject.id)
      ? pageContext(route, activeProject.id)
      : null;
  const focus = focusedList(view, route.query);
  const [listVisit, setListVisit] = useState(0);
  const [projectsError, setProjectsError] = useState('');
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  // A screen that is already open stays through a failed refresh, with what was typed in it.
  const projectsMissing = Boolean(projectsError) && !visibleProjects.length && !projectsLoaded;
  const listKey = `${activeProject?.id}-${effectiveUser.id}-${route.query}-${listVisit}`;
  const assistant = useAssistantOpen(user.id, assistantContext, user.role, !!viewAs);
  const reload = () => setRefresh((value) => value + 1);
  useEffect(() => {
    if (!activeProject || !onProjectView) {
      setProjectAi(null);
      return;
    }
    let cancelled = false;
    api<ProjectAiMemberResponse>('/projects/' + activeProject.id + '/ai')
      .then((summary) => {
        if (!cancelled) setProjectAi(summary);
      })
      .catch(() => {
        if (!cancelled) setProjectAi(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeProject?.id, onProjectView, refresh, viewAs?.id]);
  const fullBuildText = build
    ? [`v${build.version}`, build.sha, build.number && `#${build.number}`, build.time]
        .filter(Boolean)
        .join(' · ')
    : '';
  useEffect(() => {
    setApiViewAs(Boolean(viewAs));
  }, [viewAs]);
  useEffect(() => {
    document.title = pageTitleFor(view).replace(/^IMT/, () => product);
  }, [view, product]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      event.preventDefault();
      if (document.querySelector('dialog:modal')) return;
      setPaletteOpen((prev) => !prev);
    };
    // Bubble after the editor has had a chance to claim Ctrl+K for links.
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useEffect(() => {
    void loadBuild().then(setBuild);
  }, []);
  useEffect(() => {
    const sync = () => {
      const next = readRoute();
      setRoute(next);
      setView(next.view);
      setNavGroups((prev) => {
        const updated = ensureGroupExpanded(prev, next.view, effectiveUser.role);
        if (updated !== prev) writeNavGroupState(updated);
        return updated;
      });
      setMenu(false);
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, [effectiveUser.role]);
  useEffect(() => {
    // Without the list, the project chosen last must not be forgotten.
    if (loading || (projectsError && !visibleProjects.length)) return;
    const fallback =
      selected !== null && selected !== route.projectId
        ? selected
        : readStoredProjectId(user.id);
    const matched = resolveSelectedProjectId(route.projectId, fallback, visibleProjects);
    const resolved = matched ?? visibleProjects[0]?.id ?? null;
    if (resolved !== selected) setSelected(resolved);
    if (!viewAs) writeStoredProjectId(user.id, resolved);
    if (view === 'today' && route.projectId === null && resolved !== null) {
      const start = startRouteFor(effectiveUser.role, resolved, visibleProjects);
      if (start.projectId !== null) {
        const nextHash = '#' + start.hash;
        window.location.replace(nextHash);
        setRoute(readRoute(nextHash));
      }
    }
  }, [loading, projectsError, visibleProjects, route.projectId, selected, user.id, viewAs, view, effectiveUser.role]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, selected, route.leadId]);
  useEffect(() => {
    let cancelled = false;
    let sessionRequest = 0;
    let projectsRequest = 0;
    const load = (focus?: FocusEvent) => {
      const asked = ++projectsRequest;
      const current = () => !cancelled && asked === projectsRequest;
      api<Project[]>('/projects')
        .then(async (items) => {
          const id = route.projectId;
          const canSee = (p: Project) => !viewAs || viewAs.project_ids.includes(p.id);
          // Direct links use the normal membership-checked detail route. Also make the
          // library reachable for people whose only assignments have been archived.
          if (id !== null && (!viewAs || viewAs.project_ids.includes(id)) && !items.some(p => p.id === id)) {
            try {
              const detail = await api<{ project: Project }>('/projects/' + id);
              items.push(detail.project);
            } catch (e) {
              if (!(e instanceof ApiError && e.status === 404)) throw e;
            }
          } else if (id === null && (showLibrary || !items.some(canSee))) {
            const archivedItems = await api<Project[]>('/projects?archived_only=1');
            items.push(...archivedItems);
          }
          if (current()) {
            setProjects(items);
            setProjectsLoaded(true);
            setCheckedRoute(id);
            setProjectsError('');
            setError('');
          }
        })
        .catch((e) => {
          if (current()) {
            setProjectsError(e.message);
            setError(e.message);
          }
        })
        .finally(() => {
          if (current()) setLoading(false);
        });
      if (focus || viewAs) {
        const request = ++sessionRequest;
        const version = guideVersion?.();
        api<Session>('/auth/me')
          .then((s) => {
            if (cancelled || request !== sessionRequest) return;
            if (s.workspace_theme) applyPalette(s.workspace_theme);
            if (viewAs) setViewAs(s.view_as ?? null);
            if (s.user?.id === user.id && s.guide_mode) onGuideMode(s.guide_mode, version);
          })
          .catch(() => undefined);
      }
    };
    load();
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', load);
    };
  }, [refresh, viewAs?.id, route.projectId, showLibrary, user.id, guideVersion, onGuideMode]);
  useEffect(() => {
    if (user.role !== 'admin') {
      setAccounts([]);
      setWaitingCount(0);
      return;
    }
    let cancelled = false;
    api<Account[]>('/users')
      .then((items) => {
        if (!cancelled) {
          setAccounts(items);
          setWaitingCount(
            items.filter(
              (a) => a.role !== 'admin' && a.status === 'active' && a.project_ids.length === 0,
            ).length,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refresh, user.role]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  async function startViewAs(accountId: number) {
    if (user.role !== 'admin') return;
    setSwitchingViewAs(true);
    setError('');
    try {
      const res = await api<{ view_as: ViewAsTarget }>('/admin/view-as', {
        method: 'POST',
        body: json({ account_id: accountId }),
      });
      const next = res.view_as;
      setApiViewAs(true);
      setViewAs(next);
      setNewProject(false);
      setEditProject(false);
      setDeleting(null);
      setNotice(viewAsStartToast(next));
      const allowedProjects = projects.filter((p) => next.project_ids.includes(p.id));
      const stayingOnCompany =
        route.leadId !== null &&
        route.projectId !== null &&
        next.project_ids.includes(route.projectId);
      if (!stayingOnCompany) {
        if (allowedProjects.length > 0) {
          const targetId =
            selected !== null && next.project_ids.includes(selected)
              ? selected
              : allowedProjects[0].id;
          setSelected(targetId);
          window.location.hash = `projects/${targetId}/today`;
          setView('today');
        } else {
          setSelected(null);
          window.location.hash = 'projects';
          setView('projects');
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSwitchingViewAs(false);
    }
  }
  async function endViewAs() {
    if (user.role !== 'admin' || !viewAs) return;
    setSwitchingViewAs(true);
    setError('');
    try {
      await api<{ view_as: null }>('/admin/view-as', { method: 'DELETE' });
      setApiViewAs(false);
      setViewAs(null);
      setNotice(viewAsEndToast(user));
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSwitchingViewAs(false);
    }
  }
  function handleLogout() {
    writeStoredProjectId(user.id, null);
    window.location.hash = '';
    onLogout().catch((e) => setError(e.message));
  }
  /** Opening a project selects it and jumps to Today. */
  function open(p: Project) {
    setSelected(p.id);
    if (!viewAs) writeStoredProjectId(user.id, p.id);
    window.location.hash = `projects/${p.id}/today`;
    setView('today');
    setMenu(false);
  }
  /** Switching projects from the sidebar picker keeps the active view (if permitted) and clears leadId. */
  function switchProject(p: Project) {
    const hash = switchProjectHash(p.id, view, effectiveUser.role);
    setSelected(p.id);
    if (!viewAs) writeStoredProjectId(user.id, p.id);
    window.location.hash = hash;
    setView(readRoute('#' + hash).view);
    setMenu(false);
  }
  function toggleNavGroup(groupId: NavGroupId) {
    setNavGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      writeNavGroupState(next);
      return next;
    });
  }
  function navigate(next: View) {
    if (next === 'welcome' || next === 'projects' || next === 'settings') {
      window.location.hash = next;
      setView(next);
      setMenu(false);
      return;
    }
    const targetId = selected ?? visibleProjects[0]?.id ?? null;
    if (next === 'today' && !targetId) {
      window.location.hash = 'today';
      setView('today');
      setMenu(false);
      return;
    }
    if (!targetId) return;
    if (next === 'leads' || next === 'review') setListRequest({ query: '' });
    window.location.hash = `projects/${targetId}/${next}`;
    setView(next);
    setNavGroups((prev) => {
      const updated = ensureGroupExpanded(prev, next, effectiveUser.role);
      if (updated !== prev) writeNavGroupState(updated);
      return updated;
    });
    setMenu(false);
  }
  const ready = activeProject && activeProject.revision === activeProject.trained_revision;
  const sidebarProjectReady = project && project.revision === project.trained_revision;
  const groups = visibleNavGroups(effectiveUser.role);
  const workspaceGroup = groups.find((g) => g.id === 'workspace');
  const projectGroups = groups.filter((g) => g.id !== 'workspace');
  const isMac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || '');
  const headings: Record<View, string> = pageTitles;

  function renderNavBadge(item: NavChildItem) {
    if (item.id === 'settings' && effectiveUser.role === 'admin' && waitingCount > 0) {
      return (
        <span className="nav-count" title="Waiting for a project">
          {waitingCount}
        </span>
      );
    }
    if (!project) return null;
    if (item.badge === 'inbox-waiting' && (project.inbox_waiting_count ?? 0) > 0) {
      return (
        <span className="nav-count" aria-label={`${project.inbox_waiting_count} waiting`}>
          {project.inbox_waiting_count}
        </span>
      );
    }
    if (item.badge === 'calls-due' && (project.calls_due_count ?? 0) > 0) {
      return (
        <span className="nav-count" aria-label={`${project.calls_due_count} due today`}>
          {project.calls_due_count}
        </span>
      );
    }
    if (item.badge === 'sales-new' && (project.sales_new_count ?? 0) > 0) {
      return (
        <span className="nav-count" aria-label={`${project.sales_new_count} new`}>
          {project.sales_new_count}
        </span>
      );
    }
    if (item.badge === 'review' && project.review_count > 0) {
      return <span className="nav-count">{project.review_count}</span>;
    }
    if (item.id === 'training' && !sidebarProjectReady) {
      return (
        <span
          className="nav-status-dot is-warn"
          title="Training needs review"
          aria-label="Training needs review"
        />
      );
    }
    return null;
  }
  if (user.role !== 'admin' && view !== 'settings' && !loading && !error && route.projectId === null && projects.length === 0) {
    return (
      <NoProject
        user={user}
        onLogout={() => {
          writeStoredProjectId(user.id, null);
          return onLogout();
        }}
      />
    );
  }
  const accountContext = {
    realUser: user,
    viewAs,
    readOnly: Boolean(viewAs),
    effectiveUser,
    readOnlyTip: VIEW_AS_READ_ONLY_TIP,
    people: accounts,
    switching: switchingViewAs,
    startViewAs,
    endViewAs,
  };
  // An archive locks project controls, while the account menu and notifications stay usable.
  const projectContext = archived
    ? { ...accountContext, readOnly: true, readOnlyTip: 'Archived project' }
    : accountContext;
  return (
    <ViewAsContext.Provider value={accountContext}>
      <FestiveProvider key={user.id} account={user.id}>
      <div
        className={navCollapsed ? 'app-shell nav-collapsed' : 'app-shell'}
        style={activeProject?.brand_colour ? { '--project-colour': activeProject.brand_colour } as CSSProperties : undefined}
      >
      {menu && (
        <button
          className="sidebar-scrim"
          aria-label="Close navigation"
          onClick={() => setMenu(false)}
        />
      )}
      <aside ref={navigation} id="workspace-navigation" className={'sidebar ' + (menu ? 'sidebar-open' : '')}>
        <button
          type="button"
          className="sidebar-brand-btn"
          data-readonly-allow="1"
          aria-label={product + " home"}
          onClick={() => navigate('today')}
        >
          <Brand key={identity?.logoVersion} compact product={product} logo={identity?.has_logo} />
          <FestiveSlot place="tree" />
        </button>

        <div className="sidebar-scroll">
          {workspaceGroup && (
            <nav className="sidebar-workspace-nav" aria-label="Workspace">
              {workspaceGroup.items.map((item) => {
                const Icon = navIcons[item.id];
                const isActive = view === item.id;
                const desc = pageHelp[item.id].short;
                return (
                  <TipButton
                    key={item.id}
                    tip={navCollapsed ? `${item.label} — ${desc}` : desc}
                    tipPlacement="right"
                    type="button"
                    data-readonly-allow="1"
                    className={'nav-item ' + (isActive ? 'active' : '')}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    <Icon size={17} aria-hidden="true" />
                    <span>{item.label}</span>
                    {renderNavBadge(item)}
                  </TipButton>
                );
              })}
              {setup.state && !setup.state.complete && (
                <TipButton
                  type="button"
                  className={'nav-item ' + (view === 'welcome' ? 'active' : '')}
                  tip={
                    navCollapsed
                      ? `Finish setup — ${pageHelp.welcome.short}`
                      : pageHelp.welcome.short
                  }
                  tipPlacement="right"
                  aria-current={view === 'welcome' ? 'page' : undefined}
                  onClick={() => navigate('welcome')}
                >
                  <FolderOpen size={17} aria-hidden="true" />
                  <span>Finish setup ({setup.state.steps.filter(step => step.done).length} of 5)</span>
                </TipButton>
              )}
            </nav>
          )}

          <div className="sidebar-divider" role="separator" />

          <ProjectSwitcher
            variant="sidebar"
            projects={visibleProjects}
            selected={project ?? null}
            admin={effectiveUser.role === 'admin' && !viewAs}
            onSelect={switchProject}
            onAllProjects={() => navigate('projects')}
            onCreateProject={() => {
              setMenu(false);
              setNewProject(true);
            }}
          />

          {project ? (
            <nav className="sidebar-project-nav" aria-label={project.name}>
              {projectGroups.map((group) => {
                const isOpen = navGroups[group.id];
                const hasActive = onProjectView && group.items.some((item) => item.id === view);
                return (
                  <div key={group.id} className="nav-group">
                    <TipButton
                      tip={navCollapsed ? group.label : isOpen ? 'Hide these pages.' : 'Show these pages.'}
                      tipPlacement="right"
                      type="button"
                      data-readonly-allow="1"
                      className="nav-group-toggle"
                      aria-expanded={isOpen}
                      aria-controls={'nav-group-' + group.id}
                      onClick={() => toggleNavGroup(group.id)}
                    >
                      <span>{group.label}</span>
                      {!isOpen && hasActive && (
                        <span className="nav-status-dot is-brand" aria-label="Contains active page" />
                      )}
                      <ChevronDown size={14} aria-hidden="true" />
                    </TipButton>
                    <div id={'nav-group-' + group.id} className="nav-group-items" hidden={!isOpen}>
                      {group.items.map((item) => {
                        const Icon = navIcons[item.id];
                        const isActive = onProjectView && view === item.id;
                        const desc = pageHelp[item.id].short;
                        return (
                          <TipButton
                            key={item.id}
                            tip={navCollapsed ? `${item.label} — ${desc}` : desc}
                            tipPlacement="right"
                            type="button"
                            data-readonly-allow="1"
                            className={'nav-item ' + (isActive ? 'active' : '')}
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => navigate(item.id)}
                          >
                            <Icon size={17} aria-hidden="true" />
                            <span>{item.label}</span>
                            {renderNavBadge(item)}
                          </TipButton>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
          ) : (
            !loading && !projectsError && (
              <div className="sidebar-empty-project">
                <p>{viewAs ? `${viewAs.name} has no assigned projects yet.` : 'No projects yet.'}</p>
                {effectiveUser.role === 'admin' && !readOnly && (
                  <TipButton
                    tip="Create a project for a new set of companies."
                    type="button"
                    className="sidebar-empty-cta"
                    onClick={() => {
                      setMenu(false);
                      setNewProject(true);
                    }}
                  >
                    <Plus size={14} aria-hidden="true" />
                    New project
                  </TipButton>
                )}
              </div>
            )
          )}
        </div>

        <FestiveSlot place="sidebar" />
        <div className="sidebar-account">
          <AccountMenu
            variant="sidebar"
            user={effectiveUser}
            active={view === 'settings'}
            onSettings={() => navigate('settings')}
            onLogout={handleLogout}
          />
          {build && (
            <small className="build-identity" title={fullBuildText}>
              {shortBuild(build)} <NewBadge feature="build-identity" />
            </small>
          )}
        </div>
      </aside>
      <div className="main-shell" inert={menu}>
        <header className="topbar">
          <div className="breadcrumb">
            <button
              type="button"
              className="icon-button desktop-nav-toggle"
              data-readonly-allow="1"
              aria-label={navCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              title={navCollapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-controls="workspace-navigation"
              aria-expanded={!navCollapsed}
              onClick={toggleNavigation}
            >
              {navCollapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
            </button>
            <button
              className="icon-button mobile-menu"
              data-readonly-allow="1"
              ref={mobileTrigger}
              aria-controls="workspace-navigation"
              aria-expanded={menu}
              aria-label="Open navigation"
              onClick={() => setMenu(true)}
            >
              <Menu size={21} />
            </button>
            <span>{product}</span>
            <span className="crumb-slash">/</span>
            {activeProject && onProjectView && (
              <>
                <TipButton tip="Open Today for this project." data-readonly-allow="1" onClick={() => navigate('today')}>
                  {activeProject.name}
                </TipButton>
                <span className="crumb-slash">/</span>
              </>
            )}
            <strong>{headings[view]}</strong>
          </div>
          <TipButton
            tip="Search the workspace or jump to a page."
            type="button"
            className="sidebar-search-btn global-search"
            aria-label="Search or jump to…"
            data-readonly-allow="1"
            onClick={() => {
              setMenu(false);
              setPaletteOpen(true);
            }}
          >
            <Search size={15} aria-hidden="true" />
            <span>Search or jump to…</span>
            <kbd className="sidebar-kbd-hint">{isMac ? '⌘ K' : 'Ctrl K'}</kbd>
          </TipButton>
          <div className="topbar-right">
            {activeProject && onProjectView && <ProjectAiHeaderBadge summary={projectAi} compact />}
            <FestiveSlot place="menu" />
            {assistantContext && activeProject && (
              <TaskDock
                key={activeProject.id + '-' + effectiveUser.id}
                project={activeProject}
                refresh={refresh}
                owner={viewAs?.id}
                isManager={effectiveUser.role === 'admin' && !readOnly}
                currentUserId={effectiveUser.id}
                readOnly={readOnly}
              />
            )}
            <ProjectColours.Provider value={projectColours}>
              {effectiveUser.role !== 'sales' && <AnalysisIndicator key={'analysis:' + effectiveUser.id} />}
              <Notifications key={'notifications:' + effectiveUser.id} refresh={refresh} />
            </ProjectColours.Provider>
            <ViewAsSwitcher />
            <AccountMenu
              user={effectiveUser}
              active={view === 'settings'}
              onSettings={() => navigate('settings')}
              onLogout={handleLogout}
            />
          </div>
        </header>
        {activeProject?.show_stripe && <div className="project-stripe" aria-hidden="true" />}
        <ViewAsContext.Provider value={projectContext}>
        <BriefLauncher value={archived ? null : assistant.launcher}>
        <main className="main-content" id="main-content">
          <FestiveSlot place="sky" />
          <ViewAsBar />
          <UpdateNotice loaded={build} />
          {onProjectView && activeProject?.uses_agy && !archived && (
            <AgyBanner key={activeProject.id + '-' + effectiveUser.id} projectId={activeProject.id} />
          )}
          {activeProject && focus && !['pipeline', 'sales', 'leads'].includes(view) && (
            <div className="crm-line" role="status">
              <strong>{focus.label}</strong>
              <ActionWithTip id="assistant.clear_filter">
                <a className="text-button" href={`#projects/${activeProject.id}/${view}`}>Clear filter</a>
              </ActionWithTip>
            </div>
          )}
          {archived && <div className="view-as-bar" role="status">Archived project · Read-only</div>}
          {error && !(projectsError && !visibleProjects.length) && (
            <Alert>
              {error}{' '}
              <TipButton tip="Try loading the workspace again." className="text-button" onClick={reload}>
                Retry
              </TipButton>
            </Alert>
          )}
          {loading ? (
            <Skeleton text="Loading projects…" rows={8} />
          ) : (
            <Suspense key={archived ? 'archived' : 'active'} fallback={<Skeleton text="Opening workspace…" rows={8} />}>
              {projectsError &&
                !visibleProjects.length &&
                view !== 'projects' &&
                !(view === 'today' && !activeProject && !route.projectId) && (
                  <ListLoadError what="projects" error={projectsError} onRetry={reload} />
                )}
              {route.projectId !== null && !routeProject && onProjectView && !error && (
                checkedRoute !== route.projectId ? <Spinner text="Opening project…" /> :
                <Alert>
                  This project is unavailable.{' '}
                  <TipButton tip="Go back to the project list." className="text-button" onClick={() => navigate('projects')}>
                    Return to projects
                  </TipButton>
                </Alert>
              )}
              {view === 'projects' && (
                <>
                  <PageHeader object="Projects" title="Projects" helpId="projects" helpRole={effectiveUser.role}
                    meta={projectsError && !visibleProjects.length ? undefined : visibleProjects.length + (visibleProjects.length === 1 ? ' project' : ' projects')}
                    actions={<>
                    {effectiveUser.role === 'admin' && (
                      <ActionWithTip id="project.new">
                        <button className="button primary" onClick={() => setNewProject(true)}>
                          <Plus size={16} />
                          New project
                        </button>
                      </ActionWithTip>
                    )}
                  </>} />
                  {/* No workspace totals here: each project card carries its own numbers. */}
                  {projectsError && !visibleProjects.length ? (
                    <ListLoadError what="projects" error={projectsError} onRetry={reload} />
                  ) : (
                    <ProjectLibrary
                      projects={visibleProjects}
                      user={effectiveUser}
                      onOpen={open}
                      onCreate={() => setNewProject(true)}
                      onDelete={setDeleting}
                    />
                  )}
                  {effectiveUser.role !== 'admin' && visibleProjects.length > 0 && (
                    <ExtensionSettings title="Get the Chrome extension" />
                  )}
                </>
              )}
              {view === 'today' && !activeProject && !route.projectId && (
                <>
                  <PageHelp id="today" role={effectiveUser.role} />
                  {projectsError ? (
                    <ListLoadError what="projects" error={projectsError} onRetry={reload} />
                  ) : (
                  <section className="panel">
                  <Empty
                    icon={<FolderOpen />}
                    title={viewAs ? `${viewAs.name} has no assigned projects yet` : 'No projects yet'}
                    action={
                      effectiveUser.role === 'admin' && !readOnly ? (
                        <ActionWithTip id="project.new">
                          <button className="button primary" onClick={() => setNewProject(true)}>
                            <Plus size={16} />
                            Create your first project
                          </button>
                        </ActionWithTip>
                      ) : undefined
                    }
                  >
                    {viewAs
                      ? 'Assign a project to this person in Settings to see their day.'
                      : 'Create your first project to start seeing Today.'}
                  </Empty>
                </section>
                  )}
                </>
              )}
              {activeProject && view === 'today' && (
                <Today
                  refresh={refresh}
                  key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                  project={activeProject}
                  user={effectiveUser}
                  onChange={reload}
                  notify={setNotice}
                />
              )}
              {activeProject && view === 'overview' && (
                <>
                  <PageHeader object="Project" title={<><ProjectBadge project={activeProject} />{activeProject.name}</>}
                    helpId="overview" helpRole={effectiveUser.role}
                    meta={<>Project {String(activeProject.id).padStart(2, '0')} · {activeProject.description || 'Build the context for your next research project.'}</>}
                    actions={
                    <div className="heading-actions">
                      {!readOnly && effectiveUser.role !== 'sales' && (
                        <ActionWithTip id="project.settings">
                          <button className="button secondary" onClick={() => setEditProject(true)}>
                            <SettingsIcon size={16} />
                            Project settings
                          </button>
                        </ActionWithTip>
                      )}
                      <ActionWithTip id="project.open_companies">
                        <button
                          className="button primary"
                          onClick={() =>
                            navigate(effectiveUser.role === 'sales' || ready ? 'leads' : 'training')
                          }
                        >
                          {effectiveUser.role === 'sales'
                            ? 'Lead research'
                            : ready
                              ? 'Research leads'
                              : 'Review training'}
                          <ArrowRight size={16} />
                        </button>
                      </ActionWithTip>
                    </div>
                  } />
                  <div className="project-meta">
                    <ExternalLink url={activeProject.website} />
                    <span>Created {date(activeProject.created_at)}</span>
                    <ProjectAiHeaderBadge summary={projectAi} />
                    {effectiveUser.role !== 'sales' && (
                      <Badge value={ready ? 'ready' : 'draft'}>
                        {ready
                          ? 'Training v' + activeProject.active_version + ' ready'
                          : 'Training needs review'}
                      </Badge>
                    )}
                  </div>
                  {activeProject.preserved_lead_count > 0 && (
                    <section className="preserved-research-banner">
                      <History size={22} />
                      <div>
                        <h3>Your existing research is here.</h3>
                        <p>
                          {activeProject.preserved_lead_count} company profiles ·{' '}
                          {activeProject.preserved_contact_count} saved contacts ·{' '}
                          {activeProject.preserved_activity_count} earlier research records. Open a
                          lead to see its previous details and reasoning.
                        </p>
                      </div>
                      <ActionWithTip id="project.explore_preserved">
                        <button className="button secondary" onClick={() => navigate('leads')}>
                          Explore existing research
                          <ArrowRight size={16} />
                        </button>
                      </ActionWithTip>
                    </section>
                  )}
                  <div className="stat-grid">
                    <Stat
                      label="Total leads"
                      value={activeProject.lead_count}
                      detail="In this project"
                      icon={<Users />}
                    />
                    <Stat
                      label="Qualified leads"
                      value={activeProject.qualified_count}
                      detail={
                        effectiveUser.role === 'sales'
                          ? 'Current qualification results'
                          : 'Against current training'
                      }
                      icon={<Check />}
                    />
                    <Stat
                      label="Awaiting research"
                      value={activeProject.review_count}
                      detail="Unreviewed, uncertain or outdated"
                      icon={<ScanLine />}
                    />
                    <Stat
                      label="Knowledge sources"
                      value={activeProject.source_count}
                      detail="Documents, websites and notes"
                      icon={<BookOpen />}
                    />
                  </div>
                  {!readOnly && user.role !== 'sales' && <DailyEmailProgressCell refresh={refresh} />}
                  {effectiveUser.role === 'admin' && (
                    <>
                      <BusinessDevelopmentToday refresh={refresh} />
                      <NoPersonYet
                        key={'npy-' + activeProject.id}
                        projectId={activeProject.id}
                        refresh={refresh}
                        onAssigned={reload}
                        notify={setNotice}
                      />
                      <NotFitWeek
                        key={'nfw-' + activeProject.id}
                        projectId={activeProject.id}
                        refresh={refresh}
                        onReopened={reload}
                        notify={setNotice}
                      />
                    </>
                  )}
                  {effectiveUser.role === 'researcher' && (
                    <CheckTheseCompanies
                      key={'ctc-' + activeProject.id}
                      projectId={activeProject.id}
                      refresh={refresh}
                    />
                  )}
                  {effectiveUser.role !== 'sales' && (
                    <>
                      <ProjectUsage
                        key={activeProject.id}
                        projectId={activeProject.id}
                        refresh={refresh}
                      />
                      <ConversionDashboard
                        key={'conv-' + activeProject.id}
                        project={activeProject}
                        refresh={refresh}
                      />
                      {/* Ready training needs no announcement: the badge above says it and the
                          header offers the next step. Only a missing prerequisite earns a line. */}
                      {!ready && (
                        <div className="inline-notice">
                          <BookOpen size={20} />
                          <span>
                            <strong>Training comes first.</strong> Review the sources and rules,
                            then publish a version to start qualifying leads.
                          </span>
                        </div>
                      )}
                      <Activity
                        projectId={activeProject.id}
                        compact
                        refresh={refresh}
                        onViewAll={() => navigate('activity')}
                      />
                    </>
                  )}
                </>
              )}
              {activeProject &&
                onProjectView &&
                !isProjectViewVisible(view, effectiveUser.role) &&
                view !== 'mailbox' && (
                  <Alert>
                    This view is not available for your role.{' '}
                    <TipButton
                      tip="Open the next page for your role."
                      className="text-button"
                      onClick={() => navigate(firstProjectView(effectiveUser.role))}
                    >
                      Open {effectiveUser.role === 'sales' ? 'Sales leads' : 'Companies'}
                    </TipButton>
                  </Alert>
                )}
              {activeProject && view === 'tasks' && (
                <MyTasks
                  key={listKey}
                  focusQuery={focus?.query}
                  project={activeProject}
                  refresh={refresh}
                  owner={viewAs?.id}
                  isManager={effectiveUser.role === 'admin' && !readOnly}
                  currentUserId={effectiveUser.id}
                  readOnly={readOnly}
                />
              )}
              {activeProject && view === 'answers' && (
                <ApprovedAnswers
                  key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                  projectId={activeProject.id}
                  canEdit={effectiveUser.role === 'admin' && !readOnly}
                />
              )}
              {activeProject && view === 'pipeline' && (
                <Pipeline
                  key={listKey}
                  project={activeProject}
                  user={effectiveUser}
                  query={route.query}
                  refresh={refresh}
                />
              )}
              {activeProject && view === 'inbox' && isProjectViewVisible('inbox', effectiveUser.role) && (
                <Inbox
                  key={listKey}
                  focusQuery={focus?.query}
                  project={activeProject}
                  user={effectiveUser}
                  onChange={reload}
                  notify={setNotice}
                />
              )}
              {activeProject &&
                view === 'mailbox' &&
                (effectiveUser.role === 'admin' ? (
                  <Mailbox key={activeProject.id} project={activeProject} notify={setNotice} />
                ) : (
                  <Alert>
                    The mailbox for {activeProject.name} is managed by Managers. Replies matched to
                    a company are available on that company’s page.
                  </Alert>
                ))}
              {activeProject &&
                view === 'signals' &&
                isProjectViewVisible('signals', effectiveUser.role) && (
                  <Signals
                    key={listKey}
                    focusQuery={focus?.query}
                    project={activeProject}
                    admin={effectiveUser.role === 'admin'}
                  />
                )}
              {activeProject &&
                view === 'campaigns' &&
                isProjectViewVisible('campaigns', effectiveUser.role) && (
                  <Campaigns
                    key={listKey + '-' + route.draftId}
                    draftId={route.draftId}
                    focusQuery={focus?.query}
                    refresh={refresh}
                    project={activeProject}
                    user={effectiveUser}
                    notify={setNotice}
                  />
                )}
              {activeProject && view === 'calls' && (
                <Calls
                  refresh={refresh}
                  key={listKey}
                  focusQuery={focus?.query}
                  project={activeProject}
                  user={effectiveUser}
                  notify={setNotice}
                />
              )}
              {activeProject &&
                view === 'daily-list' &&
                isProjectViewVisible('daily-list', effectiveUser.role) && (
                  <DailyList
                    key={listKey}
                    project={activeProject}
                    user={effectiveUser}
                    refresh={refresh}
                  />
                )}
              {activeProject &&
                view === 'sales' &&
                isProjectViewVisible('sales', effectiveUser.role) && (
                  <SalesLeads
                    refresh={refresh}
                    key={listKey}
                    project={activeProject}
                    user={effectiveUser}
                    query={route.query}
                    onChange={reload}
                    notify={setNotice}
                  />
                )}
              {activeProject &&
                view === 'funnels' &&
                isProjectViewVisible('funnels', effectiveUser.role) && (
                  <Funnels
                    key={listKey + '-' + route.draftId}
                    draftId={route.draftId}
                    focusQuery={focus?.query}
                    project={activeProject}
                    user={effectiveUser}
                    notify={setNotice}
                    onSettings={() => navigate('mailbox')}
                  />
                )}
              {activeProject &&
                view === 'training' &&
                isProjectViewVisible('training', effectiveUser.role) && (
                  <Training
                    key={activeProject.id}
                    project={activeProject}
                    user={effectiveUser}
                    onChange={reload}
                    onEditProject={() => setEditProject(true)}
                    notify={setNotice}
                  />
                )}
              {activeProject &&
                (view === 'leads' ||
                  (view === 'review' && isProjectViewVisible('review', effectiveUser.role))) && (
                  <Leads
                    refresh={refresh}
                    key={`${activeProject.id}-${view}-${viewAs?.id ?? 'self'}`}
                    project={activeProject}
                    user={effectiveUser}
                    detailId={route.leadId}
                    detailTab={route.tab}
                    detailSection={route.section}
                    initialQuery={route.view === view ? route.query : ''}
                    listRequest={listRequest}
                    queue={view === 'review'}
                    onChange={reload}
                    onTraining={() => navigate('training')}
                    notify={setNotice}
                  />
                )}
              {activeProject &&
                view === 'lead-library' &&
                isProjectViewVisible('lead-library', effectiveUser.role) && (
                  <LeadLibrary
                    key={`${activeProject.id}-${effectiveUser.id}-${viewAs?.id ?? 'self'}`}
                    project={activeProject}
                    projects={activeProjects}
                    user={effectiveUser}
                    readOnly={readOnly}
                    onChange={reload}
                    notify={setNotice}
                  />
                )}
              {activeProject &&
                view === 'activity' &&
                isProjectViewVisible('activity', effectiveUser.role) && (
                  <ResearchLog
                    key={activeProject.id}
                    project={activeProject}
                    refresh={refresh}
                    activity={<Activity projectId={activeProject.id} refresh={refresh} />}
                  />
                )}
              {activeProject &&
                view === 'inquiries' &&
                isProjectViewVisible('inquiries', effectiveUser.role) && (
                  <InquiriesInbox
                    key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                    projectId={activeProject.id}
                    user={effectiveUser}
                    readOnly={readOnly}
                    onOpenLead={(leadId) => {
                      window.location.hash = leadLink(activeProject.id, leadId);
                    }}
                  />
                )}
              {activeProject &&
                view === 'duplicates' &&
                isProjectViewVisible('duplicates', effectiveUser.role) && (
                  <Duplicates
                    key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                    projectId={activeProject.id}
                    userRole={effectiveUser.role}
                    readOnly={readOnly}
                  />
                )}
              {activeProject &&
                view === 'assign-rules' &&
                isProjectViewVisible('assign-rules', effectiveUser.role) && (
                  <AssignRules
                    key={activeProject.id}
                    projectId={activeProject.id}
                    readOnly={readOnly}
                  />
                )}
              {activeProject &&
                view === 'website-forms' &&
                isProjectViewVisible('website-forms', effectiveUser.role) && (
                  <WebsiteForms
                    key={activeProject.id}
                    projectId={activeProject.id}
                    readOnly={readOnly}
                  />
                )}
              {activeProject &&
                view === 'check-outcomes' &&
                isProjectViewVisible('check-outcomes', effectiveUser.role) && (
                  <CheckOutcomes key={activeProject.id} projectId={activeProject.id} />
                )}
              {view === 'welcome' && canSetUp && !projectsMissing && (
                <Onboarding setup={setup} projects={activeProjects} notify={setNotice} onRefresh={reload} />
              )}
              {view === 'settings' && !projectsMissing && (
                <Settings
                  setup={setup.state}
                  key={viewAs?.id ?? 'self'}
                  user={effectiveUser}
                  projects={activeProjects}
                  query={route.query}
                  notify={setNotice}
                  onCreateProject={() => setNewProject(true)}
                  onProjectsChanged={reload}
                  onWaitingCount={setWaitingCount}
                />
              )}
            </Suspense>
          )}
        </main>
        </BriefLauncher>
        </ViewAsContext.Provider>
        {assistantContext && (
          <UtilityBar>
            {/* Kept in place while the panel is open, so closing it can return focus here. */}
            <TipButton
              tip="Open Ask IMT for this project."
              type="button"
              id="assistant-toggle"
              className="assistant-launcher"
              data-readonly-allow="1"
              aria-label="Ask IMT"
              aria-expanded={assistant.open}
              aria-controls={assistant.open ? 'assistant-panel' : undefined}
              hidden={assistant.open}
              onClick={assistant.toggle}
            >
              <Sparkles size={26} aria-hidden="true" />
            </TipButton>
          </UtilityBar>
        )}
        {assistantProject && !assistantProject.archived_at && (
          <AssistantPanel
            key={`${assistantProject.id}:${user.id}:${user.role}:${viewAs?.id}`}
            open={assistant.open}
            brief={assistant.brief}
            onBriefStart={assistant.clearBrief}
            context={assistantContext}
            refresh={refresh}
            onChanged={reload}
            onClose={assistant.toggle}
            onRepeatList={() => {
              if (view === 'leads' || view === 'review') setListRequest({ query: route.query });
              else setListVisit(n => n + 1);
            }}
          />
        )}
      </div>
      {notice && <Toast onDismiss={() => setNotice('')}>{notice}</Toast>}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onRepeatList={(query) => setListRequest({ query })}
        role={effectiveUser.role}
        projects={visibleProjects}
        activeProject={activeProject ?? null}
        onNavigate={navigate}
        onSwitchProject={switchProject}
        onOpenLead={(projectId, leadId) => {
          window.location.hash = leadLink(projectId, leadId);
          setMenu(false);
        }}
      />
      {deleting && effectiveUser.role === 'admin' && !readOnly && (
        <DeleteProjectDialog
          project={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={(result) => {
            const id = deleting.id;
            setDeleting(null);
            setEditProject(false);
            setProjects((prev) => prev.filter((item) => item.id !== id));
            if (selected === id) {
              setSelected(null);
              writeStoredProjectId(user.id, null);
              window.location.hash = 'projects';
            }
            reload();
            setNotice(result.name + ' was deleted. A snapshot of the database was saved first.');
          }}
        />
      )}
      {((newProject && effectiveUser.role === 'admin') ||
        (editProject && project && !project.archived_at && effectiveUser.role !== 'sales')) &&
        !viewAs &&
        !deleting && (
        <ProjectForm
          key={editProject ? project?.id : 'new'}
          project={editProject ? project : undefined}
          canEditProjectRules={effectiveUser.role === 'admin'}
          onBrandingSaved={
            editProject && project && effectiveUser.role === 'admin' && !readOnly && !project.archived_at
              ? (updated) => {
                  setProjects((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
                  reload();
                }
              : undefined
          }
          onAiSaved={
            editProject && project && effectiveUser.role === 'admin' && !readOnly && !project.archived_at
              ? () => {
                  reload();
                }
              : undefined
          }
          onNotify={setNotice}
          onArchive={
            editProject && project && effectiveUser.role === 'admin' && !project.archived_at
              ? (archived) => {
                  const id = archived.id;
                  setEditProject(false);
                  setProjects((prev) => prev.filter((item) => item.id !== id));
                  if (selected === id) {
                    setSelected(null);
                    writeStoredProjectId(user.id, null);
                    window.location.hash = 'projects';
                  }
                  reload();
                  setNotice(
                    archived.name + ' was archived. You can restore it from Settings.',
                  );
                }
              : undefined
          }
          onDelete={
            editProject && project && effectiveUser.role === 'admin'
              ? () => setDeleting(project)
              : undefined
          }
          onClose={() => {
            setNewProject(false);
            setEditProject(false);
          }}
          onSaved={(p) => {
            setProjects((prev) =>
              prev.some((item) => item.id === p.id)
                ? prev.map((item) => (item.id === p.id ? p : item))
                : [p, ...prev],
            );
            reload();
            open(p);
            setNewProject(false);
            setEditProject(false);
            setNotice(
              editProject
                ? 'Project updated. Review and publish the training again.'
                : 'Project created. Add your training sources to begin.',
            );
          }}
        />
      )}
      </div>
      </FestiveProvider>
    </ViewAsContext.Provider>
  );
}
function ProjectUsage({ projectId, refresh }: { projectId: number; refresh: number }) {
  const [usage, setUsage] = useState<{
    days: number;
    runs: number;
    input_tokens: number;
    output_tokens: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api<NonNullable<typeof usage>>('/projects/' + projectId + '/usage?days=30')
      .then((data) => {
        if (!cancelled) {
          setUsage(data);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh]);

  if (failed) return <p className="project-meta">AI usage is unavailable.</p>;
  if (!usage) return null;
  return (
    <p className="project-meta">
      <span>
        AI usage, last {usage.days} days: {usage.runs.toLocaleString()} runs ·{' '}
        {usage.input_tokens.toLocaleString()} in / {usage.output_tokens.toLocaleString()} out tokens
      </span>
      <NewBadge feature="ai-usage" />
    </p>
  );
}

function Stat({
  label,
  value,
  detail,
  icon,
}: {
  label: string;
  value: number;
  detail: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="stat">
      <span>
        {label}
        {icon}
      </span>
      <strong>{value.toLocaleString()}</strong>
      <small>{detail}</small>
    </div>
  );
}
function ProjectForm({
  project: liveProject,
  canEditProjectRules,
  onBrandingSaved,
  onAiSaved,
  onNotify,
  onClose,
  onSaved,
  onArchive,
  onDelete,
}: {
  project?: Project;
  canEditProjectRules: boolean;
  onBrandingSaved?: (project: Project) => void;
  onAiSaved?: () => void;
  onNotify: (message: string) => void;
  onClose: () => void;
  onSaved: (project: Project) => void;
  /** Administrators only: archives the project so it is hidden and read-only. */
  onArchive?: (project: Project) => void;
  /** Administrators only: opens the deletion dialog (src/DeleteProject.tsx). */
  onDelete?: () => void;
}) {
  // This form is keyed by project ID. Keep the initial fields and revision together
  // while branding saves and window focus refresh the live project.
  const [project] = useState(liveProject);
  const [busy, setBusy] = useState(false),
    [brandingBusy, setBrandingBusy] = useState(false),
    [aiBusy, setAiBusy] = useState(false),
    [archiving, setArchiving] = useState(false),
    [error, setError] = useState('');
  async function archiveProject() {
    if (!project || !onArchive || busy || archiving || brandingBusy || aiBusy) return;
    setArchiving(true);
    setError('');
    try {
      const archived = await api<Project>('/projects/' + project.id + '/archive', {
        method: 'POST',
        body: json({}),
      });
      onArchive(archived);
    } catch (e) {
      setError((e as Error).message);
      setArchiving(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || archiving || brandingBusy || aiBusy) return;
    const form = new FormData(e.currentTarget);
    const { weak_site_opportunity, first_email_max_words, subject_max_length, first_email_allow_links,
      first_email_plain_text, market_countries, track_email_opens, track_email_clicks, ...data } = Object.fromEntries(form);
    setBusy(true);
    setError('');
    try {
      const result = await api<Project>(project ? '/projects/' + project.id : '/projects', {
        method: project ? 'PUT' : 'POST',
        body: json({
          ...data,
          ...(canEditProjectRules
            ? { weak_site_opportunity: weak_site_opportunity === 'on' }
            : {}),
          ...(project && canEditProjectRules ? {
            first_email_max_words: Number(first_email_max_words),
            subject_max_length: Number(subject_max_length),
            first_email_allow_links: first_email_allow_links === 'on',
            first_email_plain_text: first_email_plain_text === 'on',
            market_countries: String(market_countries ?? '').split(',').map((s) => s.trim()).filter(Boolean),
            track_email_opens: track_email_opens === 'on',
            track_email_clicks: track_email_clicks === 'on',
          } : {}),
          ...(project ? { revision: project.revision } : {}),
        }),
      });
      onSaved(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={project ? 'Project settings' : 'Create a research project'}
      wide={Boolean(project && onAiSaved)}
      onClose={onClose}
    >
      <form onSubmit={submit} className="form-stack">
        <p className="muted">
          Each project has its own training library, qualification rules and leads.
        </p>
        <label>
          Project name
          <input
            name="name"
            required
            maxLength={120}
            defaultValue={project?.name}
            placeholder="e.g. Novista Leads"
            autoFocus
          />
        </label>
        <label>
          Business website
          <input
            name="website"
            type="url"
            maxLength={2000}
            defaultValue={project?.website}
            placeholder="https://example.com"
          />
        </label>
        <label>
          Research objective
          <textarea
            name="description"
            rows={4}
            maxLength={4000}
            defaultValue={project?.description}
            placeholder="What does this business do, and who are you researching?"
          />
        </label>
        {project && canEditProjectRules && (
          <fieldset className="form-stack">
            <legend>First email rules</legend>
            <label>
              Fewer than this many words <InfoTip id="project.email_words" />
              <input type="number" name="first_email_max_words" required min={20} max={500}
                defaultValue={project.first_email_max_words} />
            </label>
            <label>
              Subject length to aim for <InfoTip id="project.email_subject_length" />
              <input type="number" name="subject_max_length" required min={20} max={200}
                defaultValue={project.subject_max_length} />
            </label>
            <label className="checkbox-label">
              <input type="checkbox" name="first_email_allow_links"
                defaultChecked={project.first_email_allow_links} />
              Allow links <InfoTip id="project.email_links" />
            </label>
            <label className="checkbox-label">
              <input type="checkbox" name="first_email_plain_text"
                defaultChecked={project.first_email_plain_text} />
              Require plain text <InfoTip id="project.email_plain" />
            </label>
            <small>Always fill in every placeholder before sending.</small>
          </fieldset>
        )}
        {project && canEditProjectRules && (
          <fieldset className="form-stack">
            <legend>Email tracking</legend>
            <label>Outreach markets (countries separated by commas, blank for all)
              <input name="market_countries" defaultValue={project.market_countries?.join(', ')} />
            </label>
            <label className="checkbox-label">
              <input type="checkbox" name="track_email_opens"
                defaultChecked={project.track_email_opens} />
              Count opens <InfoTip id="project.track_opens" />
            </label>
            <label className="checkbox-label">
              <input type="checkbox" name="track_email_clicks"
                defaultChecked={project.track_email_clicks} />
              Count link clicks <InfoTip id="project.track_clicks" />
            </label>
            <small>
              Tracked links can make cold emails more likely to land in spam. Opens are approximate
              because some mail apps load images by themselves. Plain text emails are never tracked.
            </small>
          </fieldset>
        )}
        {canEditProjectRules && (
          <label className="checkbox-label">
            <input
              name="weak_site_opportunity"
              type="checkbox"
              defaultChecked={project?.weak_site_opportunity}
            />
            <span>
              A missing or weak website is an opportunity <NewBadge feature="weak-site" />
            </span>
          </label>
        )}
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <ActionWithTip id="project.save">
            <button className="button primary" disabled={busy || archiving || brandingBusy || aiBusy}>
              {busy ? <Spinner /> : project ? 'Save project' : 'Create project'}
            </button>
          </ActionWithTip>
        </div>
      </form>
      {liveProject && onBrandingSaved && (
        <ProjectBranding
          project={liveProject}
          busy={brandingBusy}
          setBusy={setBrandingBusy}
          disabled={busy || archiving || aiBusy}
          onUpdated={onBrandingSaved}
        />
      )}
      {liveProject && onAiSaved && (
        <ProjectAiSettings
          project={liveProject}
          busy={aiBusy}
          setBusy={setAiBusy}
          disabled={busy || archiving || brandingBusy}
          notify={onNotify}
          onUpdated={onAiSaved}
        />
      )}
      {(onArchive || onDelete) && <div className="form-stack">
        {onArchive && (
          <div className="project-archive-zone">
            <div>
              <strong>Archive project</strong>
              <p>It is hidden from lists and becomes read-only. You can restore it at any time.</p>
            </div>
            <ActionWithTip id="project.archive">
              <button
                type="button"
                className="button secondary"
                disabled={busy || archiving || brandingBusy || aiBusy}
                onClick={() => void archiveProject()}
              >
                {archiving ? (
                  <Spinner text="Archiving…" />
                ) : (
                  <>
                    <Archive size={15} aria-hidden="true" />
                    Archive project
                  </>
                )}
              </button>
            </ActionWithTip>
          </div>
        )}
        {onDelete && (
          <div className="project-danger-zone">
            <div>
              <strong>Delete this project</strong>
              <p>Removes its companies, training, history, campaigns, sequences and mailbox settings.</p>
            </div>
            <ActionWithTip id="project.delete">
              <button
                type="button"
                className="button secondary"
                disabled={brandingBusy || aiBusy}
                onClick={onDelete}
              >
                <Trash2 size={15} aria-hidden="true" />
                Delete project…
              </button>
            </ActionWithTip>
          </div>
        )}
      </div>}
    </Modal>
  );
}
function activityLabel(action: string) {
  return auditActionLabel(action);
}
function activityIcon(action: string) {
  if (action.startsWith('training') || action.startsWith('source')) return <BookOpen size={15} />;
  if (/^(funnel|email|mailbox|settings\.email)/.test(action) || action === 'lead.email_sent')
    return <Mail size={15} />;
  if (action.startsWith('lead')) return <Users size={15} />;
  return <ScanLine size={15} />;
}
/** "12 min ago" reads faster than a date when most of a day's work happened today. */
function relativeTime(value: string) {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours + ' h ago';
  const days = Math.round(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return days + ' days ago';
  return date(value);
}
function Activity({
  projectId,
  compact,
  refresh,
  onViewAll,
}: {
  projectId: number;
  compact?: boolean;
  refresh: number;
  /** The overview shows a summary; this leads to the full, ungrouped record. */
  onViewAll?: () => void;
}) {
  const [rawItems, setItems] = useState<
      Array<{
        id: number;
        action: string;
        detail: string;
        actor: string;
        created_at: string;
      }>
    >([]),
    [loadedProject, setLoadedProject] = useState<number | null>(null),
    [error, setError] = useState(''),
    [retryKey, setRetryKey] = useState(0);
  const loaded = loadedProject === projectId;
  const items = loaded ? rawItems : [];
  useEffect(() => {
    let cancelled = false;
    setError('');
    api<typeof rawItems>('/projects/' + projectId + '/activity')
      .then((data) => {
        if (!cancelled) {
          setItems(data);
          setLoadedProject(projectId);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh, retryKey]);
  // Saving a draft three times in a row is one thing that happened, not three: in the overview
  // summary, consecutive entries with the same action, person and detail collapse into one row
  // with a count. The history page is an audit record, so there every entry keeps its own row.
  type Group = { first: (typeof items)[number]; count: number };
  const groups: Group[] = !compact
    ? items.map((item) => ({ first: item, count: 1 }))
    : items.reduce<Group[]>((all, item) => {
        const last = all[all.length - 1];
        if (
          last &&
          last.first.action === item.action &&
          last.first.actor === item.actor &&
          last.first.detail === item.detail
        )
          last.count++;
        else all.push({ first: item, count: 1 });
        return all;
      }, []);
  return (
    <section className="panel activity-panel">
      <div className="section-title">
        <h2>{compact ? 'Recent research activity' : 'Project activity'}</h2>
        <History size={18} />
      </div>
      {error && (
        <ListLoadError
          what="activity"
          error={error}
          onRetry={() => {
            setError('');
            setRetryKey((n) => n + 1);
          }}
        />
      )}
      {!loaded && !error ? (
        <Spinner text="Loading activity…" />
      ) : !items.length && !error ? (
        <Empty icon={<History />} title="A fresh research record">
          Your project activity will appear here.
        </Empty>
      ) : items.length ? (
        <div className={'activity-list' + (compact ? ' is-compact' : '')}>
          {groups.slice(0, compact ? 6 : 100).map(({ first, count }) => (
            <div className="activity-item" key={first.id}>
              <span className="activity-icon">{activityIcon(first.action)}</span>
              <div className="activity-text">
                <strong>
                  {activityLabel(first.action)}
                  {count > 1 && <span className="activity-count">×{count}</span>}
                </strong>
                {first.detail && <p title={first.detail}>{first.detail}</p>}
              </div>
              <small className="activity-meta" title={new Date(first.created_at).toLocaleString()}>
                <span>{first.actor}</span>
                <span>{relativeTime(first.created_at)}</span>
              </small>
            </div>
          ))}
        </div>
      ) : null}
      {compact && onViewAll && items.length > 0 && (
        <ActionWithTip id="project.view_activity">
          <button type="button" className="text-button activity-all" onClick={onViewAll}>
            View full history
            <ArrowRight size={14} />
          </button>
        </ActionWithTip>
      )}
    </section>
  );
}
