import { TipButton } from '../ui/InfoTip';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { FeedbackButtons } from '../AssistantQuality';
import { assistantAccessDenied } from '../../shared/project-ai';
import { api, json } from '../api';
import { ActionWithTip, Alert, Spinner } from '../ui';
import { Answer } from './Answer';
import type { BriefRequest } from './CompanyBrief';
import { ActionCard, type Action } from './ActionCard';
import { ThreadList, type Threads } from './ThreadList';
import { requestKey, type PageContext } from './pageContext';

type Status = 'loading' | 'locked' | 'off' | 'viewing' | 'failed' | 'ready';
export type AssistantStatusReason =
  | 'not_allowed'
  | 'locked'
  | 'wrong_provider'
  | 'no_key'
  | 'untested_model'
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
}
interface History {
  messages: Message[];
  next_before: number | null;
}
interface Draft {
  draft: string;
  setDraft: (value: string) => void;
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
        <TipButton tip="Try this assistant request again." type="button" className="text-button" onClick={retry}>
          Retry
        </TipButton>
      </Alert>
    );
  const message =
    state === 'viewing'
      ? 'Chat is unavailable while viewing as someone else.'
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
}: Draft & {
  questions: string[];
  waiting: boolean;
  loading?: boolean;
  error: string;
  send: () => void;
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
        <ActionWithTip id="assistant.send">
          <button
            className="button primary small"
            type="submit"
            disabled={loading || waiting || !draft.trim()}
          >
            Send
          </button>
        </ActionWithTip>
      </div>
      <p id="assistant-privacy" className="assistant-note">
        AI can be wrong. Check before you act. What you type, and website quotes that may include
        names, are sent to the AI provider. Call prep also uses this company’s hand-off and last
        call note. Reply help uses the latest reply with quotes, signatures and known contact
        details removed. The AI receives only the number of tasks due. Task titles appear only
        in the panel. Practice uses only this company’s
        website quotes and the current practice conversation. Answer lookup uses approved questions,
        brands and tags.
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
}: Page & Draft & { notice: ReactNode }) {
  const base = `/projects/${context.project_id}/assistant`;
  const [threadId, setThreadId] = useState<string | null>(null);
  const [history, setHistory] = useState<History>({ messages: [], next_before: null });
  const [changes, setChanges] = useState<{ actions: Action[]; next_before: number | null } | null>(
    null,
  );
  const [list, setList] = useState<Threads | null>(null);
  const [busy, setBusy] = useState<'sending' | 'loading' | null>(null);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const key = requestKey(context, accountId, null, threadId);
  useLayoutEffect(() => {
    setBusy(null);
    setError('');
    return () => pending.current?.abort();
  }, [key]);

  const latest = useRef<HTMLDivElement>(null);
  const last = history.messages.at(-1);
  useLayoutEffect(() => {
    if (last) latest.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);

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
    setChanges(null);
    setThreadId(id);
    setHistory(page);
    setList(null);
    setError('');
  }

  function send(request?: BriefRequest) {
    const { view } = context;
    const company_id = request?.company_id ?? context.company_id;
    const text = request?.text ?? draft;
    const body = json({
      thread_id: request ? null : threadId,
      text,
      context: { view, company_id },
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    });
    void run<{ thread_id: string; message: Message }>(
      '/messages',
      { method: 'POST', body },
      ({ thread_id, message }) => {
        const person: Message = { author: 'person', content: text, links: [] };
        const previous = request ? { messages: [], next_before: null } : history;
        show(thread_id, { ...previous, messages: [...previous.messages, person, message] });
        if (!request) setDraft('');
      },
    );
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
      {!messages.length && children}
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
              onClick={() => show(null, { messages: [], next_before: null })}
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
              <ActionCard key={action.id} action={action} base={base} onChanged={onChanged} />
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
            {messages.map((message, i) =>
              message.author === 'person' ? (
                <p key={i} className="assistant-question">
                  {message.content}
                </p>
              ) : (
                <div key={message.action?.id ?? i} ref={i === messages.length - 1 ? latest : null}>
                  <Answer {...message} />
                  {message.author === 'assistant' && typeof message.id === 'number' && (
                    <FeedbackButtons projectId={context.project_id} messageId={message.id} />
                  )}
                  {message.action &&
                    (canAssign || message.action.change || message.action.company) && (
                      <ActionCard action={message.action} base={base} onChanged={onChanged} />
                    )}
                </div>
              ),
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
        <Composer
          draft={draft}
          setDraft={setDraft}
          questions={messages.length ? [] : suggestions(context)}
          waiting={busy === 'sending'}
          loading={busy === 'loading'}
          error={error}
          send={send}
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
  if (status.reason === 'not_allowed') return notice;
  return <Conversation key={page.context.company_id} notice={notice} {...page} />;
}
