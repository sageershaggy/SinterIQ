import { recipientZone } from '../shared/send-later';
import { useEffect, useId, useState } from 'react';
import {
  CalendarClock,
  Flame,
  Mail,
  Phone,
  PhoneCall,
  Search,
  SkipForward,
  UserPlus,
} from 'lucide-react';
import type { CallOutcome, Project, User } from '../shared/types';
import type { CallQueue, CallQueueRow, CallStage, WarmEmailLead } from '../shared/calls';
import type { SequenceTask } from '../shared/contact-rhythm';
import { api, date, json } from './api';
import { leadLink } from './navigation';
import { ContactLockedInfo, GATE_MESSAGE, GateLock, NOT_A_FIT_GATE_MESSAGE } from './GateLock';
import {
  ActionWithTip,
  Alert,
  DataTable,
  Empty,
  ListLoadError,
  Modal,
  PageHeader,
  NextStep,
  StepList,
  StepItem,
  Spinner,
  TipButton,
} from './ui';
import { CallStatusBadge, CallStatusForm, formatDay, today } from './CallStatus';
import { useViewAs } from './ViewAs';
import { BriefButton } from './assistant/CompanyBrief';
import { CallInviteButton } from './CallInviteButton';
import './Calls.css';
import './WorkspaceLists.css';

type Focus = 'ALL' | CallStage | 'DUE';
const focusLabels: Record<Focus, string> = {
  ALL: 'Assigned for calling',
  NO_CALL_YET: 'Not called yet',
  DUE: 'Due today or overdue',
  PENDING: 'No answer yet',
  FOLLOW_UP_REQUIRED: 'Follow-up required',
  COMPLETED: 'Completed',
};
const focusHints: Record<Focus, string> = {
  ALL: 'Every company currently assigned in this call queue.',
  NO_CALL_YET: 'Assigned companies that have not been called yet.',
  DUE: 'Callbacks due today or past their follow-up date.',
  PENDING: 'Companies called before with no answer yet.',
  FOLLOW_UP_REQUIRED: 'Companies waiting for a follow-up call.',
  COMPLETED: 'Companies whose calling outcome is finished.',
};
/** The order the tiles and the Status filter both offer; the tiles and the filter are one choice. */
const focusOrder = [
  'ALL',
  'NO_CALL_YET',
  'DUE',
  'PENDING',
  'FOLLOW_UP_REQUIRED',
  'COMPLETED',
] as const satisfies readonly Focus[];

function LocalCallTime({ zone }: { zone: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (zone === 'UTC') return;
    const timer = window.setTimeout(() => setNow(Date.now()), 60000 - (Date.now() % 60000));
    return () => window.clearTimeout(timer);
  }, [zone, now]);
  if (zone === 'UTC') return <>Unknown</>;
  return (
    <time dateTime={new Date(now).toISOString()}>
      {new Intl.DateTimeFormat('en', {
        timeZone: zone,
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }).format(now)}
    </time>
  );
}

interface CallTarget {
  lead_id: number;
  name: string;
  contact_name: string;
  contact_phone: string;
  call_status: CallOutcome | null;
}

/**
 * Every lead assigned for calling in a project (Suggestions 2, lines 26–27). Assigning a lead is
 * what puts it here. Researchers start from their own calls, administrators from the whole
 * team; either can look at anyone's. A status saved here is a new entry in the lead's call
 * history and never changes the qualification.
 */
export default function Calls({
  focusQuery = '',
  project,
  refresh: pageRefresh,
  user,
  notify,
}: {
  focusQuery?: string;
  project: Project;
  refresh: number;
  user: User;
  notify: (text: string) => void;
}) {
  const datesId = useId();
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const meValue = viewAs ? String(viewAs.id) : 'me';
  const [assignee, setAssignee] = useState(
    user.role === 'admin' || user.role === 'sales' ? 'all' : meValue,
  );
  const [queue, setQueue] = useState<CallQueue | null>(null),
    [loadedQueueScope, setLoadedQueueScope] = useState<string | null>(null),
    [loadedPeopleProject, setLoadedPeopleProject] = useState<number | null>(null),
    [rawDueTasks, setDueTasks] = useState<SequenceTask[]>([]),
    [loadedTasksScope, setLoadedTasksScope] = useState(''),
    [skippingId, setSkippingId] = useState<number | null>(null),
    [rawWarmLeads, setWarmLeads] = useState<WarmEmailLead[]>([]),
    [loadedWarmScope, setLoadedWarmScope] = useState(''),
    [assigningId, setAssigningId] = useState<number | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [loadError, setLoadError] = useState(''),
    [refresh, setRefresh] = useState(0);
  const [focus, setFocus] = useState<Focus>('ALL'),
    [search, setSearch] = useState(''),
    // The last call's own date, as two date inputs. Either end may stand alone, and a range
    // entered back to front is read the way round it was meant.
    [calledFrom, setCalledFrom] = useState(''),
    [calledTo, setCalledTo] = useState(''),
    [updating, setUpdating] = useState<CallTarget | null>(null);
  const queueScope = `${project.id}:${assignee}:${focusQuery}`;
  const shownQueue =
    loadedQueueScope !== null && loadedQueueScope !== queueScope ? null : queue;
  const taskAssignee = user.role === 'researcher' ? meValue : assignee;
  const tasksScope = `${project.id}:${taskAssignee}`;
  const dueTasks = user.role !== 'sales' && loadedTasksScope === tasksScope ? rawDueTasks : [];
  const warmScope = `${project.id}`;
  const warmLeads = user.role !== 'sales' && loadedWarmScope === warmScope ? rawWarmLeads : [];
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    api<CallQueue>(
      '/projects/' +
        project.id +
        '/calls?assignee=' +
        encodeURIComponent(assignee) +
        (focusQuery ? '&' + focusQuery : ''),
    )
      .then((data) => {
        if (!cancelled) {
          setQueue(data);
          setLoadedQueueScope(queueScope);
          setLoadedPeopleProject(project.id);
          setLoadError('');
        }
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, assignee, refresh, pageRefresh, focusQuery, queueScope]);

  useEffect(() => {
    if (user.role === 'sales') {
      setDueTasks([]);
      setLoadedTasksScope('');
      return;
    }
    let cancelled = false;
    api<{ items: SequenceTask[] }>(
      '/projects/' +
        project.id +
        '/tasks?assignee=' +
        encodeURIComponent(taskAssignee) +
        '&status=open',
    )
      .then((data) => {
        if (!cancelled) {
          setDueTasks(data.items || []);
          setLoadedTasksScope(tasksScope);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id, assignee, refresh, pageRefresh, user.role, meValue, taskAssignee, tasksScope]);

  async function skipTask(task: SequenceTask) {
    setSkippingId(task.id);
    setError('');
    try {
      await api('/projects/' + project.id + '/tasks/' + task.id + '/skip', { method: 'POST' });
      setDueTasks((current) => current.filter((item) => item.id !== task.id));
      notify('Skipped ' + task.step_label + ' for ' + task.company + '.');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSkippingId(null);
    }
  }

  useEffect(() => {
    if (user.role === 'sales') {
      setWarmLeads([]);
      setLoadedWarmScope('');
      return;
    }
    let cancelled = false;
    api<{ leads: WarmEmailLead[] }>('/projects/' + project.id + '/calls/warm-leads')
      .then((data) => {
        if (!cancelled) {
          setWarmLeads(data.leads || []);
          setLoadedWarmScope(warmScope);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project.id, refresh, pageRefresh, user.role, warmScope]);

  async function assignWarmLead(lead: WarmEmailLead) {
    setAssigningId(lead.lead_id);
    setError('');
    try {
      await api('/projects/' + project.id + '/leads/' + lead.lead_id + '/assignment', {
        method: 'PUT',
        body: json({ account_id: user.id }),
      });
      setWarmLeads((current) => current.filter((item) => item.lead_id !== lead.lead_id));
      notify(lead.name + ' assigned to you for calling.');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAssigningId(null);
    }
  }

  const day = today();
  const rows = shownQueue?.rows || [];
  const isDue = (row: CallQueueRow) =>
    Boolean(
      (row.next_action_at && row.next_action_at <= day) ||
      (row.open_call && today(new Date(row.open_call.scheduled_at)) <= day),
    );
  const matches = (row: CallQueueRow, value: Focus) =>
    value === 'ALL' || (value === 'DUE' ? isDue(row) : row.call_stage === value);
  const needle = search.trim().toLowerCase();
  const [from, to] =
    calledFrom && calledTo && calledFrom > calledTo
      ? [calledTo, calledFrom]
      : [calledFrom, calledTo];
  /**
   * Within the range by the date of the lead's last call. A lead nobody has called has no such
   * date, so asking for a range excludes it: the question is which calls happened when, and a
   * call that has not happened has no answer.
   */
  const called = (row: CallQueueRow) => {
    if (!from && !to) return true;
    const day = (row.last_call_at || '').slice(0, 10);
    if (!day) return false;
    return (!from || day >= from) && (!to || day <= to);
  };
  const visible = rows.filter(
    (row) =>
      matches(row, focus) &&
      called(row) &&
      (!needle ||
        [row.name, row.contact_name, row.contact_email, row.contact_phone, row.city, row.country]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  );
  const first = visible.find(isDue);
  const zone = recipientZone(first?.country || '');
  const mine = assignee === meValue || assignee === String(user.id);
  return (
    <div className="calls-page">
      <PageHeader
        icon={<PhoneCall size={20} />}
        object={project.name}
        title="Calls"
        helpId="calls"
        helpRole={user.role}
        meta={
          shownQueue
            ? rows.filter(isDue).length +
              ' due today or overdue, ' +
              rows.filter((row) => row.call_stage === 'NO_CALL_YET').length +
              ' not called yet · ' +
              visible.length +
              ' shown'
            : undefined
        }
        actions={
          <label className="calls-person">
            Assigned to
            <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value={meValue}>Me</option>
              <option value="all">Everyone</option>
              {((loadedPeopleProject === project.id ? queue?.people : undefined) || [])
                .filter((person) => person.id !== user.id)
                .map((person) => (
                  <option key={person.id} value={String(person.id)}>
                    {person.name}
                  </option>
                ))}
            </select>
          </label>
        }
      />
      {shownQueue && (
        <NextStep
          label="Call now"
          title={first?.name ?? 'No calls due in this view'}
          reason={
            first
              ? [
                  first.next_action,
                  first.open_call && date(first.open_call.scheduled_at),
                  !first.locked && first.last_call_notes,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : 'Check the list below for upcoming calls and follow-ups.'
          }
          actions={
            first &&
            (first.locked ? (
              <GateLock
                compact
                message={first.stage === 'NOT_A_FIT' ? NOT_A_FIT_GATE_MESSAGE : GATE_MESSAGE}
                href={leadLink(project.id, first.lead_id, 'qualification', false, 'reasoning')}
              />
            ) : (
              <ActionWithTip id="calls.start">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => setUpdating(first)}
                >
                  Start the call
                </button>
              </ActionWithTip>
            ))
          }
        >
          {first && (
            <StepList>
              <StepItem state="current">
                Phone <span>{first.contact_phone || (first.locked ? 'Locked' : 'Not found')}</span>
              </StepItem>
              <StepItem>
                Time there{' '}
                <span>
                  <LocalCallTime zone={zone} />
                </span>
              </StepItem>
              <StepItem>
                Last call <span>{first.last_call_at ? date(first.last_call_at) : 'Never'}</span>
              </StepItem>
            </StepList>
          )}
        </NextStep>
      )}
      <div className="calls-summary" role="group" aria-label="Show calls">
        {focusOrder.map((value) => (
          <TipButton
            key={value}
            type="button"
            tip={focusHints[value]}
            className={
              'calls-summary-item' +
              (focus === value ? ' is-active' : '') +
              (value === 'DUE' ? ' is-due' : '')
            }
            aria-pressed={focus === value}
            onClick={() => setFocus(value)}
          >
            <strong data-zero={!shownQueue || !rows.some((row) => matches(row, value))}>
              {shownQueue ? rows.filter((row) => matches(row, value)).length : '–'}
            </strong>
            <span>{focusLabels[value]}</span>
          </TipButton>
        ))}
      </div>
      <section className="calls-panel">
        <div className="calls-toolbar">
          <label className="search-input calls-search">
            <Search size={15} />
            <span className="visually-hidden">Search calls</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search company, contact, phone or place"
            />
          </label>
          <label className="calls-person">
            Status
            <select value={focus} onChange={(e) => setFocus(e.target.value as Focus)}>
              {focusOrder.map((value) => (
                <option key={value} value={value}>
                  {focusLabels[value]}
                </option>
              ))}
            </select>
          </label>
          <div className="calls-dates">
            <span id={datesId}>Call date</span>
            <input
              type="date"
              aria-labelledby={datesId}
              aria-label="Called from"
              value={calledFrom}
              max={calledTo || undefined}
              onChange={(e) => setCalledFrom(e.target.value)}
            />
            <span aria-hidden="true">to</span>
            <input
              type="date"
              aria-label="Called up to"
              value={calledTo}
              min={calledFrom || undefined}
              onChange={(e) => setCalledTo(e.target.value)}
            />
            {(calledFrom || calledTo) && (
              <TipButton
                tip="Clear both call date filters."
                type="button"
                className="text-button"
                onClick={() => {
                  setCalledFrom('');
                  setCalledTo('');
                }}
              >
                Clear
              </TipButton>
            )}
          </div>
        </div>
        {error && <Alert>{error}</Alert>}
        {loadError && (
          <ListLoadError
            what="calls"
            error={loadError}
            onRetry={() => {
              setLoadError('');
              setRefresh((n) => n + 1);
            }}
          />
        )}
        {loading && !shownQueue ? (
          <div className="table-loading">
            <Spinner text="Loading calls…" />
          </div>
        ) : loadError && !rows.length ? null : !rows.length ? (
          <Empty
            icon={<PhoneCall size={26} />}
            title={mine ? 'No calls assigned to you' : 'No calls assigned'}
          >
            A lead appears here as soon as it is assigned for calling. Assign qualified leads from
            Lead research.
          </Empty>
        ) : !visible.length ? (
          <p className="calls-none">
            No calls match.{' '}
            <TipButton
              tip="Clear the search and focus filter."
              className="text-button"
              onClick={() => {
                setFocus('ALL');
                setSearch('');
              }}
            >
              Show all
            </TipButton>
          </p>
        ) : (
          <DataTable
            label="Calls"
            className="workspace-list calls-table"
            head={
              <>
                <th>Company & contact</th>
                <th>Phone & email</th>
                <th>Location</th>
                <th>Assigned to</th>
                <th>Call status</th>
                <th>Next action</th>
                <th>Last call</th>
              </>
            }
          >
            {visible.map((row) => (
              <tr key={row.lead_id}>
                <td data-label="Company" className="calls-company-cell">
                  <a
                    className="calls-company"
                    href={leadLink(project.id, row.lead_id, 'outreach', false, 'calls')}
                  >
                    {row.name}
                  </a>
                  <span className="table-subtext">
                    {row.contact_name || 'No contact name'}
                    {row.contact_role ? ' · ' + row.contact_role : ''}
                  </span>
                </td>
                <td data-label="Phone & email">
                  {row.locked ? (
                    <ContactLockedInfo
                      phone={row.contact_phone}
                      email={row.contact_email}
                      hasEmail={row.has_contact_email}
                      hasPhone={row.has_contact_phone}
                    />
                  ) : (
                    <span className="calls-channels">
                      {row.contact_phone ? (
                        <a
                          className="calls-channel"
                          href={'tel:' + row.contact_phone.replace(/[^+\d]/g, '')}
                        >
                          <Phone size={13} />
                          {row.contact_phone}
                        </a>
                      ) : (
                        <span className="calls-missing">No phone</span>
                      )}
                      {row.contact_email ? (
                        <a className="calls-channel" href={'mailto:' + row.contact_email}>
                          <Mail size={13} />
                          {row.contact_email}
                        </a>
                      ) : (
                        <span className="calls-missing">No email</span>
                      )}
                    </span>
                  )}
                </td>
                <td data-label="Location">
                  {[row.city, row.country].filter(Boolean).join(', ') || (
                    <span className="calls-missing">Unknown</span>
                  )}
                </td>
                <td data-label="Assigned to">{row.assigned_to_name || 'Not assigned'}</td>
                <td data-label="Call status">
                  <span className="calls-status">
                    <CallStatusBadge outcome={row.call_status} />
                    {row.locked ? (
                      <GateLock
                        compact
                        message={row.stage === 'NOT_A_FIT' ? NOT_A_FIT_GATE_MESSAGE : GATE_MESSAGE}
                        href={leadLink(
                          project.id,
                          row.lead_id,
                          'qualification',
                          false,
                          'reasoning',
                        )}
                      />
                    ) : (
                      <ActionWithTip id="calls.log_status">
                        <button
                          type="button"
                          className="button secondary small"
                          disabled={readOnly}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() => setUpdating(row)}
                          aria-label={'Update call status for ' + row.name}
                        >
                          Update status
                        </button>
                      </ActionWithTip>
                    )}
                  </span>
                </td>
                <td data-label="Next action">
                  <span className="calls-next">{row.next_action}</span>
                  {row.stage === 'CALL_BOOKED' && <BriefButton id={row.lead_id} booked />}
                  <CallInviteButton
                    projectId={project.id}
                    callId={row.open_call?.id}
                    user={user}
                    callerId={row.open_call?.caller_id}
                    leadOwnerId={row.assigned_to}
                    salesOwnerId={row.sales_owner_id}
                    readOnly={readOnly}
                    archived={Boolean(project.archived_at)}
                  />
                  {row.next_action_at && (
                    <span
                      className={
                        'calls-when' +
                        (row.next_action_at < day
                          ? ' is-overdue'
                          : row.next_action_at === day
                            ? ' is-today'
                            : '')
                      }
                    >
                      <CalendarClock size={12} />
                      {row.next_action_at < day
                        ? 'Overdue · '
                        : row.next_action_at === day
                          ? 'Today · '
                          : ''}
                      {formatDay(row.next_action_at)}
                    </span>
                  )}
                </td>
                <td data-label="Last call">
                  {row.last_call_at ? (
                    <>
                      {date(row.last_call_at)}
                      <span className="table-subtext">
                        {row.last_call_by} · {row.call_count}{' '}
                        {row.call_count === 1 ? 'call' : 'calls'}
                      </span>
                    </>
                  ) : (
                    <span className="calls-missing">Never</span>
                  )}
                </td>
              </tr>
            ))}
          </DataTable>
        )}
        {shownQueue?.truncated && (
          <p className="fine-print calls-footnote">
            Showing the first 500 assigned leads. Narrow the list by person to see the rest.
          </p>
        )}
      </section>
      <p className="muted">
        Call status updates go into the company’s call history and leave qualification unchanged.
      </p>
      {dueTasks.length > 0 && (
        <section className="calls-due-strip" aria-labelledby="calls-due-heading">
          <div className="calls-due-head">
            <div className="calls-due-title">
              <PhoneCall size={17} aria-hidden="true" />
              <div>
                <h2 id="calls-due-heading">
                  Calls due
                  <span className="warm-leads-count">{dueTasks.length}</span>
                </h2>
                <p>Call steps due from your contact sequences. Logging the call closes the task.</p>
              </div>
            </div>
          </div>
          <ul className="calls-due-list">
            {dueTasks.map((task) => {
              const queueRow = rows.find((item) => item.lead_id === task.lead_id);
              return (
                <li className="calls-due-card" key={task.id}>
                  <div className="calls-due-main">
                    <div className="calls-due-top">
                      <a
                        className="calls-company"
                        href={leadLink(project.id, task.lead_id, 'outreach', false, 'calls')}
                      >
                        {task.company}
                      </a>
                      <span className="calls-due-step">{task.step_label}</span>
                      {task.title && <span className="calls-due-task-title">{task.title}</span>}
                    </div>
                    {(task.call_script || task.note) && (
                      <div className="calls-due-scripts">
                        {task.note && (
                          <p className="calls-due-note">
                            <strong>Hint:</strong> {task.note}
                          </p>
                        )}
                        {task.call_script && (
                          <p className="calls-due-script">
                            <strong>Call opener:</strong> {task.call_script}
                          </p>
                        )}
                      </div>
                    )}
                    <div className="warm-lead-meta">
                      {task.contact_name && <span>{task.contact_name}</span>}
                      {task.contact_locked ? (
                        <ContactLockedInfo hasEmail={false} hasPhone={task.has_contact_phone} />
                      ) : task.contact_phone ? (
                        <a
                          className="calls-channel"
                          href={'tel:' + task.contact_phone.replace(/[^+\d]/g, '')}
                        >
                          <Phone size={12} />
                          {task.contact_phone}
                        </a>
                      ) : (
                        <span className="calls-missing">No phone yet</span>
                      )}
                      {user.role === 'admin' && task.assignee_name && (
                        <span>{task.assignee_name}</span>
                      )}
                    </div>
                  </div>
                  <div className="calls-due-actions">
                    {task.contact_locked ? (
                      <GateLock
                        compact
                        message={task.stage === 'NOT_A_FIT' ? NOT_A_FIT_GATE_MESSAGE : GATE_MESSAGE}
                        href={leadLink(
                          project.id,
                          task.lead_id,
                          'qualification',
                          false,
                          'reasoning',
                        )}
                      />
                    ) : (
                      <ActionWithTip id="calls.log_status">
                        <button
                          type="button"
                          className="button primary small"
                          disabled={readOnly}
                          title={readOnly ? readOnlyTip : undefined}
                          onClick={() =>
                            setUpdating({
                              lead_id: task.lead_id,
                              name: task.company,
                              contact_name: task.contact_name,
                              contact_phone: task.contact_phone,
                              call_status: queueRow?.call_status ?? null,
                            })
                          }
                        >
                          <Phone size={13} />
                          Log the call
                        </button>
                      </ActionWithTip>
                    )}
                    <ActionWithTip id="calls.skip_task">
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={readOnly || skippingId === task.id}
                        title={readOnly ? readOnlyTip : undefined}
                        onClick={() => void skipTask(task)}
                      >
                        {skippingId === task.id ? (
                          <Spinner text="Skipping…" />
                        ) : (
                          <>
                            <SkipForward size={13} />
                            Skip
                          </>
                        )}
                      </button>
                    </ActionWithTip>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {warmLeads.length > 0 && (
        <section className="warm-leads-strip" aria-labelledby="warm-email-leads-heading">
          <div className="warm-leads-head">
            <div className="warm-leads-title">
              <Flame size={17} aria-hidden="true" />
              <div>
                <h2 id="warm-email-leads-heading">
                  Warm email leads to call
                  <span className="warm-leads-count">{warmLeads.length}</span>
                </h2>
                <p>
                  Unassigned prospects who clicked a link, opened your emails repeatedly or completed
                  a sequence without replying yet.
                </p>
              </div>
            </div>
          </div>
          <ul className="warm-leads-list">
            {warmLeads.map((lead) => {
              const phone = lead.contact_phone || lead.researched_phone;
              const isResearchedPhone = !lead.contact_phone && Boolean(lead.researched_phone);
              const location = [lead.city, lead.country].filter(Boolean).join(', ');
              return (
                <li className="warm-lead-card" key={lead.lead_id}>
                  <div className="warm-lead-main">
                    <div className="warm-lead-top">
                      <a
                        className="calls-company"
                        href={leadLink(project.id, lead.lead_id, 'outreach', false, 'calls')}
                      >
                        {lead.name}
                      </a>
                      {lead.score !== null && (
                        <span className="warm-lead-score">Fit {lead.score}</span>
                      )}
                    </div>
                    <div className="warm-lead-meta">
                      <span className={'warm-lead-badge' + (lead.click_count > 0 || lead.open_count >= 2 ? ' is-hot' : '')}>
                        {lead.reason}
                      </span>
                      {location && <span>{location}</span>}
                      {lead.contact_name && <span>{lead.contact_name}</span>}
                      {lead.locked ? (
                        <span className="calls-missing">
                          {phone || 'Email and phone open when the company is qualified'}
                        </span>
                      ) : phone ? (
                        <a className="calls-channel" href={'tel:' + phone.replace(/[^+\d]/g, '')}>
                          <Phone size={12} />
                          {phone}
                          {isResearchedPhone ? ' (researched)' : ''}
                        </a>
                      ) : (
                        <span className="calls-missing">No phone yet</span>
                      )}
                    </div>
                  </div>
                  <ActionWithTip id="companies.take_ownership">
                    <button
                      type="button"
                      className="button secondary warm-lead-assign"
                      disabled={readOnly || assigningId === lead.lead_id}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void assignWarmLead(lead)}
                    >
                      {assigningId === lead.lead_id ? (
                        <Spinner text="Assigning…" />
                      ) : (
                        <>
                          <UserPlus size={14} />
                          Assign to me
                        </>
                      )}
                    </button>
                  </ActionWithTip>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {!readOnly && updating && (
        <Modal title="Update call status" onClose={() => setUpdating(null)}>
          <div className="calls-update">
            <div className="calls-update-lead">
              <strong>{updating.name}</strong>
              <span>
                {[updating.contact_name, updating.contact_phone].filter(Boolean).join(' · ') ||
                  'No contact details on record'}
              </span>
              <span>
                Now: <CallStatusBadge outcome={updating.call_status} />
              </span>
            </div>
            <CallStatusForm
              projectId={project.id}
              leadId={updating.lead_id}
              initial={updating.call_status}
              openCheckHref={leadLink(
                project.id,
                updating.lead_id,
                'qualification',
                false,
                'reasoning',
              )}
              autoFocus
              onCancel={() => setUpdating(null)}
              onSaved={(row) => {
                setQueue(
                  (current) =>
                    current && {
                      ...current,
                      rows: current.rows.map((item) => (item.lead_id === row.lead_id ? row : item)),
                    },
                );
                setUpdating(null);
                notify('Call status saved to the call history of ' + updating.name + '.');
                // Re-read in the background so the order reflects the new next action.
                setRefresh((n) => n + 1);
              }}
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
