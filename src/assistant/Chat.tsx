import { TipButton } from '../ui/InfoTip';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FeedbackButtons } from '../AssistantQuality';
import { assistantAccessDenied } from '../../shared/project-ai';
import { api, ApiError, StreamError, streamPost, type StreamEvent } from '../api';
import { ActionWithTip, Alert, Spinner } from '../ui';
import { ChoiceCard } from './ChoiceCard';
import type { Choice } from '../../server/assistant/followups';
import { Answer } from './Answer';
import type { BriefRequest } from './CompanyBrief';
import { ActionCard, type Action } from './ActionCard';
import { ThreadList, type Threads } from './ThreadList';
import { keepsConversation, requestKey, type PageContext } from './pageContext';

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
  phase: 'connecting' | 'thinking' | 'answering' | 'reconnecting';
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
      const data = await api<{ pending?: boolean } & Partial<T>>(path, { signal });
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
        if (error.status < 500) {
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

export function LiveTurnView({ live }: { live: LiveTurn }) {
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
      <ul className="assistant-steps" aria-live="polite" aria-label="Steps">
        {live.steps.map((step, i) => (
          <li key={i} className={`assistant-step assistant-step-${step.state}`}>
            <span className="assistant-step-mark" aria-hidden="true">
              {step.state === 'running'
                ? '…'
                : step.state === 'refused' || step.state === 'failed'
                  ? '×'
                  : '✓'}
            </span>
            <span>
              {step.label}
              {step.state === 'failed' ? ' · Failed' : step.state === 'refused' ? ' · Refused' : ''}
            </span>
            <span className="visually-hidden">
              {step.state === 'running'
                ? ' (in progress)'
                : step.state === 'cached'
                  ? ' (reused)'
                  : step.state === 'refused' || step.state === 'failed'
                    ? ''
                    : ' (done)'}
            </span>
          </li>
        ))}
      </ul>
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

export function suggestions({ company_id, view }: PageContext) {
  if (company_id !== null)
    return ['What is next for this company?', 'What did the check find?', 'What proof is missing?'];
  if (['leads', 'pipeline', 'review'].includes(view))
    return ['Which companies are assigned to me?', 'Which companies are qualified?'];
  return ['What should I do first today?', 'Which companies have calls due?'];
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

export function Composer({
  draft,
  setDraft,
  questions,
  waiting,
  loading,
  error,
  send,
  stop,
}: Draft & {
  questions: string[];
  waiting: boolean;
  loading?: boolean;
  error: string;
  send: () => void;
  stop?: () => void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  return (
    <form
      className="assistant-compose"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() && !waiting && !loading) send();
      }}
    >
      {!draft &&
        questions.map((question) => (
          <TipButton
            tip="Place this question in the editor for review."
            key={question}
            type="button"
            className="text-button"
            onClick={() => {
              setDraft(question);
              box.current?.focus();
            }}
          >
            {question}
          </TipButton>
        ))}
      {error && <Alert>{error}</Alert>}
      <textarea
        aria-label="Ask IMT"
        aria-describedby="assistant-privacy"
        ref={box}
        rows={3}
        maxLength={4000}
        readOnly={waiting}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          // Shift+Enter makes a new line. Enter that picks a suggestion in an input method does not send.
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="assistant-row">
        {waiting && <Spinner text="Looking…" />}
        <div className="assistant-compose-actions">
          {waiting && stop && (
            <button
              className="button small"
              type="button"
              aria-label="Stop generating answer"
              onClick={stop}
            >
              Stop
            </button>
          )}
          {(!waiting || !stop) && (
            <ActionWithTip id="assistant.send">
              <button
                className="button primary small"
                type="submit"
                disabled={loading || waiting || !draft.trim()}
              >
                Send
              </button>
            </ActionWithTip>
          )}
        </div>
      </div>
      <p id="assistant-privacy" className="assistant-note">
        AI can be wrong. Check before you act. What you type, and website quotes that may include
        names, are sent to the AI provider. Call prep also uses this company’s hand-off and last
        call note. Reply help uses the latest reply with quotes, signatures and known contact
        details removed. The AI receives only the number of tasks due. Task titles appear only in
        the panel. Practice uses only this company’s website quotes and the current practice
        conversation. Answer lookup uses approved questions, brands and tags.
      </p>
    </form>
  );
}

interface Page {
  suggested?: (ask?: (request: BriefRequest) => void) => ReactNode;
  brief?: BriefRequest;
  onBriefStart?: () => void;
  context: PageContext;
  accountId: number;
  canAssign: boolean;
  sales?: boolean;
  onChanged: () => void;
  children: ReactNode;
  fromChat?: { current: boolean };
}

function Conversation({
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
  const [error, setError] = useState('');
  type Followup = {
    resume?: Message['retry'];
    text: string;
    answer?: { question_id: string; option_ids: string[] };
    retry_action_id?: string;
    thread?: string;
  };
  const [failed, setFailed] = useState<{ text: string; retry: () => void } | null>(null);
  const pending = useRef<AbortController | null>(null);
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
  }, [last, live?.steps.length, live?.provisional, live?.phase]);

  async function run<T>(path: string, options: RequestInit, accept: (result: T) => void) {
    if (busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(options.method === 'POST' ? 'sending' : 'loading');
    setError('');
    const { signal } = controller;
    await settleChat(signal, api<T>(base + path, { ...options, signal }), accept, setError);
    if (!signal.aborted) setBusy(null);
  }

  function show(id: string | null, page: History) {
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

  function updateAction(action: Action) {
    setHistory((h) => ({
      ...h,
      messages: h.messages.map((m) => (m.action?.id === action.id ? { ...m, action } : m)),
    }));
    setChanges(
      (c) => c && { ...c, actions: c.actions.map((a) => (a.id === action.id ? action : a)) },
    );
  }
  const cardProps = {
    base,
    onChanged,
    onUpdate: updateAction,
    busy: !!busy,
    onRetry: (action: Action) =>
      send(undefined, {
        text: 'Try again',
        retry_action_id: action.id,
        thread: action.retry_thread_id,
      }),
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
    const { signal } = controller;
    setFailed(null);
    const fresh = target !== threadId || !!request;
    setChanges(null);
    setList(null);
    setBusy('sending');
    setError('');
    setLive({
      clientTurnId,
      question: text,
      freshThread: fresh,
      phase: 'connecting',
      steps: [],
      provisional: '',
    });

    const commit = async ({ thread_id, message }: { thread_id: string; message: Message }) => {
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
      if (!request && !follow) setDraft('');
    };

    const payload = {
      thread_id: target,
      answer: follow?.resume?.answer ?? follow?.answer,
      retry_action_id: follow?.resume?.retry_action_id ?? follow?.retry_action_id,
      text,
      context: follow?.resume?.context ?? { view, company_id },
      tz: follow?.resume?.tz || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      client_turn_id: clientTurnId,
    };

    void (async () => {
      try {
        const outcome = await sendLiveTurn<{ thread_id: string; message: Message }>(
          base,
          payload,
          signal,
          {
            onEvent(event) {
              setLive((current) => (current ? applyLiveEvent(current, event) : current));
            },
            onReconnecting() {
              setLive((current) => (current ? { ...current, phase: 'reconnecting' } : current));
            },
          },
        );
        if (signal.aborted || outcome.status === 'aborted') return;
        if (outcome.status === 'done') {
          await commit(outcome.data);
        } else {
          setLive(null);
          if (outcome.status === 'error') {
            setFailed({ text, retry: () => send(request, follow, clientTurnId) });
            if (!/could not answer|ask again/i.test(outcome.error)) setError(outcome.error);
          } else setError(outcome.error);
        }
      } finally {
        if (!signal.aborted) {
          if (pending.current === controller) pending.current = null;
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
      show(id, {
        next_before: page.next_before,
        messages: before ? [...page.messages, ...history.messages] : page.messages,
      });
    });
  }

  function remove(id: string) {
    void run(`/threads/${id}`, { method: 'DELETE' }, () => {
      if (threadId === id) show(null, { messages: [], next_before: null });
      else setList(null);
    });
  }

  const { messages, next_before } = history;
  shown.current = messages;
  if (notice)
    return (
      <>
        {suggested?.()}
        {children}
        {notice}
      </>
    );
  return (
    <>
      {suggested?.(busy ? undefined : send)}
      {!messages.length && !live && children}
      <section className="assistant-chat" aria-label="Ask IMT">
        <div className="assistant-row">
          <h2>Ask IMT</h2>
          <ActionWithTip id="assistant.threads">
            <button
              type="button"
              className="text-button"
              disabled={!!busy}
              aria-expanded={!!list}
              onClick={() => (list ? setList(null) : listThreads())}
            >
              Conversations
            </button>
          </ActionWithTip>
          <ActionWithTip id="assistant.new_chat">
            <button
              type="button"
              className="text-button"
              disabled={!!busy}
              onClick={() => {
                const reset = () => {
                  setDraft('');
                  show(null, { messages: [], next_before: null });
                };
                if (threadId)
                  void run('/threads/' + threadId + '/state', { method: 'DELETE' }, reset);
                else reset();
              }}
            >
              New
            </button>
          </ActionWithTip>
        </div>
        {busy === 'loading' && <Spinner />}
        <TipButton
          tip="Review changes suggested by the assistant."
          type="button"
          className="text-button"
          disabled={!!busy}
          aria-expanded={!!changes}
          onClick={() => {
            if (!changes) proposals();
            else if (threadId) read(threadId);
            else setChanges(null);
          }}
        >
          Proposed changes
        </TipButton>
        {changes && (
          <section aria-label="Proposed changes">
            {!changes.actions.length && <p>No proposed changes yet.</p>}
            {changes.actions.map((action) => (
              <ActionCard key={action.id} action={action} {...cardProps} />
            ))}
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
                <p key={i} className="assistant-question">
                  {message.content}
                  {message === last && message.retry && !failed && !live && (
                    <>
                      <br />
                      That didn't go through.{' '}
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
                        Retry
                      </button>
                    </>
                  )}
                </p>
              ) : (
                <div
                  key={message.action?.id ?? i}
                  ref={!live && i === messages.length - 1 ? latest : null}
                >
                  {message.question && message === last ? (
                    <ChoiceCard
                      question={message.question}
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
        {!changes && (
          <div className="assistant-row">
            <a href={`#projects/${context.project_id}/answers`}>Approved answers</a>
            {canAssign && <a href={`#projects/${context.project_id}/training`}>Training coach</a>}
            {context.company_id && !canAssign && (
              <TipButton
                tip="Start a practice call with the assistant."
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => send({ company_id: context.company_id, text: 'Practice a call' })}
              >
                Practice a call
              </TipButton>
            )}
          </div>
        )}
        {context.company_id && !changes && (
          <details className="assistant-email">
            <summary>Email help</summary>
            {(sales
              ? ['Draft a reply', 'Triage the latest reply']
              : [
                  'Draft a first email',
                  'Draft a reply',
                  'Draft a follow-up after a call',
                  'Triage the latest reply',
                ]
            ).map((text) => (
              <TipButton
                tip="Send this question to the assistant for this company."
                key={text}
                type="button"
                className="text-button"
                disabled={!!busy}
                onClick={() => send({ company_id: context.company_id!, text })}
              >
                {text}
              </TipButton>
            ))}
            {sales && <p>Sales can only use a prepared video reply.</p>}
          </details>
        )}
        {failed && (
          <Alert>
            <strong>That didn't go through</strong>
            <p>{failed.text}</p>
            <button type="button" className="button small" disabled={!!busy} onClick={failed.retry}>
              Retry
            </button>
          </Alert>
        )}
        <Composer
          draft={draft}
          setDraft={setDraft}
          questions={messages.length || live ? [] : suggestions(context)}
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
    const fromChat = !!page.fromChat?.current;
    if (page.fromChat) page.fromChat.current = false;
    if (before.company_id !== company_id && !keepsConversation(shown.current, fromChat))
      setConversation((n) => n + 1);
  }, [company_id, view]);
  if (status.reason === 'not_allowed') return notice;
  return <Conversation key={conversation} notice={notice} shown={shown} {...page} />;
}
