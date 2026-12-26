import { useReplyReview } from './SendGate';
import { TipButton } from './ui/InfoTip';
import type { VoiceKitFlags } from '../shared/brand-voice';
import { useViewAs } from './ViewAs';
import { VoiceWarnings } from './VoiceWarnings';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Reply, RefreshCw, Send, Sparkles } from 'lucide-react';
import type { IncomingMessage, ReplyCategory } from '../shared/mailbox';
import { api, json } from './api';
import { ActionWithTip, Alert, Badge, EmptyState, FormField, ListLoadError, Spinner } from './ui';
import './EmailTab.css';
import './WorkspaceLists.css';

const categoryLabels: Record<ReplyCategory, string> = {
  INTERESTED: 'Interested',
  QUESTION: 'Question',
  REFERRAL: 'Referral',
  NOT_NOW: 'Not now',
  NOT_INTERESTED: 'Not interested',
  OUT_OF_OFFICE: 'Out of office',
  UNSUBSCRIBE: 'Unsubscribe request',
};

function ReplyCategoryBadge({ message }: { message: IncomingMessage }) {
  const category = message.reply_category;
  if (!category) return null;
  const text =
    category === 'OUT_OF_OFFICE' && message.ooo_return_date
      ? `Out of office · snoozed until ${message.ooo_return_date}`
      : categoryLabels[category];
  return <span className={'reply-badge reply-badge--' + category.toLowerCase()}>{text}</span>;
}

export function ReplyForm({
  base,
  message,
  onSent,
  defaultOpen = false,
  draftLabel = 'Draft reply (AI)',
}: {
  base: string;
  message: { id: number; from_email: string; subject: string };
  onSent: () => void;
  defaultOpen?: boolean;
  draftLabel?: string;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const writeTip = readOnly ? readOnlyTip : undefined;
  const [opened, setOpened] = useState(defaultOpen),
    [body, setBody] = useState(''),
    [aiNotes, setAiNotes] = useState('');
  const [busy, setBusy] = useState(false),
    [drafting, setDrafting] = useState(false),
    [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const [flags, setFlags] = useState<VoiceKitFlags>();
  async function draftReply() {
    if (readOnly) return;
    setDrafting(true);
    setSent(false);
    setError('');
    try {
      const result = await api<{ reply: string; notes: string; voice_flags: VoiceKitFlags }>(
        `${base}/incoming/${message.id}/suggest-reply`,
        { method: 'POST', body: json({}) },
      );
      setFlags(result.voice_flags);
      setBody(result.reply);
      setAiNotes(result.notes || '');
      setOpened(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDrafting(false);
    }
  }

  const reply = {
    to: message.from_email,
    subject: ('Re: ' + (message.subject || 'Your message').replace(/^re:\s*/i, '')).slice(0, 200),
    body,
    reply_to_message_id: message.id,
  };
  const review = useReplyReview(base, reply);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (readOnly) return;
    setBusy(true);
    setError('');
    try {
      if (!review.reviewed) return await review.review();
      await api(base + '/email', {
        method: 'POST',
        body: json({ ...reply, reviewed: review.reviewed }),
      });
      review.reset();
      setSent(true);
      if (!defaultOpen) setOpened(false);
      setBody('');
      setAiNotes('');
      onSent();
    } catch (e) {
      review.reset();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mail-reply">
      {sent && <p role="status">Reply sent and added to this lead’s email history.</p>}
      {error && <Alert>{error}</Alert>}
      {!opened ? (
        <div className="reply-form-triggers">
          <TipButton
            tip="Open a reply to this message."
            className="button secondary"
            title={writeTip}
            disabled={readOnly || !message.from_email}
            onClick={() => {
              setOpened(true);
              setSent(false);
            }}
          >
            <Reply size={15} /> Reply
          </TipButton>
          <TipButton
            tip="Suggest a response for you to review."
            type="button"
            className="button secondary"
            disabled={readOnly || !message.from_email || drafting}
            onClick={() => void draftReply()}
            title={writeTip ?? 'Drafts a suggested reply for your review. Nothing is sent until you click Send reply.'}
          >
            {drafting ? (
              <Spinner text="Drafting…" />
            ) : (
              <>
                <Sparkles size={15} /> {draftLabel}
              </>
            )}
          </TipButton>
        </div>
      ) : (
        <form onSubmit={send}>
          <FormField label="Reply to">
            <input value={message.from_email} readOnly />
          </FormField>
          <FormField label="Your reply">
            <textarea
              rows={6}
              required
              minLength={20}
              maxLength={20000}
              value={body}
              title={writeTip}
              disabled={readOnly || busy || drafting}
              onChange={(e) => setBody(e.target.value)}
            />
          </FormField>
          {review.preview}
          <VoiceWarnings flags={flags} />
          {aiNotes && <p className="reply-ai-note">AI draft note: {aiNotes}</p>}
          <p className="muted">
            Sends through this project&apos;s mailbox. Recipient limits and opt-outs still apply.
          </p>
          <div className="form-actions">
            <TipButton
              tip="Suggest a response for you to review."
              className="button secondary"
              type="button"
              title={writeTip}
              disabled={readOnly || busy || drafting}
              onClick={() => void draftReply()}
            >
              {drafting ? (
                <Spinner text="Drafting…" />
              ) : (
                <>
                  <Sparkles size={14} /> {draftLabel}
                </>
              )}
            </TipButton>
            {!defaultOpen && (
              <button
                className="button secondary"
                type="button"
                disabled={busy || drafting}
                onClick={() => setOpened(false)}
              >
                Close reply
              </button>
            )}
            <TipButton
              tip={review.reviewed ? 'Send your response to this message.' : 'Review the final reply and signature.'}
              className="button primary"
              title={writeTip}
              disabled={readOnly || busy || drafting || body.trim().length < 20}
            >
              <Send size={15} />
              {busy ? 'Working…' : review.reviewed ? 'Send reply' : 'Review reply'}
            </TipButton>
          </div>
        </form>
      )}
    </div>
  );
}

export function IncomingReplies({
  base,
  onSent,
  readOnly = false,
  onGiveToSales,
  highlightMessageId,
}: {
  base: string;
  onSent: () => void;
  readOnly?: boolean;
  onGiveToSales?: (message: IncomingMessage) => void;
  highlightMessageId?: number | null;
}) {
  const [rawMessages, setMessages] = useState<IncomingMessage[]>([]),
    [error, setError] = useState('');
  const [loading, setLoading] = useState(true),
    [refresh, setRefresh] = useState(0);
  const [loadedBase, setLoadedBase] = useState('');
  const [loadError, setLoadError] = useState('');
  const [more, setMore] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const loaded = loadedBase === base;
  const messages = loaded ? rawMessages : [];
  const prevBase = useRef(base);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    if (prevBase.current !== base) {
      prevBase.current = base;
      setError('');
    }
    api<IncomingMessage[]>(base + '/incoming')
      .then((items) => {
        if (!cancelled) {
          setMessages(items);
          setMore(items.length === 30);
          setLoadedBase(base);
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
  }, [base, refresh]);

  useEffect(() => {
    if (!highlightMessageId || loading) return;
    const el = document.getElementById('incoming-reply-' + highlightMessageId);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlightMessageId, loading, messages.length]);

  async function classify(messageId: number) {
    setAnalyzingId(messageId);
    setError('');
    try {
      const updated = await api<IncomingMessage>(`${base}/incoming/${messageId}/analyze`, {
        method: 'POST',
        body: json({}),
      });
      setMessages((current) => current.map((item) => (item.id === updated.id ? updated : item)));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAnalyzingId(null);
    }
  }

  return (
    <section className="incoming-replies">
      <div className="section-title">
        <h3>Incoming replies {!loading && loaded && <Badge>{messages.length}</Badge>}</h3>
        <ActionWithTip id="inbox.refresh">
          <button className="button secondary small" onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw size={14} /> Refresh replies
          </button>
        </ActionWithTip>
      </div>
      {error && <Alert>{error}</Alert>}
      {loadError && messages.length > 0 && (
        <ListLoadError
          what="incoming replies"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {loading && !loaded ? (
        <Spinner text="Loading replies…" />
      ) : loadError && !messages.length ? (
        <ListLoadError
          what="incoming replies"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            setRefresh((n) => n + 1);
          }}
        />
      ) : (
        !messages.length && (
          <EmptyState title="No linked incoming messages yet.">
            An administrator connects this project&apos;s inbox on its Mailbox screen.
          </EmptyState>
        )
      )}
      {messages.map((message) => (
        <details
          className="mail-thread"
          key={message.id}
          id={'incoming-reply-' + message.id}
          open={highlightMessageId === message.id || undefined}
        >
          <summary>
            <div className="reply-summary-head">
              <strong>{message.subject}</strong>
              <ReplyCategoryBadge message={message} />
            </div>
            <span>
              {message.from_name || message.from_email} ·{' '}
              {new Date(message.received_at).toLocaleString()}
            </span>
          </summary>
          <div className="reply-meta-row">
            {message.reply_summary ? (
              <p className="reply-summary">{message.reply_summary}</p>
            ) : (
              <span className="muted">Not classified yet.</span>
            )}
            {!readOnly && (
              <div className="reply-form-triggers">
                {onGiveToSales && (
                  <ActionWithTip id="inbox.give_to_sales">
                    <button
                      type="button"
                      className="button primary small"
                      onClick={() => onGiveToSales(message)}
                    >
                      <ArrowRight size={13} />
                      Give to Sales
                    </button>
                  </ActionWithTip>
                )}
                <TipButton
                  tip="Analyze the intent of this response."
                  type="button"
                  className="button secondary small"
                  disabled={analyzingId === message.id}
                  onClick={() => void classify(message.id)}
                >
                  {analyzingId === message.id ? (
                    <Spinner text="Classifying…" />
                  ) : (
                    <>
                      <Sparkles size={13} />
                      {message.reply_category ? 'Re-classify (AI)' : 'Classify (AI)'}
                    </>
                  )}
                </TipButton>
              </div>
            )}
          </div>
          <p className="preserve-text">{message.body}</p>
          {message.notice && <p className="muted">{message.notice}</p>}
          {!readOnly && <ReplyForm base={base} message={message} onSent={onSent} />}
        </details>
      ))}
      {loaded && more && messages.length > 0 && (
        <button
          className="button secondary"
          disabled={loading}
          onClick={async () => {
            const lastId = messages.at(-1)?.id;
            if (lastId === undefined) return;
            const reqBase = base;
            setLoading(true);
            setError('');
            try {
              const items = await api<IncomingMessage[]>(
                reqBase + '/incoming?before=' + lastId,
              );
              if (prevBase.current !== reqBase) return;
              setMessages((current) => [...current, ...items]);
              setMore(items.length === 30);
            } catch (e) {
              if (prevBase.current === reqBase) setError((e as Error).message);
            } finally {
              if (prevBase.current === reqBase) setLoading(false);
            }
          }}
        >
          Older replies
        </button>
      )}
    </section>
  );
}
