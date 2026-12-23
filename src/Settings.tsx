import { AgyStatus } from './AgyStatus';
import { CrmSettings } from './CrmSettings';
import { WorkspaceSettings } from './WorkspaceSettings';
import { AppearanceSettings } from './AppearanceSettings';
import { ProjectChip, ProjectColours } from './ProjectBadge';
import { AuditSettings } from './Audits';
import { useGuides } from './GuideContext';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  FolderPlus,
  Link2,
  LockKeyhole,
  Mail,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import { pageHelp } from '../shared/page-help';
import { roleHints, roleLabels, roles, type Role } from '../shared/roles';
import type { Account, Project, User } from '../shared/types';
import { totalCreated, type TeamActivityRow } from '../shared/team-activity';
import { api, date, json, setSession, type Session } from './api';
import {
  ActionWithTip,
  Alert,
  Badge,
  InfoTip,
  Modal,
  PageHeader,
  PageHelp,
  Spinner,
  TipLink,
} from './ui';
import { initials } from './AccountMenu';
import { AiProviderSettings } from './AiProviderSettings';
import { AiTaskModels } from './AiTaskModels';
import type { AssistantInheritanceState } from './AiTaskModels';
import './AiTaskModels.css';
import { AssistantSettings } from './AssistantSettings';
import './AssistantSettings.css';
import { AssistantQuality } from './AssistantQuality';
import { CostPlanner } from './CostPlanner';
import { AiServiceLog } from './AiServiceLog';
import { AiWorkers } from './AiWorkers';
import { BulkImport } from './BulkImport';
import { RequestHistory } from './RequestHistory';
import { AuditLog } from './AuditLog';
import { AiCostSettings } from './AiCostSettings';
import { LeadLibrarySettings } from './LeadLibrarySettings';
import { BrandSettings } from './BrandSettings';
import { MailboxesSettings } from './MailboxesSettings';
import { ImtListsSettings } from './ImtListsSettings';
import { DnaQuestionsSettings } from './DnaQuestionsSettings';
import { DnaRefreshSettings } from './DnaRefreshSettings';
import './DnaRefreshSettings.css';
import { QualifySettings } from './QualifySettings';
import { ContactRhythmSettings } from './ContactRhythmSettings';
import { VideoSettings } from './VideoSettings';
import { WorkingHoursSettings } from './WorkingHoursSettings';
import { ScorecardTargetsSettings } from './Scorecard';
import { JevSettings } from './JevSettings';
import { UpworkSettings } from './UpworkSettings';
import { GooglePlacesSettings } from './GooglePlacesSettings';
import { HybridDiscoverySettings } from './HybridDiscoverySettings';
import { AlertSettings } from './AlertSettings';
import { SystemEmailSettings } from './SystemEmailSettings';
import { SignupDomains } from './SignupDomains';
import { ExtensionCard, ExtensionUsage, useExtensionInfo } from './ExtensionSettings';
import { pairExtension } from './extensionBridge';
import { CalendarSettings, useCalendarSettings, useIntegration } from './CalendarSettings';
import { SlackSettings, useSlackSettings } from './SlackSettings';
import { WhatsAppSettings } from './WhatsAppSettings';
import { TeamActivity } from './TeamActivity';
import { useViewAs } from './ViewAs';
import type { SetupState } from '../shared/onboarding';
import { getActionHelp } from '../shared/action-help';
import {
  searchSettings,
  resolveSettingsSection,
  visibleSettingsGroups,
} from '../shared/settings-sections';
import { SettingsNav } from './SettingsNav';

function lastActive(value: string | null) {
  if (!value) return 'Never';
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return 'Never';
  const mins = Math.floor((Date.now() - ms) / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return mins + 'm ago';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + 'h ago';
  return date(value);
}

const statusBadge: Record<Account['status'], { value: string; label: string }> = {
  active: { value: 'active', label: 'Active' },
  invited: { value: 'draft', label: 'Invited' },
  revoked: { value: 'blocked', label: 'Revoked' },
  removed: { value: 'blocked', label: 'Removed' },
};

const teamUrl = '/users?include_removed=1';

// Keep in-progress edits when following Model prices or changing the related assistant
// settings. The editors already refresh each other's estimates and readiness after saves.
function AiEditor({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  return active || visited ? <div hidden={!active}>{children}</div> : null;
}

export default function Settings({
  user,
  projects,
  query = '',
  setup,
  notify,
  onCreateProject,
  onProjectsChanged,
  onWaitingCount,
}: {
  user: User;
  projects: Project[];
  query?: string;
  setup?: SetupState;
  notify: (message: string) => void;
  onCreateProject: () => void;
  onProjectsChanged?: () => void;
  onWaitingCount?: (count: number) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [allAccounts, setAccounts] = useState<Account[]>([]),
    [archivedProjects, setArchivedProjects] = useState<Project[]>([]),
    [activity30d, setActivity30d] = useState<TeamActivityRow[] | null>(null),
    [inviting, setInviting] = useState(false),
    [assigning, setAssigning] = useState<Account | null>(null),
    [editingEmail, setEditingEmail] = useState<Account | null>(null),
    [confirmAccount, setConfirmAccount] = useState<Account | null>(null),
    // Held only until the administrator closes the dialog: the server will not show it again.
    [issued, setIssued] = useState<{ name: string; password: string } | null>(null),
    [copiedLink, setCopiedLink] = useState<{ name: string; link: string } | null>(null);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [providerSaves, setProviderSaves] = useState(0);
  const [taskModelSaves, setTaskModelSaves] = useState(0);
  const [assistantSaves, setAssistantSaves] = useState(0);
  const [priceSaves, setPriceSaves] = useState(0);
  const [hasTaskOverrides, setHasTaskOverrides] = useState(false);
  const [assistantDefaultState, setAssistantDefaultState] = useState<AssistantInheritanceState>({
    inheritsDefault: false,
    status: null,
  });
  const loadUsers = () =>
    Promise.all([
      api<Account[]>(teamUrl).then(setAccounts),
      api<TeamActivityRow[]>('/admin/team-activity')
        .then(setActivity30d)
        .catch(() => undefined),
    ]).then(() => undefined);
  useEffect(() => {
    let cancelled = false;
    (user.role === 'admin' ? api<Account[]>(teamUrl) : Promise.resolve([]))
      .then((users) => {
        if (!cancelled) setAccounts(users);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    if (user.role === 'admin') {
      api<TeamActivityRow[]>('/admin/team-activity')
        .then((rows) => {
          if (!cancelled) setActivity30d(rows);
        })
        .catch(() => {
          if (!cancelled) setActivity30d(null);
        });
      api<Project[]>('/projects?include_archived=1')
        .then((rows) => {
          if (!cancelled) setArchivedProjects(rows.filter((p) => Boolean(p.archived_at)));
        })
        .catch(() => {
          if (!cancelled) setArchivedProjects([]);
        });
    } else {
      setActivity30d(null);
      setArchivedProjects([]);
    }
    return () => {
      cancelled = true;
    };
  }, [user.role, projects]);
  const allProjects = useMemo(
    () => [...projects, ...archivedProjects],
    [projects, archivedProjects],
  );
  const colours = useMemo(
    () => new Map(allProjects.map((p) => [p.id, p.brand_colour])),
    [allProjects],
  );

  // These cards depend on live account or browser state. Use the same reads for the menu
  // and the selected card, including when returning from a calendar connection.
  const manager = user.role === 'admin';
  const calendar = useCalendarSettings(notify, query, readOnly);
  const slack = useSlackSettings(notify, readOnly);
  const extension = useExtensionInfo();
  const website = useIntegration<WebsiteConnection>(websiteStatusUrl, notify);
  useEffect(() => {
    if (!readOnly) void website.run(async () => {});
  }, [readOnly]);
  const groups = visibleSettingsGroups(user.role, readOnly, {
    video: !readOnly,
    calendar: manager || Boolean(calendar.data?.saved || calendar.error),
    slack: manager || Boolean(slack.data?.saved || slack.error),
    extension: extension.installLinks?.enabled !== false,
    'website-status': Boolean(
      website.data?.enabled && (extension.installed || website.data.paired),
    ),
  });
  for (const group of groups) {
    group.items = group.items.map((item) =>
      item.id === 'video'
        ? { ...item, label: 'Company videos', keywords: 'recording script sender rules hosts replies' }
        : item,
    );
  }
  const params = new URLSearchParams(query);
  const overview = !params.get('section') && params.get('activity') !== 'today';
  const section = overview ? null : resolveSettingsSection(groups, query);
  const [search, setSearch] = useState('');
  useEffect(() => setSearch(''), [query]);
  const matches = searchSettings(groups, search);
  const remaining = manager
    ? (setup?.steps.filter((step) => !step.done && !step.skipped) ?? [])
    : [];
  const setupLine = remaining.length
    ? (remaining.length === 1
        ? 'One thing needs you'
        : remaining.length === 2
          ? 'Two things need you'
          : remaining.length + ' things need you') +
      ' · ' +
      remaining.map((step) => step.title).join(', ')
    : manager
      ? 'Manage your research projects, AI provider, account and team.'
      : 'Manage your account security, email summary, calendar, Slack, and Chrome extension preferences.';

  const accounts = allAccounts.filter((account) => account.status !== 'removed');
  const removed = allAccounts.filter((account) => account.status === 'removed');
  const waiting = accounts.filter(
    (account) =>
      account.role !== 'admin' &&
      account.status === 'active' &&
      account.project_ids.length === 0,
  );
  const activeAdminCount = accounts.filter(
    (account) => account.role === 'admin' && account.status === 'active',
  ).length;

  useEffect(() => {
    if (user.role === 'admin') onWaitingCount?.(waiting.length);
  }, [user.role, waiting.length, onWaitingCount]);

  async function runUserAction(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  const teamPanel =
    section === 'team' && manager && (
      <>
        <section className="panel team-panel">
          <div className="section-title">
            <h2>
              <Users size={19} />
              Research team
            </h2>
            <ActionWithTip id="settings.invite_member">
              <button className="button primary" onClick={() => setInviting(true)}>
                <Plus size={15} />
                Invite member
              </button>
            </ActionWithTip>
          </div>
          <p className="muted">
            A BDA or a Sales person reaches only the projects assigned to them. Managers reach every
            project.
          </p>
          <PageHelp id="settings:team" role="admin" compact />
          {waiting.length > 0 && (
            <div className="team-waiting">
              <div className="team-waiting-head">
                <strong>Waiting for a project ({waiting.length})</strong>
                <span className="muted">
                  These people have signed in and cannot open any project yet.
                </span>
              </div>
              <div className="team-waiting-list">
                {waiting.map((account) => (
                  <div className="team-waiting-item" key={account.id}>
                    <div>
                      <strong>{account.name}</strong>
                      <small className="muted">{account.email || '@' + account.username}</small>
                    </div>
                    <ActionWithTip id="settings.member_projects">
                      <button
                        type="button"
                        className="button secondary"
                        onClick={() => setAssigning(account)}
                      >
                        <FolderPlus size={14} />
                        Projects
                      </button>
                    </ActionWithTip>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="table-scroll">
            <table className="team-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Projects</th>
                  <th>Last active</th>
                  <th>Leads (30 days)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => {
                  const isSelf = account.id === user.id;
                  const isLastAdmin =
                    account.role === 'admin' &&
                    account.status === 'active' &&
                    activeAdminCount <= 1;
                  const badge = statusBadge[account.status];
                  const assignedProjects = allProjects.filter((p) => account.project_ids.includes(p.id));
                  const activityRow = activity30d?.find((row) => row.account_id === account.id);
                  const created30d = activityRow ? totalCreated(activityRow.created) : null;
                  const createdTitle = activityRow
                    ? `Manual: ${activityRow.created.manual} · Import: ${activityRow.created.import} · Extension: ${activityRow.created.extension} · Discovery: ${activityRow.created.discovery}`
                    : undefined;
                  return (
                    <tr key={account.id}>
                      <td>
                        <div className="team-member-cell">
                          <span className="user-avatar">{initials(account.name)}</span>
                          <div>
                            <strong>
                              {account.name}
                              {isSelf && <small className="muted"> (you)</small>}
                            </strong>
                            {account.username !== account.email && (
                              <small className="table-subtext">@{account.username}</small>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        {account.email ? (
                          account.email
                        ) : (
                          <span className="muted">No email</span>
                        )}
                      </td>
                      <td>{roleLabels[account.role]}</td>
                      <td>
                        <Badge value={badge.value}>{badge.label}</Badge>
                        {account.status === 'invited' && !account.link_pending && (
                          <small className="table-subtext">Link expired</small>
                        )}
                        {account.status === 'invited' &&
                          account.link_pending &&
                          account.link_delivered === false && (
                            <small className="table-subtext">
                              Link not delivered — use Copy link
                            </small>
                          )}
                      </td>
                      <td>
                        {account.role === 'admin' ? (
                          <span className="muted">Every project</span>
                        ) : assignedProjects.length ? (
                          assignedProjects.map((p, index) => (
                            <span key={p.id}>
                              {index > 0 && ' '}<ProjectChip id={p.id} name={p.name} />{p.archived_at && <Badge value="draft">Archived</Badge>}
                            </span>
                          ))
                        ) : (
                          <span className="muted">None</span>
                        )}
                      </td>
                      <td title={account.last_seen_at ? new Date(account.last_seen_at).toLocaleString() : undefined}>
                        {lastActive(account.last_seen_at)}
                      </td>
                      <td title={createdTitle}>
                        {created30d === null ? <span className="muted">—</span> : created30d}
                      </td>
                      <td>
                        <div className="team-actions">
                          {account.role !== 'admin' && (
                            <ActionWithTip id="settings.member_projects">
                              <button
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() => setAssigning(account)}
                              >
                                <FolderPlus size={14} />
                                Projects
                              </button>
                            </ActionWithTip>
                          )}
                          {!isSelf && !(account.role === 'admin' && isLastAdmin) && (
                            <select
                              aria-label={'Role for ' + account.name}
                              value={account.role}
                              disabled={!!busy}
                              title={roleHints[account.role]}
                              onChange={(e) => {
                                const nextRole = e.target.value as Role;
                                if (nextRole === account.role) return;
                                void runUserAction('role-' + account.id, async () => {
                                  const result = await api<{ released: number }>(
                                    '/users/' + account.id,
                                    { method: 'PATCH', body: json({ role: nextRole }) },
                                  );
                                  await loadUsers();
                                  notify(
                                    account.name +
                                      ' is now ' +
                                      roleLabels[nextRole] +
                                      '.' +
                                      released(result.released),
                                  );
                                });
                              }}
                            >
                              {roles.map((r) => (
                                <option key={r} value={r} title={roleHints[r]}>
                                  {roleLabels[r]}
                                </option>
                              ))}
                            </select>
                          )}
                          {!isSelf && !(account.status !== 'revoked' && isLastAdmin) && (
                            <ActionWithTip id="settings.member_revoke">
                              <button
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  runUserAction('active-' + account.id, async () => {
                                    const restore = account.status === 'revoked';
                                    const result = await api<{ released: number }>(
                                      '/users/' + account.id,
                                      { method: 'PATCH', body: json({ active: restore }) },
                                    );
                                    await loadUsers();
                                    notify(
                                      restore
                                        ? 'Account restored.'
                                        : 'Access revoked and sessions ended.' +
                                            released(result.released),
                                    );
                                  })
                                }
                              >
                                {account.status === 'revoked' ? 'Restore' : 'Revoke'}
                              </button>
                            </ActionWithTip>
                          )}
                          {account.status === 'invited' && account.email && (
                            <ActionWithTip id="settings.member_send_link">
                              <button
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  runUserAction('send-' + account.id, async () => {
                                    const result = await api<{ emailed: boolean }>(
                                      '/users/' + account.id + '/link',
                                      { method: 'POST', body: json({ deliver: true }) },
                                    );
                                    await loadUsers();
                                    notify(
                                      result.emailed
                                        ? 'Invite link emailed to ' + account.email + '.'
                                        : 'Email could not be sent. Use Copy link instead.',
                                    );
                                  })
                                }
                              >
                                <Mail size={14} />
                                Send link
                              </button>
                            </ActionWithTip>
                          )}
                          {account.status === 'invited' && (
                            <ActionWithTip id="settings.member_copy_link">
                              <button
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  runUserAction('copy-' + account.id, async () => {
                                    const result = await api<{ link: string }>(
                                      '/users/' + account.id + '/link',
                                      { method: 'POST', body: json({ deliver: false }) },
                                    );
                                    await loadUsers();
                                    setCopiedLink({ name: account.name, link: result.link });
                                  })
                                }
                              >
                                <Link2 size={14} />
                                Copy link
                              </button>
                            </ActionWithTip>
                          )}
                          {!isSelf && account.status === 'active' && account.email && (
                            <>
                              <ActionWithTip id="settings.member_send_link">
                                <button
                                  type="button"
                                  className="text-button"
                                  disabled={!!busy}
                                  onClick={() =>
                                    runUserAction('reset-link-' + account.id, async () => {
                                      const result = await api<{ emailed: boolean }>(
                                        '/users/' + account.id + '/link',
                                        { method: 'POST', body: json({ deliver: true }) },
                                      );
                                      await loadUsers();
                                      notify(
                                        result.emailed
                                          ? 'Reset link emailed to ' + account.email + '.'
                                          : 'Email could not be sent. Use Copy link instead.',
                                      );
                                    })
                                  }
                                >
                                  <Mail size={14} />
                                  Send reset link
                                </button>
                              </ActionWithTip>
                              <ActionWithTip id="settings.member_copy_link">
                                <button
                                  type="button"
                                  className="text-button"
                                  disabled={!!busy}
                                  onClick={() =>
                                    runUserAction('copy-' + account.id, async () => {
                                      const result = await api<{ link: string }>(
                                        '/users/' + account.id + '/link',
                                        { method: 'POST', body: json({ deliver: false }) },
                                      );
                                      await loadUsers();
                                      setCopiedLink({ name: account.name, link: result.link });
                                    })
                                  }
                                >
                                  <Link2 size={14} />
                                  Copy link
                                </button>
                              </ActionWithTip>
                            </>
                          )}
                          {!isSelf && account.status === 'active' && !account.email && (
                            <ActionWithTip id="settings.member_reset_password">
                              <button
                                type="button"
                                className="text-button"
                                disabled={!!busy}
                                onClick={() =>
                                  runUserAction('password-' + account.id, async () => {
                                    const result = await api<{ name: string; password: string }>(
                                      '/users/' + account.id + '/password',
                                      { method: 'POST' },
                                    );
                                    setIssued({ name: result.name, password: result.password });
                                  })
                                }
                              >
                                <LockKeyhole size={14} />
                                Reset password
                              </button>
                            </ActionWithTip>
                          )}
                          <ActionWithTip id="settings.member_edit_email">
                            <button
                              type="button"
                              className="text-button"
                              disabled={!!busy}
                              onClick={() => setEditingEmail(account)}
                            >
                              <Pencil size={14} />
                              Edit email
                            </button>
                          </ActionWithTip>
                          {!isSelf && !isLastAdmin && (
                            <ActionWithTip id="settings.member_remove">
                              <button
                                type="button"
                                className="text-button danger"
                                disabled={!!busy}
                                onClick={() => setConfirmAccount(account)}
                              >
                                <Trash2 size={14} />
                                Remove
                              </button>
                            </ActionWithTip>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <RemovedPeople accounts={removed} disabled={readOnly || !!busy} onRestore={setConfirmAccount} />
        </section>
        <TeamActivity projects={projects} query={query} />
      </>
    );

  return (
    <ProjectColours.Provider value={colours}>
      <PageHeader
        object="Settings"
        title="Settings"
        helpId="settings"
        helpRole={user.role}
        meta={
          <>
            {setupLine}
            <Badge value="ready">{roleLabels[user.role]}</Badge>
          </>
        }
        actions={
          overview ? (
            <input
              type="search"
              aria-label="Find a setting"
              className="settings-find"
              data-readonly-allow="1"
              placeholder="Find a setting"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          ) : (
            <TipLink href="#settings?overview=1" tip={getActionHelp('settings.overview')}>
              All settings
            </TipLink>
          )
        }
      />
      {overview && (
        <nav className="settings-groups" aria-label="Settings groups" data-readonly-allow="1">
          {matches.map((group) => (
            <TipLink
              key={group.label}
              href={'#settings?section=' + group.items[0].id}
              tip={getActionHelp('settings.group')}
            >
              <strong>{group.label}</strong>
              <small>
                {group.items
                  .map((item) => item.label)
                  .join(', ')}
              </small>
            </TipLink>
          ))}
          {!matches.length && <p role="status">No settings found.</p>}
        </nav>
      )}
      {overview && manager && !readOnly && remaining.length > 0 && (
        <section className="setup-reminders" aria-label="Setup reminders">
          <h2>Finish setup</h2>
          <ul>
            {remaining.map((step) => (
              <li key={step.key}>
                <strong>{step.title}</strong> {step.detail}
              </li>
            ))}
          </ul>
          <TipLink href="#welcome" tip={pageHelp.welcome.short}>Open setup guide</TipLink>
        </section>
      )}
      {error && <Alert>{error}</Alert>}
      {/* Keep visited AI editors mounted across All settings without opening a default form. */}
      <div className={overview ? undefined : 'settings-browser'} hidden={overview}>
        {section && <SettingsNav groups={groups} section={section} />}
        <div className={overview ? undefined : 'settings-content'}>
          {section === 'crm' && <CrmSettings projects={projects} manager={manager} />}
          {teamPanel}
          {section === 'workspace' && manager && (
            <>
              <WorkspaceSettings notify={notify} readOnly={readOnly} />
              {!readOnly && (
                <TipLink className="button secondary" href="#welcome" tip={pageHelp.welcome.short}>
                  Open setup guide
                </TipLink>
              )}
            </>
          )}
          {(section === 'appearance' || section === 'company-theme') && (
            <AppearanceSettings
              scope={section === 'appearance' ? 'personal' : 'company'}
              role={user.role}
              readOnly={readOnly}
              notify={notify}
            />
          )}
          {section === 'projects' && manager && (
            <section className="panel">
              <div className="section-title">
                <h2>
                  <FolderPlus size={20} />
                  Workspace administration
                </h2>
              </div>
              <p className="muted">
                Create a research project for each business or product line. Each project has its
                own training documents, websites and leads within your team workspace.
              </p>
              <PageHelp id="settings:workspace" role="admin" compact />
              <div className="form-actions">
                <ActionWithTip id="project.new">
                  <button
                    className="button primary"
                    disabled={readOnly}
                    title={readOnly ? readOnlyTip : undefined}
                    onClick={onCreateProject}
                  >
                    <Plus size={16} />
                    Create research project
                  </button>
                </ActionWithTip>
              </div>
              {archivedProjects.length > 0 && (
                <div className="archived-projects-section">
                  <h3>
                    <Archive size={16} aria-hidden="true" />
                    Archived
                  </h3>
                  <ul className="archived-projects-list">
                    {archivedProjects.map((archived) => (
                      <li className="archived-projects-item" key={archived.id}>
                        <div>
                          <ProjectChip id={archived.id} name={archived.name} />
                          <small>
                            Archived {archived.archived_at ? date(archived.archived_at) : ''}
                            {archived.archived_by ? ` · by ${archived.archived_by}` : ''}
                          </small>
                        </div>
                        <a
                          className="button secondary"
                          href={'#projects/' + archived.id + '/today'}
                        >
                          Open (read-only)
                        </a>
                        <ActionWithTip id="project.restore">
                          <button
                            type="button"
                            className="button secondary"
                            disabled={readOnly || !!busy}
                            title={readOnly ? readOnlyTip : undefined}
                            onClick={async () => {
                              setBusy('restore-' + archived.id);
                              setError('');
                              try {
                                await api<Project>('/projects/' + archived.id + '/restore', {
                                  method: 'POST',
                                  body: json({}),
                                });
                                setArchivedProjects((prev) =>
                                  prev.filter((item) => item.id !== archived.id),
                                );
                                onProjectsChanged?.();
                                notify(archived.name + ' restored.');
                              } catch (e) {
                                setError((e as Error).message);
                              } finally {
                                setBusy('');
                              }
                            }}
                          >
                            {busy === 'restore-' + archived.id ? (
                              <Spinner />
                            ) : (
                              <>
                                <RotateCcw size={14} aria-hidden="true" />
                                Restore
                              </>
                            )}
                          </button>
                        </ActionWithTip>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
          {section === 'guide-book' && user.role === 'admin' && (
            <GuideBookSettings notify={notify} />
          )}
          {section === 'mailboxes' && user.role === 'admin' && (
            <MailboxesSettings projects={projects} notify={notify} />
          )}
          <AiEditor active={section === 'ai-provider'}>
            {section === 'ai-provider' && user.role === 'admin' && <AgyStatus />}
            {user.role === 'admin' && (
              <AiProviderSettings
                notify={notify}
                hasTaskOverrides={hasTaskOverrides}
                assistantInheritsDefault={assistantDefaultState.inheritsDefault}
                assistantStatus={assistantDefaultState.status}
                onSaved={() => setProviderSaves((count) => count + 1)}
              />
            )}
            {user.role === 'admin' && (
              <AiTaskModels
                providerSaves={providerSaves}
                priceSaves={priceSaves}
                assistantSaves={assistantSaves}
                notify={notify}
                readOnly={readOnly}
                readOnlyTip={readOnlyTip}
                onSaved={() => setTaskModelSaves((count) => count + 1)}
                onOverridesChange={setHasTaskOverrides}
                onAssistantStateChange={setAssistantDefaultState}
              />
            )}
          </AiEditor>
          <AiEditor active={section === 'assistant'}>
            {user.role === 'admin' && (
              <AssistantSettings
                providerSaves={providerSaves}
                taskModelSaves={taskModelSaves}
                notify={notify}
                readOnly={readOnly}
                readOnlyTip={readOnlyTip}
                onSaved={() => setAssistantSaves((count) => count + 1)}
              />
            )}
          </AiEditor>
          {section === 'assistant-quality' && user.role === 'admin' && <AssistantQuality />}
          {section === 'lead-library' && manager && <LeadLibrarySettings readOnly={readOnly} />}
          {section === 'ai-cost' && user.role === 'admin' && (
            <AiCostSettings
              notify={notify}
              onPricesSaved={() => setPriceSaves((count) => count + 1)}
            />
          )}
          {section === 'ai-cost' && manager && !readOnly && <CostPlanner />}
          {section === 'ai-service-log' && manager && !readOnly && <AiServiceLog />}
          {section === 'ai-workers' && manager && !readOnly && <AiWorkers />}
          {section === 'bulk-import' && manager && !readOnly && <BulkImport projects={projects} />}
          {section === 'request-history' && user.role === 'admin' && !readOnly && (
            <RequestHistory
              key={query}
              projects={allProjects}
              initialTrace={new URLSearchParams(query).get('trace_id')}
            />
          )}
          {section === 'audit' && user.role === 'admin' && !readOnly && (
            <AuditLog projects={allProjects} />
          )}
          {section === 'brands' && user.role === 'admin' && (
            <BrandSettings projects={projects} notify={notify} />
          )}
          {section === 'lists' && user.role === 'admin' && <ImtListsSettings notify={notify} />}
          {section === 'dna' && user.role === 'admin' && (
            <DnaQuestionsSettings projects={projects} notify={notify} />
          )}
          {section === 'dna' && user.role === 'admin' && (
            <DnaRefreshSettings notify={notify} readOnly={readOnly} readOnlyTip={readOnlyTip} />
          )}
          {section === 'weekly-audits' && user.role === 'admin' && <AuditSettings />}
          {section === 'qualification' && user.role === 'admin' && (
            <QualifySettings notify={notify} />
          )}
          {section === 'contact-rhythm' && user.role === 'admin' && (
            <ContactRhythmSettings notify={notify} />
          )}
          {section === 'video' && user.role === 'admin' && !readOnly && (
            <VideoSettings
              projects={projects}
              initialProject={Number(new URLSearchParams(query).get('project'))}
              notify={notify}
            />
          )}
          {section === 'working-hours' && user.role === 'admin' && (
            <WorkingHoursSettings notify={notify} />
          )}
          {section === 'targets' && user.role === 'admin' && (
            <ScorecardTargetsSettings notify={notify} />
          )}
          {section === 'jev' && user.role === 'admin' && <JevSettings notify={notify} />}
          {section === 'upwork' && user.role === 'admin' && <UpworkSettings notify={notify} />}
          {section === 'hybrid-discovery' && user.role === 'admin' && (
            <HybridDiscoverySettings notify={notify} />
          )}
          {section === 'google-places' && user.role === 'admin' && (
            <GooglePlacesSettings notify={notify} />
          )}
          {section === 'alerts' && user.role === 'admin' && (
            <AlertSettings projects={projects} notify={notify} />
          )}
          {section === 'system-email' && user.role === 'admin' && (
            <SystemEmailSettings notify={notify} />
          )}
          {section === 'signup-domains' && user.role === 'admin' && (
            <SignupDomains notify={notify} />
          )}
          {section === 'whatsapp' && user.role === 'admin' && <WhatsAppSettings notify={notify} />}
          {section === 'extension' && (
            <>
              <ExtensionCard {...extension} />
              {manager && <ExtensionUsage projects={allProjects} />}
            </>
          )}
          {section === 'website-status' && !readOnly && (
            <WebsiteStatus {...website} installed={extension.installed} />
          )}
          {section === 'calendar' && !readOnly && (
            <CalendarSettings manager={manager} integration={calendar} />
          )}
          {section === 'slack' && !readOnly && (
            <SlackSettings manager={manager} integration={slack} />
          )}
          {section === 'password' && (
            <>
              <section className="panel">
                <div className="section-title">
                  <h2>
                    <LockKeyhole size={19} />
                    Your account
                  </h2>
                </div>
                {/* The signed-in profile, also shown in the account menu at the top right. */}
                <div className="account-profile settings-profile">
                  <span className="account-avatar large" aria-hidden="true">
                    {initials(user.name)}
                  </span>
                  <div>
                    <strong>{user.name}</strong>
                    <small>
                      {user.username ? `@${user.username} · ` : ''}
                      {roleLabels[user.role]}
                    </small>
                  </div>
                </div>
                {readOnly ? (
                  <p className="muted">{readOnlyTip}</p>
                ) : (
                  <form
                    className="form-stack"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget;
                      const data = Object.fromEntries(new FormData(form));
                      setBusy('password');
                      setError('');
                      try {
                        const session = await api<Session>('/auth/password', {
                          method: 'POST',
                          body: json(data),
                        });
                        setSession(session);
                        form.reset();
                        notify('Password updated. Other sessions have been signed out.');
                      } catch (e) {
                        setError((e as Error).message);
                      } finally {
                        setBusy('');
                      }
                    }}
                  >
                    <label>
                      Current password
                      <input
                        type="password"
                        name="current_password"
                        required
                        maxLength={128}
                        autoComplete="current-password"
                      />
                    </label>
                    <label>
                      New password
                      <input
                        type="password"
                        name="password"
                        required
                        minLength={15}
                        maxLength={128}
                        autoComplete="new-password"
                      />
                      <small>At least 15 characters. Other sessions will be signed out.</small>
                    </label>
                    <div className="form-actions">
                      <ActionWithTip id="settings.password_update">
                        <button
                          className="button secondary"
                          disabled={readOnly || !!busy}
                          title={readOnly ? readOnlyTip : undefined}
                        >
                          {busy === 'password' ? <Spinner /> : 'Update password'}
                        </button>
                      </ActionWithTip>
                    </div>
                  </form>
                )}
              </section>
              <section className="panel security-panel">
                <ShieldCheck size={26} />
                <h3>Research with accountability.</h3>
                <p>
                  Every published training version, qualification and human review keeps its author
                  and date.
                </p>
                <ul>
                  <li>Protected sign-in and expiring sessions</li>
                  <li>Encrypted provider keys</li>
                  <li>Source evidence retained with each analysis</li>
                  <li>Project context kept separate</li>
                </ul>
              </section>
            </>
          )}
        </div>
      </div>
      {inviting && (
        <Modal title="Invite a team member" onClose={() => setInviting(false)}>
          <InviteUser
            projects={allProjects}
            onClose={() => setInviting(false)}
            onInvited={(email, emailed) => {
              setInviting(false);
              void loadUsers().catch((e) => setError(e.message));
              notify(
                emailed
                  ? 'Invitation emailed to ' + email + '.'
                  : 'Account created. System email could not send the invite, so use Copy link instead.',
              );
            }}
          />
        </Modal>
      )}
      {assigning && (
        <Modal title={'Projects for ' + assigning.name} onClose={() => setAssigning(null)}>
          <AssignProjects
            account={assigning}
            projects={allProjects}
            onClose={() => setAssigning(null)}
            onSaved={(count) => {
              setAssigning(null);
              void loadUsers().catch((e) => setError(e.message));
              notify('Project access updated.' + released(count));
            }}
          />
        </Modal>
      )}
      {editingEmail && (
        <Modal title={'Edit email for ' + editingEmail.name} onClose={() => setEditingEmail(null)}>
          <EditEmail
            account={editingEmail}
            onClose={() => setEditingEmail(null)}
            onSaved={() => {
              setEditingEmail(null);
              void loadUsers().catch((e) => setError(e.message));
              notify('Email address updated.');
            }}
          />
        </Modal>
      )}
      {confirmAccount && !readOnly && (
        <Modal
          title={
            (confirmAccount.status === 'removed' ? 'Restore ' : 'Remove ') + confirmAccount.name
          }
          onClose={() => setConfirmAccount(null)}
        >
          <ConfirmAccountChange
            account={confirmAccount}
            onClose={() => setConfirmAccount(null)}
            onDone={(message) => {
              setConfirmAccount(null);
              void loadUsers().catch((e) => setError(e.message));
              notify(message);
            }}
          />
        </Modal>
      )}
      {copiedLink && (
        <Modal title={'Sign-in link for ' + copiedLink.name} onClose={() => setCopiedLink(null)}>
          <OneTimeLink
            name={copiedLink.name}
            link={copiedLink.link}
            onClose={() => setCopiedLink(null)}
          />
        </Modal>
      )}
      {issued && (
        <Modal title={'New password for ' + issued.name} onClose={() => setIssued(null)}>
          <div className="form-stack">
            <label>
              Password
              <input value={issued.password} readOnly onFocus={(e) => e.target.select()} />
              <small>
                Hand it to {issued.name} yourself and ask them to change it. It cannot be shown
                again — if it is lost, reset the password once more. Their other sessions are signed
                out.
              </small>
            </label>
            <div className="form-actions">
              <button className="button primary" onClick={() => setIssued(null)}>
                <CheckCircle2 size={16} />
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
    </ProjectColours.Provider>
  );
}

function GuideBookSettings({ notify }: { notify: (message: string) => void }) {
  const url = '/settings/guide-book';
  const { mode, setEnabled } = useGuides();
  const { readOnly, readOnlyTip } = useViewAs();
  const [savedEnabled, setChecked] = useState<boolean>();
  // On the sandbox guide visibility is independent of the saved switch.
  const enabled =
    mode === 'sandbox' || savedEnabled === undefined ? savedEnabled : mode === 'reader';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api<{ enabled: boolean }>(url)
      .then((data) => {
        if (cancelled) return;
        setChecked(data.enabled);
        setEnabled(data.enabled);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function toggle(next: boolean) {
    setBusy(true);
    setError('');
    try {
      const saved = await api<{ enabled: boolean }>(url, {
        method: 'PUT',
        body: json({ enabled: next }),
      });
      setChecked(saved.enabled);
      setEnabled(saved.enabled);
      notify('Team guide book setting saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="guide-book-heading">
      <div className="section-title">
        <h2 id="guide-book-heading">
          <BookOpen size={19} /> Team guide book
        </h2>
      </div>
      <PageHelp id="settings:guide-book" role="admin" compact />
      {error && <Alert>{error}</Alert>}
      {enabled === undefined ? (
        !error && <Spinner text="Loading guide book setting…" />
      ) : (
        <div className="form-actions">
          <label className="checkbox-label" title={readOnly ? readOnlyTip : undefined}>
            <input
              type="checkbox"
              role="switch"
              checked={enabled}
              disabled={busy || readOnly}
              onChange={(event) => void toggle(event.target.checked)}
            />
            Show the guide book to everyone signed in
          </label>
          <InfoTip id="settings.guide_book_toggle" />
          <Badge value={enabled ? 'ready' : 'draft'}>{enabled ? 'On' : 'Off'}</Badge>
        </div>
      )}
      {mode === 'sandbox' && (
        <p className="muted">
          All guides stay available on the sandbox even when this switch is off.
        </p>
      )}
    </section>
  );
}

const websiteStatusUrl = '/account/extension/status';
type WebsiteConnection = { enabled: boolean; paired: boolean };

function WebsiteStatus({
  data,
  busy,
  run,
  error,
  installed,
}: ReturnType<typeof useIntegration<WebsiteConnection>> & {
  installed?: boolean;
}) {
  if (!data?.enabled || (!installed && !data.paired)) return null;
  const url = websiteStatusUrl;
  async function pair() {
    const { code } = await api<{ code: string }>(url, { method: 'POST' });
    if (!(await pairExtension(code))) throw new Error('Update the Chrome extension and try again.');
  }
  return (
    <section className="panel integration-panel">
      <h2>Company status in Chrome</h2>
      <p>
        When you open the extension, it sends the current website’s domain to IMT. Access ends when
        you sign out. Connect again after restarting Chrome.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="integration-actions">
        {installed && (
          <ActionWithTip id="settings.chrome_connect">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void run(pair, 'Chrome connected.')}
            >
              {data.paired ? 'Reconnect Chrome' : 'Connect Chrome'}
            </button>
          </ActionWithTip>
        )}
        {data.paired && (
          <ActionWithTip id="settings.chrome_connect">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => void run(() => api(url, { method: 'DELETE' }), 'Chrome disconnected.')}
            >
              Disconnect Chrome
            </button>
          </ActionWithTip>
        )}
      </div>
    </section>
  );
}
/** Revoked access takes the calling assignments with it, so say how many leads came back. */
const released = (count: number) =>
  count ? ' ' + count + ' assigned lead(s) returned to the calling pool.' : '';
function AssignProjects({
  account,
  projects,
  onClose,
  onSaved,
}: {
  account: Account;
  projects: Project[];
  onClose: () => void;
  onSaved: (count: number) => void;
}) {
  const [selected, setSelected] = useState<number[]>(account.project_ids);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const toggle = (id: number) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          const result = await api<{ released: number }>('/users/' + account.id + '/projects', {
            method: 'PUT',
            body: json({ project_ids: selected }),
          });
          onSaved(result.released);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      <p className="muted">
        {account.name} can open, research and review only the projects selected here. Removing a
        project takes effect immediately.
      </p>
      {projects.length === 0 ? (
        <p className="muted">Create a research project first.</p>
      ) : (
        <div className="assignment-list">
          {projects.map((project) => (
            <label className="checkbox-label" key={project.id}>
              <input
                type="checkbox"
                checked={selected.includes(project.id)}
                onChange={() => toggle(project.id)}
              />
              <span>
                <strong>{project.name}</strong>{' '}
                {project.archived_at && <Badge value="draft">Archived</Badge>}
                <small>
                  {project.lead_count} leads · {project.source_count} sources
                </small>
              </span>
            </label>
          ))}
        </div>
      )}
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <ActionWithTip id="settings.member_projects">
          <button className="button primary" disabled={busy}>
            {busy ? <Spinner text="Saving…" /> : 'Save project access'}
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}
export function InviteUser({
  projects,
  onClose,
  onInvited,
}: {
  projects: Project[];
  onClose: () => void;
  onInvited: (email: string, emailed: boolean) => void;
}) {
  const [name, setName] = useState(''),
    [email, setEmail] = useState(''),
    [role, setRole] = useState<Role>('researcher'),
    [selected, setSelected] = useState<number[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const toggle = (id: number) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          const result = await api<{ id: number; emailed: boolean }>('/users/invite', {
            method: 'POST',
            body: json({
              name,
              email,
              role,
              project_ids: role === 'admin' ? [] : selected,
            }),
          });
          onInvited(email.trim().toLowerCase(), result.emailed);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Full name
        <input
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={120}
          autoFocus
        />
      </label>
      <label>
        Email address
        <input
          name="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          maxLength={254}
          autoComplete="off"
        />
        <small>Any email domain is allowed when an administrator sends the invitation.</small>
      </label>
      <label>
        Role
        <select name="role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => (
            <option key={r} value={r} title={roleHints[r]}>
              {roleLabels[r]}
            </option>
          ))}
        </select>
        <small>{roleHints[role]}</small>
      </label>
      {role !== 'admin' && projects.length > 0 && (
        <div className="form-stack">
          <span className="muted">Projects</span>
          <div className="assignment-list">
            {projects.map((project) => (
              <label className="checkbox-label" key={project.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(project.id)}
                  onChange={() => toggle(project.id)}
                />
                <span>
                  <strong>{project.name}</strong>{' '}
                  {project.archived_at && <Badge value="draft">Archived</Badge>}
                  <small>
                    {project.lead_count} leads · {project.source_count} sources
                  </small>
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="form-actions">
        <button className="button secondary" type="button" onClick={onClose}>
          Cancel
        </button>
        <ActionWithTip id="settings.invite_member">
          <button className="button primary" disabled={busy}>
            {busy ? <Spinner text="Sending…" /> : 'Send invitation'}
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}
function EditEmail({
  account,
  onClose,
  onSaved,
}: {
  account: Account;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [email, setEmail] = useState(account.email || ''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await api('/users/' + account.id, {
            method: 'PATCH',
            body: json({ email }),
          });
          onSaved();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      <label>
        Email address
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          maxLength={254}
          autoFocus
        />
        <small>Used for sign-in and password reset links.</small>
      </label>
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <ActionWithTip id="settings.member_edit_email">
          <button className="button primary" disabled={busy || !email.trim()}>
            {busy ? <Spinner text="Saving…" /> : 'Save email'}
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}
export function RemovedPeople({
  accounts,
  disabled,
  onRestore,
}: {
  accounts: Account[];
  disabled: boolean;
  onRestore: (account: Account) => void;
}) {
  return (
    <details className="team-removed">
      <summary>Removed people ({accounts.length})</summary>
      <div className="team-waiting-list">
        {accounts.length === 0 && <p className="muted">No removed accounts.</p>}
        {accounts.map((account) => (
          <div className="team-waiting-item" key={account.id}>
            <div>
              <strong>{account.name}</strong>
              <small className="muted">
                {account.email || '@' + account.username}
                {account.email &&
                  account.username !== account.email &&
                  ' (@' + account.username + ')'}
                {' · '}
                {roleLabels[account.role]}
                {account.removed_at && ' · Removed ' + date(account.removed_at)}
              </small>
            </div>
            <ActionWithTip id="settings.member_restore">
              <button
                type="button"
                className="button secondary"
                disabled={disabled}
                onClick={() => onRestore(account)}
              >
                <RotateCcw size={14} />
                Restore
              </button>
            </ActionWithTip>
          </div>
        ))}
      </div>
    </details>
  );
}

function ConfirmAccountChange({
  account,
  onClose,
  onDone,
}: {
  account: Account;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const restoring = account.status === 'removed';
  const [typed, setTyped] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const matches = typed.trim() === account.name.trim();
  return (
    <form
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!matches || busy) return;
        setBusy(true);
        setError('');
        try {
          const url = '/users/' + account.id;
          if (restoring) {
            await api(url + '/restore', { method: 'POST' });
            onDone('Restored. Add them back to their projects.');
          } else {
            const result = await api<{ released: number }>(url, { method: 'DELETE' });
            onDone(account.name + ' was removed.' + released(result.released));
          }
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
        }
      }}
    >
      {error && <Alert>{error}</Alert>}
      {restoring ? (
        <p className="muted">
          Restore {account.name} as {roleLabels[account.role]}? They can use their existing
          password. If they never set one, use Send link to invite them again.{' '}
          {account.role === 'admin'
            ? 'Managers can access every project.'
            : 'You will need to assign their projects again.'}
        </p>
      ) : (
        <p className="muted">
          Removing {account.name} ends their sessions, voids open links and returns any assigned
          leads to the calling pool. Their name stays on past calls, reviews and audit history, and
          their email address stays reserved.
        </p>
      )}
      <label>
        Type {account.name} to confirm
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoFocus
        />
      </label>
      <div className="form-actions">
        <button type="button" className="button secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <ActionWithTip id={restoring ? 'settings.member_restore' : 'settings.member_remove'}>
          <button
            className={restoring ? 'button primary' : 'button danger'}
            disabled={!matches || busy}
          >
            {busy ? (
              <Spinner text={restoring ? 'Restoring…' : 'Removing…'} />
            ) : restoring ? (
              'Restore account'
            ) : (
              'Remove account'
            )}
          </button>
        </ActionWithTip>
      </div>
    </form>
  );
}
function OneTimeLink({ name, link, onClose }: { name: string; link: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="form-stack">
      <label>
        One-time link
        <input value={link} readOnly onFocus={(e) => e.target.select()} />
        <small>
          Share this link with {name}. It works once and cannot be shown again. Issuing another link
          voids earlier ones.
        </small>
      </label>
      <div className="form-actions">
        <ActionWithTip id="settings.member_copy_link">
          <button type="button" className="button secondary" onClick={copy}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            {copied ? 'Copied' : 'Copy link'}
          </button>
        </ActionWithTip>
        <button className="button primary" onClick={onClose}>
          <CheckCircle2 size={16} />
          Done
        </button>
      </div>
    </div>
  );
}
