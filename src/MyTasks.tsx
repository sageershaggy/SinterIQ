import { TipButton } from './ui/InfoTip';
import { useState, useEffect, useMemo, useRef } from 'react';
import { ListChecks, Trash2, X } from 'lucide-react';
import type { TaskItem, TaskListResponse } from '../shared/tasks';
import type { Account, Project, Lead } from '../shared/types';
import { calendarDayInTimeZone, parseTimeZone, UTC_TIME_ZONE } from '../shared/lead-filters';
import { ActionWithTip, Alert, Badge, PageHeader, RefreshLine, Skeleton, EmptyState, ListLoadError } from './ui';
import { lastSeen, projectScope, rememberSeen } from './lastSeen';
import { leadLink } from './navigation';
import { api, discardSeenOnError, json } from './api';

export interface TaskOwnerOption {
  id: number;
  name: string;
}

export function activeProjectTaskOwners(accounts: Account[], projectId: number): TaskOwnerOption[] {
  return accounts
    .filter(
      (a) =>
        a.status !== 'revoked' &&
        a.status !== 'removed' &&
        (a.role === 'admin' || a.project_ids.includes(projectId)),
    )
    .map((a) => ({ id: a.id, name: a.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function useTaskVersion() {
  const [version, set] = useState(0);
  useEffect(() => {
    const refresh = () => set((v) => v + 1);
    window.addEventListener('imt-tasks', refresh);
    return () => window.removeEventListener('imt-tasks', refresh);
  }, []);
  return version;
}
export async function completeTask(task: TaskItem, checkbox?: HTMLInputElement) {
  const saved = await api<TaskItem>('/projects/' + task.project_id + '/my-tasks/' + task.id + '/complete', {
    method: 'POST',
    body: json({}),
  });
  if (!task.done_at && saved?.done_at && saved.id === task.id && saved.project_id === task.project_id) {
    window.dispatchEvent(new CustomEvent('imt-task-completed', { detail: checkbox }));
  }
  window.dispatchEvent(new Event('imt-tasks'));
}
export async function reopenTask(task: TaskItem) {
  await api('/projects/' + task.project_id + '/my-tasks/' + task.id + '/reopen', {
    method: 'POST',
    body: json({}),
  });
  window.dispatchEvent(new Event('imt-tasks'));
}
export async function deleteTask(task: TaskItem) {
  await api('/projects/' + task.project_id + '/my-tasks/' + task.id, {
    method: 'DELETE',
  });
  window.dispatchEvent(new Event('imt-tasks'));
}

export function TaskForm({
  projectId,
  leadId,
  owners,
  currentUserId,
  defaultOwnerId,
  onSaved,
}: {
  projectId: number;
  leadId?: number;
  owners?: TaskOwnerOption[];
  currentUserId?: number;
  defaultOwnerId?: number;
  onSaved?: () => void;
}) {
  const initialOwner =
    defaultOwnerId !== undefined
      ? String(defaultOwnerId)
      : currentUserId !== undefined
        ? String(currentUserId)
        : '';
  const [title, setTitle] = useState(''),
    [due, setDue] = useState(''),
    [ownerId, setOwnerId] = useState(initialOwner),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [search, setSearch] = useState(''),
    [options, setOptions] = useState<Lead[]>([]),
    [chosen, setChosen] = useState<number>();
  useEffect(() => {
    setOwnerId(initialOwner);
  }, [initialOwner]);
  useEffect(() => {
    if (!search.trim() || leadId) return;
    let live = true;
    const timer = setTimeout(() => {
      api<{ leads: Lead[] }>(
        '/projects/' + projectId + '/leads?search=' + encodeURIComponent(search) + '&page_size=20',
      )
        .then((d) => {
          if (live) setOptions(d.leads);
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [search, leadId, projectId]);
  const parsedOwnerId = ownerId ? Number(ownerId) : undefined;
  return (
    <form
      className="crm-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await api('/projects/' + projectId + '/my-tasks', {
            method: 'POST',
            body: json({
              title,
              due_at: due ? new Date(due).toISOString() : null,
              lead_id: leadId ?? chosen ?? null,
              ...(parsedOwnerId ? { owner_id: parsedOwnerId } : {}),
            }),
          });
          setTitle('');
          setDue('');
          setOwnerId(initialOwner);
          setSearch('');
          setChosen(undefined);
          window.dispatchEvent(new Event('imt-tasks'));
          onSaved?.();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Task
        <input
          placeholder="What needs doing?"
          required
          maxLength={160}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        Due in your local time (optional)
        <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      {owners && owners.length > 0 && (
        <label>
          Assigned to
          <select
            aria-label="Assigned to"
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
          >
            {(!currentUserId || !owners.some((m) => m.id === currentUserId)) && (
              <option value="">Myself</option>
            )}
            {owners.map((m) => (
              <option key={m.id} value={String(m.id)}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!leadId && (
        <>
          <label>
            Company (optional)
            <input
              type="search"
              maxLength={200}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setOptions([]);
                setChosen(undefined);
              }}
            />
          </label>
          {search.trim() && (
            <select
              required
              aria-label="Choose company"
              value={chosen ?? ''}
              onChange={(e) => setChosen(Number(e.target.value))}
            >
              <option value="">Choose company</option>
              {options.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
        </>
      )}
      {error && <Alert>{error}</Alert>}
      <ActionWithTip id="tasks.save">
        <button className="button primary" disabled={busy || !title.trim()}>
          Add task
        </button>
      </ActionWithTip>
    </form>
  );
}
const groups = ['Overdue', 'Today', 'Upcoming', 'No date', 'Completed'];
export function TaskGroups({
  tasks,
  tz,
  onComplete,
  onReopen,
  onDelete,
  canModify,
  currentUserId,
  filter = 'Open',
  pendingId,
  refreshing = false,
  disabled = false,
}: {
  tasks: TaskItem[];
  tz: string;
  onComplete: (v: TaskItem, checkbox: HTMLInputElement) => void;
  onReopen?: (v: TaskItem) => void;
  onDelete?: (v: TaskItem) => void;
  canModify?: (v: TaskItem) => boolean;
  currentUserId?: number;
  filter?: string;
  pendingId?: number;
  refreshing?: boolean;
  disabled?: boolean;
}) {
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const zone = parseTimeZone(tz) ?? UTC_TIME_ZONE,
    now = Date.now(),
    today = calendarDayInTimeZone(now, zone);
  const grouped = groups.map(() => [] as TaskItem[]);
  for (const t of tasks) {
    const stamp = Date.parse(t.due_at || '');
    grouped[
      t.done_at
        ? 4
        : !t.due_at
          ? 3
          : stamp < now
            ? 0
            : calendarDayInTimeZone(stamp, zone) === today
              ? 1
              : 2
    ].push(t);
  }
  const visible = groups.map((g, i) =>
    filter === g || (filter === 'Open' && i < 4) ? grouped[i] : [],
  );
  if (!visible.some((list) => list.length))
    return <EmptyState icon={<ListChecks />} title="No tasks in this view" />;
  return visible.map(
    (rows, i) =>
      rows.length > 0 && (
        <section key={groups[i]} className="task-group">
          <h3>
            {groups[i]} <Badge tone={i === 0 ? 'negative' : 'neutral'}>
              {rows.filter((t) => t.id !== pendingId).length}
            </Badge>
          </h3>
          {rows.map((t) => {
            const modifiable = !disabled && (canModify ? canModify(t) : true);
            const checkboxDisabled = refreshing || !modifiable || (!!t.done_at && !onReopen);
            const confirming = confirmDeleteId === t.id && modifiable;
            return (
              <div className="task-row" key={t.id}>
                <input
                  aria-label={(t.done_at ? 'Reopen ' : 'Complete ') + t.title}
                  type="checkbox"
                  checked={t.id === pendingId ? !t.done_at : !!t.done_at}
                  disabled={checkboxDisabled}
                  onChange={(event) => (t.done_at ? onReopen?.(t) : onComplete(t, event.currentTarget))}
                />
                <div>
                  {t.title}{' '}
                  {t.owner_removed ? (
                    <Badge>Owner removed</Badge>
                  ) : (
                    currentUserId !== undefined &&
                    t.owner_id !== currentUserId &&
                    t.owner_label && <Badge>{t.owner_label}</Badge>
                  )}
                  {t.lead_id && <a href={leadLink(t.project_id, t.lead_id)}>{t.lead_name}</a>}
                </div>
                <div className="crm-line task-row-actions">
                  <small>{t.due_label}</small>
                  {onDelete && modifiable && (
                    confirming ? (
                      <>
                        <TipButton
                          tip="Delete this task from the list."
                          type="button"
                          className="text-button danger"
                          disabled={refreshing}
                          aria-label={'Confirm delete ' + t.title}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onDelete(t);
                          }}
                        >
                          Confirm
                        </TipButton>
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <ActionWithTip id="tasks.delete">
                        <button
                          type="button"
                          className="text-button danger"
                          disabled={refreshing}
                          aria-label={'Delete ' + t.title}
                          onClick={() => setConfirmDeleteId(t.id)}
                        >
                          <Trash2 size={13} aria-hidden="true" /> Delete
                        </button>
                      </ActionWithTip>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ),
  );
}
type Props = {
  focusQuery?: string;
  project: Project;
  readOnly: boolean;
  owner?: number;
  isManager?: boolean;
  currentUserId?: number;
  refresh: number;
};
export function MyTasks({
  focusQuery = '',
  project,
  readOnly,
  owner,
  isManager = false,
  currentUserId,
  refresh,
  docked = false,
}: Props & { docked?: boolean }) {
  const [error, setError] = useState(''),
    [retry, setRetry] = useState(0),
    [filter, setFilter] = useState('Open'),
    [ownerFilter, setOwnerFilter] = useState(''),
    [members, setMembers] = useState<TaskOwnerOption[]>([]),
    [busy, setBusy] = useState(false),
    [adding, setAdding] = useState(false);
  const version = useTaskVersion();
  const canManageTeam = isManager && !readOnly && !owner;

  useEffect(() => {
    setOwnerFilter('');
  }, [project.id]);

  useEffect(() => {
    if (!canManageTeam) {
      setMembers([]);
      return;
    }
    let live = true;
    api<Account[]>('/users')
      .then((list) => {
        if (live) setMembers(activeProjectTaskOwners(list, project.id));
      })
      .catch(() => {
        if (live) setMembers([]);
      });
    return () => {
      live = false;
    };
  }, [canManageTeam, project.id]);

  const effectiveOwner = owner ? String(owner) : ownerFilter;
  const url =
    '/projects/' +
    project.id +
    '/my-tasks?filter=all' +
    (focusQuery ? '&' + focusQuery : '') +
    (effectiveOwner ? '&owner_id=' + encodeURIComponent(effectiveOwner) : '');
  const scope = projectScope(project, 'tasks');
  const key = scope + `${currentUserId ?? ''}:${owner ?? ''}:${url}`;
  const request = useMemo(
    () => ({ key, version, refresh, retry, busy }),
    [key, version, refresh, retry, busy],
  );
  const [answer, setAnswer] = useState<{ request: typeof request; data?: TaskListResponse; error?: string }>();
  const [pending, setPending] = useState<TaskItem>();
  const controller = useRef<AbortController | null>(null);
  const data = answer?.request.key === key ? answer.data : lastSeen<TaskListResponse>(key);
  const loadError = answer?.request === request ? answer.error : undefined;
  const loading = answer?.request !== request && !busy;
  const open = (data?.counts.open ?? 0) + (pending ? (pending.done_at ? 1 : -1) : 0);

  useEffect(() => {
    if (busy) return;
    const current = new AbortController();
    controller.current = current;
    api<TaskListResponse>(url, { signal: current.signal })
      .then((result) => {
        if (current.signal.aborted) return;
        rememberSeen(key, result);
        setAnswer({ request, data: result });
      })
      .catch((e) => {
        if (current.signal.aborted) return;
        const discard = discardSeenOnError(scope, e);
        setAnswer((prev) => ({
          request,
          error: e.message,
          data: discard ? undefined : prev?.request.key === key ? prev.data : lastSeen<TaskListResponse>(key),
        }));
      });
    return () => current.abort();
  }, [request, url, key, scope, busy]);

  async function toggleTask(task: TaskItem, checkbox?: HTMLInputElement) {
    if (!data || busy || loading || loadError || locked || controller.current?.signal.aborted) return;
    controller.current?.abort();
    setBusy(true);
    setPending(task);
    setError('');
    try {
      if (task.done_at) await reopenTask(task);
      else await completeTask(task, checkbox);
      // Keep the checkbox mounted until completion is acknowledged. Then regroup
      // immediately, even if the following list refresh is slow or fails.
      const done_at = task.done_at ? null : new Date().toISOString();
      setAnswer({
        request,
        data: {
          ...data,
          counts: { ...data.counts, open: data.counts.open + (done_at ? -1 : 1) },
          tasks: data.tasks.map((row) => row.id === task.id ? { ...row, done_at } : row),
        },
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  }
  const locked = readOnly || !!project.archived_at;
  const actions = (
    <div className="crm-line">
      {!docked && canManageTeam && !focusQuery && (
        <select
          aria-label="Filter by teammate"
          disabled={busy}
          value={ownerFilter}
          onChange={(e) => setOwnerFilter(e.target.value)}
        >
          <option value="">My tasks</option>
          {members.map((m) => (
            <option key={m.id} value={String(m.id)}>
              {m.name}
            </option>
          ))}
          <option value="removed">Owner removed</option>
        </select>
      )}
      {!docked && (
        <select aria-label="Task filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
          {['Open', ...groups].map((g) => (
            <option key={g}>{g}</option>
          ))}
        </select>
      )}
      {!locked && (
        <ActionWithTip id="tasks.add">
          <button className={docked || adding ? "button secondary small" : "button primary"} onClick={() => setAdding(!adding)}>
            {adding ? 'Cancel' : 'Add a task'}
          </button>
        </ActionWithTip>
      )}
    </div>
  );
  const selectedNumericOwner =
    ownerFilter && ownerFilter !== 'removed' ? Number(ownerFilter) : undefined;
  return (
    <div className="crm-panel">
      {docked ? (
        <div className="crm-line">
          <ActionWithTip id="tasks.open_full">
            <a className="text-button" href={'#projects/' + project.id + '/tasks'}>
              Open My tasks
            </a>
          </ActionWithTip>
          {actions}
        </div>
      ) : (
        <PageHeader
          object={project.name}
          title="My tasks"
          icon={<ListChecks />}
          actions={actions}
          meta={data && !loadError ? open + ' open · ' + data.tz : undefined}
          helpId="tasks"
          helpRole={isManager ? 'admin' : undefined}
        />
      )}
      {adding && !locked && (
        <TaskForm
          projectId={project.id}
          owners={canManageTeam ? members : undefined}
          currentUserId={currentUserId}
          defaultOwnerId={selectedNumericOwner}
          onSaved={() => {
            setAdding(false);
            setFilter('Open');
          }}
        />
      )}
      {error && <Alert>{error}</Alert>}
      {loadError && (
        <ListLoadError
          what="tasks"
          error={loadError}
          onRetry={() => {
            setRetry((n) => n + 1);
          }}
        />
      )}
      <RefreshLine active={loading && !!data} />
      {data && !(loadError && data.tasks.length === 0) ? (
        <TaskGroups
          tasks={data.tasks}
          tz={data.tz}
          disabled={locked}
          refreshing={loading || busy || !!loadError}
          pendingId={pending?.id}
          currentUserId={currentUserId}
          canModify={(t) =>
            isManager || currentUserId === undefined || t.owner_id === currentUserId
          }
          filter={filter}
          onComplete={toggleTask}
          onReopen={toggleTask}
          onDelete={async (t) => {
            setBusy(true);
            setError('');
            try {
              await deleteTask(t);
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : (
        !loadError && <Skeleton text="Loading…" />
      )}
    </div>
  );
}
/** My tasks in the top bar: a count of what is due, and the list below it. */
export function TaskDock(props: Props) {
  const { project, owner, refresh } = props;
  const [open, set] = useState(false);
  const [due, setDue] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const version = useTaskVersion();
  useEffect(() => {
    let live = true;
    let latest = 0;
    let controller: AbortController | null = null;
    // The same day as Start my day: the one on this computer.
    const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const load = () => {
      if (document.hidden || controller) return;
      const current = new AbortController();
      controller = current;
      const request = ++latest;
      api<{ due: number }>(`/projects/${project.id}/my-tasks?count=due&tz=${tz}`, { signal: current.signal })
        .then((data) => {
          if (live && request === latest) setDue(data.due);
        })
        .catch(() => {
          // The list itself reports a load problem; the button only loses its count.
          if (live && !current.signal.aborted && request === latest) setDue(0);
        })
        .finally(() => {
          if (controller === current) controller = null;
        });
    };
    load();
    // Tasks become due as time passes, so a page left open must ask again.
    const timer = window.setInterval(load, 15 * 60_000);
    document.addEventListener('visibilitychange', load);
    return () => {
      live = false;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [project.id, owner, version, refresh, open]);
  useEffect(() => {
    if (!open) return;
    const close = () => set(false);
    // A click elsewhere keeps the list open: it may hold a half-written task.
    // Before other Escape handlers, so only this list closes and Ask IMT stays open.
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector(':modal')) return;
      // Escape used in another menu or panel must not discard a task being written here.
      if (!root.current?.contains(document.activeElement)) return;
      e.preventDefault();
      close();
      root.current?.querySelector('button')?.focus();
    };
    window.addEventListener('hashchange', close);
    document.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('hashchange', close);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open]);
  return (
    <div className="task-dock-wrap" ref={root}>
      <TipButton
        tip="Open your personal task list."
        type="button"
        className="icon-button notification-bell"
        aria-label={due ? `My tasks, ${due} due` : 'My tasks'}
        aria-expanded={open}
        data-readonly-allow="1"
        onClick={() => set(!open)}
      >
        <ListChecks size={19} aria-hidden="true" />
        {due > 0 && (
          <span className="notification-count is-tasks" aria-hidden="true">
            {due > 99 ? '99+' : due}
          </span>
        )}
      </TipButton>
      {open && (
        <aside className="task-dock" aria-label="My tasks">
          <div className="crm-line">
            <strong>My tasks</strong>
            <TipButton
              tip="Close this list."
              type="button"
              data-readonly-allow="1"
              aria-label="Close My tasks"
              onClick={() => set(false)}
            >
              <X size={16} aria-hidden="true" />
            </TipButton>
          </div>
          <MyTasks {...props} docked />
        </aside>
      )}
    </div>
  );
}
