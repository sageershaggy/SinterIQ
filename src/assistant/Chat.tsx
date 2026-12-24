import { TipButton } from '../ui/InfoTip';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FeedbackButtons } from '../AssistantQuality';
import { assistantAccessDenied } from '../../shared/project-ai';
import { api, ApiError, StreamError, streamPost, type StreamEvent } from '../api';
import { BookOpen, FileCheck, GraduationCap, Mail, Phone, Plus } from 'lucide-react';
import { ActionWithTip, Alert, Menu, MenuItem, Spinner } from '../ui';
import { ChoiceCard } from './ChoiceCard';
import type { Choice } from '../../server/assistant/followups';
import { Answer } from './Answer';
import { CapabilityList } from './CapabilityList';
import type { BriefRequest } from './CompanyBrief';
import { ActionCard, type Action } from './ActionCard';
import { ThreadList, type Threads } from './ThreadList';
import { consumeChatLink, keepsConversation, requestKey, type PageContext } from './pageContext';
import { Composer, focusComposer } from './Composer';
import { useConnection, useReportTurn } from './PanelStatus';
import { followUps, StarterRows, starters } from './Starters';
import { editQuestion, UserMessage } from './UserMessage';

type Status = 'loading' | 'locked' | 'off' | 'viewing' | 'failed' | 'ready';
export type AssistantStatusReason =
  | 'not_allowed'
  | 'locked'
  | 'wrong_provider'
  | 'no_key'
  | 'untested_model'
  | 'unavailable'
  | 'off'
  | null;

export function statusFromAssistantResponse(data: {
  ready: boolean;
  reason?: AssistantStatusReason;
}): { state: Status; reason: AssistantStatusReason } {
  if (data.ready) return { state: 'ready', reason: null };
  return {
    state: data.reason === 'off' ? 'off' : 'locked',
    reason: data.reason ?? null,
  };
}
interface Message {
  id?: number;
  skill?: string;
  author: 'person' | 'assistant';
  content: string;
  links: { label: string; href: string }[];
  action?: Action | null;
  question?: Choice;
  // Live events stay in this open conversation only.
  steps?: LiveStep[];
  stepRequest?: Pick<NonNullable<Message['retry']>, 'context' | 'answer' | 'retry_action_id'> & {
    text: string;
  };
  results?: { label: string }[];
  retry?: {
    client_turn_id: string;
    context: Pick<PageContext, 'view' | 'company_id'>;
    tz: string;
    answer?: { question_id: string; option_ids: string[] };
    retry_action_id?: string;
  };
  suggested_request?: string;
  undo_action_id?: string;
}
interface History {
  messages: Message[];
  next_before: number | null;
}

export function updateCard(history: History, action: Action): History {
  return {
    ...history,
    messages: history.messages.map((message) =>
      message.action?.id === action.id ? { ...message, action } : message,
    ),
  };
}
/** The list after a delete. The next page starts after the last conversation still shown. */
export function withoutThread(list: Threads, id: string): Threads | null {
  const threads = list.threads.filter((thread) => thread.id !== id);
  const next_before = list.next_before === id ? (threads.at(-1)?.id ?? null) : list.next_before;
  // Nothing left to page from: closing the list makes the next opening load it fresh.
  if (list.next_before === id && !next_before) return null;
  return { threads, next_before };
}
interface Draft {
  draft: string;
  setDraft: (value: string) => void;
}

export const TOOL_LABELS: Readonly<Record<string, string>> = {
  ask_user: 'Preparing choices',
  calls: 'Checking calls',
  tasks: 'Checking tasks',
  campaigns: 'Checking campaigns',
  sequences: 'Checking sequences',
  inbox: 'Checking the inbox',
  activity: 'Checking activity',
  team: 'Checking the team',
  get_company: 'Reading the company',
  get_my_day: 'Checking your day',
  find_companies: 'Searching for companies',
  get_pipeline: 'Checking the pipeline',
  get_scorecard: 'Checking the scorecard',
  get_campaign_results: 'Checking campaign results',
  get_sequence_results: 'Checking sequence results',
  get_revenue: 'Checking revenue',
  propose_company_create: 'Preparing a new company',
  propose_comment: 'Preparing a comment',
  propose_archive: 'Preparing to archive companies',
  propose_restore: 'Preparing to restore companies',
  propose_sales_take: 'Preparing to take a Sales lead',
  propose_sales_call: 'Preparing a Sales call',
  propose_sales_call_result: 'Preparing a Sales call result',
  propose_task_update: 'Preparing task changes',
  propose_task_reopen: 'Preparing to reopen a task',
  propose_task_delete: 'Preparing to delete a task',
  propose_task_create: 'Preparing a task',
  propose_task_done: 'Preparing to complete a task',
  propose_company_update: 'Preparing a company update',
  propose_sequence_pause: 'Preparing to pause a sequence',
  propose_sequence_resume: 'Preparing to resume a sequence',
  propose_assignment: 'Preparing an assignment',
  propose_handoff: 'Preparing a Sales hand-off',
  propose_stage: 'Preparing a stage change',
  propose_next_step: 'Preparing a next step',
  propose_call: 'Preparing a call log',
  propose_later: 'Preparing a Later reminder',
  propose_reopen: 'Preparing to reopen companies',
  propose_sequence: 'Preparing a sequence enrollment',
  propose_sequence_draft: 'Preparing a sequence draft',
  propose_campaign_draft: 'Preparing a campaign draft',
  propose_email_send: 'Preparing an email for review',
  propose_campaign: 'Preparing a campaign change',
  propose_find_companies: 'Preparing company discovery',
  propose_fill_details: 'Preparing company details',
};

export function toolStepLabel(tool: string): string {
  return Object.hasOwn(TOOL_LABELS, tool) ? TOOL_LABELS[tool] : 'Looking something up';
}

export interface LiveStep {
  tool: string;
  label: string;
  state: 'running' | 'done' | 'cached' | 'refused' | 'failed';
}

export interface LiveTurn {
  clientTurnId: string;
  question: string;
  freshThread: boolean;
  phase: 'queued' | 'connecting' | 'thinking' | 'answering' | 'reconnecting';
  steps: LiveStep[];
  provisional: string;
}

export function applyLiveEvent(live: LiveTurn, event: StreamEvent): LiveTurn {
  if (event.event === 'ack' || event.event === 'thinking') {
    return { ...live, phase: 'thinking' };
  }
  if (event.event === 'step') {
    const data = event.data as { tool?: unknown; state?: unknown };
    const tool = typeof data.tool === 'string' ? data.tool : 'unknown';
    const rawState = data.state;
    const state: LiveStep['state'] =
      rawState === 'running' ||
      rawState === 'done' ||
      rawState === 'cached' ||
      rawState === 'failed' ||
      rawState === 'refused'
        ? rawState
        : 'failed';
    const label = toolStepLabel(tool);
    const steps = [...live.steps];
    if (state === 'running') {
      steps.push({ tool, label, state });
    } else {
      let idx = -1;
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].tool === tool && steps[i].state === 'running') {
          idx = i;
          break;
        }
      }
      if (idx !== -1) steps[idx] = { ...steps[idx], state };
      else steps.push({ tool, label, state });
    }
    return { ...live, steps };
  }
  if (event.event === 'delta') {
    const data = event.data as { text?: unknown };
    const text = typeof data.text === 'string' ? data.text : '';
    if (!text) return live;
    return { ...live, phase: 'answering', provisional: live.provisional + text };
  }
  if (event.event === 'delta_reset') {
    return { ...live, phase: 'thinking', provisional: '' };
  }
  return live;
}

export type PollTurnResult<T> =
  | { status: 'found'; data: T }
  | { status: 'missing'; error: string }
  | { status: 'error'; error: string }
  | { status: 'aborted' };

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function pollSavedTurn<T extends { thread_id: string; message: unknown }>(
  base: string,
  clientTurnId: string,
  signal: AbortSignal,
  options: { intervalMs?: number; maxWaitMs?: number; now?: () => number } = {},
): Promise<PollTurnResult<T>> {
  const intervalMs = options.intervalMs ?? 2_000;
  const maxWaitMs = options.maxWaitMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  const deadline = now() + maxWaitMs;
  const path = `${base}/turns/${encodeURIComponent(clientTurnId)}`;

  while (!signal.aborted) {
    try {
      const data = await api<{ pending?: boolean } & Partial<T>>(path, { signal, retry: false });
      if (signal.aborted) return { status: 'aborted' };
      if (!data.pending && data.thread_id && data.message) {
        return { status: 'found', data: data as T };
      }
    } catch (error) {
      if (signal.aborted) return { status: 'aborted' };
      if (error instanceof ApiError) {
        if (error.status === 404) {
          const message = /ask again/i.test(error.message)
            ? error.message
            : 'This question has no saved answer. Ask again.';
          return { status: 'missing', error: message };
        }
        if (error.status >= 400 && error.status < 500) {
          return { status: 'error', error: error.message };
        }
        // Transient gateway/server error while reconnecting: retry until deadline.
      }
      // Transient network error while reconnecting: retry until deadline.
    }
    const remaining = deadline - now();
    if (remaining <= 0) {
      return { status: 'missing', error: 'This question has no saved answer. Ask again.' };
    }
    await waitAbortable(Math.min(intervalMs, remaining), signal);
  }
  return { status: 'aborted' };
}

export type LiveTurnOutcome<T> =
  | { status: 'done'; data: T }
  | { status: 'cancelled'; error: string }
  | { status: 'error'; error: string }
  | { status: 'aborted' };

// Only a message that has never been posted can wait here. Once dispatched,
// transport interruptions use the saved-turn GET below, never a second POST.
export function waitUntilOnline(
  signal: AbortSignal,
  events: EventTarget = window,
  online = () => navigator.onLine,
): Promise<boolean> {
  if (signal.aborted || online()) return Promise.resolve(!signal.aborted);
  return new Promise((resolve) => {
    function finish() {
      events.removeEventListener('online', finish);
      signal.removeEventListener('abort', finish);
      resolve(!signal.aborted);
    }
    events.addEventListener('online', finish);
    signal.addEventListener('abort', finish);
  });
}

export async function sendLiveTurn<T extends { thread_id: string; message: unknown }>(
  base: string,
  payload: Record<string, unknown> & { client_turn_id: string },
  signal: AbortSignal,
  callbacks: {
    onEvent?: (event: StreamEvent) => void;
    onReconnecting?: () => void;
    pollOptions?: { intervalMs?: number; maxWaitMs?: number; now?: () => number };
  } = {},
): Promise<LiveTurnOutcome<T>> {
  try {
    const result = await streamPost<T>(base + '/messages', payload, {
      signal,
      onEvent(event) {
        if (signal.aborted) return;
        if (event.event === 'final' || event.event === 'error' || event.event === 'cancelled') {
          return;
        }
        callbacks.onEvent?.(event);
      },
    });
    if (signal.aborted) return { status: 'aborted' };
    if (!result.streamed || result.terminal === 'final') {
      const data = result.data as Partial<T> | null;
      if (data && typeof data.thread_id === 'string' && data.message) {
        return { status: 'done', data: result.data };
      }
      throw new StreamError('The server returned an incomplete answer.', 'malformed');
    }
    return { status: 'cancelled', error: result.error || 'The answer was stopped.' };
  } catch (err) {
    if (signal.aborted) return { status: 'aborted' };
    if (err instanceof ApiError) {
      return { status: 'error', error: err.message };
    }
    callbacks.onReconnecting?.();
    const recovered = await pollSavedTurn<T>(
      base,
      payload.client_turn_id,
      signal,
      callbacks.pollOptions,
    );
    if (signal.aborted || recovered.status === 'aborted') return { status: 'aborted' };
    if (recovered.status === 'found') return { status: 'done', data: recovered.data };
    return { status: 'error', error: recovered.error };
  }
}

function Steps({ steps, retry }: { steps: LiveStep[]; retry?: () => void }) {
  const completed = steps.filter((s) => s.state === 'done' || s.state === 'cached');
  return (
    <ul className="assistant-steps" aria-live="polite" aria-label="Steps">
      {!!completed.length && (
        <li>
          <details>
            <summary>
              ✓ {completed.length} {completed.length === 1 ? 'lookup' : 'lookups'} done · Show
            </summary>
            {completed.map((step, i) => (
              <div key={i}>
                {step.label}
                {step.state === 'cached' && ' (reused)'}
              </div>
            ))}
          </details>
        </li>
      )}
      {steps.map((step, i) => {
        if (step.state === 'done' || step.state === 'cached') return null;
        const running = step.state === 'running';
        return (
          <li key={i} className={`assistant-step assistant-step-${step.state}`}>
            <span className="assistant-step-mark" aria-hidden="true">
              {running ? '●' : '!'}
            </span>
            <span>
              {step.label}
              {running ? (
                <span className="visually-hidden"> (in progress)</span>
              ) : step.state === 'refused' ? (
                ' · IMT couldn’t use this request as given.'
              ) : (
                ' · IMT couldn’t complete this step.'
              )}
            </span>
            {!running && retry && (
              <ActionWithTip id="assistant.retry_message">
                <button type="button" className="text-button" onClick={retry}>
                  Retry
                </button>
              </ActionWithTip>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function LiveTurnView({ live }: { live: LiveTurn }) {
  if (live.phase === 'queued')
    return (
      <div className="assistant-live">
        <p className="assistant-question">{live.question}</p>
        <p className="assistant-question-status" role="status">
          Queued · sends when you’re back
        </p>
      </div>
    );
  const running = live.steps
    .slice()
    .reverse()
    .find((s) => s.state === 'running');
  const statusText = running
    ? 'Looking up · ' + running.label
    : live.phase === 'reconnecting'
      ? 'Connection lost — checking for your answer…'
      : live.phase === 'connecting' || live.phase === 'thinking'
        ? 'Thinking…'
        : 'Writing…';
  return (
    <div className="assistant-live">
      <p className="assistant-question">{live.question}</p>
      <Steps steps={live.steps} />
      {statusText && (
        <p className="assistant-thinking">
          <Spinner text={statusText} />
        </p>
      )}
      {live.provisional && (
        <div className="assistant-provisional">
          <Answer content={live.provisional} links={[]} />
        </div>
      )}
    </div>
  );
}

export async function settleChat<T>(
  signal: AbortSignal,
  request: Promise<T>,
  accept: (data: T) => void,
  fail: (message: string) => void,
) {
  try {
    const result = await request;
    if (!signal.aborted) accept(result);
  } catch (error) {
    if (!signal.aborted) fail(error instanceof Error ? error.message : 'Please try again.');
  }
}

export function ChatNotice({
  state,
  reason,
  retry,
}: {
  state: Exclude<Status, 'ready'>;
  reason?: AssistantStatusReason;
  retry: () => void;
}) {
  if (state === 'loading') return <Spinner text="Loading chat…" />;
  if (reason === 'not_allowed') return <p className="assistant-note">{assistantAccessDenied}</p>;
  if (state === 'failed')
    return (
      <Alert>
        Could not load chat.{' '}
        <TipButton
          tip="Try this assistant request again."
          type="button"
          className="text-button"
          onClick={retry}
        >
          Retry
        </TipButton>
      </Alert>
    );
  const message =
    state === 'viewing'
      ? 'Chat is unavailable while viewing as someone else.'
      : reason === 'unavailable'
        ? 'AI unavailable right now. Try again in a few minutes.'
        : reason === 'untested_model'
          ? 'The assistant is not switched on yet. This model has not passed the Assistant test yet.'
          : reason === 'wrong_provider'
            ? 'The assistant is not switched on yet. Assistant chat needs an OpenAI-compatible provider.'
            : reason === 'no_key'
              ? 'The assistant is not switched on yet. Add an AI key first.'
              : 'The assistant is not switched on yet.';
  return <p className="assistant-note">{message}</p>;
}

export { Composer } from './Composer';

interface Page {
  /** The greeting at the top of a new chat. */
  intro?: ReactNode;
  suggested?: (ask?: (request: BriefRequest) => void) => ReactNode;
  brief?: BriefRequest;
  onBriefStart?: () => void;
  context: PageContext;
  accountId: number;
  canAssign: boolean;
  sales?: boolean;
  onChanged: () => void;
  children: ReactNode;
  fromChat?: { current: PageContext | null };
}

function Conversation({
  intro,
  suggested,
  brief,
  onBriefStart,
  context,
  accountId,
  canAssign,
  sales,
  onChanged,
  children,
  draft,
  setDraft,
  notice,
  shown,
}: Page & Draft & { notice: ReactNode; shown: { current: readonly Message[] } }) {
  const base = `/projects/${context.project_id}/assistant`;
  const [threadId, setThreadId] = useState<string | null>(null);
  const [history, setHistory] = useState<History>({ messages: [], next_before: null });
  const [changes, setChanges] = useState<{ actions: Action[]; next_before: number | null } | null>(
    null,
  );
  const [list, setList] = useState<Threads | null>(null);
  const [busy, setBusy] = useState<'sending' | 'loading' | null>(null);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const { connection, recovered } = useConnection();
  const [error, setError] = useState('');
  type Followup = {
    resume?: Message['retry'];
    context?: Pick<PageContext, 'view' | 'company_id'>;
    text: string;
    answer?: { question_id: string; option_ids: string[] };
    retry_action_id?: string;
    thread?: string;
  };
  const [failed, setFailed] = useState<{
    text: string;
    steps: LiveStep[];
    retry: () => void;
  } | null>(null);
  const [dismissed, setDismissed] = useState<string>();
  const [skipped, setSkipped] = useState<string>();
  const currentDraft = useRef(draft);
  currentDraft.current = draft;
  const pending = useRef<AbortController | null>(null);
  const openThread = useRef(threadId);
  openThread.current = threadId;
  /** The conversation a message is going to, or undefined while nothing is being sent. */
  const sendingTo = useRef<string | null | undefined>(undefined);
  const key = requestKey(context, accountId, null, threadId);
  useLayoutEffect(() => {
    setBusy(null);
    setFailed(null);
    setLive(null);
    setError('');
    return () => pending.current?.abort();
  }, [key]);

  const latest = useRef<HTMLDivElement>(null);
  const last = history.messages.at(-1);
  useLayoutEffect(() => {
    if (last || live) latest.current?.scrollIntoView({ block: 'nearest' });
    // The follow-up buttons return when an answer ends, and take room from the chat.
  }, [last, live?.steps.length, live?.provisional, live?.phase, !busy]);

  async function run<T>(
    path: string | ((signal: AbortSignal) => Promise<T>),
    options: RequestInit,
    accept: (result: T) => void,
  ) {
    if (busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(options.method === 'POST' ? 'sending' : 'loading');
    setError('');
    const { signal } = controller;
    const request =
      typeof path === 'string' ? api<T>(base + path, { ...options, signal }) : path(signal);
    await settleChat(signal, request, accept, setError);
    if (!signal.aborted) setBusy(null);
  }

  function show(id: string | null, page: History | ((current: History) => History)) {
    setFailed(null);
    setChanges(null);
    setThreadId(id);
    setHistory(page);
    setList(null);
    setLive(null);
    setError('');
  }

  function stop() {
    pending.current?.abort();
    pending.current = null;
    setLive(null);
    setBusy(null);
  }
  useLayoutEffect(() => {
    if (notice && live?.phase === 'queued') stop();
  }, [!!notice, live?.phase]);

  function updateAction(action: Action) {
    setHistory((h) => updateCard(h, action));
    setChanges(
      (c) => c && { ...c, actions: c.actions.map((a) => (a.id === action.id ? action : a)) },
    );
  }
  function editRetry(action: Action) {
    const source = action.retry_source_id;
    const thread = action.retry_thread_id ?? action.original?.thread;
    const before = source ? source + 1 : action.original?.before;
    if (!before || !thread) return;
    const keepDraft = () => {
      if (currentDraft.current.trim())
        throw new Error('Send or clear the message you’re writing, then select Edit and retry.');
    };
    void run(
      async (signal) => {
        keepDraft();
        const url = base + '/threads/' + encodeURIComponent(thread);
        const page = thread === threadId ? history : await api<History>(url, { signal });
        const loaded = source && page.messages.find((m) => m.id === source);
        const message =
          loaded || (await api<History>(url + '?before=' + before, { signal })).messages.at(-1);
        if (message?.author !== 'person' || (source && message.id !== source))
          throw new Error('The original request is no longer available.');
        return { page, text: message.content };
      },
      {},
      ({ page, text }) => {
        keepDraft();
        show(thread, page);
        editQuestion(text, setDraft);
      },
    );
  }
  const cardProps = {
    onEditRetry: editRetry,
    base,
    onChanged,
    onUpdate: updateAction,
    busy: !!busy,
    onRetry: (action: Action) =>
      action.retry_thread_id
        ? send(undefined, {
            text: 'Try again',
            retry_action_id: action.id,
            thread: action.retry_thread_id,
          })
        : editRetry(action),
  };
  function send(request?: BriefRequest, follow?: Followup, retryId?: string) {
    if (busy) return;
    const { view } = context;
    const company_id = request?.company_id ?? context.company_id;
    const text = follow?.text ?? request?.text ?? draft;
    const target = request ? null : (follow?.thread ?? threadId);
    if (!text.trim()) return;
    const clientTurnId =
      retryId ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
    const controller = new AbortController();
    pending.current = controller;
    sendingTo.current = target;
    const { signal } = controller;
    signal.addEventListener('abort', () => (sendingTo.current = undefined));
    setFailed(null);
    const fresh = target !== threadId || !!request;
    setChanges(null);
    setList(null);
    setBusy('sending');
    setError('');
    const queued = navigator.onLine === false;
    let turn: LiveTurn = {
      clientTurnId,
      question: text,
      freshThread: fresh,
      phase: queued ? 'queued' : 'connecting',
      steps: [],
      provisional: '',
    };
    setLive(turn);

    const commit = async ({ thread_id, message }: { thread_id: string; message: Message }) => {
      const steps = turn.steps.filter((s) => s.state !== 'running');
      message = {
        ...message,
        steps,
        // An answered choice is used up on the server, so sending it again can only be refused.
        stepRequest:
          !payload.answer && steps.some((s) => s.state === 'failed' || s.state === 'refused')
            ? {
                text,
                context: payload.context,
                answer: payload.answer,
                retry_action_id: payload.retry_action_id,
              }
            : undefined,
      };
      const person: Message = { author: 'person', content: text, links: [] };
      if (follow?.retry_action_id && fresh) {
        await settleChat(
          signal,
          api<History>(base + '/threads/' + thread_id, { signal }),
          (page) => show(thread_id, page),
          (error) => {
            show(thread_id, { messages: [person, message], next_before: null });
            setError(error);
          },
        );
      } else {
        setThreadId(thread_id);
        setHistory((h) =>
          fresh
            ? { messages: [person, message], next_before: null }
            : { ...h, messages: [...h.messages, ...(follow?.resume ? [] : [person]), message] },
        );
      }
      setLive(null);
      if (!request && !follow && currentDraft.current === text) setDraft('');
    };

    const payload = {
      thread_id: target,
      answer: follow?.resume?.answer ?? follow?.answer,
      retry_action_id: follow?.resume?.retry_action_id ?? follow?.retry_action_id,
      text,
      context: follow?.resume?.context ?? follow?.context ?? { view, company_id },
      tz: follow?.resume?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      client_turn_id: clientTurnId,
    };

    void (async () => {
      try {
        if (queued) {
          if (!(await waitUntilOnline(signal)) || signal.aborted) return;
          turn = { ...turn, phase: 'connecting' };
          setLive(turn);
        }
        const outcome = await sendLiveTurn<{ thread_id: string; message: Message }>(
          base,
          payload,
          signal,
          {
            onEvent(event) {
              turn = applyLiveEvent(turn, event);
              setLive(turn);
            },
            onReconnecting() {
              turn = { ...turn, phase: 'reconnecting' };
              setLive(turn);
            },
          },
        );
        if (signal.aborted || outcome.status === 'aborted') return;
        if (outcome.status === 'done') {
          if (turn.phase === 'reconnecting') recovered();
          await commit(outcome.data);
        } else {
          setLive(null);
          if (outcome.status === 'error') {
            setFailed({
              text,
              steps: turn.steps.filter((s) => s.state !== 'running'),
              retry: () => send(request, follow, clientTurnId),
            });
            if (!/could not answer|ask again/i.test(outcome.error)) setError(outcome.error);
          } else setError(outcome.error);
        }
      } finally {
        if (!signal.aborted) {
          if (pending.current === controller) pending.current = null;
          sendingTo.current = undefined;
          setBusy(null);
        }
      }
    })();
  }

  // The button starts a separate conversation once chat is ready. Consume
  // the click once, even when Strict Mode replays the effect.
  const started = useRef<BriefRequest | null>(null);
  useEffect(() => {
    if (!brief || busy || notice || started.current === brief) return;
    const timer = setTimeout(() => {
      started.current = brief;
      onBriefStart?.();
      send(brief);
    }, 0);
    return () => clearTimeout(timer);
  }, [brief, busy, notice]);

  function proposals(before?: number) {
    void run<NonNullable<typeof changes>>(
      '/actions' + (before ? '?before=' + before : ''),
      {},
      (page) =>
        setChanges({
          ...page,
          actions: [...(before ? (changes?.actions ?? []) : []), ...page.actions],
        }),
    );
  }
  function listThreads(before?: string) {
    const query = before ? '?before=' + encodeURIComponent(before) : '';
    void run<Threads>('/threads' + query, {}, (page) => {
      setList({ ...page, threads: [...(list?.threads ?? []), ...page.threads] });
    });
  }

  function read(id: string, before?: number) {
    const query = before ? '?before=' + before : '';
    void run<History>(`/threads/${id}${query}`, {}, (page) => {
      show(id, (current) => ({
        next_before: page.next_before,
        messages: before ? [...page.messages, ...current.messages] : page.messages,
      }));
    });
  }

  function remove(id: string) {
    const open = openThread.current === id;
    const sending = sendingTo.current !== undefined;
    // Closing the open conversation would stop a message on its way, even one to a new conversation.
    if (sending && (open || sendingTo.current === id)) {
      setError('This conversation was kept because you sent a message.');
      return;
    }
    // Nothing is being sent, so the panel can wait. A new message can't go to a deleted conversation.
    if (open) {
      void run(`/threads/${id}`, { method: 'DELETE' }, () =>
        show(null, { messages: [], next_before: null }),
      );
      return;
    }
    // Another conversation goes in the background, apart from any message being sent.
    setList((l) => l && withoutThread(l, id));
    setChanges(
      (c) =>
        c && {
          ...c,
          actions: c.actions.filter((a) => (a.retry_thread_id ?? a.original?.thread) !== id),
        },
    );
    api(`${base}/threads/${id}`, { method: 'DELETE' }).then(
      () => {},
      (error) => setError(error instanceof Error ? error.message : 'Please try again.'),
    );
  }

  const { messages, next_before } = history;
  const home = !messages.length && !live && !list && !changes;
  shown.current = messages;
  function startNew() {
    // Words in the message box stay: they may be typed while the old chat is still closing.
    const reset = () => {
      setList(null);
      setChanges(null);
      show(null, { messages: [], next_before: null });
      focusComposer();
    };
    if (threadId) void run('/threads/' + threadId + '/state', { method: 'DELETE' }, reset);
    else reset();
  }
  function toggleChanges() {
    if (!changes) proposals();
    else if (threadId) read(threadId);
    else setChanges(null);
  }
  useReportTurn(
    notice ? null : { busy, live, historyOpen: !!list, connection },
    () => (list ? setList(null) : listThreads()),
    startNew,
  );
  // Conversations and Proposed changes open at the top, wherever the chat was scrolled to.
  // Only the panel scrolls; scrollIntoView would move the page behind it too.
  const top = useRef<HTMLElement>(null);
  const aside = !!list || !!changes;
  useLayoutEffect(() => {
    if (aside) top.current?.closest('.assistant-body')?.scrollTo(0, 0);
  }, [aside]);
  if (notice)
    return (
      <>
        {intro}
        {suggested?.()}
        {children}
        {notice}
      </>
    );
  const emailHelp = !context.company_id
    ? []
    : sales
      ? ['Draft a reply', 'Triage the latest reply']
      : [
          'Draft a first email',
          'Draft a reply',
          'Draft a follow-up after a call',
          'Triage the latest reply',
        ];
  const tools = (
    <Menu icon label="More tools" trigger={<Plus size={20} aria-hidden="true" />}>
      <MenuItem tip="assistant.proposed_changes">
        <button type="button" disabled={!!busy} onClick={toggleChanges}>
          <FileCheck size={16} aria-hidden="true" />
          {changes ? 'Back to chat' : 'Proposed changes'}
        </button>
      </MenuItem>
      <MenuItem tip="assistant.approved_answers">
        <a href={`#projects/${context.project_id}/answers`}>
          <BookOpen size={16} aria-hidden="true" />
          Approved answers
        </a>
      </MenuItem>
      {canAssign && (
        <MenuItem tip="assistant.training_coach">
          <a href={`#projects/${context.project_id}/training`}>
            <GraduationCap size={16} aria-hidden="true" />
            Training coach
          </a>
        </MenuItem>
      )}
      {context.company_id && !canAssign && (
        <MenuItem tip="assistant.practice_call">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => send({ company_id: context.company_id, text: 'Practice a call' })}
          >
            <Phone size={16} aria-hidden="true" />
            Practice a call
          </button>
        </MenuItem>
      )}
      {emailHelp.map((text) => (
        <MenuItem key={text} tip="assistant.email_help">
          <button
            type="button"
            disabled={!!busy}
            onClick={() => send({ company_id: context.company_id!, text })}
          >
            <Mail size={16} aria-hidden="true" />
            {text}
          </button>
        </MenuItem>
      ))}
    </Menu>
  );
  return (
    <>
      {home && (
        <>
          {intro}
          <StarterRows
            items={starters(context, sales)}
            draft={draft}
            disabled={!!busy}
            pick={(text) => {
              setDraft(text);
              focusComposer();
            }}
          />
          {suggested?.(busy ? undefined : send)}
          {children}
        </>
      )}
      <section
        ref={top}
        className="assistant-chat"
        aria-label="Ask IMT"
        data-home={home ? '1' : undefined}
      >
        <h2 className="visually-hidden">Ask IMT</h2>
        {busy === 'loading' && <Spinner />}
        {changes && (
          <section aria-label="Proposed changes">
            {!changes.actions.length && <p>No proposed changes yet.</p>}
            {changes.actions.map((action) => (
              <ActionCard key={action.id} action={action} {...cardProps} />
            ))}
            <TipButton
              tip="Close this list and go back to the chat."
              type="button"
              className="text-button"
              disabled={!!busy}
              onClick={toggleChanges}
            >
              Back to chat
            </TipButton>
            {changes.next_before && (
              <button
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => proposals(changes.next_before!)}
              >
                Older changes
              </button>
            )}
          </section>
        )}
        {list && (
          <ThreadList {...list} busy={!!busy} open={read} older={listThreads} remove={remove} />
        )}
        {!changes && threadId && next_before && (
          <button
            type="button"
            className="text-button"
            disabled={!!busy}
            onClick={() => read(threadId, next_before)}
          >
            Older messages
          </button>
        )}
        {!changes && (
          <div role="log" aria-label="Messages">
            {(!live?.freshThread ? messages : []).map((message, i) =>
              message.author === 'person' ? (
                <UserMessage
                  key={i}
                  content={message.content}
                  setDraft={setDraft}
                  disabled={!!busy}
                >
                  {message === last &&
                    message.retry &&
                    dismissed !== message.retry.client_turn_id &&
                    !failed &&
                    !live && (
                      <>
                        That didn’t go through. Your message is saved.{' '}
                        <ActionWithTip id="assistant.retry_message">
                          <button
                            type="button"
                            className="text-button"
                            disabled={!!busy}
                            onClick={() =>
                              send(
                                undefined,
                                { text: message.content, resume: message.retry },
                                message.retry!.client_turn_id,
                              )
                            }
                          >
                            Ask again
                          </button>
                        </ActionWithTip>
                        <ActionWithTip id="assistant.leave_message">
                          <button
                            type="button"
                            className="text-button"
                            disabled={!!busy}
                            onClick={() => setDismissed(message.retry!.client_turn_id)}
                          >
                            Leave it
                          </button>
                        </ActionWithTip>
                      </>
                    )}
                </UserMessage>
              ) : (
                <div
                  key={message.action?.id ?? i}
                  ref={!live && i === messages.length - 1 ? latest : null}
                >
                  {!!message.steps?.length && (
                    <Steps
                      steps={message.steps}
                      retry={
                        !busy && message.stepRequest
                          ? () => send(undefined, message.stepRequest)
                          : undefined
                      }
                    />
                  )}
                  {message.question &&
                  message === last &&
                  skipped !== message.question.question_id ? (
                    <ChoiceCard
                      key={message.question.question_id}
                      question={message.question}
                      onSkip={() => {
                        setSkipped(message.question!.question_id);
                        focusComposer();
                      }}
                      disabled={!!busy}
                      onAnswer={(ids) => {
                        const q = message.question!;
                        send(undefined, {
                          text: q.options
                            .filter((o) => ids.includes(o.id))
                            .map((o) => o.label)
                            .join(', ')
                            .slice(0, 4000),
                          answer: { question_id: q.question_id, option_ids: ids },
                        });
                      }}
                    />
                  ) : message.skill === 'capabilities' ? (
                    <CapabilityList
                      content={message.content}
                      context={context}
                      disabled={!!busy}
                      // Asking stays in this conversation, so the list is still there afterwards.
                      ask={(text, separate) =>
                        separate && context.company_id !== null
                          ? send({ company_id: context.company_id, text })
                          : send(undefined, { text })
                      }
                      draft={draft}
                      setDraft={setDraft}
                    />
                  ) : (
                    <Answer {...message} />
                  )}
                  {!!message.results?.length && !message.question && (
                    <ol>
                      {message.results.map((r, i) => (
                        <li key={i}>{r.label}</li>
                      ))}
                    </ol>
                  )}
                  {message.suggested_request && message === last && (
                    <button
                      className="button small"
                      type="button"
                      disabled={!!busy}
                      onClick={() => send(undefined, { text: message.suggested_request! })}
                    >
                      Prepare: {message.suggested_request}
                    </button>
                  )}
                  {message.undo_action_id && message === last && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        document.getElementById('proposal-' + message.undo_action_id)?.focus()
                      }
                    >
                      Show Undo
                    </button>
                  )}
                  {message.author === 'assistant' && typeof message.id === 'number' && (
                    <FeedbackButtons projectId={context.project_id} messageId={message.id} />
                  )}
                  {message.action &&
                    (canAssign || message.action.change || message.action.company) && (
                      <div tabIndex={-1} id={'proposal-' + message.action.id}>
                        <ActionCard action={message.action} {...cardProps} />
                      </div>
                    )}
                </div>
              ),
            )}
            {live && (
              <div ref={latest}>
                <LiveTurnView live={live} />
              </div>
            )}
          </div>
        )}
        {failed && (
          <Alert>
            <strong>That didn’t go through. You can ask again.</strong>
            <p>{failed.text}</p>
            <Steps steps={failed.steps} retry={busy ? undefined : failed.retry} />
            <ActionWithTip id="assistant.retry_message">
              <button
                type="button"
                className="button primary small"
                disabled={!!busy}
                onClick={failed.retry}
              >
                Ask again
              </button>
            </ActionWithTip>
            <ActionWithTip id="assistant.leave_message">
              <button
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => {
                  setFailed(null);
                  setError('');
                  if (last?.retry) setDismissed(last.retry.client_turn_id);
                }}
              >
                Leave it
              </button>
            </ActionWithTip>
          </Alert>
        )}
        <Composer
          draft={draft}
          setDraft={setDraft}
          questions={
            home ||
            aside ||
            busy ||
            live ||
            // A practice conversation takes only practice answers.
            messages.some((m) => m.skill?.startsWith('practice-')) ||
            (last?.question && skipped !== last.question.question_id)
              ? []
              : followUps(
                  context,
                  messages.filter((m) => m.author === 'person').at(-1)?.content,
                  sales,
                )
          }
          tools={tools}
          waiting={busy === 'sending'}
          loading={busy === 'loading'}
          error={error}
          send={() => send()}
          stop={stop}
        />
      </section>
    </>
  );
}

export function Chat({
  viewing,
  refresh = 0,
  ...page
}: Page & Draft & { viewing: boolean; refresh?: number }) {
  const [status, setStatus] = useState<{ state: Status; reason: AssistantStatusReason }>({
    state: viewing ? 'viewing' : 'loading',
    reason: null,
  });
  const [attempt, setAttempt] = useState(0);
  const projectId = page.context.project_id;
  useEffect(() => {
    if (viewing) {
      setStatus({ state: 'viewing', reason: null });
      return;
    }
    setStatus({ state: 'loading', reason: null });
    const controller = new AbortController();
    const { signal } = controller;
    void settleChat(
      signal,
      api<{ ready: boolean; reason?: AssistantStatusReason }>(
        `/projects/${projectId}/assistant/status`,
        { signal },
      ),
      (data) => setStatus(statusFromAssistantResponse(data)),
      () => setStatus({ state: 'failed', reason: null }),
    );
    return () => controller.abort();
  }, [projectId, viewing, refresh, attempt]);

  const notice =
    status.state === 'ready' ? null : (
      <ChatNotice
        state={status.state}
        reason={status.reason}
        retry={() => setAttempt((n) => n + 1)}
      />
    );
  // A new record starts a new conversation, unless the person is still
  // working through this one (see keepsConversation).
  const shown = useRef<readonly Message[]>([]);
  const [conversation, setConversation] = useState(0);
  const seen = useRef(page.context);
  const { company_id, view } = page.context;
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = page.context;
    if (before.company_id === company_id && before.view === view) return;
    const fromChat = consumeChatLink(page.fromChat, page.context);
    if (before.company_id !== company_id && !keepsConversation(shown.current, fromChat))
      setConversation((n) => n + 1);
  }, [company_id, view]);
  if (status.reason === 'not_allowed') return notice;
  return <Conversation key={conversation} notice={notice} shown={shown} {...page} />;
}
