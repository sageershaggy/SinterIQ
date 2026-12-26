import { ConfirmAddress } from './SendGate';
import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Pencil, RefreshCw, XCircle } from 'lucide-react';
import {
  recipientLocalParts,
  recipientLocalToUtcMs,
  recipientZone,
  type ScheduledEmailItem,
  type ScheduledEmailStatus,
  formatScheduledTime,
} from '../shared/send-later';
import { api, cancelRequest, endRequest, json, startRequest } from './api';
import {
  ActionWithTip,
  Alert,
  Badge,
  DataTable,
  EmptyState,
  ListLoadError,
  Modal,
  PageHelp,
  Spinner,
  TipButton,
} from './ui';
import { RichEmailEditor } from './RichEmailEditor';
import { useViewAs } from './ViewAs';
import './C4EmailTools.css';

const outboxStatusLabels: Record<string, string> = {
  SCHEDULED: 'Scheduled',
  SENDING: 'Sending',
  SENT: 'Sent',
  BLOCKED: 'Blocked',
  CANCELLED: 'Cancelled',
};

const STATUS_TABS: Array<{ id: ScheduledEmailStatus; label: string; hint: string }> = [
  { id: 'SCHEDULED', label: 'Scheduled', hint: 'Emails queued to send at the chosen recipient working hour.' },
  { id: 'SENDING', label: 'Sending / unconfirmed', hint: 'Emails currently being dispatched or awaiting confirmation.' },
  { id: 'BLOCKED', label: 'Blocked', hint: 'Scheduled emails stopped by a safety check before delivery.' },
  { id: 'SENT', label: 'Sent', hint: 'Scheduled emails accepted for sending. Delivery to the inbox is unconfirmed.' },
  { id: 'CANCELLED', label: 'Cancelled', hint: 'Scheduled emails cancelled before sending.' },
];

export function OutboxPanel({
  projectId,
  notify,
}: {
  projectId: number;
  notify?: (msg: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const base = `/projects/${projectId}`;
  const [status, setStatus] = useState<ScheduledEmailStatus>('SCHEDULED');
  const [items, setItems] = useState<ScheduledEmailItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');

  // Edit/reschedule modal
  const [editing, setEditing] = useState<ScheduledEmailItem | null>(null);
  const [editSubject, setEditSubject] = useState('');
  const [editHtml, setEditHtml] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editTime, setEditTime] = useState('09:00');
  const [editOffset, setEditOffset] = useState('UTC');
  const [loadError, setLoadError] = useState('');
  const [loadedScope, setLoadedScope] = useState('');
  const [loadedProject, setLoadedProject] = useState<number | null>(null);
  const activeReq = useRef<AbortController | null>(null);
  const currentScope = `${projectId}:${status}`;
  const sameScope = loadedScope === currentScope;
  const loaded = loadedProject === projectId;
  const visibleItems = sameScope ? items : [];

  async function load(targetStatus = status) {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const res = await api<{ items: ScheduledEmailItem[]; counts: Record<string, number> }>(
        `${base}/outbox?status=${targetStatus}`,
        { signal: controller.signal },
      );
      if (activeReq.current === controller) {
        setItems(res.items || []);
        setCounts(res.counts || {});
        setLoadedScope(`${projectId}:${targetStatus}`);
        setLoadedProject(projectId);
        setLoadError('');
        setError('');
      }
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller) {
        setLoadError((e as Error).message);
      }
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }

  useEffect(() => {
    void load(status);
    return () => cancelRequest(activeReq);
  }, [projectId, status]);

  // The tab may change while an email is being cancelled.
  const reload = useRef(() => load(status));
  reload.current = () => load(status);

  const [review, setReview] = useState<{
    key: string;
    reviewed: string;
    to: string;
    subject: string;
    text: string;
  }>();
  const editKey = json([editing?.id, editSubject, editHtml]);
  const preview = review?.key === editKey ? review : undefined;

  function openEdit(item: ScheduledEmailItem) {
    const offsetHours = item.recipient_zone || recipientZone(item.lead_country);
    const local = recipientLocalParts(item.scheduled_for, offsetHours);
    setReview(undefined);
    setEditing(item);
    setEditSubject(item.subject);
    setEditHtml(item.html);
    setEditDate(local.date);
    setEditTime(local.time);
    setEditOffset(offsetHours);
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || readOnly) return;
    const utcMs = recipientLocalToUtcMs(editDate, editTime, editOffset);
    if (utcMs === null) {
      setError('Choose a valid date and time.');
      return;
    }
    setBusy('edit-' + editing.id);
    setError('');
    try {
      const url = `${base}/outbox/${editing.id}`;
      const changes = {
        revision: editing.revision,
        ...(!editing.ai_origin && editSubject !== editing.subject && { subject: editSubject }),
        ...(!editing.ai_origin && editHtml !== editing.html && { html: editHtml }),
        scheduled_for: new Date(utcMs).toISOString(),
      };
      if (!preview) {
        const result = await api<Omit<NonNullable<typeof review>, 'key'>>(url, {
          method: 'PUT',
          body: json({ ...changes, preview_only: true }),
        });
        setReview({ ...result, key: editKey });
        return;
      }
      const updated = await api<ScheduledEmailItem>(url, {
        method: 'PUT',
        body: json({ ...changes, reviewed: preview.reviewed }),
      });
      setItems((list) => list.map((it) => (it.id === updated.id ? updated : it)));
      setEditing(null);
      notify?.('Scheduled email updated');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function restoreItem(item: ScheduledEmailItem) {
    setBusy('restore-' + item.id);
    try {
      const { saved } = await api<{ saved: { revision: number } }>(
        `${base}/leads/${item.lead_id}/email/draft`,
      );
      if (saved.revision && !window.confirm('Replace your current draft with this Outbox message?'))
        return;
      await api(`${base}/outbox/${item.id}/restore`, {
        method: 'POST',
        body: json({ revision: saved.revision }),
      });
      notify?.('Message restored to drafts');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function cancelItem(item: ScheduledEmailItem, restoreDraft: boolean) {
    if (readOnly) return;
    setBusy('cancel-' + item.id);
    setError('');
    try {
      const result = await api<{ restored: boolean }>(`${base}/outbox/${item.id}/cancel`, {
        method: 'POST',
        body: json({ revision: item.revision, restore_draft: restoreDraft }),
      });
      notify?.(
        result.restored
          ? 'Cancelled and restored to draft'
          : 'Cancelled. Your existing draft is unchanged.',
      );
      await reload.current();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="c4-section">
      <PageHelp id="funnels:outbox" compact />
      {error && <Alert>{error}</Alert>}

      <div className="c4-toolbar">
        <div className="c4-subtabs" role="group" aria-label="Outbox status">
          {STATUS_TABS.map((t) => (
            <TipButton
              key={t.id}
              type="button"
              tip={t.hint}
              className={status === t.id ? 'is-active' : ''}
              onClick={() => setStatus(t.id)}
            >
              {loaded ? `${t.label} (${counts[t.id] ?? 0})` : t.label}
            </TipButton>
          ))}
        </div>
        <ActionWithTip id="sequences.outbox_refresh">
          <button
            type="button"
            className="button secondary small"
            disabled={loading}
            onClick={() => void load(status)}
          >
            <RefreshCw size={13} /> Refresh
          </button>
        </ActionWithTip>
      </div>

      {loadError && visibleItems.length > 0 && (
        <ListLoadError what="outbox" error={loadError} onRetry={() => void load(status)} />
      )}
      {loading && !sameScope ? (
        <Spinner text="Loading outbox…" />
      ) : loadError && visibleItems.length === 0 ? (
        <ListLoadError what="outbox" error={loadError} onRetry={() => void load(status)} />
      ) : visibleItems.length === 0 ? (
        <EmptyState title={`No ${status.toLowerCase()} emails`}>
          Use Send later in any company’s email composer to queue emails in the recipient’s working
          hours.
        </EmptyState>
      ) : (
        <DataTable
          label="Scheduled emails"
          head={
            <>
              <th>Company</th>
              <th>Recipient</th>
              <th>Subject</th>
              <th>Send time</th>
              <th>Status</th>
              <th>Sender</th>
              <th>Actions</th>
            </>
          }
        >
          {visibleItems.map((item) => {
            const tone =
              item.status === 'SENT'
                ? 'positive'
                : item.status === 'BLOCKED'
                  ? 'negative'
                  : item.status === 'SCHEDULED'
                    ? 'warning'
                    : 'neutral';
            return (
              <tr key={item.id}>
                <td data-label="Company">
                  <strong>{item.lead_name}</strong>
                  {item.brand_name && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      {item.brand_name}
                    </div>
                  )}
                </td>
                <td data-label="Recipient">{item.to_email}</td>
                <td data-label="Subject">
                  {item.contact_locked ? 'Contact locked' : item.subject}
                  {!readOnly && item.blocked_reason?.startsWith('Confirm this address') &&
                    <ConfirmAddress base={base + '/leads/' + item.lead_id} email={item.to_email} refresh={() => void load()} />}
                  {item.blocked_reason && (
                    <span className="c4-blocked-reason">{item.blocked_reason}</span>
                  )}
                </td>
                <td data-label="Send time">
                  <div>
                    <CalendarClock size={12} style={{ marginRight: 4 }} />
                    {formatScheduledTime(item)}
                  </div>
                  <small className="muted">{item.recipient_tz_label}</small>
                </td>
                <td data-label="Status">
                  <Badge tone={tone}>{outboxStatusLabels[item.status] ?? item.status}</Badge>
                </td>
                <td data-label="Sender">{item.created_by}</td>
                <td data-label="Actions">
                  {item.status === 'SCHEDULED' ? (
                    <div className="c4-row-actions">
                      <ActionWithTip id="sequences.outbox_edit">
                        <button
                          type="button"
                          className="text-button"
                          disabled={item.contact_locked || readOnly || Boolean(busy)}
                          title={readOnly ? readOnlyTip : 'Edit or reschedule'}
                          onClick={() => openEdit(item)}
                        >
                          <Pencil size={13} /> Edit / Reschedule
                        </button>
                      </ActionWithTip>
                      <ActionWithTip id="sequences.outbox_cancel">
                        <button
                          type="button"
                          className="text-button danger"
                          disabled={readOnly || Boolean(busy)}
                          title={readOnly ? readOnlyTip : 'Cancel and return to drafts'}
                          onClick={() => void cancelItem(item, true)}
                        >
                          <XCircle size={13} /> Cancel to draft
                        </button>
                      </ActionWithTip>
                    </div>
                  ) : item.can_restore &&
                    !item.contact_locked &&
                    ['BLOCKED', 'CANCELLED'].includes(item.status) ? (
                    <ActionWithTip id="sequences.outbox_restore">
                      <button
                        type="button"
                        className="text-button"
                        disabled={readOnly || !!busy}
                        title={readOnly ? readOnlyTip : undefined}
                        onClick={() => void restoreItem(item)}
                      >
                        Restore draft
                      </button>
                    </ActionWithTip>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}

      {editing && (
        <Modal
          title={`Edit & reschedule: ${editing.lead_name}`}
          onClose={() => !busy && setEditing(null)}
          wide
        >
          <form className="form-stack" onSubmit={(e) => void saveEdit(e)}>
            <div className="c4-grid-2">
              <label>
                Date ({editing.recipient_tz_label})
                <input
                  type="date"
                  required
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                />
              </label>
              <label>
                Time ({editing.recipient_tz_label})
                <input
                  type="time"
                  required
                  value={editTime}
                  onChange={(e) => setEditTime(e.target.value)}
                />
              </label>
            </div>
            {editing.ai_origin ? (
              <p>To edit approved AI copy, cancel to draft and approve the revised message.</p>
            ) : (
              <>
                <label>
                  Subject
                  <input
                    required
                    maxLength={200}
                    value={editSubject}
                    onChange={(e) => setEditSubject(e.target.value)}
                  />
                </label>
                <RichEmailEditor
                  value={editHtml}
                  onChange={setEditHtml}
                  projectId={projectId}
                  mergeFields={[]}
                  readOnly={readOnly}
                  readOnlyTip={readOnlyTip}
                  onError={setError}
                />
              </>
            )}
            {preview && <div style={{ whiteSpace: 'pre-wrap' }}>
              <strong>{preview.to} - {preview.subject}</strong>
              <p>{preview.text}</p>
            </div>}
            <div className="form-actions">
              <button
                type="button"
                className="button secondary"
                disabled={Boolean(busy)}
                onClick={() => setEditing(null)}
              >
                Close
              </button>
              <ActionWithTip id="sequences.outbox_edit">
                <button type="submit" className="button primary" disabled={Boolean(busy)}>
                  {busy ? 'Saving…' : preview ? 'Approve and save' : 'Review changes'}
                </button>
              </ActionWithTip>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
