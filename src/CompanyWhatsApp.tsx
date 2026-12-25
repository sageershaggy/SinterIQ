import { TipButton } from './ui/InfoTip';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ExternalLink, MessageCircle, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { Lead, User } from '../shared/types';
import {
  WHATSAPP_LOCKED_BOX_TEXT,
  WHATSAPP_SWITCH_OFF_NOTICE,
  whatsappSourceChipLabels,
  whatsappSourceLabels,
  whatsappSources,
  type WhatsAppConsentSource,
  type WhatsAppLeadState,
  type WhatsAppNumberStatus,
} from '../shared/whatsapp';
import { api, cancelRequest, date, endRequest, json, startRequest } from './api';
import { ActionWithTip, Alert, ListLoadError, Modal, Spinner } from './ui';
import { useViewAs } from './ViewAs';
import './CompanyWhatsApp.css';

function shortDayMonth(value: string | null): string {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function todayLocalDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function occurredAtForDate(dateValue: string): string {
  return dateValue === todayLocalDate() ? new Date().toISOString() : dateValue;
}

export function CompanyWhatsApp({
  base,
  lead,
  user,
  refresh,
  notify,
}: {
  base: string;
  lead: Lead;
  user: User;
  refresh: number;
  notify: (message: string) => void;
}) {
  const { readOnly, readOnlyTip } = useViewAs();
  const [rawState, setState] = useState<WhatsAppLeadState | null>(null);
  const [loadedBase, setLoadedBase] = useState('');
  const state = loadedBase === base ? rawState : null;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showOptIn, setShowOptIn] = useState(false);

  // Record opt-in form fields
  const [phoneInput, setPhoneInput] = useState('');
  const [source, setSource] = useState<WhatsAppConsentSource>('THEY_MESSAGED_FIRST');
  const [wording, setWording] = useState('');
  const [occurredDate, setOccurredDate] = useState(todayLocalDate);

  // Send half
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');

  // Confirmations
  const [optOutTarget, setOptOutTarget] = useState<WhatsAppNumberStatus | null>(null);
  const [optOutWording, setOptOutWording] = useState(
    'Contact asked not to be contacted on WhatsApp.',
  );
  const [confirmErase, setConfirmErase] = useState(false);
  const activeReq = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const controller = startRequest(activeReq);
    setLoading(true);
    setLoadError('');
    try {
      const data = await api<WhatsAppLeadState>(base + '/whatsapp', {
        signal: controller.signal,
      });
      if (activeReq.current !== controller) return;
      setState(data);
      setLoadedBase(base);
      setLoadError('');
      setSelectedIndex((prev) => (prev < data.numbers.length ? prev : 0));
    } catch (e) {
      if (!controller.signal.aborted && activeReq.current === controller)
        setLoadError((e as Error).message);
    } finally {
      if (endRequest(activeReq, controller)) setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
    return () => cancelRequest(activeReq);
  }, [load, lead.id, refresh]);

  const selected: WhatsAppNumberStatus | null = state?.numbers[selectedIndex] ?? null;

  function openOptInForm(prefill?: WhatsAppNumberStatus | null) {
    setPhoneInput(prefill?.phone ?? '');
    setSource('THEY_MESSAGED_FIRST');
    setWording('');
    setOccurredDate(todayLocalDate());
    setError('');
    setShowOptIn(true);
  }

  async function submitOptIn(e: FormEvent) {
    e.preventDefault();
    if (readOnly) return;
    setBusy('opt-in');
    setError('');
    try {
      await api(base + '/whatsapp/opt-in', {
        method: 'POST',
        body: json({
          phone: phoneInput,
          source,
          wording,
          occurred_at: occurredAtForDate(occurredDate),
        }),
      });
      setShowOptIn(false);
      setWording('');
      await load();
      notify('WhatsApp opt-in recorded.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function confirmOptOut(e: FormEvent) {
    e.preventDefault();
    if (readOnly || !optOutTarget?.phone) return;
    setBusy('opt-out');
    setError('');
    try {
      await api(base + '/whatsapp/opt-out', {
        method: 'POST',
        body: json({
          phone: optOutTarget.phone,
          source: 'OTHER',
          wording: optOutWording,
          occurred_at: new Date().toISOString(),
        }),
      });
      setOptOutTarget(null);
      setOptOutWording('Contact asked not to be contacted on WhatsApp.');
      await load();
      notify('Opt-out recorded. WhatsApp click-to-chat is blocked for this number.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function writeDraft() {
    if (readOnly || !selected?.phone) return;
    setBusy('draft');
    setError('');
    try {
      const res = await api<{ text: string }>(base + '/whatsapp/draft', {
        method: 'POST',
        body: json({ phone: selected.phone }),
      });
      setMessage(res.text);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function openInWhatsApp() {
    if (readOnly || !selected?.phone) return;
    setBusy('link');
    setError('');
    try {
      const res = await api<{ url: string; chat_id: number }>(base + '/whatsapp/link', {
        method: 'POST',
        body: json({ phone: selected.phone, message }),
      });
      window.open(res.url, '_blank', 'noopener,noreferrer');
      setMessage('');
      await load();
      notify('Opened in WhatsApp.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  async function eraseRecords() {
    if (readOnly) return;
    setBusy('erase');
    setError('');
    try {
      await api(base + '/whatsapp', { method: 'DELETE' });
      setConfirmErase(false);
      setMessage('');
      await load();
      notify('WhatsApp records erased. Opt-out suppressions remain.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy('');
    }
  }

  if (loading && !state) {
    return (
      <section className="panel company-whatsapp" aria-labelledby="company-whatsapp-heading">
        <div className="whatsapp-head">
          <h3 id="company-whatsapp-heading">
            <MessageCircle size={17} />
            WhatsApp
          </h3>
        </div>
        <Spinner text="Loading WhatsApp records…" />
      </section>
    );
  }

  return (
    <section className="panel company-whatsapp" aria-labelledby="company-whatsapp-heading">
      <div className="whatsapp-head">
        <h3 id="company-whatsapp-heading">
          <MessageCircle size={17} />
          WhatsApp
        </h3>
        <div className="whatsapp-head-actions">
          <ActionWithTip id="company.whatsapp_consent">
            <button
              type="button"
              className="button secondary"
              disabled={readOnly || !!busy}
              title={readOnly ? readOnlyTip : undefined}
              onClick={() => openOptInForm(selected && !selected.opted_in ? selected : null)}
            >
              <Plus size={15} />
              Record opt-in
            </button>
          </ActionWithTip>
          {user.role === 'admin' && state?.has_records && (
            <ActionWithTip id="company.whatsapp_consent">
              <button
                type="button"
                className="text-button danger"
                disabled={readOnly || !!busy}
                title={readOnly ? readOnlyTip : undefined}
                onClick={() => setConfirmErase(true)}
              >
                <Trash2 size={14} />
                Erase records
              </button>
            </ActionWithTip>
          )}
        </div>
      </div>

      {error && <Alert>{error}</Alert>}
      {loadError && state && (
        <ListLoadError
          what="WhatsApp records"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            void load();
          }}
        />
      )}

      {!state && loadError ? (
        <ListLoadError
          what="WhatsApp records"
          error={loadError}
          onRetry={() => {
            setLoadError('');
            setLoading(true);
            void load();
          }}
        />
      ) : state && state.numbers.length > 0 ? (
        <ul className="whatsapp-numbers" aria-label="WhatsApp numbers">
          {state.numbers.map((item, idx) => {
            const chipText = item.opted_in
              ? 'Opted in ' +
                shortDayMonth(item.since) +
                (item.source ? ' · ' + whatsappSourceChipLabels[item.source] : '')
              : item.suppressed
                ? 'Asked us to stop'
                : 'Not opted in';
            const chipClass = item.opted_in
              ? 'whatsapp-chip opted-in'
              : item.suppressed
                ? 'whatsapp-chip opted-out'
                : 'whatsapp-chip';
            return (
              <li
                key={item.phone_masked + '-' + idx}
                className={
                  'whatsapp-number-row' + (idx === selectedIndex ? ' selected' : '')
                }
              >
                <button
                  type="button"
                  className="whatsapp-number-main"
                  aria-pressed={idx === selectedIndex}
                  data-readonly-allow="1"
                  onClick={() => setSelectedIndex(idx)}
                >
                  <span className="whatsapp-number-top">
                    <span className="whatsapp-number-phone">
                      {item.phone ?? item.phone_masked}
                    </span>
                    {item.label && <span className="whatsapp-number-label">{item.label}</span>}
                    <span className={chipClass}>{chipText}</span>
                  </span>
                  {item.wording && <span className="whatsapp-wording">{item.wording}</span>}
                  {item.recorded_by && item.recorded_at && (
                    <span className="whatsapp-meta">
                      Recorded by {item.recorded_by} on {date(item.recorded_at)}
                    </span>
                  )}
                </button>
                {item.opted_in && item.phone && (
                  <ActionWithTip id="company.whatsapp_consent">
                    <button
                      type="button"
                      className="text-button danger"
                      disabled={readOnly || !!busy}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => {
                        setOptOutTarget(item);
                        setOptOutWording('Contact asked not to be contacted on WhatsApp.');
                      }}
                    >
                      They asked us to stop
                    </button>
                  </ActionWithTip>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">No WhatsApp numbers or opt-ins recorded for this company yet.</p>
      )}

      {showOptIn && !readOnly && (
        <form className="whatsapp-form" onSubmit={submitOptIn}>
          <strong>Record opt-in</strong>
          <div className="whatsapp-form-grid">
            <label>
              Number (with country code)
              <input
                type="tel"
                required
                placeholder="+971 50 123 4567"
                value={phoneInput}
                disabled={busy === 'opt-in'}
                onChange={(e) => setPhoneInput(e.target.value)}
              />
            </label>
            <label>
              How they agreed
              <select
                value={source}
                disabled={busy === 'opt-in'}
                onChange={(e) => setSource(e.target.value as WhatsAppConsentSource)}
              >
                {whatsappSources.map((s) => (
                  <option key={s} value={s}>
                    {whatsappSourceLabels[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Date
              <input
                type="date"
                required
                min="2020-01-01"
                max={todayLocalDate()}
                value={occurredDate}
                disabled={busy === 'opt-in'}
                onChange={(e) => setOccurredDate(e.target.value)}
              />
            </label>
          </div>
          <label>
            The words they used
            <textarea
              rows={2}
              required
              minLength={10}
              maxLength={500}
              placeholder="Quote what they said or agreed to (10 to 500 characters)."
              value={wording}
              disabled={busy === 'opt-in'}
              onChange={(e) => setWording(e.target.value)}
            />
          </label>
          <div className="whatsapp-send-buttons">
            <ActionWithTip id="company.whatsapp_consent">
              <button type="submit" className="button primary" disabled={busy === 'opt-in'}>
                {busy === 'opt-in' ? <Spinner text="Saving…" /> : 'Save opt-in'}
              </button>
            </ActionWithTip>
            <button
              type="button"
              className="button secondary"
              disabled={busy === 'opt-in'}
              onClick={() => setShowOptIn(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {state && (
        <div className="whatsapp-send">
          {!state.enabled ? (
            <div className="whatsapp-send-locked" role="status">
              {WHATSAPP_SWITCH_OFF_NOTICE}
            </div>
          ) : state.contact_locked ? (
            <div className="whatsapp-send-locked" role="status">
              Check and qualify this company first.
            </div>
          ) : !selected?.opted_in || !selected.phone ? (
            <label>
              Message
              <textarea rows={3} disabled readOnly value={WHATSAPP_LOCKED_BOX_TEXT} />
            </label>
          ) : !state.can_open ? (
            <div className="whatsapp-send-locked" role="status">
              {lead.archived_at
                ? 'Unarchive this company before opening WhatsApp.'
                : 'Sales can open WhatsApp once the company has replied.'}
            </div>
          ) : (
            <>
              <label>
                Message for {selected.phone}
                <textarea
                  rows={3}
                  maxLength={1000}
                  placeholder="Write a short message or generate a draft…"
                  value={message}
                  disabled={readOnly || !!busy}
                  title={readOnly ? readOnlyTip : undefined}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </label>
              <div className="whatsapp-send-actions">
                <div className="whatsapp-send-buttons">
                  <ActionWithTip id="company.whatsapp_open">
                    <button
                      type="button"
                      className="button secondary"
                      disabled={readOnly || !!busy}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void writeDraft()}
                    >
                      <Sparkles size={15} />
                      {busy === 'draft' ? 'Writing…' : 'Write a draft'}
                    </button>
                  </ActionWithTip>
                  <ActionWithTip id="company.whatsapp_open">
                    <button
                      type="button"
                      className="button primary"
                      disabled={readOnly || !!busy || !message.trim()}
                      title={readOnly ? readOnlyTip : undefined}
                      onClick={() => void openInWhatsApp()}
                    >
                      <ExternalLink size={15} />
                      {busy === 'link' ? 'Opening…' : 'Open in WhatsApp'}
                    </button>
                  </ActionWithTip>
                </div>
                <span className="whatsapp-meta">{message.trim().length} / 1,000</span>
              </div>
            </>
          )}
        </div>
      )}

      {state && state.chats.length > 0 && (
        <div className="whatsapp-chats">
          <h4>Opened in WhatsApp</h4>
          <ul className="whatsapp-chat-list">
            {state.chats.map((chat) => (
              <li key={chat.id} className="whatsapp-chat-item">
                <span className="whatsapp-meta">
                  {chat.opened_by} · {date(chat.opened_at)} · {chat.phone ?? chat.phone_masked}
                </span>
                <p>{chat.message}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {optOutTarget && !readOnly && (
        <Modal
          title="They asked us to stop"
          onClose={() => {
            if (!busy) setOptOutTarget(null);
          }}
        >
          <form className="form-stack" onSubmit={confirmOptOut}>
            <p className="muted">
              Record an opt-out for {optOutTarget.phone ?? optOutTarget.phone_masked}. Click-to-chat
              will be blocked workspace-wide for this number.
            </p>
            <label>
              The words they used
              <textarea
                rows={2}
                required
                minLength={10}
                maxLength={500}
                value={optOutWording}
                disabled={busy === 'opt-out'}
                onChange={(e) => setOptOutWording(e.target.value)}
              />
            </label>
            <div className="form-actions">
              <ActionWithTip id="company.whatsapp_consent">
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy === 'opt-out' || optOutWording.trim().length < 10}
                >
                  {busy === 'opt-out' ? <Spinner text="Recording…" /> : 'Record opt-out'}
                </button>
              </ActionWithTip>
              <button
                type="button"
                className="button secondary"
                disabled={busy === 'opt-out'}
                onClick={() => setOptOutTarget(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}

      {confirmErase && !readOnly && (
        <Modal
          title="Erase WhatsApp records"
          onClose={() => {
            if (!busy) setConfirmErase(false);
          }}
        >
          <div className="form-stack">
            <p className="muted">
              This erases all WhatsApp opt-in records and click-to-chat history for {lead.name}. Any
              opt-out suppressions are kept so those numbers stay blocked.
            </p>
            <div className="form-actions">
              <TipButton
                tip="Erase WhatsApp records while keeping opt-outs blocked."
                type="button"
                className="button primary"
                disabled={busy === 'erase'}
                onClick={() => void eraseRecords()}
              >
                {busy === 'erase' ? <Spinner text="Erasing…" /> : 'Erase WhatsApp records'}
              </TipButton>
              <button
                type="button"
                className="button secondary"
                disabled={busy === 'erase'}
                onClick={() => setConfirmErase(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
