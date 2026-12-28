import { useMemo, useRef, useState, useLayoutEffect } from 'react';
import { Monitor, Smartphone, Moon, Sun } from 'lucide-react';
import { mailApps, mailPreview, type MailApp } from '../shared/mail-preview';
import { ActionWithTip, Alert, InfoTip, Modal, Spinner, Tabs } from './ui';
import { api, json } from './api';

import { testInboxLabels as slots, type EmailDraftDocument } from '../shared/email';

type TestMessage = Pick<
  EmailDraftDocument,
  | 'to'
  | 'contact_id'
  | 'reply_to_message_id'
  | 'subject'
  | 'preview_text'
  | 'html'
  | 'attachment_ids'
  | 'template_id'
  | 'template_revision'
> & { reviewed?: string };

type Slot = keyof typeof slots;
export type TestAddresses = Partial<Record<Slot, string>>;

export function TestDialog({
  base,
  message,
  initial,
  sender,
  onClose,
  onSent,
}: {
  base: string;
  message: TestMessage;
  initial: TestAddresses;
  sender: string;
  onClose: () => void;
  onSent: (addresses: TestAddresses, result: string) => void;
}) {
  const [addresses, setAddresses] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { results } = await api<{ results: Partial<Record<Slot, 'sent' | 'unconfirmed'>> }>(
        base + '/email/test',
        {
          method: 'POST',
          body: json({ ...message, addresses }),
        },
      );
      const unsure = (Object.keys(slots) as Slot[]).filter((k) => results[k] === 'unconfirmed');
      onSent(
        addresses,
        unsure.length
          ? 'Delivery unconfirmed for ' +
              unsure.map((k) => slots[k]).join(', ') +
              '. Other copies sent. Check before retrying.'
          : 'Test sent to ' +
              Object.keys(results).length +
              (Object.keys(results).length === 1 ? ' inbox.' : ' inboxes.'),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Send a test" onClose={() => !busy && onClose()}>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <p>
          From <strong>{sender}</strong>. Each inbox below gets its own [TEST] copy of the displayed
          draft, including any attachments. Use only inboxes you control.
        </p>
        {(Object.keys(slots) as Slot[]).map((slot) => (
          <label key={slot}>
            {slots[slot]}
            <input
              type="email"
              maxLength={254}
              autoComplete="off"
              disabled={busy}
              value={addresses[slot] ?? ''}
              placeholder="Optional"
              onChange={(e) => setAddresses({ ...addresses, [slot]: e.target.value })}
            />
          </label>
        ))}
        <small className="muted">
          Enter at least one address. IMT remembers your entries. Limit 10 tests per hour.
          <br />
          Managers can see test addresses in the test log.
        </small>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={busy || !Object.values(addresses).some((v) => v?.trim())}
          >
            {busy ? <Spinner text="Sending…" /> : 'Send a test'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function PreviewFrame({
  preview,
  personId,
  onFullLoad,
}: {
  preview: ReturnType<typeof mailPreview>;
  personId?: number;
  onFullLoad: () => void;
}) {
  return (
    <iframe
      key={`${personId ?? 'single'}-${preview.clipped ? 'clipped' : 'full'}`}
      title="Email preview"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={preview.html}
      onLoad={preview.clipped ? undefined : onFullLoad}
    />
  );
}

export function MailPreview({
  base,
  shown,
  mailbox,
  addresses,
  message,
  disabled,
  onFullLoad,
}: {
  base: string;
  shown?: {
    subject: string;
    preview_line: string;
    html: string;
    reviewed?: string;
    first_email: boolean;
    first_email_rules: { first_email_plain_text: boolean };
  };
  mailbox: { from_email: string; from_name: string } | null;
  addresses?: TestAddresses;
  message: TestMessage;
  disabled: boolean;
  onFullLoad: () => void;
}) {
  const [app, setApp] = useState<MailApp>('gmail');
  const [mobile, setMobile] = useState(false);
  const [dark, setDark] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  const [testing, setTesting] = useState(false);
  const [last, setLast] = useState(addresses ?? {});
  const [status, setStatus] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(600);
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  const width = mobile ? 375 : 600;
  const name = mailbox?.from_name || mailbox?.from_email || 'Project mailbox';
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0])
    .join('')
    .toUpperCase();
  const preview = useMemo(
    () =>
      shown?.html
        ? mailPreview(
            shown.html,
            shown.preview_line || '',
            app,
            dark,
            !!expanded && expanded === shown.reviewed,
          )
        : null,
    [shown, app, dark, expanded],
  );
  const pane = (
    <div className="mail-content">
      <div className="mail-options">
        <div className="device-toggle" role="group" aria-label="Preview width">
          <button
            type="button"
            aria-label="Desktop preview"
            aria-pressed={!mobile}
            className={!mobile ? 'is-on' : ''}
            onClick={() => setMobile(false)}
          >
            <Monitor size={14} />
            Desktop
          </button>
          <button
            type="button"
            aria-label="Mobile preview"
            aria-pressed={mobile}
            className={mobile ? 'is-on' : ''}
            onClick={() => setMobile(true)}
          >
            <Smartphone size={14} />
            Mobile
          </button>
        </div>
        <div className="device-toggle" role="group" aria-label="Preview appearance">
          <button
            type="button"
            aria-pressed={!dark}
            className={!dark ? 'is-on' : ''}
            onClick={() => setDark(false)}
          >
            <Sun size={14} />
            Light
          </button>
          <button
            type="button"
            aria-pressed={dark}
            className={dark ? 'is-on' : ''}
            onClick={() => setDark(true)}
          >
            <Moon size={14} />
            Dark
          </button>
        </div>
      </div>
      {status && <div role="status">{status}</div>}
      <div className="mail-viewport">
        {shown && preview && (
          <div
            className={'mail-pane ' + app + (dark ? ' night' : '')}
            style={{ width, zoom: Math.min(1, available / width) }}
          >
            <div className="mail-header">
              <div className="mail-preview-subject">{shown.subject || '(No subject)'}</div>
              <div className="mail-from">
                <span className="mail-avatar" aria-hidden="true">
                  {initials}
                </span>
                <div>
                  <strong>{name}</strong> {mailbox && <span>&lt;{mailbox.from_email}&gt;</span>}
                  <small>To {app === 'gmail' ? 'me' : 'you'}</small>
                </div>
              </div>
              {shown.preview_line && (
                <div className="mail-snippet" title={shown.preview_line}>
                  {shown.preview_line}
                </div>
              )}
            </div>
            <PreviewFrame
              key={shown.reviewed}
              personId={message.contact_id}
              preview={preview}
              onFullLoad={onFullLoad}
            />
          </div>
        )}
      </div>
      {preview?.clipped && (
        <button className="text-button" type="button" onClick={() => setExpanded(shown?.reviewed)}>
          View entire message
        </button>
      )}
      <small className="muted">Approximate preview. Use Send a test to see the real app.</small>
      {shown?.first_email && shown.first_email_rules?.first_email_plain_text && (
        <small>This first email will be sent as plain text, including the test copy.</small>
      )}
      {!!preview?.issues.length && (
        <ul className="mail-issues">
          {preview.issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
  const canTest = !disabled && !!mailbox && !!shown?.reviewed;
  return (
    <>
      <div className="compose-preview-head">
        <span className="eyebrow">
          Inbox preview <InfoTip id="company.email_preview" />
        </span>
        <ActionWithTip id="company.email_test">
          <button
            className="button secondary"
            type="button"
            disabled={!canTest}
            onClick={() => {
              setStatus('');
              setTesting(true);
            }}
          >
            Send a test
          </button>
        </ActionWithTip>
      </div>
      {!mailbox && !disabled && (
        <small className="muted">
          Ask a Manager to connect or resume a matching project mailbox to send a test.
        </small>
      )}
      <div className="mail-tabs" ref={viewport}>
        <Tabs
          label="Mail app"
          value={app}
          onChange={(id) => {
            setExpanded(undefined);
            setApp(id as MailApp);
          }}
          tabs={Object.entries(mailApps).map(([id, label]) => ({ id, label, content: pane }))}
        />
      </div>
      {testing && canTest && (
        <TestDialog
          base={base}
          message={message}
          initial={last}
          sender={mailbox.from_email}
          onClose={() => setTesting(false)}
          onSent={(entries, result) => {
            setLast(entries);
            setStatus(result);
            setTesting(false);
          }}
        />
      )}
    </>
  );
}
