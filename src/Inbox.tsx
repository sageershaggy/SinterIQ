import { TipButton } from './ui/InfoTip';
import { useEffect, useMemo, useState } from 'react';
import { lastSeen, projectScope, rememberSeen, withoutChannels } from './lastSeen';
import { ArrowUpRight, Check, Mail, RefreshCw } from 'lucide-react';
import type { InboxFilter, InboxItem, InboxResponse } from '../shared/inbox';
import type { IncomingMessage, ReplyCategory } from '../shared/mailbox';
import type { Lead, Project, User } from '../shared/types';
import { pageHelp } from '../shared/page-help';
import { api, discardSeenOnError, json } from './api';
import { GiveToSalesDialog, type HandoffOrigin } from './GiveToSales';
import { ReplyForm } from './IncomingReplies';
import { leadLink } from './navigation';
import { ActionWithTip, Alert, Badge, ListLoadError, PageHeader, PageHelp, RefreshLine, Skeleton, Tabs } from './ui';
import { useViewAs } from './ViewAs';
import './EmailTab.css';
import './Inbox.css';
import './WorkspaceLists.css';

const PAGE_SIZE = 30;

const TABS: ReadonlyArray<readonly [InboxFilter, string]> = [
  ['waiting', 'Waiting'],
  ['interested', 'Interested'],
  ['all', 'All'],
];

const categoryChipLabels: Record<ReplyCategory, string> = {
  INTERESTED: 'Interested',
  QUESTION: 'Question',
  REFERRAL: 'Referral',
  NOT_NOW: 'Not now',
  NOT_INTERESTED: 'Not interested',
  OUT_OF_OFFICE: 'OOO',
  UNSUBSCRIBE: 'Unsubscribe',
};

function targetLine(minutes: number): string {
  if (minutes > 0 && minutes % 60 === 0) {
    const hrs = minutes / 60;
    return `Target: reply within ${hrs} working ${hrs === 1 ? 'hour' : 'hours'}`;
  }
  return `Target: reply within ${minutes} working minutes`;
}

function CategoryChip({
  category,
  oooReturnDate,
}: {
  category: ReplyCategory | '';
  oooReturnDate?: string | null;
}) {
  if (!category) return null;
  const text =
    category === 'OUT_OF_OFFICE' && oooReturnDate
      ? `OOO · until ${oooReturnDate}`
      : categoryChipLabels[category];
  return <span className={'reply-badge reply-badge--' + category.toLowerCase()}>{text}</span>;
}

/** `paused` waits before asking. Only the list is kept: messages can hold contact details in their text. */
function useInboxData<T extends InboxResponse | IncomingMessage[]>(viewer: string, url: string, refresh: number, paused = false) {
  const key = viewer + ':' + url;
  const request = useMemo(() => ({ key, refresh }), [key, refresh]);
  const [answer, setAnswer] = useState<{ request: typeof request; data?: T; error?: string }>();
  useEffect(() => {
    if (!url || paused) return;
    let cancelled = false;
    api<T>(url)
      .then((data) => {
        if (cancelled) return;
        if (!Array.isArray(data))
          rememberSeen(key, { ...data, items: data.items.map((item) => ({ ...withoutChannels(item), snippet: '' })) });
        setAnswer({ request, data });
      })
      .catch((e) => {
        if (cancelled) return;
        const refused = discardSeenOnError(viewer + ':', e);
        setAnswer((prev) => ({
          request,
          data: !refused && prev?.request.key === key ? prev.data : undefined,
          error: e.message,
        }));
      });
    return () => {
      cancelled = true;
    };
  }, [request, key, url, viewer, paused]);
  const kept = url ? lastSeen<T>(key) : undefined;
  return {
    data: (answer?.request.key === key ? answer.data : undefined) ?? kept,
    loading: !!url && !paused && answer?.request !== request,
    error: answer?.request === request ? answer.error : undefined,
  };
}

export default function Inbox({
  focusQuery = '',
  project,
  user,
  notify,
  onChange,
}: {
  focusQuery?: string;
  project: Project;
  user: User;
  notify: (message: string) => void;
  onChange: () => void;
}) {
  const { viewAs, readOnly, readOnlyTip } = useViewAs();
  const writeTip = readOnly ? readOnlyTip : undefined;
  const isManager = user.role === 'admin';
  const [filter, setFilter] = useState<InboxFilter>('waiting');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  const [triageBusy, setTriageBusy] = useState(false);

  const [handoffState, setHandoffState] = useState<{
    lead: Lead;
    origin: HandoffOrigin;
    company: string;
  } | null>(null);

  const viewer = projectScope(project, 'inbox') + `${user.id}:${viewAs?.id ?? ''}`;
  const listUrl = `/projects/${project.id}/inbox?filter=${filter}&page=${page}${focusQuery ? '&' + focusQuery : ''}`;
  const { data, loading, error: loadError } = useInboxData<InboxResponse>(viewer, listUrl, refresh);
  const items = data?.items ?? [];
  const selected = items.find((item) => item.id === selectedId) ?? items[0] ?? null;
  // Keep reading the same reply when a newer one arrives at the top of the list.
  useEffect(() => {
    if (data) setSelectedId(selected?.id ?? null);
  }, [data, selected?.id]);
  const threadUrl = selected ? `/projects/${project.id}/leads/${selected.lead_id}/incoming` : '';
  // The list says whose replies these are. A thread is only read once it has answered.
  const { data: thread, loading: threadAsking, error: threadError } =
    useInboxData<IncomingMessage[]>(viewer, threadUrl, refresh, loading || !!loadError);
  const threadLoading = loading || threadAsking;
  const visibleThread = thread ?? [];
  const rowsLocked = readOnly || loading || !!loadError || threadLoading || !!threadError;
  const selectedFullMessage = selected
    ? (visibleThread.find((m) => m.id === selected.id) ?? null)
    : null;

  async function classify(item: InboxItem, category: ReplyCategory) {
    setTriageBusy(true);
    setError('');
    try {
      await api<IncomingMessage>(
        `/projects/${project.id}/leads/${item.lead_id}/incoming/${item.id}`,
        {
          method: 'PATCH',
          body: json({ reply_category: category }),
        },
      );
      setRefresh((n) => n + 1);
      if (category === 'INTERESTED') {
        if (!item.handed_off) {
          const lead = await api<Lead>(`/projects/${project.id}/leads/${item.lead_id}`);
          const replyText = (selectedFullMessage?.body || item.snippet || '').trim().slice(0, 4000);
          setHandoffState({
            lead,
            origin: { kind: 'reply', id: item.id, text: replyText },
            company: item.company,
          });
        } else {
          notify('Marked interested.');
        }
      } else if (category === 'UNSUBSCRIBE') {
        notify('Unsubscribe recorded. Future emails to this address are blocked.');
      } else if (category === 'NOT_NOW') {
        notify('Marked not now.');
      } else if (category === 'NOT_INTERESTED') {
        notify('Marked not interested.');
      } else if (category === 'QUESTION') {
        notify('Marked question.');
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTriageBusy(false);
    }
  }

  async function markHandled(item: InboxItem) {
    setTriageBusy(true);
    setError('');
    try {
      await api(`/projects/${project.id}/inbox/${item.id}/handled`, {
        method: 'POST',
        body: json({}),
      });
      notify('Marked as handled.');
      setRefresh((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTriageBusy(false);
    }
  }

  async function removeAutoBlock(item: InboxItem) {
    setTriageBusy(true);
    setError('');
    try {
      await api(`/projects/${project.id}/leads/${item.lead_id}/incoming/${item.id}/remove-block`, {
        method: 'POST',
        body: json({}),
      });
      notify('Automatic email block removed. Stopped sequences stay stopped.');
      setRefresh((n) => n + 1);
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTriageBusy(false);
    }
  }

  const counts = data?.counts ?? { waiting: 0, interested: 0, all: 0 };
  const targetMinutes = data?.target.minutes ?? 120;
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  const ownedItems = isManager ? items.filter((item) => item.assigned_to !== null) : items;
  const unownedItems = isManager ? items.filter((item) => item.assigned_to === null) : [];

  function renderRow(item: InboxItem) {
    const isSel = selected?.id === item.id;
    return (
      <TipButton
        tip="Read this conversation and see response options."
        key={item.id}
        type="button"
        role="option"
        aria-selected={isSel}
        className={'inbox-row' + (isSel ? ' is-selected' : '')}
        onClick={() => setSelectedId(item.id)}
      >
        <div className="inbox-row-top">
          <span className="inbox-row-company">{item.company}</span>
          <span className={'inbox-wait-chip' + (item.late ? ' is-late' : '')}>
            {item.wait_label}
          </span>
        </div>
        <div className="inbox-row-meta">
          <span className="inbox-row-sender">{item.from_name || item.from_email}</span>
          <CategoryChip category={item.reply_category} oooReturnDate={item.ooo_return_date} />
        </div>
        {isManager && (
          <div className="inbox-row-owner">
            <span>Owner: {item.owner_name || 'No owner'}</span>
            {item.handed_off && <span className="muted">With Sales</span>}
          </div>
        )}
        <div className="inbox-row-snippet">{item.snippet || item.subject}</div>
      </TipButton>
    );
  }

  return (
    <div className="inbox-page">
      <PageHeader
        icon={<Mail size={20} />}
        object={project.name}
        helpId="inbox"
        helpRole={user.role}
        title={
          <>
            Inbox{' '}
            {data && (
              <Badge tone={counts.waiting ? 'warning' : 'neutral'}>{counts.waiting} waiting</Badge>
            )}
          </>
        }
        meta={targetLine(targetMinutes)}
        actions={
          <ActionWithTip id="inbox.refresh">
            <button
              type="button"
              className="button primary"
              disabled={loading}
              onClick={() => setRefresh((n) => n + 1)}
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </ActionWithTip>
        }
      />

      {error && <Alert>{error}</Alert>}
      {loadError && items.length > 0 && (
        <ListLoadError
          what="replies"
          error={loadError}
          onRetry={() => setRefresh((n) => n + 1)}
        />
      )}

      <Tabs
        label="Inbox filters"
        value={filter}
        onChange={(key) => {
          setFilter(key as InboxFilter);
          setPage(1);
          setSelectedId(null);
          if (key === filter && page === 1) {
            if (loadError) setRefresh((n) => n + 1);
          }
        }}
        tabs={TABS.map(([id, label]) => ({
          id,
          label: data ? label + ' (' + counts[id] + ')' : label,
          hint: pageHelp[`inbox:${id}`].short,
          content:
            id === filter ? (
              <>
                <PageHelp id={`inbox:${id}`} role={user.role} compact />
                <div className="inbox-layout">
                <section className="inbox-list-panel" aria-label="Replies list">
                  <RefreshLine active={loading && !!data} />
                  {isManager && items.length > 0 && (
                    <div className="inbox-list-head">
                      <span>Company &amp; Owner</span>
                      <span>Wait</span>
                    </div>
                  )}
                  {loading && !data ? (
                    <div className="inbox-empty-pane">
                      <Skeleton text="Loading replies…" />
                    </div>
                  ) : loadError && items.length === 0 ? (
                    <ListLoadError
                      what="replies"
                      error={loadError}
                      onRetry={() => setRefresh((n) => n + 1)}
                    />
                  ) : items.length === 0 ? (
                    <div className="inbox-empty-pane">
                      {filter === 'waiting' ? 'No replies waiting.' : 'No replies in this view.'}
                    </div>
                  ) : (
                    <div className="inbox-list" role="listbox" aria-label="Inbox replies">
                      {ownedItems.map(renderRow)}
                      {isManager && unownedItems.length > 0 && (
                        <>
                          <div className="inbox-group-heading">
                            <span>No owner</span>
                            <span>{unownedItems.length}</span>
                          </div>
                          {unownedItems.map(renderRow)}
                        </>
                      )}
                    </div>
                  )}
                  {totalPages > 1 && (
                    <div className="inbox-pager">
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                      >
                        Previous
                      </button>
                      <span className="muted">
                        Page {page} of {totalPages}
                      </span>
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      >
                        Next
                      </button>
                    </div>
                  )}
                </section>

                <section className="inbox-reading-pane" aria-label="Reply thread">
                  {!selected ? (
                    <div className="inbox-empty-pane">
                      {loadError || (loading && !data)
                        ? null
                        : filter === 'waiting'
                          ? 'No replies waiting.'
                          : 'Select a reply to read the thread.'}
                    </div>
                  ) : (
                    <>
                      <div className="inbox-reading-head">
                        <div className="inbox-reading-title">
                          <h2>
                            <span>{selected.company}</span>
                            <span className={'inbox-wait-chip' + (selected.late ? ' is-late' : '')}>
                              {selected.wait_label}
                            </span>
                          </h2>
                          <div className="inbox-reading-sub">
                            {selected.subject} · {selected.from_name || selected.from_email}
                            {selected.from_email && ` (${selected.from_email})`}
                            {isManager && ` · Owner: ${selected.owner_name || 'No owner'}`}
                          </div>
                        </div>
                        <a
                          className="button secondary small"
                          href={leadLink(project.id, selected.lead_id, 'outreach', false, 'email')}
                        >
                          Open company <ArrowUpRight size={14} />
                        </a>
                      </div>

                      {threadError && (
                        <div style={{ padding: '12px 18px 0' }}>
                          <ListLoadError
                            what="thread"
                            error={threadError}
                            onRetry={() => setRefresh((n) => n + 1)}
                          />
                        </div>
                      )}

                      <div className="inbox-thread-list">
                        <RefreshLine active={threadLoading && !!thread} />
                        {threadLoading && !thread ? (
                          <Skeleton shape="lines" text="Loading thread…" />
                        ) : (threadError || loadError) && visibleThread.length === 0 ? null : visibleThread.length === 0 ? (
                          <p className="muted">No messages found on this company.</p>
                        ) : (
                          visibleThread.map((msg) => (
                            <article
                              key={msg.id}
                              className={
                                'inbox-thread-msg' + (msg.id === selected.id ? ' is-current' : '')
                              }
                            >
                              <div className="inbox-thread-msg-head">
                                <strong>
                                  {msg.from_name || msg.from_email}
                                  {msg.from_name && msg.from_email ? ` (${msg.from_email})` : ''}
                                </strong>
                                <span className="muted">
                                  {new Date(msg.received_at).toLocaleString()}
                                </span>
                              </div>
                              <div className="inbox-reading-sub" style={{ marginBottom: 6 }}>
                                {msg.subject}
                              </div>
                              <p className="preserve-text">{msg.body}</p>
                              {msg.reply_summary && <p className="reply-summary" role="status">{msg.reply_summary}</p>}
                              {msg.notice && <p className="muted">{msg.notice}</p>}
                            </article>
                          ))
                        )}
                      </div>

                      {!selected.is_delivery_report && (
                        <fieldset className="inbox-reply-box" disabled={rowsLocked}>
                          <ReplyForm
                            key={threadUrl + ':' + selected.id}
                            base={`/projects/${project.id}/leads/${selected.lead_id}`}
                            message={{
                              id: selected.id,
                              from_email: selected.from_email,
                              subject: selected.subject,
                            }}
                            defaultOpen
                            draftLabel="Draft with AI"
                            onSent={() => {
                              notify('Reply sent.');
                              setRefresh((n) => n + 1);
                              onChange();
                            }}
                          />
                        </fieldset>
                      )}
                    </>
                  )}
                </section>

                <aside className="inbox-triage-pane" aria-label="Reply actions">
                  {!selected ? (
                    loadError || (loading && !data) ? null : (
                      <p className="muted">Select a reply to classify it or mark it handled.</p>
                    )
                  ) : (
                    <>
                      <div className="inbox-triage-head">
                        <h3>Classify</h3>
                        {selected.reply_category ? (
                          <CategoryChip
                            category={selected.reply_category}
                            oooReturnDate={selected.ooo_return_date}
                          />
                        ) : (
                          <span className="muted">
                            {selected.waiting ? 'Waiting' : selected.wait_label}
                          </span>
                        )}
                      </div>

                      {selectedFullMessage?.reply_summary && <p className="reply-summary" role="status">{selectedFullMessage.reply_summary}</p>}
                      {selected.is_delivery_report ? (
                        <p className="muted">Delivery failure reports cannot be classified.</p>
                      ) : (
                        <div className="inbox-triage-buttons">
                          {selected.handed_off ? (
                            <div className="inbox-with-sales">
                              <span>With Sales</span>
                              <a
                                className="text-button"
                                href={leadLink(project.id, selected.lead_id, 'profile')}
                              >
                                View
                              </a>
                            </div>
                          ) : (
                            <ActionWithTip id="inbox.triage_interested">
                              <button
                                type="button"
                                className={
                                  'inbox-triage-btn is-interested' +
                                  (selected.reply_category === 'INTERESTED' ? ' is-active' : '')
                                }
                                title={writeTip}
                                disabled={rowsLocked || triageBusy}
                                onClick={() => void classify(selected, 'INTERESTED')}
                              >
                                <span>Interested</span>
                                {selected.reply_category === 'INTERESTED' && <Check size={14} />}
                              </button>
                            </ActionWithTip>
                          )}

                          <ActionWithTip id="inbox.triage_question">
                            <button
                              type="button"
                              className={
                                'inbox-triage-btn' +
                                (selected.reply_category === 'QUESTION' ? ' is-active' : '')
                              }
                              title={writeTip}
                              disabled={rowsLocked || triageBusy}
                              onClick={() => void classify(selected, 'QUESTION')}
                            >
                              <span>Question</span>
                              {selected.reply_category === 'QUESTION' && <Check size={14} />}
                            </button>
                          </ActionWithTip>

                          <ActionWithTip id="inbox.triage_not_now">
                            <button
                              type="button"
                              className={
                                'inbox-triage-btn' +
                                (selected.reply_category === 'NOT_NOW' ? ' is-active' : '')
                              }
                              title={writeTip}
                              disabled={rowsLocked || triageBusy}
                              onClick={() => void classify(selected, 'NOT_NOW')}
                            >
                              <span>Not now</span>
                              {selected.reply_category === 'NOT_NOW' && <Check size={14} />}
                            </button>
                          </ActionWithTip>

                          <ActionWithTip id="inbox.triage_not_interested">
                            <button
                              type="button"
                              className={
                                'inbox-triage-btn' +
                                (selected.reply_category === 'NOT_INTERESTED' ? ' is-active' : '')
                              }
                              title={writeTip}
                              disabled={rowsLocked || triageBusy}
                              onClick={() => void classify(selected, 'NOT_INTERESTED')}
                            >
                              <span>Not interested</span>
                              {selected.reply_category === 'NOT_INTERESTED' && <Check size={14} />}
                            </button>
                          </ActionWithTip>

                          <ActionWithTip id="inbox.triage_unsubscribe">
                            <button
                              type="button"
                              className={
                                'inbox-triage-btn is-danger' +
                                (selected.reply_category === 'UNSUBSCRIBE' ? ' is-active' : '')
                              }
                              title={writeTip}
                              disabled={rowsLocked || triageBusy}
                              onClick={() => void classify(selected, 'UNSUBSCRIBE')}
                            >
                              <span>Unsubscribe</span>
                              {selected.reply_category === 'UNSUBSCRIBE' && <Check size={14} />}
                            </button>
                          </ActionWithTip>

                          {isManager && selected.auto_suppressed && (
                            <ActionWithTip id="inbox.remove_auto_block">
                              <button
                                type="button"
                                className="inbox-triage-btn"
                                title={writeTip}
                                disabled={rowsLocked || triageBusy}
                                onClick={() => void removeAutoBlock(selected)}
                              >
                                <span>Remove this block</span>
                              </button>
                            </ActionWithTip>
                          )}

                          <div className="inbox-triage-divider" />

                          <ActionWithTip id="inbox.mark_handled">
                            <button
                              type="button"
                              className="inbox-triage-btn"
                              title={writeTip}
                              disabled={rowsLocked || triageBusy || selected.handled_at !== null}
                              onClick={() => void markHandled(selected)}
                            >
                              <span>
                                {selected.handled_at !== null ? 'Handled' : 'Mark as handled'}
                              </span>
                              {selected.handled_at !== null && <Check size={14} />}
                            </button>
                          </ActionWithTip>
                        </div>
                      )}
                    </>
                  )}
                </aside>
              </div>
              </>
            ) : null,
        }))}
      />

      {!readOnly && handoffState && (
        <GiveToSalesDialog
          projectId={project.id}
          lead={handoffState.lead}
          origin={handoffState.origin}
          fromStage={handoffState.lead.stage ?? selected?.stage}
          onClose={() => {
            const company = handoffState.company;
            setHandoffState(null);
            notify(`Marked interested. ${company} is waiting to be given to Sales.`);
          }}
          onGiven={(_handoff, toast) => {
            setHandoffState(null);
            notify(toast);
            setRefresh((n) => n + 1);
            onChange();
          }}
        />
      )}
    </div>
  );
}
