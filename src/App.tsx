import { useEffect, useState, lazy, Suspense, type FormEvent } from 'react';
import {
  ArrowRight,
  BookOpen,
  Briefcase,
  CalendarDays,
  Check,
  ChevronDown,
  FolderOpen,
  History,
  LayoutGrid,
  Plus,
  ScanLine,
  Radio,
  Settings as SettingsIcon,
  ShieldCheck,
  Users,
  X,
  Menu,
  GitBranch,
  Inbox as InboxIcon,
  Mail,
  Megaphone,
  PhoneCall,
  Trash2,
} from 'lucide-react';
import type { Account, Project, User } from '../shared/types';
import { shortBuild, type BuildInfo } from '../shared/build';
import {
  defaultNavGroupState,
  ensureGroupExpanded,
  isProjectViewVisible,
  resolveSelectedProjectId,
  selectedProjectStorageKey,
  switchProjectHash,
  visibleNavGroups,
  type NavGroupId,
  type ProjectChildView,
} from '../shared/project-nav';
import { api, date, json, setApiViewAs, type Session } from './api';
import {
  VIEW_AS_READ_ONLY_TIP,
  viewAsEndToast,
  viewAsStartToast,
  type ViewAsTarget,
} from '../shared/view-as';
import { ViewAsBar, ViewAsContext, ViewAsFooter } from './ViewAs';
import { Alert, Badge, Brand, Empty, ExternalLink, Modal, NewBadge, Spinner } from './ui';
import { Notifications } from './Notifications';
import { AccountMenu } from './AccountMenu';
import { ProjectSwitcher } from './ProjectSwitcher';
import { AnalysisIndicator } from './AnalysisIndicator';
import { ProjectLibrary } from './ProjectLibrary';
import { DeleteProjectDialog } from './DeleteProject';
import { ConversionDashboard } from './ConversionDashboard';
import { NoPersonYet } from './NoPersonYet';
import { CheckTheseCompanies } from './CheckTheseCompanies';
import { NotFitWeek } from './NotFitWeek';
import { BusinessDevelopmentToday, DailyEmailProgressCell } from './DailyProgress';
import { NoProject } from './NoProject';
import { ExtensionSettings } from './ExtensionSettings';
import { readRoute, type View } from './navigation';
import './Shell.css';
const Training = lazy(() => import('./Training'));
const Today = lazy(() => import('./Today'));
const Leads = lazy(() => import('./Leads'));
const Funnels = lazy(() => import('./Funnels'));
const Settings = lazy(() => import('./Settings'));
const Mailbox = lazy(() => import('./Mailbox'));
const Inbox = lazy(() => import('./Inbox'));
const Calls = lazy(() => import('./Calls'));
const SalesLeads = lazy(() => import('./SalesLeads'));
const ResearchLog = lazy(() => import('./ResearchLog'));
const Signals = lazy(() => import('./Signals'));
const Campaigns = lazy(() => import('./Campaigns'));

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

const navGroupsStorageKey = 'innovista_nav_groups';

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

function readNavGroupState(initialView: View): Record<NavGroupId, boolean> {
  let state: Record<NavGroupId, boolean> = { ...defaultNavGroupState };
  try {
    const raw = window.localStorage.getItem(navGroupsStorageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Record<NavGroupId, unknown>>;
      state = {
        prospecting:
          typeof parsed.prospecting === 'boolean'
            ? parsed.prospecting
            : defaultNavGroupState.prospecting,
        outreach:
          typeof parsed.outreach === 'boolean' ? parsed.outreach : defaultNavGroupState.outreach,
        knowledge:
          typeof parsed.knowledge === 'boolean' ? parsed.knowledge : defaultNavGroupState.knowledge,
      };
    }
  } catch {
    // Fall back to all groups open.
  }
  return ensureGroupExpanded(state, initialView);
}

function writeNavGroupState(state: Record<NavGroupId, boolean>) {
  try {
    window.localStorage.setItem(navGroupsStorageKey, JSON.stringify(state));
  } catch {
    // Ignore storage errors.
  }
}

const navIcons: Record<ProjectChildView, typeof ScanLine> = {
  leads: ScanLine,
  campaigns: Megaphone,
  review: ShieldCheck,
  signals: Radio,
  calls: PhoneCall,
  sales: Briefcase,
  funnels: GitBranch,
  inbox: InboxIcon,
  mailbox: Mail,
  training: BookOpen,
  activity: History,
};

export { ViewAsContext } from './ViewAs';

export default function App({
  user,
  initialViewAs = null,
  onLogout,
}: {
  user: User;
  initialViewAs?: ViewAsTarget | null;
  onLogout: () => Promise<void>;
}) {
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
  const [view, setView] = useState<View>(route.view),
    [selected, setSelected] = useState<number | null>(
      () => route.projectId ?? readStoredProjectId(user.id),
    ),
    [navGroups, setNavGroups] = useState<Record<NavGroupId, boolean>>(() =>
      readNavGroupState(route.view),
    );
  const [newProject, setNewProject] = useState(false),
    [editProject, setEditProject] = useState(false),
    [menu, setMenu] = useState(false),
    [deleting, setDeleting] = useState<Project | null>(null);
  const [refresh, setRefresh] = useState(0),
    [notice, setNotice] = useState(''),
    [waitingCount, setWaitingCount] = useState(0);

  const readOnly = Boolean(viewAs);
  const viewedAccount = viewAs ? accounts.find((a) => a.id === viewAs.id) : undefined;
  const effectiveUser: User = viewAs
    ? {
        id: viewAs.id,
        username: viewedAccount?.username ?? '',
        name: viewAs.name,
        role: viewAs.role,
      }
    : user;
  const visibleProjects = viewAs
    ? projects.filter((p) => viewAs.project_ids.includes(p.id))
    : projects;
  const project = visibleProjects.find((p) => p.id === selected);
  const routeProject =
    route.projectId !== null ? visibleProjects.find((p) => p.id === route.projectId) : undefined;
  const activeProject = view === 'projects' || view === 'settings' ? project : routeProject;
  const reload = () => setRefresh((value) => value + 1);
  const fullBuildText = build
    ? [`v${build.version}`, build.sha, build.number && `#${build.number}`, build.time]
        .filter(Boolean)
        .join(' · ')
    : '';
  useEffect(() => {
    setApiViewAs(Boolean(viewAs));
  }, [viewAs]);
  useEffect(() => {
    void loadBuild().then(setBuild);
  }, []);
  useEffect(() => {
    const sync = () => {
      const next = readRoute();
      setRoute(next);
      setView(next.view);
      setNavGroups((prev) => {
        const updated = ensureGroupExpanded(prev, next.view);
        if (updated !== prev) writeNavGroupState(updated);
        return updated;
      });
      setMenu(false);
    };
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  useEffect(() => {
    if (loading) return;
    const fallback =
      selected !== null && selected !== route.projectId
        ? selected
        : readStoredProjectId(user.id);
    const resolved = resolveSelectedProjectId(route.projectId, fallback, visibleProjects);
    if (resolved !== selected) setSelected(resolved);
    if (!viewAs) writeStoredProjectId(user.id, resolved);
  }, [loading, visibleProjects, route.projectId, selected, user.id, viewAs]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view, selected, route.leadId]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api<Project[]>('/projects')
        .then((items) => {
          if (!cancelled) {
            setProjects(items);
            setError('');
          }
        })
        .catch((e) => {
          if (!cancelled) setError(e.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      if (viewAs) {
        api<Session>('/auth/me')
          .then((s) => {
            if (!cancelled) setViewAs(s.view_as ?? null);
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
  }, [refresh, viewAs?.id]);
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
  /** Switching projects from the top-right switcher keeps the active view and clears leadId. */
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
    if (next === 'projects' || next === 'settings') {
      window.location.hash = next;
      setView(next);
      setMenu(false);
      return;
    }
    const targetId = selected;
    if (!targetId) return;
    window.location.hash = `projects/${targetId}/${next}`;
    setView(next);
    setNavGroups((prev) => {
      const updated = ensureGroupExpanded(prev, next);
      if (updated !== prev) writeNavGroupState(updated);
      return updated;
    });
    setMenu(false);
  }
  const ready = activeProject && activeProject.revision === activeProject.trained_revision;
  const sidebarProjectReady = project && project.revision === project.trained_revision;
  const groups = visibleNavGroups(effectiveUser.role);
  const onProjectView = view !== 'projects' && view !== 'settings';
  const headings: Record<View, string> = {
    projects: 'Your workspace',
    today: 'Today',
    overview: 'Project overview',
    training: 'Training library',
    leads: 'Lead research',
    campaigns: 'Campaigns',
    signals: 'Signals',
    review: 'Review queue',
    funnels: 'Email funnels',
    activity: 'Research history',
    settings: 'Workspace settings',
    inbox: 'Inbox',
    mailbox: 'Project mailbox',
    calls: 'Calls',
    sales: 'Sales leads',
  };
  if (user.role !== 'admin' && !loading && projects.length === 0) {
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
  return (
    <ViewAsContext.Provider
      value={{
        realUser: user,
        viewAs,
        readOnly,
        effectiveUser,
        readOnlyTip: VIEW_AS_READ_ONLY_TIP,
        people: accounts,
        switching: switchingViewAs,
        startViewAs,
        endViewAs,
      }}
    >
      <div className="app-shell">
      {menu && (
        <button
          className="sidebar-scrim"
          aria-label="Close navigation"
          onClick={() => setMenu(false)}
        />
      )}
      <aside className={'sidebar ' + (menu ? 'sidebar-open' : '')}>
        <Brand />
        <div className="sidebar-scroll">
          {project ? (
            <nav className="sidebar-project-nav" aria-label={project.name}>
              <div className="sidebar-project-context">
                <span className="sidebar-project-eyebrow">PROJECT</span>
                <strong className="sidebar-project-title" title={project.name}>
                  {project.name}
                </strong>
              </div>
              <button
                type="button"
                className={'nav-item ' + (onProjectView && view === 'today' ? 'active' : '')}
                aria-current={onProjectView && view === 'today' ? 'page' : undefined}
                onClick={() => navigate('today')}
              >
                <CalendarDays size={17} aria-hidden="true" />
                Today
              </button>
              <button
                type="button"
                className={'nav-item ' + (onProjectView && view === 'overview' ? 'active' : '')}
                aria-current={onProjectView && view === 'overview' ? 'page' : undefined}
                onClick={() => navigate('overview')}
              >
                <LayoutGrid size={17} aria-hidden="true" />
                Overview
              </button>
              {groups.map((group) => {
                const isOpen = navGroups[group.id];
                const hasActiveChild =
                  onProjectView && group.items.some((item) => item.id === view);
                const collapsedReviewCount =
                  !isOpen && group.id === 'prospecting' && effectiveUser.role !== 'sales'
                    ? project.review_count
                    : !isOpen && group.id === 'outreach' && effectiveUser.role !== 'researcher'
                      ? (project.sales_new_count ?? 0)
                      : 0;
                const collapsedTrainingAlert =
                  !isOpen && group.id === 'knowledge' && !sidebarProjectReady;
                const panelId = `nav-group-${group.id}`;
                return (
                  <div
                    key={group.id}
                    className={'nav-group' + (hasActiveChild ? ' has-active' : '')}
                  >
                    <button
                      type="button"
                      className="nav-group-toggle"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => toggleNavGroup(group.id)}
                    >
                      <span>{group.label}</span>
                      <span className="nav-group-indicators">
                        {!isOpen && hasActiveChild && (
                          <span
                            className="nav-status-dot is-brand"
                            aria-label="Contains active page"
                          />
                        )}
                        {collapsedReviewCount > 0 && (
                          <span className="nav-count">{collapsedReviewCount}</span>
                        )}
                        {collapsedTrainingAlert && (
                          <span
                            className="nav-status-dot is-warn"
                            title="Training needs review"
                            aria-label="Training needs review"
                          />
                        )}
                        <ChevronDown
                          size={14}
                          className={isOpen ? 'is-open' : ''}
                          aria-hidden="true"
                        />
                      </span>
                    </button>
                    <div id={panelId} className="nav-group-items" hidden={!isOpen}>
                      {group.items.map((item) => {
                        const Icon = navIcons[item.id];
                        const isActive = onProjectView && view === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className={'nav-item ' + (isActive ? 'active' : '')}
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => navigate(item.id)}
                          >
                            <Icon size={17} aria-hidden="true" />
                            <span>{item.label}</span>
                            {item.badge === 'signals-new' && <NewBadge feature="signals" />}
                            {item.badge === 'review' && project.review_count > 0 && (
                              <span className="nav-count">{project.review_count}</span>
                            )}
                            {item.badge === 'sales-new' && (project.sales_new_count ?? 0) > 0 && (
                              <span className="nav-count">{project.sales_new_count}</span>
                            )}
                            {item.id === 'training' && !sidebarProjectReady && (
                              <span
                                className="nav-status-dot is-warn"
                                title="Training needs review"
                                aria-label="Training needs review"
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </nav>
          ) : (
            !loading && (
              <div className="sidebar-empty-project">
                {visibleProjects.length === 0 ? (
                  <>
                    <p>{viewAs ? `${viewAs.name} has no assigned projects yet.` : 'No projects yet.'}</p>
                    {effectiveUser.role === 'admin' && (
                      <button
                        type="button"
                        className="sidebar-empty-cta"
                        onClick={() => {
                          setMenu(false);
                          setNewProject(true);
                        }}
                      >
                        <Plus size={14} aria-hidden="true" />
                        New project
                      </button>
                    )}
                  </>
                ) : (
                  <p>Pick a project from the top-right switcher to open its tools.</p>
                )}
              </div>
            )
          )}

          <div className="sidebar-divider" role="separator" />

          <span className="nav-caption">WORKSPACE</span>
          <nav className="sidebar-workspace-nav" aria-label="Workspace">
            <button
              type="button"
              className={'nav-item ' + (view === 'projects' ? 'active' : '')}
              aria-current={view === 'projects' ? 'page' : undefined}
              onClick={() => navigate('projects')}
            >
              <FolderOpen size={17} aria-hidden="true" />
              <span>All projects</span>
              <span className="nav-count">{visibleProjects.length}</span>
            </button>
            <button
              type="button"
              className={'nav-item ' + (view === 'settings' ? 'active' : '')}
              aria-current={view === 'settings' ? 'page' : undefined}
              onClick={() => navigate('settings')}
            >
              <SettingsIcon size={17} aria-hidden="true" />
              <span>Workspace settings</span>
              {effectiveUser.role === 'admin' && waitingCount > 0 && (
                <span className="nav-count" title="Waiting for a project">
                  {waitingCount}
                </span>
              )}
            </button>
          </nav>
        </div>

        {/* The View-as switch (Manager only) and account menu pinned to the foot of the sidebar. */}
        <div className="sidebar-account">
          <ViewAsFooter />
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
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMenu(true)}
            >
              <Menu size={21} />
            </button>
            <span>Workspace</span>
            <span className="crumb-slash">/</span>
            {activeProject && onProjectView && (
              <>
                <button onClick={() => navigate('overview')}>{activeProject.name}</button>
                <span className="crumb-slash">/</span>
              </>
            )}
            <strong>{headings[view]}</strong>
          </div>
          <div className="topbar-right">
            <ProjectSwitcher
              projects={visibleProjects}
              selected={project ?? null}
              admin={effectiveUser.role === 'admin'}
              onSelect={switchProject}
              onAllProjects={() => navigate('projects')}
              onCreateProject={() => setNewProject(true)}
            />
            {effectiveUser.role !== 'sales' && <AnalysisIndicator />}
            <Notifications refresh={refresh} />
            <AccountMenu
              user={effectiveUser}
              active={view === 'settings'}
              onSettings={() => navigate('settings')}
              onLogout={handleLogout}
            />
          </div>
        </header>
        <main className="main-content" id="main-content">
          <ViewAsBar />
          {error && (
            <Alert>
              {error}{' '}
              <button className="text-button" onClick={reload}>
                Retry
              </button>
            </Alert>
          )}
          {loading ? (
            <Spinner text="Loading projects…" />
          ) : (
            <Suspense fallback={<Spinner text="Opening workspace…" />}>
              {route.projectId && !routeProject && onProjectView && (
                <Alert>
                  This project is unavailable.{' '}
                  <button className="text-button" onClick={() => navigate('projects')}>
                    Return to projects
                  </button>
                </Alert>
              )}
              {view === 'projects' && (
                <>
                  <div className="page-heading">
                    <div>
                      <span className="eyebrow">RESEARCH, WITH CONTEXT</span>
                      <h1>
                        Your research projects
                        <span className="heading-dot">.</span>
                      </h1>
                      <p>A dedicated space for every business. A clear reason behind every lead.</p>
                    </div>
                    {effectiveUser.role === 'admin' && (
                      <button className="button primary" onClick={() => setNewProject(true)}>
                        <Plus size={16} />
                        New project
                      </button>
                    )}
                  </div>
                  {/* No workspace totals here: each project card carries its own numbers. */}
                  <ProjectLibrary
                    projects={visibleProjects}
                    user={effectiveUser}
                    onOpen={open}
                    onCreate={() => setNewProject(true)}
                    onDelete={setDeleting}
                  />
                  {effectiveUser.role !== 'admin' && visibleProjects.length > 0 && (
                    <ExtensionSettings title="Get the Chrome extension" />
                  )}
                </>
              )}
              {activeProject && view === 'today' && (
                <Today
                  key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                  project={activeProject}
                  user={effectiveUser}
                  onChange={reload}
                  notify={setNotice}
                />
              )}
              {activeProject && view === 'overview' && (
                <>
                  <div className="page-heading">
                    <div>
                      <span className="eyebrow">
                        PROJECT / {String(activeProject.id).padStart(2, '0')}
                      </span>
                      <h1>
                        {activeProject.name}
                        <span className="heading-dot">.</span>
                      </h1>
                      <p>
                        {activeProject.description ||
                          'Build the context for your next research project.'}
                      </p>
                    </div>
                    <div className="heading-actions">
                  {effectiveUser.role === 'researcher' && (
                    <CheckTheseCompanies
                      key={'ctc-' + activeProject.id}
                      projectId={activeProject.id}
                      refresh={refresh}
                    />
                  )}
                  {!readOnly && effectiveUser.role !== 'sales' && (
                        <button className="button secondary" onClick={() => setEditProject(true)}>
                          <SettingsIcon size={16} />
                          Project settings
                        </button>
                      )}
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
                    </div>
                  </div>
                  <div className="project-meta">
                    <ExternalLink url={activeProject.website} />
                    <span>Created {date(activeProject.created_at)}</span>
                    <Badge value={ready ? 'ready' : 'draft'}>
                      {ready
                        ? 'Training v' + activeProject.active_version + ' ready'
                        : 'Training needs review'}
                    </Badge>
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
                      <button className="button secondary" onClick={() => navigate('leads')}>
                        Explore existing research
                        <ArrowRight size={16} />
                      </button>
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
                      detail="Against current training"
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
                    <button className="text-button" onClick={() => navigate('leads')}>
                      Open Lead research
                    </button>
                  </Alert>
                )}
              {activeProject && view === 'inbox' && isProjectViewVisible('inbox', user.role) && (
                <Inbox
                  key={activeProject.id}
                  project={activeProject}
                  user={user}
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
                    key={activeProject.id}
                    project={activeProject}
                    admin={effectiveUser.role === 'admin'}
                  />
                )}
              {activeProject &&
                view === 'campaigns' &&
                isProjectViewVisible('campaigns', effectiveUser.role) && (
                  <Campaigns
                    key={activeProject.id}
                    project={activeProject}
                    user={effectiveUser}
                    notify={setNotice}
                  />
                )}
              {activeProject && view === 'calls' && (
                <Calls
                  key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
                  project={activeProject}
                  user={effectiveUser}
                  notify={setNotice}
                />
              )}
              {activeProject &&
                view === 'sales' &&
                isProjectViewVisible('sales', effectiveUser.role) && (
                  <SalesLeads
                    key={`${activeProject.id}-${viewAs?.id ?? 'self'}`}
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
                    key={activeProject.id}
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
                    key={`${activeProject.id}-${view}-${viewAs?.id ?? 'self'}`}
                    project={activeProject}
                    user={effectiveUser}
                    detailId={route.leadId}
                    detailTab={route.tab}
                    initialQuery={route.query}
                    queue={view === 'review'}
                    onChange={reload}
                    onTraining={() => navigate('training')}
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
              {view === 'settings' && (
                <Settings
                  key={viewAs?.id ?? 'self'}
                  user={effectiveUser}
                  projects={visibleProjects}
                  query={route.query}
                  notify={setNotice}
                  onCreateProject={() => setNewProject(true)}
                  onWaitingCount={setWaitingCount}
                />
              )}
            </Suspense>
          )}
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <Check size={18} />
          {notice}
          <button aria-label="Dismiss notification" onClick={() => setNotice('')}>
            <X size={16} />
          </button>
        </div>
      )}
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
        (editProject && project && effectiveUser.role !== 'sales')) &&
        !readOnly &&
        !deleting && (
        <ProjectForm
          project={editProject ? project : undefined}
          canEditWebsiteOpportunity={effectiveUser.role === 'admin'}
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
  project,
  canEditWebsiteOpportunity,
  onClose,
  onSaved,
  onDelete,
}: {
  project?: Project;
  canEditWebsiteOpportunity: boolean;
  onClose: () => void;
  onSaved: (project: Project) => void;
  /** Administrators only: opens the deletion dialog (src/DeleteProject.tsx). */
  onDelete?: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { weak_site_opportunity, ...data } = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError('');
    try {
      const result = await api<Project>(project ? '/projects/' + project.id : '/projects', {
        method: project ? 'PUT' : 'POST',
        body: json({
          ...data,
          ...(canEditWebsiteOpportunity
            ? { weak_site_opportunity: weak_site_opportunity === 'on' }
            : {}),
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
    <Modal title={project ? 'Project settings' : 'Create a research project'} onClose={onClose}>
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
        {canEditWebsiteOpportunity && (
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
          <button className="button primary" disabled={busy}>
            {busy ? <Spinner /> : project ? 'Save project' : 'Create project'}
          </button>
        </div>
        {onDelete && (
          <div className="project-danger-zone">
            <div>
              <strong>Delete this project</strong>
              <p>Removes its leads, training, history, campaigns and mailbox settings.</p>
            </div>
            <button type="button" className="button secondary" onClick={onDelete}>
              <Trash2 size={15} aria-hidden="true" />
              Delete project…
            </button>
          </div>
        )}
      </form>
    </Modal>
  );
}
/** Plain words for the audit actions a project log actually contains. */
const activityLabels: Record<string, string> = {
  'training.published': 'Training published',
  'training.rubric_saved': 'Draft rules saved',
  'training.analyzed': 'Training sources analyzed',
  'training.feedback_added': 'Training feedback added',
  'training.suggestions_refreshed': 'Rule suggestions refreshed',
  'training.suggestion_dismissed': 'Rule suggestion dismissed',
  'source.added': 'Source added',
  'source.removed': 'Source removed',
  'source.capture_pending': 'Website capture queued',
  'project.created': 'Project created',
  'project.updated': 'Project settings changed',
  'lead.created': 'Lead added',
  'lead.updated': 'Lead edited',
  'lead.qualified': 'Lead analyzed',
  'lead.reviewed': 'Lead reviewed',
  'lead.researched': 'Missing details researched',
  'lead.email_sent': 'Email sent',
  'lead.call_logged': 'Call logged',
  'lead.status_changed': 'Lead status changed',
  'lead.comment_added': 'Comment added',
  'lead.comment_edited': 'Comment edited',
  'lead.comment_deleted': 'Comment deleted',
  'lead.contact_removed': 'Contact removed',
  'leads.imported': 'Leads imported',
  'leads.deleted': 'Leads deleted',
  'leads.assigned': 'Leads assigned for calling',
  'leads.unassigned': 'Leads returned to the pool',
  'leads.assignments_released': 'Calling assignments released',
  'funnel.created': 'Campaign created',
  'funnel.enrolled': 'Leads added to a campaign',
  'email.template_created': 'Email template saved',
  'settings.email_updated': 'Mailbox settings changed',
  'settings.email_tested': 'Mailbox test sent',
  'mailbox.incoming_settings': 'Incoming mail settings changed',
  'view_as.started': 'Started viewing as another person',
  'view_as.ended': 'Stopped viewing as another person',
};
function activityLabel(action: string) {
  const words = action.replaceAll('.', ' ').replaceAll('_', ' ');
  return activityLabels[action] || words.charAt(0).toUpperCase() + words.slice(1);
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
  const [items, setItems] = useState<
      Array<{
        id: number;
        action: string;
        detail: string;
        actor: string;
        created_at: string;
      }>
    >([]),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    api<typeof items>('/projects/' + projectId + '/activity')
      .then((data) => {
        if (!cancelled) {
          setItems(data);
          setError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, refresh]);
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
      {error && <Alert>{error}</Alert>}
      {!items.length && !error ? (
        <Empty icon={<History />} title="A fresh research record">
          Your project activity will appear here.
        </Empty>
      ) : (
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
      )}
      {compact && onViewAll && items.length > 0 && (
        <button type="button" className="text-button activity-all" onClick={onViewAll}>
          View full history
          <ArrowRight size={14} />
        </button>
      )}
    </section>
  );
}
