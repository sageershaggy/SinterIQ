import { TipButton } from './ui/InfoTip';
import { useEffect, useState } from 'react';
import { ListChecks, Flag, MessageSquare, Mail, Phone, Briefcase } from 'lucide-react';
import type { Lead, User } from '../shared/types';
import type { TaskItem } from '../shared/tasks';
import type { IncomingMessage } from '../shared/mailbox';
import { stageActorLabel, stageLabel } from '../shared/stages';
import { callOutcomeLabels } from '../shared/calls';
import { api, json, label } from './api';
import {
  ActionWithTip,
  ActivityTimeline,
  Tabs,
  Alert,
  RelatedList,
  Modal,
  DataTable,
  ListLoadError,
  Spinner,
} from './ui';
import { completeTask, TaskForm, useTaskVersion } from './MyTasks';
import { useViewAs } from './viewAsContext';

export function useRecordActivity(base: string, refresh: number, locked: boolean) {
  const [rawTasks, setTasks] = useState<TaskItem[]>([]),
    [tasksBase, setTasksBase] = useState(''),
    [rawIncoming, setIncoming] = useState<IncomingMessage[]>([]),
    [incomingBase, setIncomingBase] = useState(''),
    [tasksError, setTasksError] = useState(''),
    [incomingError, setIncomingError] = useState(''),
    [retryKey, setRetryKey] = useState(0);
  const version = useTaskVersion();
  useEffect(() => {
    let live = true;
    setTasksError('');
    api<TaskItem[]>(base + '/tasks')
      .then((t) => {
        if (live) {
          setTasks(t);
          setTasksBase(base);
          setTasksError('');
        }
      })
      .catch((e) => {
        if (live) setTasksError(e.message);
      });
    return () => {
      live = false;
    };
  }, [base, refresh, version, retryKey]);
  useEffect(() => {
    let live = true;
    setIncomingError('');
    if (!locked)
      api<IncomingMessage[]>(base + '/incoming')
        .then((t) => {
          if (live) {
            setIncoming(t);
            setIncomingBase(base);
            setIncomingError('');
          }
        })
        .catch((e) => {
          if (live) setIncomingError(e.message);
        });
    return () => {
      live = false;
    };
  }, [base, refresh, locked, retryKey]);
  const tasksLoaded = tasksBase === base;
  const incomingLoaded = locked || incomingBase === base;
  const tasks = tasksLoaded ? rawTasks : [];
  const incoming = !locked && incomingBase === base ? rawIncoming : [];
  const tasksLoading = !tasksLoaded && !tasksError;
  const loading = tasksLoading || (!incomingLoaded && !incomingError);
  const reload = () => {
    setTasksError('');
    setIncomingError('');
    setRetryKey((n) => n + 1);
  };
  return {
    tasks,
    incoming,
    tasksLoading,
    loading,
    tasksError,
    error: tasksError || incomingError,
    reload,
  };
}

export function RecordTasks({
  tasks,
  user,
  lead,
  locked,
  loading,
  loadError,
  onRetry,
}: {
  tasks: TaskItem[];
  user: User;
  lead: Lead;
  locked: boolean;
  loading?: boolean;
  loadError?: string;
  onRetry?: () => void;
}) {
  const [all, setAll] = useState(false),
    [add, setAdd] = useState(false),
    [error, setError] = useState('');
  const head = (
    <>
      <th>Task</th>
      <th>Assigned to</th>
      <th>Due</th>
      <th>Status</th>
    </>
  );
  const rows = tasks.map((t) => (
    <tr key={t.id}>
      <td>{t.title}</td>
      <td data-label="Assigned to">{t.owner_label}</td>
      <td data-label="Due">{t.due_label}</td>
      <td data-label="Status">
        {t.done_at ? (
          'Done'
        ) : locked || (user.role !== 'admin' && user.id !== t.owner_id) ? (
          'Open'
        ) : (
          <TipButton
            tip="Mark this task as finished."
            className="text-button"
            onClick={() => {
              setError('');
              void completeTask(t).catch((e) => setError(e.message));
            }}
          >
            Complete
          </TipButton>
        )}
      </td>
    </tr>
  ));
  return (
    <>
      {error && !all && <Alert>{error}</Alert>}
      {loadError && tasks.length > 0 && (
        <ListLoadError what="tasks" error={loadError} onRetry={onRetry} />
      )}
      <RelatedList
        title="Tasks"
        head={head}
        rows={rows}
        loading={loading}
        loadError={tasks.length > 0 ? undefined : loadError}
        onRetry={onRetry}
        newTip="tasks.add"
        onNew={locked ? undefined : () => setAdd(true)}
        onAll={() => setAll(true)}
      />
      {all && (
        <Modal title="All tasks" wide onClose={() => setAll(false)}>
          {error && <Alert>{error}</Alert>}
          <DataTable label="All tasks" head={head}>
            {rows}
          </DataTable>
        </Modal>
      )}
      {add && !locked && (
        <Modal title="New task" onClose={() => setAdd(false)}>
          <TaskForm projectId={lead.project_id} leadId={lead.id} onSaved={() => setAdd(false)} />
        </Modal>
      )}
    </>
  );
}

export function RecordActivity({
  lead,
  base,
  tasks,
  incoming,
  loading,
  error,
  locked,
  onEmail,
  onCall,
  onChanged,
  reload,
}: {
  lead: Lead;
  base: string;
  tasks: TaskItem[];
  incoming: IncomingMessage[];
  loading?: boolean;
  error: string;
  locked: boolean;
  onEmail?: () => void;
  onCall: () => void;
  onChanged: () => void;
  reload?: () => void;
}) {
  const { effectiveUser } = useViewAs();
  const showEmailTab = Boolean(onEmail) && effectiveUser.role !== 'sales';
  const [tab, setTab] = useState('task'),
    [body, setBody] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const items = [
    ...tasks.map((t) => ({
      id: 'task' + t.id,
      title: (t.done_at ? 'Completed · ' : '') + t.title,
      actor: t.owner_label,
      time: t.done_at ?? t.due_at ?? t.created_at,
      upcoming: !t.done_at,
      icon: <ListChecks size={15} />,
      body: 'Due · ' + t.due_label,
    })),
    ...(lead.stage_changes ?? []).map((s) => ({
      id: 'stage' + s.id,
      title: 'Moved to ' + stageLabel(s.to_status),
      actor: stageActorLabel(s),
      time: s.created_at,
      icon: <Flag size={15} />,
      body: s.reason || 'From ' + stageLabel(s.from_status),
    })),
    ...(lead.comments ?? []).map((c) => ({
      id: 'note' + c.id,
      title: 'Team note',
      actor: c.author,
      time: c.created_at,
      icon: <MessageSquare size={15} />,
      body: c.body,
    })),
    ...(lead.calls ?? []).map((c) => ({
      id: 'call' + c.id,
      title: 'Call · ' + callOutcomeLabels[c.outcome],
      actor: c.created_by,
      time: c.created_at,
      icon: <Phone size={15} />,
      body: c.notes,
    })),
    ...(lead.emails ?? []).map((e) => ({
      id: 'mail' + e.id,
      title: 'Email · ' + label(e.status),
      actor: e.created_by,
      time: e.created_at,
      icon: <Mail size={15} />,
      body: e.subject,
    })),
    ...incoming.map((i) => ({
      id: 'reply' + i.id,
      title: 'Email received',
      actor: lead.name,
      time: i.received_at,
      icon: <Mail size={15} />,
      body: i.subject,
    })),
    ...(lead.handoff
      ? [
          {
            id: 'handoff',
            title: 'Given to Sales',
            actor: lead.handoff.given_by,
            time: lead.handoff.given_at,
            icon: <Briefcase size={15} />,
            body: lead.handoff.note,
          },
        ]
      : []),
    ...(lead.scheduled_call
      ? [
          {
            id: 'scheduled',
            title: 'Scheduled call',
            actor: lead.scheduled_call.caller_name,
            time: lead.scheduled_call.scheduled_at,
            upcoming: true,
            icon: <Phone size={15} />,
            body: (
              <TipButton tip="Open calls for this company." className="text-button" onClick={onCall}>
                Open calls
              </TipButton>
            ),
          },
        ]
      : []),
  ];
  return (
    <section className="crm-panel record-activity">
      <h2>Activity</h2>
      {!locked && (
        <Tabs
          label="Add activity"
          value={tab}
          onChange={(id) => {
            if (id === 'email') onEmail?.();
            else if (id === 'call') onCall();
            else setTab(id);
          }}
          tabs={[
            {
              id: 'task',
              label: 'Task',
              hint: 'Add a follow-up task linked to this company.',
              content: <TaskForm projectId={lead.project_id} leadId={lead.id} />,
            },
            {
              id: 'note',
              label: 'Note',
              hint: 'Save an internal team note on this company timeline.',
              content: (
                <form
                  className="crm-form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    setMessage('');
                    try {
                      await api(base + '/comments', { method: 'POST', body: json({ body }) });
                      setBody('');
                      onChanged();
                    } catch (e) {
                      setMessage((e as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label>
                    Team note
                    <textarea
                      required
                      rows={3}
                      maxLength={2000}
                      value={body}
                      onChange={(e) => setBody(e.target.value)}
                    />
                  </label>
                  {message && <Alert>{message}</Alert>}
                  <ActionWithTip id="company.comment_save">
                    <button className="button primary" disabled={busy || !body.trim()}>
                      Add note
                    </button>
                  </ActionWithTip>
                </form>
              ),
            },
            ...(showEmailTab
              ? [
                  {
                    id: 'email',
                    label: 'Email',
                    hint: 'Open the email composer for this company.',
                    content: null,
                  },
                ]
              : []),
            {
              id: 'call',
              label: 'Call',
              hint: 'Jump to the call log to record a call.',
              content: null,
            },
          ]}
        />
      )}
      {error && items.length > 0 && <Alert>{error}</Alert>}
      {items.length ? (
        <ActivityTimeline items={items} />
      ) : error ? (
        <ListLoadError what="activity" error={error} onRetry={reload ?? onChanged} />
      ) : loading ? (
        <Spinner text="Loading activity…" />
      ) : (
        <p className="muted">No activity yet</p>
      )}
    </section>
  );
}
