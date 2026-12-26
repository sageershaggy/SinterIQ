import { ConfirmAddress } from './SendGate';
import { emailText, mergeFieldsIn, parseEmailHtml } from '../shared/email-html';
import { placeholderProblems } from '../shared/first-email-guards';
import { mustRewrite } from '../shared/merge-fields';
import { TipButton, TipLink } from './ui/InfoTip';
import type { VoiceKitFlags } from '../shared/brand-voice';
import { VoiceWarnings } from './VoiceWarnings';
import { useEffect, useRef, useState } from 'react';
import { Check, Mail, Send, SkipForward, Sparkles, TriangleAlert } from 'lucide-react';
import type { EmailDraftDocument } from '../shared/email';
import { api, json } from './api';
import { leadLink } from './navigation';
import { GateLock, isGateMessage } from './GateLock';
import { RichEmailEditor } from './RichEmailEditor';
import { ActionWithTip, Alert, Badge, Modal, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './BulkEmailDrafts.css';

interface TemplateOption {
  id: string;
  name: string;
  category: string;
  custom?: boolean;
}

interface BatchDraftItem {
  lead_id: number;
  reply_to_message_id?: number;
  lead_name: string;
  to: string;
  contact_id?: number;
  contacts: Array<{ id: number; name: string; role: string; email: string }>;
  subject: string;
  html: string;
  notes: string;
  template_id?: number;
  template_revision?: number;
  voice_flags?: VoiceKitFlags;
  draft_revision: number;
  status: 'generated' | 'existing' | 'skipped' | 'failed';
  reason?: string;
  error?: string;
  warning?: string;
  sent?: boolean;
  send_error?: string;
}

interface BatchDraftResponse {
  drafts: BatchDraftItem[];
  mailbox: { configured: boolean; from_email: string; from_name: string };
}

const angles = [
  { value: 'intro', label: 'First introduction' },
  { value: 'weak_website', label: 'Website / digital gap pitch' },
  { value: 'meeting', label: 'Short discovery call' },
  { value: 'follow_up', label: 'Follow-up note' },
] as const;

const rewriteFieldsFor = (item: { subject: string; html: string }) =>
  mergeFieldsIn(item.subject, item.html).filter(mustRewrite);

export function BulkEmailDrafts({
  projectId,
  leadIds,
  onClose,
  onSent,
}: {
  projectId: number;
  leadIds: number[];
  onClose: () => void;
  onSent: (message: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [mergeFields, setMergeFields] = useState<string[]>([]);
  const [dnaQuestions, setDnaQuestions] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const [filling, setFilling] = useState(false);
  const recipientInputRef = useRef<HTMLInputElement>(null);
  const subjectInputRef = useRef<HTMLInputElement>(null);
  const [templateId, setTemplateId] = useState('');
  const [angle, setAngle] = useState<'intro' | 'follow_up' | 'meeting' | 'weak_website'>('intro');
  const [instruction, setInstruction] = useState('');
  const [overwrite, setOverwrite] = useState(false);

  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [mailbox, setMailbox] = useState<{
    configured: boolean;
    from_email: string;
    from_name: string;
  } | null>(null);
  const [items, setItems] = useState<BatchDraftItem[] | null>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{
      templates: Array<{ id: string | number; name: string; category: string; custom?: boolean }>;
      merge_fields: string[];
      dna_questions?: Record<string, string>;
    }>(`/projects/${projectId}/email/templates?composer=1`)
      .then((res) => {
        if (!alive) return;
        setTemplates(
          (res.templates || []).map((t) => ({
            id: t.custom ? `project:${String(t.id).replace('project-', '')}` : String(t.id),
            name: t.name,
            category: t.category,
            custom: t.custom,
          })),
        );
        setMergeFields(res.merge_fields || []);
        setDnaQuestions(res.dna_questions || {});
      })
      .catch(() => {
        // Templates are optional; batch drafting works without them.
      });
    return () => {
      alive = false;
    };
  }, [projectId]);

  const [round, refresh] = useState(0);
  const [guard, setGuard] = useState<{
    key: string;
    message?: string;
    code?: string;
    reviewed?: string;
    subject?: string;
    text?: string;
  }>();
  const active = items?.find((d) => d.lead_id === activeId) ?? items?.[0] ?? null;
  const previewBase = '/projects/' + projectId + '/leads/' + active?.lead_id;
  const previewBody =
    active &&
    json({
      to: active.to,
      contact_id: active.contact_id,
      subject: active.subject,
      html: active.html,
      reply_to_message_id: active.reply_to_message_id,
    });
  const previewKey = previewBase + round + previewBody;
  const check = !!(previewBody && active?.to.trim() && !active.sent && !readOnly);
  useEffect(() => {
    if (!check || !previewBody) return;
    let live = true;
    const handle = setTimeout(() => {
      api<{
        reviewed: string;
        subject: string;
        text: string;
        guard_problems: Array<{ code: string; message: string; severity: string }>;
      }>(previewBase + '/email/preview', { method: 'POST', body: previewBody })
        .then((data) => {
          if (live)
            setGuard({
              key: previewKey,
              reviewed: data.reviewed,
              subject: data.subject,
              text: data.text,
              ...data.guard_problems.find((p) => p.severity === 'error'),
            });
        })
        .catch((e) => {
          if (live) setGuard({ key: previewKey, message: e.message });
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [previewKey, previewBody, previewBase, check]);
  const guardReason = check
    ? guard?.key === previewKey ? guard.message : 'Checking this message...'
    : undefined;

  function updateItem(leadId: number, patch: Partial<BatchDraftItem>) {
    setItems((prev) =>
      prev ? prev.map((d) => (d.lead_id === leadId ? { ...d, ...patch } : d)) : prev,
    );
  }

  function advanceFrom(leadId: number) {
    if (!items) return;
    const idx = items.findIndex((d) => d.lead_id === leadId);
    const next =
      items.slice(idx + 1).find((d) => !d.sent && d.status !== 'skipped') ??
      items.find((d) => d.lead_id !== leadId && !d.sent && d.status !== 'skipped');
    if (next) setActiveId(next.lead_id);
  }

  async function generateBatch() {
    if (readOnly) return;
    setGenerating(true);
    setError('');
    try {
      const res = await api<BatchDraftResponse>(`/projects/${projectId}/email/draft-ai/batch`, {
        method: 'POST',
        body: json({
          lead_ids: leadIds.slice(0, 50),
          angle,
          template_id: templateId,
          custom_instruction: instruction.trim(),
          overwrite_existing: overwrite,
        }),
      });
      setMailbox(res.mailbox);
      setItems(res.drafts);
      const firstReady = res.drafts.find(
        (d) => d.status === 'generated' || d.status === 'existing',
      );
      setActiveId(firstReady?.lead_id ?? res.drafts[0]?.lead_id ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  /** Puts the checked wording in the editor below, where it is read before sending. */
  async function checkFields(item: BatchDraftItem, withoutAi = false) {
    if (withoutAi) setFilling(true);
    else setChecking(true);
    updateItem(item.lead_id, { send_error: '' });
    try {
      const checked = await api<{ subject: string; html: string; warning: string }>(
        `/projects/${projectId}/leads/${item.lead_id}/email/check-fields`,
        {
          method: 'POST',
          body: json({ subject: item.subject, html: item.html, without_ai: withoutAi }),
        },
      );
      updateItem(item.lead_id, {
        subject: checked.subject,
        html: checked.html,
        send_error: checked.warning,
      });
    } catch (e) {
      updateItem(item.lead_id, { send_error: (e as Error).message });
    } finally {
      if (withoutAi) setFilling(false);
      else setChecking(false);
    }
  }
  async function saveDraft(item: BatchDraftItem) {
    if (readOnly) return;
    setSaving(true);
    setError('');
    try {
      const saved = await api<{ revision: number }>(
        `/projects/${projectId}/leads/${item.lead_id}/email/draft`,
        {
          method: 'PUT',
          // The draft endpoint takes the document fields flat beside the revision, the same
          // shape the single-lead composer saves.
          body: json({
            revision: item.draft_revision,
            ...({
              reply_to_message_id: item.reply_to_message_id,
              template_id: item.template_id,
              template_revision: item.template_revision,
              to: item.to,
              contact_id: item.contact_id,
              subject: item.subject,
              preview_text: '',
              html: item.html,
              attachment_ids: [],
            } satisfies EmailDraftDocument),
          }),
        },
      );
      updateItem(item.lead_id, { draft_revision: saved.revision, send_error: '' });
    } catch (err) {
      updateItem(item.lead_id, { send_error: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function sendDraft(item: BatchDraftItem) {
    if (readOnly) return;
    if (!item.to.trim()) {
      updateItem(item.lead_id, { send_error: 'Enter or select a recipient email address first.' });
      return;
    }
    if (!guard?.reviewed || guard.key !== previewKey) {
      updateItem(item.lead_id, { send_error: 'Wait for the current preview before sending.' });
      return;
    }
    setSending(true);
    setError('');
    try {
      await api(`/projects/${projectId}/leads/${item.lead_id}/email`, {
        method: 'POST',
        body: json({
          reply_to_message_id: item.reply_to_message_id,
          template_id: item.template_id,
          template_revision: item.template_revision,
          to: item.to.trim(),
          contact_id: item.contact_id,
          subject: item.subject.trim(),
          html: item.html,
          reviewed: guard.reviewed,
          clear_draft: true,
        }),
      });
      updateItem(item.lead_id, { sent: true, send_error: '' });
      onSent(`Email sent to ${item.lead_name}.`);
      advanceFrom(item.lead_id);
    } catch (err) {
      updateItem(item.lead_id, { send_error: (err as Error).message });
    } finally {
      setSending(false);
    }
  }

  const sentCount = items ? items.filter((d) => d.sent).length : 0;
  const readyCount = items
    ? items.filter((d) => !d.sent && (d.status === 'generated' || d.status === 'existing')).length
    : 0;

  return (
    <Modal title="Batch AI email drafts & review queue" onClose={onClose} wide>
      <div className="bulk-drafts">
        {error && <Alert>{error}</Alert>}

        {!items ? (
          <div className="bulk-drafts-setup">
            <p className="muted">
              Generate tailored, evidence-backed outreach drafts for{' '}
              <strong>
                {Math.min(leadIds.length, 50)} selected {leadIds.length === 1 ? 'lead' : 'leads'}
              </strong>{' '}
              in one pass. Each draft uses verified qualification facts without sending personal
              contact details to the AI, and nothing is sent until you review and click Send.
            </p>
            <div className="bulk-drafts-grid">
              <label>
                Base email template (optional)
                <select
                  value={templateId}
                  disabled={readOnly}
                  onChange={(e) => setTemplateId(e.target.value)}
                >
                  <option value="">None — write fresh from qualification evidence</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.custom ? `Project: ${t.name}` : `Starter: ${t.name}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Outreach angle
                <select
                  value={angle}
                  disabled={readOnly}
                  onChange={(e) => setAngle(e.target.value as typeof angle)}
                >
                  {angles.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Extra guidance for this batch (optional)
              <input
                type="text"
                maxLength={400}
                placeholder="e.g. Mention our Dubai trading digital transformation & AI automation services"
                value={instruction}
                disabled={readOnly}
                onChange={(e) => setInstruction(e.target.value)}
              />
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={overwrite}
                disabled={readOnly}
                onChange={(e) => setOverwrite(e.target.checked)}
              />
              Overwrite existing saved drafts for these leads
            </label>
            <div className="form-actions">
              <ActionWithTip id="companies.bulk_draft_email">
                <button
                  type="button"
                  className="button primary"
                  disabled={readOnly || generating}
                  title={readOnly ? readOnlyTip : undefined}
                  onClick={() => void generateBatch()}
                >
                  {generating ? (
                    <Spinner text={`Drafting ${Math.min(leadIds.length, 50)} leads…`} />
                  ) : (
                    <>
                      <Sparkles size={15} />
                      Generate AI drafts
                    </>
                  )}
                </button>
              </ActionWithTip>
              <button type="button" className="button secondary" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="bulk-drafts-bar">
              <span>
                <strong>{sentCount}</strong> sent · <strong>{readyCount}</strong> ready for review
                {mailbox?.configured ? (
                  <small className="muted">
                    {' '}
                    · Sending via {mailbox.from_name || mailbox.from_email} ({mailbox.from_email})
                  </small>
                ) : (
                  <small className="muted">
                    {' '}
                    · Project mailbox not configured yet (drafts are saved; configure Mailbox to
                    send)
                  </small>
                )}
              </span>
              <button type="button" className="button secondary" onClick={onClose}>
                Done
              </button>
            </div>

            <div className="bulk-drafts-split">
              <ul className="bulk-drafts-list" role="listbox" aria-label="Drafted leads">
                {items.map((item) => {
                  const selected = active?.lead_id === item.lead_id;
                  const itemLocked =
                    item.status === 'skipped' && isGateMessage(item.reason || item.error);
                  return (
                    <li key={item.lead_id}>
                      <TipButton
                        tip="Inspect this company’s email draft."
                        type="button"
                        className={'bulk-drafts-item' + (selected ? ' is-active' : '')}
                        onClick={() => setActiveId(item.lead_id)}
                      >
                        <strong>{item.lead_name}</strong>
                        <small>
                          {itemLocked ? 'Hidden until qualified' : item.to || 'No recipient chosen'}
                        </small>
                        <div className="bulk-drafts-item-meta">
                          {item.sent ? (
                            <Badge value="QUALIFIED">Sent</Badge>
                          ) : item.status === 'failed' ? (
                            <Badge value="NOT_A_TARGET">Failed</Badge>
                          ) : item.status === 'skipped' ? (
                            <Badge value="UNREVIEWED">Skipped</Badge>
                          ) : !item.to ? (
                            <Badge value="NEEDS_REVIEW">Needs email</Badge>
                          ) : item.status === 'existing' ? (
                            <Badge value="UNREVIEWED">Existing draft</Badge>
                          ) : (
                            <Badge value="QUALIFIED">AI drafted</Badge>
                          )}
                        </div>
                      </TipButton>
                    </li>
                  );
                })}
              </ul>

              {active &&
                (() => {
                  const activeMessage = active.send_error || active.reason || active.error;
                  const activeLocked = isGateMessage(activeMessage);
                  const activeRewriteFields = rewriteFieldsFor(active);
                  const activeRewriteList = activeRewriteFields
                    .map((f) => '{{' + f + '}}')
                    .join(', ');
                  const activePlaceholder = placeholderProblems(
                    {
                      subject: active.subject,
                      text: emailText(parseEmailHtml(active.html || '', { projectId })),
                      html: active.html || '',
                    },
                    { allowMergeTags: true },
                  )[0];
                  const sendLock: {
                    reason: string;
                    fix?: { label: string; tip: string; href?: string; onClick?: () => void };
                  } | null =
                    (sending ? { reason: 'Sending email…' } : null) ||
                    (checking || filling ? { reason: 'Checking merge fields…' } : null) ||
                    (!mailbox?.configured
                      ? {
                          reason: 'Connect or resume a mailbox for this project first.',
                          fix: {
                            label: 'Open mailboxes',
                            tip: 'Open project mailboxes to connect or resume a sender.',
                            href: '#projects/' + projectId + '/mailbox',
                            onClick: onClose,
                          },
                        }
                      : null) ||
                    (!active.to.trim()
                      ? {
                          reason: `Choose or enter a recipient email for ${active.lead_name}.`,
                          fix: {
                            label: 'Go to recipient',
                            tip: 'Move focus to the recipient email field.',
                            onClick: () => recipientInputRef.current?.focus(),
                          },
                        }
                      : null) ||
                    (!active.subject.trim()
                      ? {
                          reason: 'Add a subject.',
                          fix: {
                            label: 'Go to subject',
                            tip: 'Move focus to the subject field.',
                            onClick: () => subjectInputRef.current?.focus(),
                          },
                        }
                      : null) ||
                    (!/<img\b/i.test(active.html) &&
                    !emailText(parseEmailHtml(active.html || '', { projectId })).trim()
                      ? { reason: 'Write the message first.' }
                      : null) ||
                    (activeRewriteFields.length > 0
                      ? {
                          reason: `Click Fix and humanize for ${activeRewriteList} before sending.`,
                          fix: {
                            label: 'Fix and humanize',
                            tip: 'Fill in these fields and smooth the wording for review.',
                            onClick: () => void checkFields(active),
                          },
                        }
                      : null) ||
                    (activePlaceholder ? { reason: activePlaceholder.message } : null) ||
                    (guardReason ? {reason:guardReason} : null);
                  const sendLockText = sendLock ? 'Cannot send yet: ' + sendLock.reason : '';
                  return (
                    <div className="bulk-drafts-editor">
                      <div className="bulk-drafts-editor-head">
                        <h3>{active.lead_name}</h3>
                        <VoiceWarnings flags={active.voice_flags} />
                        {active.notes && <small className="muted">{active.notes}</small>}
                      </div>
                      {active.warning && !active.sent && <Alert>{active.warning}</Alert>}
                      {activeMessage &&
                        (activeLocked ? (
                          <GateLock
                            message={activeMessage}
                            onOpenCheck={() => {
                              onClose();
                              window.location.hash = leadLink(
                                projectId,
                                active.lead_id,
                                'qualification',
                                false,
                                'reasoning',
                              );
                            }}
                          />
                        ) : (
                          <Alert>{activeMessage}</Alert>
                        ))}
                      {active.sent && (
                        <div className="bulk-drafts-sent-banner">
                          <Check size={16} /> Email sent through project mailbox.
                        </div>
                      )}

                      {active.status !== 'skipped' && !activeLocked && (
                        <>
                          <div className="bulk-drafts-recipient">
                            <label>
                              Recipient email
                              <input
                                ref={recipientInputRef}
                                type="email"
                                value={active.to}
                                disabled={readOnly || Boolean(active.sent)}
                                placeholder="name@company.com"
                                onChange={(e) =>
                                  updateItem(active.lead_id, {
                                    to: e.target.value,
                                    contact_id: undefined,
                                    send_error: '',
                                  })
                                }
                              />
                            </label>
                            {active.contacts.length > 0 && (
                              <label>
                                Pick decision-maker
                                <select
                                  value={active.contact_id ?? ''}
                                  disabled={readOnly || Boolean(active.sent)}
                                  onChange={(e) => {
                                    const picked = active.contacts.find(
                                      (c) => c.id === Number(e.target.value),
                                    );
                                    updateItem(active.lead_id, {
                                      to: picked?.email ?? '',
                                      contact_id: picked?.id,
                                      send_error: '',
                                    });
                                  }}
                                >
                                  <option value="">Choose contact…</option>
                                  {active.contacts.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name}
                                      {c.role ? ` (${c.role})` : ''} — {c.email}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          </div>

                          <label>
                            Subject
                            <input
                              ref={subjectInputRef}
                              type="text"
                              value={active.subject}
                              disabled={readOnly || Boolean(active.sent)}
                              onChange={(e) =>
                                updateItem(active.lead_id, { subject: e.target.value })
                              }
                            />
                          </label>

                          <RichEmailEditor
                            key={active.lead_id}
                            projectId={projectId}
                            value={active.html}
                            mergeFields={mergeFields}
                            dnaQuestions={dnaQuestions}
                            readOnly={readOnly || Boolean(active.sent)}
                            readOnlyTip={readOnlyTip}
                            label="Email body (supports fallbacks like {{contact_first_name|there}})"
                            onChange={(html) => updateItem(active.lead_id, { html })}
                            onError={(msg) => updateItem(active.lead_id, { send_error: msg })}
                          />

                          {check && guard?.key === previewKey && guard.reviewed && (
                            <details open>
                              <summary>Preview for {active.to}</summary>
                              <strong>{guard.subject}</strong>
                              <p style={{ whiteSpace: 'pre-wrap' }}>{guard.text}</p>
                            </details>
                          )}
                          {!readOnly && !active.sent && sendLock && (
                            <div className="inline-notice" role="status">
                              <TriangleAlert size={17} aria-hidden="true" />
                              <span>
                                <strong>Cannot send yet:</strong> {sendLock.reason}
                              </span>
                              {guard?.key === previewKey && guard.code === 'ADDRESS' &&
                                <ConfirmAddress base={previewBase} email={active.to} refresh={() => refresh((r) => r + 1)} />}
                              {sendLock.fix &&
                                (sendLock.fix.href ? (
                                  <TipLink
                                    tip={sendLock.fix.tip}
                                    className="text-button"
                                    href={sendLock.fix.href}
                                    onClick={sendLock.fix.onClick}
                                  >
                                    {sendLock.fix.label}
                                  </TipLink>
                                ) : (
                                  <TipButton
                                    tip={sendLock.fix.tip}
                                    type="button"
                                    className="text-button"
                                    onClick={sendLock.fix.onClick}
                                  >
                                    {sendLock.fix.label}
                                  </TipButton>
                                ))}
                            </div>
                          )}

                          <div className="form-actions">
                            {!active.sent && (
                              <ActionWithTip id="company.email_check_fields">
                                <button
                                  type="button"
                                  className="button secondary"
                                  disabled={readOnly || checking || filling || !active.html}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => void checkFields(active)}
                                >
                                  {checking ? (
                                    <Spinner text="Reading it through…" />
                                  ) : (
                                    'Fix and humanize'
                                  )}
                                </button>
                              </ActionWithTip>
                            )}
                            {!active.sent && activeRewriteFields.length > 0 && (
                              <ActionWithTip id="company.email_fill_fields">
                                <button
                                  type="button"
                                  className="button secondary"
                                  disabled={readOnly || filling || checking || !active.html}
                                  title={readOnly ? readOnlyTip : undefined}
                                  onClick={() => void checkFields(active, true)}
                                >
                                  {filling ? (
                                    <Spinner text="Filling fields…" />
                                  ) : (
                                    'Fill the fields without AI'
                                  )}
                                </button>
                              </ActionWithTip>
                            )}
                            <ActionWithTip
                              id="company.email_send"
                              reason={
                                readOnly
                                  ? readOnlyTip
                                  : !active.sent && sendLockText
                                    ? sendLockText
                                    : undefined
                              }
                            >
                              <button
                                type="button"
                                className="button primary"
                                disabled={readOnly || Boolean(active.sent) || Boolean(sendLock)}
                                title={
                                  readOnly
                                    ? readOnlyTip
                                    : !active.sent && sendLockText
                                      ? sendLockText
                                      : undefined
                                }
                                onClick={() => void sendDraft(active)}
                              >
                                {sending ? (
                                  <Spinner text="Sending…" />
                                ) : (
                                  <>
                                    <Send size={15} />
                                    Send &amp; next
                                  </>
                                )}
                              </button>
                            </ActionWithTip>
                            <ActionWithTip id="company.email_save_draft">
                              <button
                                type="button"
                                className="button secondary"
                                disabled={readOnly || saving || Boolean(active.sent)}
                                title={readOnly ? readOnlyTip : undefined}
                                onClick={() => void saveDraft(active)}
                              >
                                <Mail size={15} />
                                {saving ? 'Saving…' : 'Save draft'}
                              </button>
                            </ActionWithTip>
                            <TipButton
                              tip="Move to the next company draft."
                              type="button"
                              className="text-button"
                              onClick={() => advanceFrom(active.lead_id)}
                            >
                              <SkipForward size={15} />
                              Next lead
                            </TipButton>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })()}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
