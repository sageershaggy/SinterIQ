import { useViewAs } from './ViewAs';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import {
  Inbox,
  Send,
  Clock3,
  FileEdit,
  RefreshCw,
  Settings,
  ArrowUpRight,
  Mail,
  Pause,
  Pencil,
  Plus,
  Power,
} from 'lucide-react';
import type {
  MailFolder,
  MailPage,
  MailRow,
  MailboxPublic,
  ProjectMailSettings,
} from '../shared/mailbox';
import type { Lead, Project } from '../shared/types';
import { pageHelp } from '../shared/page-help';
import { api, endRequest, json, label, startRequest } from './api';
import {
  ActionWithTip,
  Alert,
  Badge,
  DataTable,
  Empty,
  ListLoadError,
  Menu,
  MenuItem,
  PageHeader,
  PageHelp,
  Spinner,
  TipButton,
} from './ui';
import { leadLink } from './navigation';
import { ReplyForm } from './IncomingReplies';
import { MailboxSettings } from './MailboxSettings';
import {
  MailboxBounceCell,
  MailboxCapStepper,
  MailboxDnsPills,
  MailboxPausedNotice,
  mailboxStatusBadge,
} from './MailboxesSettings';
import './BrandPanel.css';
import './MailboxesSettings.css';
import './WorkspaceLists.css';

const folders = [
  { id: 'inbox', title: 'Inbox', icon: Inbox },
  { id: 'outbox', title: 'Outbox', icon: Clock3 },
  { id: 'sent', title: 'Sent', icon: Send },
  { id: 'drafts', title: 'My drafts', icon: FileEdit },
] as const;

export default function Mailbox({
  project,
  notify,
}: {
  project: Project;
  notify: (message: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const writeProps = { disabled: readOnly, title: readOnly ? readOnlyTip : undefined };
  const base = '/projects/' + project.id + '/mailbox';
  const [folder, setFolder] = useState<MailFolder>('inbox');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [rawData, setData] = useState<MailPage | null>(null);
  const [loadedMailScope, setLoadedMailScope] = useState('');
  const [selected, setSelected] = useState<MailRow | null>(null);
  const [showEarlier, setShowEarlier] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [rawMailboxes, setMailboxes] = useState<MailboxPublic[]>([]);
  const [mailboxesLoading, setMailboxesLoading] = useState(true);
  const [filterMailboxId, setFilterMailboxId] = useState<number | null>(null);
  const [editorMode, setEditorMode] = useState<'closed' | 'add' | number>('closed');
  const [showDefaults, setShowDefaults] = useState(false);
  const [defaults, setDefaults] = useState<ProjectMailSettings>({
    booking_link: '',
    outreach_proof: '',
  });
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadedMailboxesProject, setLoadedMailboxesProject] = useState<number | null>(null);
  const mailboxesLoaded = loadedMailboxesProject === project.id;
  const mailboxes = mailboxesLoaded ? rawMailboxes : [];
  const [mailboxesLoadError, setMailboxesLoadError] = useState('');
  const [messagesLoadError, setMessagesLoadError] = useState('');
  const [error, setError] = useState('');
  const activeReq = useRef<AbortController | null>(null);
  const prevMailboxesProject = useRef(project.id);

  useEffect(() => {
    let cancelled = false;
    if (prevMailboxesProject.current !== project.id) {
      prevMailboxesProject.current = project.id;
      setMailboxesLoadError('');
    }
    setMailboxesLoading(true);
    Promise.all([
      api<{ items: MailboxPublic[] }>(`/projects/${project.id}/mailboxes`),
      api<ProjectMailSettings>(`/projects/${project.id}/mailbox/project`),
    ])
      .then(([listRes, projSettings]) => {
        if (cancelled) return;
        setMailboxes(listRes.items);
        setDefaults(projSettings);
        setLoadedMailboxesProject(project.id);
        setMailboxesLoadError('');
      })
      .catch((e) => {
        if (!cancelled) setMailboxesLoadError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setMailboxesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh]);

  const mailScope = `${base}|${folder}|${page}|${query}|${filterMailboxId ?? ''}|${showEarlier ? '1' : '0'}`;
  const sameMailScope = loadedMailScope === mailScope;
  const data = sameMailScope ? rawData : null;
  const prevMailScope = useRef(mailScope);

  useEffect(() => {
    if (prevMailScope.current !== mailScope) {
      prevMailScope.current = mailScope;
      setMessagesLoadError('');
    }
    const controller = startRequest(activeReq);
    setLoading(true);
    const timer = setTimeout(() => {
      const mbParam = filterMailboxId !== null ? `&mailbox_id=${filterMailboxId}` : '';
      api<MailPage>(
        `${base}?folder=${folder}&page=${page}&q=${encodeURIComponent(query)}${mbParam}${showEarlier ? '&earlier=1' : ''}`,
        { signal: controller.signal },
      )
        .then((result) => {
          if (activeReq.current === controller) {
            setData(result);
            setLoadedMailScope(mailScope);
            setMessagesLoadError('');
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted && activeReq.current === controller)
            setMessagesLoadError(e.message);
        })
        .finally(() => {
          if (endRequest(activeReq, controller)) setLoading(false);
        });
    }, 180);
    return () => {
      clearTimeout(timer);
      controller.abort();
      endRequest(activeReq, controller);
    };
  }, [base, folder, page, query, filterMailboxId, showEarlier, refresh, mailScope]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (!activeReq.current) setRefresh((n) => n + 1);
    }, 60_000);
    return () => clearInterval(timer);
  }, []);

  async function open(row: MailRow) {
    setSelected(row);
    setError('');
    if (!readOnly && row.kind === 'incoming' && row.status === 'UNREAD') {
      try {
        await api(base + '/incoming/' + row.id + '/read', { method: 'POST' });
        setSelected((current) =>
          current?.kind === 'incoming' && current.id === row.id
            ? { ...current, status: 'READ' }
            : current,
        );
        setRefresh((n) => n + 1);
      } catch (e) {
        setError((e as Error).message);
      }
    }
  }

  async function toggleMailbox(mb: MailboxPublic) {
    setTogglingId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(`/projects/${project.id}/mailboxes/${mb.id}`, {
        method: 'PUT',
        body: json({ revision: mb.revision, active: !mb.active }),
      });
      setMailboxes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify(updated.active ? 'Mailbox switched on.' : 'Mailbox switched off.');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  async function updateDailyCap(mb: MailboxPublic, nextCap: number) {
    setTogglingId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(`/projects/${project.id}/mailboxes/${mb.id}`, {
        method: 'PUT',
        body: json({ revision: mb.revision, daily_cap: nextCap }),
      });
      setMailboxes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify('Daily cap set to ' + updated.daily_cap + '.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  async function pauseMailbox(mb: MailboxPublic) {
    setTogglingId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(`/projects/${project.id}/mailboxes/${mb.id}/pause`, {
        method: 'POST',
        body: json({}),
      });
      setMailboxes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify('Mailbox paused.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  async function resumeMailbox(mb: MailboxPublic) {
    setTogglingId(mb.id);
    setError('');
    try {
      const updated = await api<MailboxPublic>(
        `/projects/${project.id}/mailboxes/${mb.id}/resume`,
        { method: 'POST', body: json({}) },
      );
      setMailboxes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      notify('Mailbox resumed.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  async function saveDefaults(event: FormEvent) {
    event.preventDefault();
    setSavingDefaults(true);
    setError('');
    try {
      const saved = await api<ProjectMailSettings>(`/projects/${project.id}/mailbox/project`, {
        method: 'PUT',
        body: json(defaults),
      });
      setDefaults(saved);
      notify('Project email defaults saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSavingDefaults(false);
    }
  }

  const enabledMailboxes = mailboxes.filter((m) => m.incoming.enabled);
  const syncTargets =
    filterMailboxId !== null
      ? enabledMailboxes.filter((m) => m.id === filterMailboxId)
      : enabledMailboxes;
  const erroredMailboxes = mailboxes.filter((m) => m.incoming.enabled && m.incoming.last_error);

  const companyHref =
    selected?.project_id && selected.lead_id
      ? leadLink(
          selected.project_id,
          selected.lead_id,
          'outreach',
          false,
          selected.kind === 'queue' ? 'sequences' : 'email',
        )
      : '';

  return (
    <>
      <PageHeader
        icon={<Inbox size={20} />}
        object={project.name}
        helpId="mailbox"
        helpRole="admin"
        title="Mailboxes"
        meta={
          mailboxesLoaded
            ? mailboxes.length + (mailboxes.length === 1 ? ' mailbox' : ' mailboxes')
            : undefined
        }
        actions={
          <>
            {editorMode !== 'closed' ? (
              <TipButton
                tip="Return to the message list."
                className="button secondary"
                onClick={() => setEditorMode('closed')}
              >
                <Inbox size={15} />
                Back to messages
              </TipButton>
            ) : (
              <>
                <ActionWithTip id="mailbox.defaults">
                  <button
                    className="button secondary"
                    aria-pressed={showDefaults}
                    {...writeProps}
                    onClick={() => setShowDefaults((current) => !current)}
                  >
                    <Settings size={15} />
                    Project defaults
                  </button>
                </ActionWithTip>
                <ActionWithTip id="mailbox.add">
                  <button
                    className="button primary"
                    {...writeProps}
                    onClick={() => setEditorMode('add')}
                  >
                    <Plus size={15} />
                    Add mailbox
                  </button>
                </ActionWithTip>
              </>
            )}
            <ActionWithTip id="mailbox.sync">
              <button
                className="button secondary"
                title={writeProps.title}
                disabled={readOnly || busy || syncTargets.length === 0}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    let totalReceived = 0;
                    for (const target of syncTargets) {
                      const result = await api<{ received: number }>(
                        `/projects/${project.id}/mailboxes/${target.id}/sync`,
                        { method: 'POST' },
                      );
                      totalReceived += result.received;
                    }
                    notify(`Inbox synced · ${totalReceived} new messages`);
                    setRefresh((n) => n + 1);
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <RefreshCw size={15} /> {busy ? 'Syncing…' : 'Sync inbox'}
              </button>
            </ActionWithTip>
          </>
        }
      />

      {error && <Alert>{error}</Alert>}

      {editorMode === 'closed' && erroredMailboxes.length > 0 && (
        <Alert>
          {erroredMailboxes
            .map((m) => `${m.from_email || 'Mailbox #' + m.id}: ${m.incoming.last_error}`)
            .join(' · ')}
        </Alert>
      )}

      {showDefaults && editorMode === 'closed' && (
        <section className="panel">
          <div className="section-title">
            <h2>
              <Settings size={19} />
              Project email defaults
            </h2>
          </div>
          <p className="muted">Shared across every mailbox in {project.name}.</p>
          <form className="form-stack" onSubmit={saveDefaults}>
            <label>
              Booking link (optional)
              <input
                type="url"
                value={defaults.booking_link}
                onChange={(e) => setDefaults({ ...defaults, booking_link: e.target.value })}
                maxLength={2000}
                placeholder="https://cal.com/your-team/intro"
              />
              <small>
                Public https:// scheduling link exposed via {'{{booking_link}}'} and used by AI
                outreach and reply drafts.
              </small>
            </label>
            <label>
              Proof for AI emails (optional)
              <textarea
                rows={4}
                value={defaults.outreach_proof}
                onChange={(e) => setDefaults({ ...defaults, outreach_proof: e.target.value })}
                maxLength={3000}
                placeholder="One per line: client type, what you did, result, timeframe."
              />
            </label>
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setShowDefaults(false)}
              >
                Close
              </button>
              <ActionWithTip id="mailbox.save_defaults">
                <button className="button primary" disabled={savingDefaults}>
                  {savingDefaults ? <Spinner text="Saving…" /> : 'Save defaults'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </section>
      )}

      {editorMode !== 'closed' ? (
        <MailboxSettings
          project={project}
          mailboxId={editorMode === 'add' ? null : editorMode}
          notify={notify}
          onCancel={() => setEditorMode('closed')}
          onSaved={(saved) => {
            setRefresh((n) => n + 1);
            if (editorMode === 'add' && saved) setEditorMode(saved.id);
          }}
          onDeleted={() => {
            setEditorMode('closed');
            setFilterMailboxId(null);
            setRefresh((n) => n + 1);
          }}
        />
      ) : (
        <>
          <section className="panel mailboxes-panel" aria-label={`Mailboxes for ${project.name}`}>
            <div className="section-title">
              <h2>
                <Mail size={19} />
                Mailboxes
                {mailboxesLoaded && <Badge value="ready">{mailboxes.length}</Badge>}
              </h2>
              <ActionWithTip id="mailbox.add">
                <button
                  type="button"
                  className="button secondary small"
                  {...writeProps}
                  onClick={() => setEditorMode('add')}
                >
                  <Plus size={14} />
                  Add mailbox
                </button>
              </ActionWithTip>
            </div>
            {mailboxesLoadError && mailboxes.length > 0 && (
              <ListLoadError
                what="mailboxes"
                error={mailboxesLoadError}
                onRetry={() => {
                  setMailboxesLoadError('');
                  setRefresh((n) => n + 1);
                }}
              />
            )}
            {mailboxesLoading && !mailboxesLoaded ? (
              <Spinner text="Loading mailboxes…" />
            ) : mailboxesLoadError && mailboxes.length === 0 ? (
              <ListLoadError
                what="mailboxes"
                error={mailboxesLoadError}
                onRetry={() => {
                  setMailboxesLoadError('');
                  setRefresh((n) => n + 1);
                }}
              />
            ) : mailboxes.length === 0 ? (
              <p className="muted">
                No mailboxes connected to {project.name} yet. Click Add mailbox to connect one.
              </p>
            ) : (
              <DataTable
                label="Mailboxes"
                className="workspace-list mailboxes-table"
                head={
                  <>
                    <th>Mailbox</th>
                    <th>Owner</th>
                    <th>DNS health</th>
                    <th>Status</th>
                    <th>Warm-up</th>
                    <th>Daily cap</th>
                    <th>Sent today</th>
                    <th>Bounce rate</th>
                    <th>Actions</th>
                  </>
                }
              >
                {mailboxes.map((mb) => {
                  const status = mailboxStatusBadge(mb);
                  return (
                    <tr key={mb.id} title={writeProps.title}>
                      <td data-label="Mailbox">
                        <div className="mailboxes-address-cell">
                          <strong>{mb.from_email || `Mailbox #${mb.id}`}</strong>
                          <div className="mailboxes-sub">
                            <span
                              className="brand-chip"
                              style={
                                {
                                  '--brand-colour': mb.brand_colour || '#2f6f4e',
                                } as CSSProperties
                              }
                            >
                              <span className="brand-chip-dot" aria-hidden="true" />
                              {mb.brand_name}
                            </span>
                            {mb.incoming.enabled && <span>Inbox connected</span>}
                          </div>
                          <MailboxPausedNotice
                            mailbox={mb}
                            busy={readOnly || togglingId === mb.id}
                            onKeepPaused={() => void pauseMailbox(mb)}
                            onResume={() => void resumeMailbox(mb)}
                          />
                        </div>
                      </td>
                      <td data-label="Owner">
                        {mb.owner ? mb.owner.name : <span className="muted">Shared</span>}
                      </td>
                      <td data-label="DNS health">
                        <MailboxDnsPills dns={mb.dns} />
                      </td>
                      <td data-label="Status">
                        <Badge value={status.value}>{status.label}</Badge>
                      </td>
                      <td data-label="Warm-up" className="mailboxes-nowrap">
                        <Badge value={mb.warmup.state === 'ready' ? 'ready' : 'draft'}>
                          {mb.warmup.label}
                        </Badge>
                      </td>
                      <td data-label="Daily cap">
                        <MailboxCapStepper
                          mailbox={mb}
                          disabled={readOnly || togglingId === mb.id}
                          onStep={(nextCap) => void updateDailyCap(mb, nextCap)}
                        />
                      </td>
                      <td data-label="Sent today" className="mailboxes-sent-today">
                        sent today {mb.sent_today} of {mb.effective_cap}
                      </td>
                      <td data-label="Bounce rate" className="mailboxes-nowrap">
                        <MailboxBounceCell bounce={mb.bounce} />
                      </td>
                      <td data-label="Actions">
                        <Menu
                          {...writeProps}
                          label={'Actions for ' + (mb.from_email || 'Mailbox #' + mb.id)}
                        >
                          <MenuItem tip="mailbox.edit">
                            <button
                              type="button"
                              className="text-button"
                              {...writeProps}
                              onClick={() => setEditorMode(mb.id)}
                            >
                              <Pencil size={14} />
                              Edit
                            </button>
                          </MenuItem>
                          {!mb.paused && (
                            <MenuItem tip="mailbox.pause">
                              <button
                                type="button"
                                className="text-button"
                                disabled={readOnly || togglingId === mb.id}
                                onClick={() => void pauseMailbox(mb)}
                              >
                                <Pause size={14} />
                                Pause
                              </button>
                            </MenuItem>
                          )}
                          <MenuItem tip="mailbox.toggle_active">
                            <button
                              type="button"
                              className="text-button"
                              disabled={readOnly || togglingId === mb.id}
                              onClick={() => void toggleMailbox(mb)}
                            >
                              <Power size={14} />
                              {mb.active ? 'Switch off' : 'Switch on'}
                            </button>
                          </MenuItem>
                        </Menu>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </section>

          <section className="mail-center">
            <nav className="mail-folders" aria-label="Mailbox folders">
              {folders.map((item) => (
                <TipButton
                  key={item.id}
                  type="button"
                  tip={pageHelp[`mailbox:${item.id}`].short}
                  tipPlacement="right"
                  aria-pressed={folder === item.id}
                  className={folder === item.id ? 'active' : ''}
                  onClick={() => {
                    const sameOpen = folder === item.id && page === 1 && !showEarlier;
                    setFolder(item.id);
                    setPage(1);
                    setShowEarlier(false);
                    setSelected(null);
                    setMessagesLoadError('');
                    if (sameOpen) setRefresh((n) => n + 1);
                  }}
                >
                  <item.icon size={17} />
                  {item.title}
                  <span>{data?.counts[item.id] ?? '–'}</span>
                </TipButton>
              ))}
            </nav>
            <div className="mail-content">
              <div style={{ padding: '10px 18px 0' }}>
                <PageHelp id={`mailbox:${folder}`} role="admin" compact />
              </div>
              <div className="mail-list-toolbar">
                <label className="visually-hidden" htmlFor="mail-search">
                  Search mailbox
                </label>
                <input
                  id="mail-search"
                  type="search"
                  placeholder="Search company, subject or email…"
                  value={query}
                  maxLength={200}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(1);
                    setSelected(null);
                  }}
                />
                {mailboxes.length > 1 && folder !== 'drafts' && (
                  <select
                    aria-label="Filter by mailbox"
                    value={filterMailboxId === null ? '' : String(filterMailboxId)}
                    onChange={(e) => {
                      setFilterMailboxId(e.target.value ? Number(e.target.value) : null);
                      setPage(1);
                      setSelected(null);
                    }}
                  >
                    <option value="">All mailboxes</option>
                    {mailboxes.map((mb) => (
                      <option key={mb.id} value={mb.id}>
                        {mb.from_email || `Mailbox #${mb.id}`} ({mb.brand_name})
                      </option>
                    ))}
                  </select>
                )}
                {data && <span className="muted">{data.total} messages</span>}
              </div>
              {folder === 'outbox' && (
                <p className="mail-folder-hint">
                  Scheduled sequences and delivery attempts needing attention. An unknown delivery
                  is never retried automatically.
                </p>
              )}
              {data && data.earlier > 0 && (folder === 'sent' || folder === 'outbox') && (
                <p className="mail-folder-hint">
                  {data.earlier} {data.earlier === 1 ? 'email' : 'emails'} from an earlier sending
                  address {data.earlier === 1 ? 'is' : 'are'} {showEarlier ? 'shown' : 'hidden'}.{' '}
                  <ActionWithTip id="mailbox.earlier">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setShowEarlier(!showEarlier);
                        setPage(1);
                        setSelected(null);
                      }}
                    >
                      {showEarlier ? 'Hide them' : 'Show them'}
                    </button>
                  </ActionWithTip>
                </p>
              )}
              {folder === 'drafts' && (
                <p className="mail-folder-hint">
                  Your private saved drafts. Open a company to continue designing or send.
                </p>
              )}
              <div className={'mail-split ' + (selected ? 'has-message' : '')}>
                <div
                  className="mail-list"
                  aria-label={label(folder) + ' messages'}
                  aria-busy={loading}
                >
                  {messagesLoadError && Boolean(data?.items.length) && (
                    <ListLoadError
                      what="messages"
                      error={messagesLoadError}
                      onRetry={() => {
                        setMessagesLoadError('');
                        setRefresh((n) => n + 1);
                      }}
                    />
                  )}
                  {loading && !data ? (
                    <Spinner text="Loading messages…" />
                  ) : messagesLoadError && !data?.items.length ? (
                    <ListLoadError
                      what="messages"
                      error={messagesLoadError}
                      onRetry={() => {
                        setMessagesLoadError('');
                        setRefresh((n) => n + 1);
                      }}
                    />
                  ) : data?.items.length ? (
                    data.items.map((row) => (
                      <TipButton
                        tip="Open this message in the mailbox."
                        className={
                          'mail-list-item ' +
                          (selected?.id === row.id && selected.kind === row.kind
                            ? 'selected'
                            : '') +
                          (row.status === 'UNREAD' ? ' unread' : '')
                        }
                        key={row.kind + row.id}
                        onClick={() => open(row)}
                      >
                        <span className="mail-item-top">
                          <strong>{row.company || row.address || 'Unknown sender'}</strong>
                          <time>
                            {new Date(row.timestamp).toLocaleDateString(undefined, {
                              month: 'short',
                              day: 'numeric',
                            })}
                          </time>
                        </span>
                        <span className="mail-subject">{row.subject || 'Untitled draft'}</span>
                        <span className="mail-item-bottom">
                          <span>{row.address}</span>
                          <span>{label(row.status)}</span>
                        </span>
                      </TipButton>
                    ))
                  ) : (
                    <Empty
                      icon={<Inbox size={25} />}
                      title={
                        query
                          ? 'No matching messages'
                          : folder === 'inbox' && enabledMailboxes.length === 0
                            ? 'Connect a mailbox inbox'
                            : 'No messages here yet'
                      }
                      action={
                        !query && folder === 'inbox' && enabledMailboxes.length === 0 ? (
                          <TipButton
                            tip="Open mailbox configuration."
                            className="button secondary"
                            {...writeProps}
                            onClick={() => setEditorMode(mailboxes[0] ? mailboxes[0].id : 'add')}
                          >
                            <Settings size={15} /> {mailboxes[0] ? 'Edit mailbox' : 'Add mailbox'}
                          </TipButton>
                        ) : undefined
                      }
                    >
                      {folder === 'inbox'
                        ? `Connect an inbox on a mailbox for ${project.name}, then sync it. Only mail this project receives appears here.`
                        : `Emails and sequences for companies in ${project.name} will appear here.`}
                    </Empty>
                  )}
                  {(data || (page > 1 && messagesLoadError)) && (
                    <div className="mail-pagination">
                      <button
                        className="button secondary small"
                        disabled={page === 1 || loading}
                        onClick={() => {
                          setPage((n) => n - 1);
                          setSelected(null);
                        }}
                      >
                        Previous
                      </button>
                      <span>Page {page}</span>
                      {data && (
                        <button
                          className="button secondary small"
                          disabled={page * 30 >= data.total || loading}
                          onClick={() => {
                            setPage((n) => n + 1);
                            setSelected(null);
                          }}
                        >
                          Next
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <article className="mail-reader" aria-label="Message details">
                  {!selected ? (
                    <div className="mail-reader-empty">
                      <Mail size={32} />
                      <h3>Every {project.name} conversation, in one place</h3>
                      <p>Choose a message to read it or open its company.</p>
                    </div>
                  ) : (
                    <>
                      <div className="mail-reader-actions">
                        <TipButton
                          tip="Return to the message list."
                          className="text-button"
                          onClick={() => setSelected(null)}
                        >
                          Back to messages
                        </TipButton>
                        <Badge value={selected.status === 'SENT' ? 'ready' : 'draft'}>
                          {label(selected.status)}
                        </Badge>
                      </div>
                      <h2>{selected.subject || 'Untitled draft'}</h2>
                      <p className="muted">
                        {selected.kind === 'incoming' ? 'From' : 'To'}: {selected.address}
                        <br />
                        {new Date(selected.timestamp).toLocaleString()}
                      </p>
                      {companyHref && (
                        <a className="button secondary small" href={companyHref}>
                          <ArrowUpRight size={14} />
                          {selected.kind === 'draft'
                            ? 'Continue draft'
                            : selected.kind === 'queue'
                              ? 'Open sequence'
                              : 'Open company & templates'}
                        </a>
                      )}
                      <div className="mail-message-body preserve-text">
                        {selected.body ||
                          (selected.kind === 'queue'
                            ? 'This sequence message is waiting for its scheduled send time and an active sequence.'
                            : selected.kind === 'draft'
                              ? 'Open the draft to see its designed preview and continue editing.'
                              : 'No text preview available.')}
                      </div>
                      {selected.notice && <Alert>{selected.notice}</Alert>}
                      {!readOnly &&
                        selected.kind === 'incoming' &&
                        (selected.project_id && selected.lead_id ? (
                          <ReplyForm
                            key={selected.id}
                            base={`/projects/${selected.project_id}/leads/${selected.lead_id}`}
                            message={{
                              id: selected.id,
                              from_email: selected.address,
                              subject: selected.subject,
                            }}
                            onSent={() => {
                              setRefresh((n) => n + 1);
                              notify('Reply sent.');
                            }}
                          />
                        ) : (
                          <LinkMessage
                            key={selected.id}
                            project={project}
                            message={selected}
                            onLinked={() => {
                              setSelected(null);
                              setRefresh((n) => n + 1);
                              notify('Message linked to the company.');
                            }}
                          />
                        ))}
                    </>
                  )}
                </article>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}

function LinkMessage({
  project,
  message,
  onLinked,
}: {
  project: Project;
  message: MailRow;
  onLinked: () => void;
}) {
  const [query, setQuery] = useState(''),
    [leadId, setLeadId] = useState('');
  const [leads, setLeads] = useState<Lead[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setLeadId('');
    const timer = setTimeout(() => {
      api<{ leads: Lead[] }>(
        `/projects/${project.id}/leads?search=${encodeURIComponent(query)}&page_size=50`,
      )
        .then((result) => {
          if (!cancelled) setLeads(result.leads);
        })
        .catch((e) => {
          if (!cancelled) setError(e.message);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [project.id, query]);
  return (
    <form
      className="mail-link-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await api(`/projects/${project.id}/mailbox/incoming/${message.id}/link`, {
            method: 'POST',
            body: json({ lead_id: Number(leadId) }),
          });
          onLinked();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Link this conversation</h3>
      <p className="muted">
        Choose the company in {project.name} that it belongs to, so the project team can see it and
        reply. Linking records a response and stops applicable scheduled follow-ups.
      </p>
      {error && <Alert>{error}</Alert>}
      <label>
        Find company
        <input
          value={query}
          maxLength={200}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search companies…"
        />
      </label>
      <label>
        Company
        <select value={leadId} required onChange={(e) => setLeadId(e.target.value)}>
          <option value="">Choose company</option>
          {leads.map((lead) => (
            <option key={lead.id} value={lead.id}>
              {lead.name}
            </option>
          ))}
        </select>
      </label>
      <small className="muted">
        Showing up to 50 matches. Refine the search to find another company.
      </small>
      <ActionWithTip id="mailbox.link_company">
        <button className="button primary" disabled={!leadId || busy}>
          {busy ? 'Linking…' : 'Link to company'}
        </button>
      </ActionWithTip>
    </form>
  );
}
